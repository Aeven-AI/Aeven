/**
 * Per-chat Claude Code sessions behind the route: which session a request
 * drives, what input it forwards, how Claude's permission questions reach the
 * person, and the mirror tools each chat needs.
 *
 * @module @aeven/llm-claude-code/runtime
 */

import { homedir } from 'node:os'
import type { Context } from '@deepseek-ai/cordis'
import {
  query as officialQuery,
  type CanUseTool,
  type EffortLevel,
  type PermissionResult,
  type SpawnOptions,
} from '@anthropic-ai/claude-agent-sdk'
import type { Agent } from '@aeven/agent'
import { ToolCallId, type ContentBlock, type GenerateOptions, type Message, type StreamChunk } from '@aeven/llm'
import type { SessionId } from '@aeven/session'
import { claudeChildEnvironment, claudeSpawnSpec, ManagedClaudeCodeProcess } from '@aeven/subagent-claude-code'
import type { ImageAttachmentRef, ImageRequestPolicy, RequestImageAttachment } from '@aeven/attachment'
import type { SubprocessHandle } from '@aeven/subprocess'
import type { ToolRunContext } from '@aeven/tools'
import type {} from '@aeven/user-approval'
import { sessionDirectory } from '@aeven/working-directory'
import {
  CLAUDE_CODE_ERROR,
  ClaudeCodeSession,
  type ClaudeCodePermissionMode,
  type ClaudeToolOutcome,
  type UserContent,
} from './session.ts'
import { mirrorTool } from './tools.ts'

/** Deployment settings every session of the route shares. */
export interface ClaudeCodeRuntimeConfig {
  /** Provider route this runtime serves. */
  readonly route: string
  /** Permission mode each new Claude Code session starts in. */
  readonly permissionMode: ClaudeCodePermissionMode
  /** Explicit entries layered over the inherited child environment. */
  readonly env: Record<string, string>
  /** Grace in milliseconds before a Claude Code process tree is killed. */
  readonly disposeGraceMs: number
  /** Pixel and byte budget of each image sent to Claude Code. */
  readonly imagePolicy: ImageRequestPolicy
}

/** Reads one stored image as the model-request version Claude Code receives. */
export type ImageReader = (ref: ImageAttachmentRef, signal: AbortSignal) => Promise<RequestImageAttachment>

/**
 * Translate one Aeven user message into Claude message content.
 * @param content - the message's model-facing blocks.
 * @param readImage - reads each attached image's request version.
 * @param signal - cancels image reads.
 * @returns text and base64 image blocks in message order.
 */
async function claudeContent(
  content: readonly ContentBlock[],
  readImage: ImageReader,
  signal: AbortSignal,
): Promise<UserContent> {
  const blocks: Exclude<UserContent, string> = []
  for (const block of content) {
    switch (block.type) {
      case 'text':
        blocks.push({ type: 'text', text: block.text })
        break
      case 'image': {
        const image = await readImage(block.attachment, signal)
        blocks.push({
          type: 'image',
          source: { type: 'base64', media_type: image.mediaType, data: Buffer.from(image.data).toString('base64') },
        })
        break
      }
      default:
        // Other user-side blocks carry no person-written input for Claude Code.
        break
    }
  }
  return blocks
}

/**
 * Collect the person's messages that arrived after the last assistant message or tool result.
 * Context the harness's own plugins add is left out: Claude Code builds its own context.
 * @param messages - the request's ordered history.
 * @param readImage - reads each attached image's request version.
 * @param signal - cancels image reads.
 * @returns each new message's Claude content, oldest first.
 */
export async function newPersonInput(
  messages: readonly Message[],
  readImage: ImageReader,
  signal: AbortSignal,
): Promise<UserContent[]> {
  const pending: Message[] = []
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    // oxlint-disable-next-line typescript/no-non-null-assertion -- bounded by the loop condition
    const message = messages[index]!
    if (message.role !== 'user' || message.source.kind === 'tool') break
    if (message.source.kind === 'user') pending.unshift(message)
  }
  return Promise.all(pending.map(message => claudeContent(message.content, readImage, signal)))
}

/**
 * Find the Claude session the chat last ran on this route.
 * @param messages - the request's ordered history, read from the durable log.
 * @param route - this runtime's provider route.
 * @returns the session id stored in the newest matching assistant message's replay state.
 */
export function lastClaudeSessionId(messages: readonly Message[], route: string): string | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    // oxlint-disable-next-line typescript/no-non-null-assertion -- bounded by the loop condition
    const { role, source } = messages[index]!
    if (role !== 'assistant' || source.kind !== 'model' || source.provider !== route) continue
    const replay = source.replayState as { response?: { claudeSessionId?: unknown } } | undefined
    const id = replay?.response?.claudeSessionId
    if (typeof id === 'string' && id.length > 0) return id
  }
  return undefined
}

/**
 * Render a request's history as plain text for a one-shot answer.
 * @param messages - the request's ordered history.
 * @returns one line block per message with its role.
 */
/**
 * The effort level a request asks for. The LLM service admits only an effort
 * the adapter's `resolveModel` offered, and those are Claude Code's own levels.
 * @param options - the assembled request.
 * @returns the level, or undefined for Claude Code's default for the model.
 */
function requestedEffort(options: GenerateOptions): EffortLevel | undefined {
  return options.reasoningEffort as EffortLevel | undefined
}

function transcript(messages: readonly Message[]): string {
  return messages.map((message) => {
    const text = message.content
      .map(block => (block.type === 'text' ? block.text : ''))
      .filter(part => part.length > 0)
      .join('\n')
    return text.length === 0 ? '' : `${message.role === 'assistant' ? 'Assistant' : 'User'}: ${text}`
  }).filter(part => part.length > 0).join('\n\n')
}

function deny(message: string): PermissionResult {
  return { behavior: 'deny', message }
}

/** Owns every live Claude Code session of one route. */
export class ClaudeCodeRuntime {
  private readonly sessions = new Map<SessionId, ClaudeCodeSession>()
  private readonly mirrors = new Map<SessionId, Map<string, () => void>>()

  /**
   * @param ctx - plugin context carrying the agent registry, subprocess service, and optional approval service.
   * @param config - route name, permission mode, environment, and process grace.
   */
  constructor(private readonly ctx: Context, private readonly config: ClaudeCodeRuntimeConfig) {}

  /**
   * Serve one model request. A conversation request forwards the person's new
   * messages to the chat's Claude Code session and streams the next Claude API
   * response; an auxiliary request (title, compaction) gets a one-shot answer.
   * @param options - the assembled request.
   * @returns raw stream chunks ending in one `finish`.
   */
  async *stream(options: GenerateOptions): AsyncGenerator<StreamChunk> {
    if (options.purpose !== undefined) {
      yield* this.answerOnce(options)
      return
    }
    const agent = this.agentFor(options)
    const session = await this.acquire(agent, options)
    if (session.model !== options.model) await session.setModel(options.model)
    const effort = requestedEffort(options)
    if (session.effort !== effort) await session.setEffort(effort)
    const signal = options.signal ?? new AbortController().signal
    const input = await newPersonInput(options.messages, (ref, imageSignal) => this.readImage(ref, imageSignal), signal)
    if (input.length > 0) {
      session.send(input)
    } else if (!session.awaitingResult) {
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    yield* session.readStep(signal, (name) => { this.ensureMirror(agent, name) })
  }

  /**
   * End one chat's Claude Code session and withdraw its mirror tools.
   * @param id - the chat's session id.
   * @returns fulfillment once the CLI process tree has exited.
   */
  async disposeChat(id: SessionId): Promise<void> {
    const names = this.mirrors.get(id)
    this.mirrors.delete(id)
    for (const dispose of names?.values() ?? []) dispose()
    const session = this.sessions.get(id)
    this.sessions.delete(id)
    await session?.dispose()
  }

  /**
   * End every session this runtime owns.
   * @returns fulfillment once every CLI process tree has exited.
   */
  async disposeAll(): Promise<void> {
    await Promise.all([...new Set([...this.sessions.keys(), ...this.mirrors.keys()])].map(id => this.disposeChat(id)))
  }

  private readImage(ref: ImageAttachmentRef, signal: AbortSignal): Promise<RequestImageAttachment> {
    const attachments = this.ctx.get('attachments')
    if (attachments === undefined) {
      return Promise.reject(new Error('llm-claude-code: an image needs the attachment service, which this composition does not mount'))
    }
    return attachments.readImageRequest(ref, this.config.imagePolicy, signal)
  }

  private agentFor(options: GenerateOptions): Agent {
    const sessionId = options.sessionId
    const agent = sessionId === undefined ? undefined : this.ctx.agents.get(sessionId)
    if (agent === undefined) {
      throw new Error(`llm-claude-code: route "${this.config.route}" serves chat requests only; this request names no live chat`)
    }
    return agent
  }

  private async acquire(agent: Agent, options: GenerateOptions): Promise<ClaudeCodeSession> {
    const existing = this.sessions.get(agent.id)
    if (existing?.alive === true) return existing
    if (existing !== undefined) await existing.dispose()
    const cwd = sessionDirectory(this.ctx, agent.session)
    if (cwd === undefined) {
      throw new Error('Claude Code needs a folder to work in. Start this chat in a project folder.')
    }
    const resume = lastClaudeSessionId(options.messages, this.config.route)
    const effort = requestedEffort(options)
    const session = new ClaudeCodeSession({
      cwd,
      model: options.model,
      ...effort === undefined ? {} : { effort },
      ...resume === undefined ? {} : { resume },
      permissionMode: this.config.permissionMode,
      env: this.config.env,
      disposeGraceMs: this.config.disposeGraceMs,
      spawn: spec => this.ctx.subprocess.spawn(spec),
      canUseTool: (toolName, input, permission) => this.decide(agent, toolName, input, permission),
    })
    this.sessions.set(agent.id, session)
    return session
  }

  /** Ask the person, through the harness approval service, whether one Claude Code tool call may run. */
  private async decide(
    agent: Agent,
    toolName: string,
    input: Record<string, unknown>,
    permission: Parameters<CanUseTool>[2],
  ): Promise<PermissionResult> {
    const approval = this.ctx.get('approval')
    if (approval === undefined) return deny('Nobody can approve Claude Code actions in this chat.')
    try {
      const outcome = await approval.request({
        agent,
        toolName,
        callId: ToolCallId(permission.toolUseID),
        reason: permission.title ?? `Claude Code wants to use ${permission.displayName ?? toolName}.`,
        signal: permission.signal,
      })
      switch (outcome) {
        case 'allowed-once':
          return { behavior: 'allow', updatedInput: input }
        case 'rejected':
          return deny('The person declined this action.')
        case 'cancelled':
          return deny('The approval request was withdrawn.')
        case 'unavailable':
          return deny('Nobody was available to approve this action.')
      }
    } catch (error: unknown) {
      this.ctx.logger.warn(`llm-claude-code: approval for ${toolName} failed: %o`, error)
      return deny('The approval request failed.')
    }
  }

  private ensureMirror(agent: Agent, name: string): void {
    let names = this.mirrors.get(agent.id)
    if (names === undefined) {
      names = new Map()
      this.mirrors.set(agent.id, names)
    }
    if (names.has(name)) return
    names.set(name, agent.ctx.tools.register(mirrorTool(name, exec => this.toolOutcome(exec))))
  }

  private toolOutcome(exec: ToolRunContext): Promise<ClaudeToolOutcome> {
    const session = exec.agent === undefined ? undefined : this.sessions.get(exec.agent.id)
    if (session?.alive !== true) {
      return Promise.reject(new Error(`Only Claude Code can run ${exec.name}. Switch this chat back to a Claude Code model.`))
    }
    return session.awaitToolResult(exec.callId, exec.signal)
  }

  /** Answer an auxiliary request with one tool-less Claude call. */
  private async *answerOnce(options: GenerateOptions): AsyncGenerator<StreamChunk> {
    const sessionId = options.sessionId
    const agent = sessionId === undefined ? undefined : this.ctx.agents.get(sessionId)
    const cwd = (agent === undefined ? undefined : sessionDirectory(this.ctx, agent.session)) ?? homedir()
    const controller = new AbortController()
    const onAbort = (): void => { controller.abort(options.signal?.reason) }
    options.signal?.addEventListener('abort', onAbort, { once: true })
    let child: SubprocessHandle | undefined
    const answer = officialQuery({
      prompt: transcript(options.messages),
      options: {
        abortController: controller,
        cwd,
        model: options.model,
        env: claudeChildEnvironment(this.config.env),
        persistSession: false,
        tools: [],
        maxTurns: 1,
        settingSources: [],
        systemPrompt: options.system ?? '',
        spawnClaudeCodeProcess: (spawn: SpawnOptions) => {
          child = this.ctx.subprocess.spawn(claudeSpawnSpec(spawn, this.config.disposeGraceMs))
          return new ManagedClaudeCodeProcess(child)
        },
      },
    })
    try {
      for await (const message of answer) {
        if (message.type !== 'result') continue
        if (message.subtype !== 'success' || message.is_error) {
          const text = message.subtype === 'success' ? message.result : message.errors.join('; ')
          yield { type: 'finish', reason: { kind: 'error', failure: { message: text || 'Claude Code failed.', code: CLAUDE_CODE_ERROR } } }
          return
        }
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'text-delta', index: 0, text: message.result }
        yield { type: 'block-end', index: 0, block: { type: 'text', text: message.result } }
        yield { type: 'finish', reason: { kind: 'stop' } }
        return
      }
      throw new Error('Claude Code exited without an answer.')
    } finally {
      options.signal?.removeEventListener('abort', onAbort)
      answer.close()
      if (child !== undefined) {
        child.terminate()
        await child.done
      }
    }
  }
}
