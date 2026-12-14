/**
 * Per-chat Claude Code sessions behind the route: which session a request
 * drives, what input it forwards, how Claude's permission questions reach the
 * person, and the mirror tools each chat needs.
 *
 * @module @aeven/llm-claude-code/runtime
 */

import { mkdir } from 'node:fs/promises'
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
import {
  ToolCallId,
  type ContentBlock,
  type GenerateOptions,
  type Message,
  type StreamChunk,
  type ToolResultBlock,
  type ToolSchema,
} from '@aeven/llm'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import type { SessionId } from '@aeven/session'
import { claudeChildEnvironment, claudeCodeExecutable, claudeSpawnSpec, ManagedClaudeCodeProcess } from '@aeven/subagent-claude-code'
import type { ImageAttachmentRef, ImageRequestPolicy, RequestImageAttachment } from '@aeven/attachment'
import type { SubprocessHandle } from '@aeven/subprocess'
import type {} from '@aeven/sandbox'
import type {} from '@aeven/sandbox-policy'
import type { ToolRunContext } from '@aeven/tools'
import type {} from '@aeven/user-approval'
import { sessionDirectory } from '@aeven/working-directory'
import { bridgedToolName, BRIDGE_SERVER, ToolBridge } from './bridge.ts'
import {
  CLAUDE_CODE_ERROR,
  ClaudeCodeSession,
  DIALOG_TOOLS,
  type SurfacedToolCall,
  type ClaudeCodePermissionMode,
  type ClaudeToolOutcome,
  type UserContent,
} from './session.ts'
import { mirrorTool } from './tools.ts'

/** Deployment settings every session of the route shares. */
export interface ClaudeCodeRuntimeConfig {
  /** Provider route this runtime serves. */
  readonly route: string
  /** Account owner when running in multi-account hosted mode. */
  readonly account?: string
  /** Explicit path to the `claude` executable; overrides auto-detection. */
  readonly binaryPath?: string
  /** Isolated config/HOME directory for per-account hosted mode. */
  readonly profileHome?: string
  /** Dynamic per-account auth env entries (e.g. `CLAUDE_CONFIG_DIR`, `CLAUDE_CODE_OAUTH_TOKEN`). */
  readonly authEnv?: () => Record<string, string>
  /** Confine every `claude` call inside `ctx.sandbox` (e.g. `@aeven/sandbox-jail`) on a multi-account Host. */
  readonly sandboxed?: boolean
  /** Permission mode of a chat whose sandbox mode is `read-only` or unknown. */
  readonly permissionMode: ClaudeCodePermissionMode
  /** Permission mode of a chat whose sandbox mode is `workspace-write`. */
  readonly workspaceWritePermissionMode: ClaudeCodePermissionMode
  /** Explicit entries layered over the inherited child environment. */
  readonly env: Record<string, string>
  /** Grace in milliseconds before a Claude Code process tree is killed. */
  readonly disposeGraceMs: number
  /** Pixel and byte budget of each image sent to Claude Code. */
  readonly imagePolicy: ImageRequestPolicy
  /** Size limits of the earlier conversation handed to Claude Code when it takes a chat over. */
  readonly handoff: HandoffLimits
  /** Aeven tools never offered to Claude Code, because it has its own tool for the same work or they serve another model's loop. */
  readonly bridgeExcludedTools: readonly string[]
}

/** Claude Code's own plan tools, left out while Aeven's to-do tool is offered so the chat keeps one plan. */
const CLAUDE_PLAN_TOOLS = ['TodoWrite', 'TaskCreate', 'TaskUpdate', 'TaskList', 'TaskGet']

/** Aeven's to-do tool, which owns the plan panel the person sees. */
const AEVEN_PLAN_TOOL = 'todo_write'

/** Character budgets of the conversation a taking-over Claude Code session receives. */
export interface HandoffLimits {
  /** Characters of the whole rendered conversation; its oldest entries go first. */
  readonly maxChars: number
  /** Characters of one tool call's arguments or one tool result. */
  readonly toolTextMaxChars: number
}

/** Opening of the message that hands Claude Code the conversation another model held. */
const HANDOFF_PREAMBLE = 'Another assistant model held this conversation before you joined it. '
  + 'Here is the conversation so far, so you can continue where it left off. '
  + 'Its calls of the Æven app\'s tools, such as preview_navigate or todo_write, are calls you can make as mcp__aeven__<name>; '
  + 'for shell, file, and web work use your own tools.'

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
): Promise<Exclude<UserContent, string>> {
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
 * `source.kind` of the message that lists the chat's skills and of the message that carries a skill the person
 * invoked. `avn-tool-skill` declares both; this package reads the kinds without importing that plugin.
 */
const SKILL_CATALOG = 'skill-catalog'
const SKILL_INVOCATION = 'skill-invocation'

/** Opens each forwarded skill message: it names the Æven tools the way Claude Code calls them. */
const SKILL_NOTE = 'The Æven app added the following message. Where it, or a skill\'s instructions, names a tool of the app, '
  + 'such as `skill`, call that tool as mcp__aeven__<name>. Your own Skill tool does not load these skills.'

function sourceKind(message: Message): string {
  return message.source.kind
}

/** Whether a message belongs to a run of user messages that holds no tool result. */
function inUserRun(message: Message): boolean {
  return message.role === 'user' && message.source.kind !== 'tool'
}

/**
 * Find the newest skill catalog before the pending input that Claude Code has not received. A catalog was received
 * when it was logged beside a message the person wrote and this route answered next; one logged between two steps
 * of a turn, or answered by another route, was not.
 * @param messages - the request's ordered history.
 * @param start - index where the pending input begins.
 * @param route - this runtime's provider route.
 * @returns the catalog message to send, or undefined when Claude Code holds the newest one or none exists.
 */
function undeliveredCatalog(messages: readonly Message[], start: number, route: string): Message | undefined {
  let index = start - 1
  // oxlint-disable-next-line typescript/no-non-null-assertion -- bounded by the loop condition
  while (index >= 0 && sourceKind(messages[index]!) !== SKILL_CATALOG) index -= 1
  if (index < 0) return undefined
  let first = index
  // oxlint-disable-next-line typescript/no-non-null-assertion -- bounded by the loop condition
  while (first > 0 && inUserRun(messages[first - 1]!)) first -= 1
  let end = index + 1
  // oxlint-disable-next-line typescript/no-non-null-assertion -- bounded by the loop condition
  while (end < start && inUserRun(messages[end]!)) end += 1
  const answer = messages[end]
  const delivered = messages.slice(first, end).some(message => message.source.kind === 'user')
    && answer?.role === 'assistant' && answer.source.kind === 'model' && answer.source.provider === route
  return delivered ? undefined : messages[index]
}

/**
 * Collect what Claude Code receives after the last assistant message or tool result: the messages the person
 * wrote, the skills they invoked, and the newest skill catalog Claude Code does not hold yet, each skill message
 * opened by {@link SKILL_NOTE}. Nothing is collected while the person wrote nothing, and other context the
 * harness's plugins add is left out: Claude Code builds its own context.
 * @param messages - the request's ordered history.
 * @param route - this runtime's provider route.
 * @param readImage - reads each attached image's request version.
 * @param signal - cancels image reads.
 * @returns each message's Claude content, a catalog from before the pending input first, the rest in log order.
 */
export async function newPersonInput(
  messages: readonly Message[],
  route: string,
  readImage: ImageReader,
  signal: AbortSignal,
): Promise<UserContent[]> {
  const start = pendingStart(messages)
  const pending = messages.slice(start)
  if (!pending.some(message => message.source.kind === 'user')) return []
  const catalog = pending.filter(message => sourceKind(message) === SKILL_CATALOG).at(-1)
    ?? undeliveredCatalog(messages, start, route)
  const sent = pending.filter(message =>
    message.source.kind === 'user' || sourceKind(message) === SKILL_INVOCATION || message === catalog)
  if (catalog !== undefined && !sent.includes(catalog)) sent.unshift(catalog)
  return Promise.all(sent.map(async (message) => {
    const content = await claudeContent(message.content, readImage, signal)
    return message.source.kind === 'user' ? content : [{ type: 'text' as const, text: SKILL_NOTE }, ...content]
  }))
}

/**
 * Find where the trailing run of non-tool user messages begins.
 * @param messages - the request's ordered history.
 * @returns the index of the run's first message, or the history's length when it ends otherwise.
 */
function pendingStart(messages: readonly Message[]): number {
  let start = messages.length
  // oxlint-disable-next-line typescript/no-non-null-assertion -- bounded by the loop condition
  while (start > 0 && messages[start - 1]!.role === 'user' && messages[start - 1]!.source.kind !== 'tool') start -= 1
  return start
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

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}… [${text.length - max} more characters]`
}

function blockText(content: readonly ContentBlock[]): string {
  return content.map((block) => {
    switch (block.type) {
      case 'text':
        return block.text
      case 'image':
        return '[image]'
      default:
        // Reasoning and nested blocks carry nothing the next model can act on.
        return ''
    }
  }).filter(part => part.length > 0).join('\n')
}

/**
 * Render the conversation another route held since this route last answered,
 * for a Claude Code session that takes the chat over. The person's pending
 * input is excluded because it is sent as its own messages; context the
 * harness's plugins added is excluded because Claude Code builds its own,
 * and a skill catalog reaches it with that input.
 * @param messages - the request's ordered history.
 * @param route - this runtime's provider route.
 * @param limits - character budgets of the rendering.
 * @returns the hand-off message text, or undefined when no other route answered since this one.
 */
export function handoffText(
  messages: readonly Message[],
  route: string,
  limits: HandoffLimits,
): string | undefined {
  let start = 0
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    // oxlint-disable-next-line typescript/no-non-null-assertion -- bounded by the loop condition
    const { role, source } = messages[index]!
    if (role === 'assistant' && source.kind === 'model' && source.provider === route) {
      start = index + 1
      break
    }
  }
  const window = messages.slice(start, pendingStart(messages))
  if (!window.some(({ role, source }) => role === 'assistant' && source.kind === 'model')) return undefined
  const toolNames = new Map<string, string>()
  const entries: string[] = []
  for (const message of window) {
    const { source } = message
    if (message.role === 'assistant' && source.kind === 'model') {
      const text = blockText(message.content)
      if (text.length > 0) entries.push(`Assistant: ${text}`)
      for (const block of message.content) {
        if (block.type !== 'tool-call') continue
        toolNames.set(block.id, block.name)
        entries.push(`Assistant called ${block.name}: ${clip(block.arguments, limits.toolTextMaxChars)}`)
      }
    } else if (message.role === 'user' && source.kind === 'user') {
      const text = blockText(message.content)
      if (text.length > 0) entries.push(`Person: ${text}`)
    } else if (message.role === 'user' && source.kind === 'tool') {
      for (const block of message.content) {
        if (block.type !== 'tool-result') continue
        const name = toolNames.get(block.toolCallId) ?? 'tool'
        const outcome = block.isError === true ? 'failed' : 'returned'
        entries.push(`${name} ${outcome}: ${clip(blockText(block.content), limits.toolTextMaxChars)}`)
      }
    }
  }
  const kept: string[] = []
  let size = 0
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    // oxlint-disable-next-line typescript/no-non-null-assertion -- bounded by the loop condition
    const entry = entries[index]!
    if (size + entry.length > limits.maxChars) {
      kept.unshift('[Earlier conversation omitted]')
      break
    }
    kept.unshift(entry)
    size += entry.length + 2
  }
  return `${HANDOFF_PREAMBLE}\n\n<conversation>\n${kept.join('\n\n')}\n</conversation>`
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
  /** Each chat's tool bridge and the disposer of its tool-result listener; one per Claude Code session. */
  private readonly bridges = new Map<SessionId, { readonly bridge: ToolBridge; readonly stop: () => void }>()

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
    const bridge = this.bridges.get(agent.id)?.bridge
    bridge?.offer(this.bridgeable(agent, options.tools))
    if (session.model !== options.model) await session.setModel(options.model)
    const effort = requestedEffort(options)
    if (session.effort !== effort) await session.setEffort(effort)
    const permissionMode = this.permissionModeFor(agent)
    if (session.permissionMode !== permissionMode) await session.setPermissionMode(permissionMode)
    const signal = options.signal ?? new AbortController().signal
    const input = await newPersonInput(options.messages, this.config.route, (ref, imageSignal) => this.readImage(ref, imageSignal), signal)
    if (input.length > 0) {
      const handoff = handoffText(options.messages, this.config.route, this.config.handoff)
      session.send(handoff === undefined ? input : [handoff, ...input])
    } else if (!session.awaitingResult) {
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    yield* session.readStep(signal, (name, callId) => this.surface(agent, bridge, name, callId))
  }

  /**
   * End one chat's Claude Code session and withdraw its mirror tools.
   * @param id - the chat's session id.
   * @returns fulfillment once the CLI process tree has exited.
   */
  async disposeChat(id: SessionId): Promise<void> {
    this.closeBridge(id)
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
    const ids = new Set([...this.sessions.keys(), ...this.mirrors.keys(), ...this.bridges.keys()])
    await Promise.all([...ids].map(id => this.disposeChat(id)))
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
    this.closeBridge(agent.id)
    const cwd = sessionDirectory(this.ctx, agent.session)
    if (cwd === undefined) {
      throw new Error('Claude Code needs a folder to work in. Start this chat in a project folder.')
    }
    const resume = lastClaudeSessionId(options.messages, this.config.route)
    const effort = requestedEffort(options)
    if (this.config.profileHome !== undefined) {
      await mkdir(this.config.profileHome, { recursive: true })
    }
    const authEnv = this.config.authEnv === undefined ? this.config.env : this.config.authEnv()
    const writable = this.writableFoldersFor(agent)
    const confine = this.config.sandboxed === true
      ? (argv: readonly string[]): string[] => {
        const sandbox = this.ctx.get('sandbox')
        if (sandbox === undefined) {
          throw new Error('llm-claude-code: sandboxed mode requires the sandbox service, which is not mounted')
        }
        const extraRoots = [
          ...writable,
          ...this.config.profileHome !== undefined && this.config.profileHome !== cwd ? [this.config.profileHome] : [],
        ]
        const envArgs: string[] = []
        for (const key of ['CLAUDE_CONFIG_DIR', 'HOME', 'CLAUDE_CODE_OAUTH_TOKEN']) {
          const value = authEnv[key]
          if (value !== undefined && value.length > 0) envArgs.push(`${key}=${value}`)
        }
        const wrapped = envArgs.length === 0 ? argv : ['/usr/bin/env', ...envArgs, ...argv]
        return sandbox.confine(wrapped, {
          mode: 'workspace-write',
          workspaceRoot: cwd,
          ...extraRoots.length === 0 ? {} : { additionalWritableRoots: extraRoots },
          sessionId: agent.id,
          ...this.config.account === undefined ? {} : { account: this.config.account },
        }).argv
      }
      : undefined
    const bridge = this.openBridge(agent)
    bridge.offer(this.bridgeable(agent, options.tools))
    const session = new ClaudeCodeSession({
      cwd,
      additionalDirectories: writable,
      model: options.model,
      ...effort === undefined ? {} : { effort },
      ...resume === undefined ? {} : { resume },
      permissionMode: this.permissionModeFor(agent),
      env: authEnv,
      ...this.config.binaryPath === undefined ? {} : { binaryPath: this.config.binaryPath },
      ...confine === undefined ? {} : { confine },
      disposeGraceMs: this.config.disposeGraceMs,
      spawn: spec => this.ctx.subprocess.spawn(spec),
      canUseTool: (toolName, input, permission) => this.decide(agent, toolName, input, permission),
      mcpServers: { [BRIDGE_SERVER]: bridge.server },
      disallowedTools: [...DIALOG_TOOLS, ...bridge.offered.has(AEVEN_PLAN_TOOL) ? CLAUDE_PLAN_TOOLS : []],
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
    // A bridged call runs as the Aeven tool, whose own pipeline asks the person when that tool needs approval.
    if (bridgedToolName(toolName) !== undefined) return { behavior: 'allow', updatedInput: input }
    const approval = this.ctx.get('approval')
    if (approval === undefined) return deny('Nobody can approve Claude Code actions in this chat.')
    try {
      const outcome = await approval.request({
        agent,
        toolName,
        callId: ToolCallId(permission.toolUseID),
        reason: permission.title ?? `Claude Code wants to use ${permission.displayName ?? toolName}.`,
        // An approval for the session lets Claude Code use this tool again in this chat without asking.
        allowSession: `claude-code:${toolName}`,
        allowSessionCoverage: 'action',
        signal: permission.signal,
      })
      switch (outcome) {
        case 'allowed-once':
          return { behavior: 'allow', updatedInput: input }
        case 'rejected':
          return deny(approval.overrideOf(agent.session) === 'never'
            ? 'This chat\'s approval policy turns down every action that needs approval, so nobody was asked.'
            : 'The person declined this action.')
        case 'cancelled':
          return deny('The approval request was withdrawn.')
        case 'unavailable':
          return deny('Nobody was available to approve this action.')
      }
    } catch (error: unknown) {
      this.ctx.logger.warn(`llm-claude-code: approval for ${toolName} failed: %o`, error)
      return deny(`The approval request failed before anyone was asked: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /**
   * The Claude Code permission mode a chat runs under: a chat with full access
   * runs without permission checks and a chat that may write its folder runs
   * under the workspace-write mode, each as the harness's own tools behave;
   * a read-only or unknown sandbox mode runs under the configured mode.
   * @param agent - the chat's agent.
   * @returns the mode for the chat's next request.
   */
  private permissionModeFor(agent: Agent): ClaudeCodePermissionMode {
    const sandbox = this.ctx.get('sandboxPolicy')?.resolve({ session: agent.session }).mode
    if (sandbox === 'danger-full-access') return 'bypassPermissions'
    return sandbox === 'workspace-write' ? this.config.workspaceWritePermissionMode : this.config.permissionMode
  }

  /**
   * The folders beside its own in which a chat's file tools write without asking, such as the account's Aeven folder:
   * the sandbox policy's additional writable roots under `workspace-write`, and none in a narrower mode. Claude Code
   * then treats them as it treats the chat's folder, so a file it makes there raises no approval.
   */
  private writableFoldersFor(agent: Agent): readonly string[] {
    const policy = this.ctx.get('sandboxPolicy')?.resolve({ session: agent.session })
    return policy?.mode === 'workspace-write' ? policy.additionalWritableRoots ?? [] : []
  }

  /**
   * The Aeven tools a chat offers Claude Code: the request's tools without the
   * excluded ones and without the chat's mirrors of Claude Code's own tools.
   */
  private bridgeable(agent: Agent, tools: readonly ToolSchema[] | undefined): ToolSchema[] {
    const mirrors = this.mirrors.get(agent.id)
    return (tools ?? []).filter(tool =>
      !this.config.bridgeExcludedTools.includes(tool.name) && mirrors?.has(tool.name) !== true)
  }

  /** Name one Claude Code tool call for the Aeven loop: a bridged call runs the Aeven tool, any other the chat's mirror. */
  private surface(agent: Agent, bridge: ToolBridge | undefined, claudeName: string, callId: string): SurfacedToolCall {
    const name = bridgedToolName(claudeName)
    if (name !== undefined && bridge !== undefined) {
      bridge.expect(callId)
      return { name, bridged: true }
    }
    this.ensureMirror(agent, claudeName)
    return { name: claudeName, bridged: false }
  }

  /**
   * Start a chat's bridge and watch the chat's log for as long as its Claude Code session lives: each tool result
   * the loop logs settles the bridged call it answers, and a request header naming another route interrupts the
   * running Claude turn, so a chat switched to another model mid-turn leaves no Claude Code turn running unseen.
   */
  private openBridge(agent: Agent): ToolBridge {
    const bridge = new ToolBridge((block, signal) => this.bridgeResult(block, signal))
    const stop = agent.ctx.on('session/event', (session, event) => {
      if (session !== agent.session) return
      if (event.type === 'request/header') {
        if (event.data.header.config.provider !== this.config.route) void this.sessions.get(agent.id)?.interrupt()
        return
      }
      if (event.type !== 'tool/result' || event.surfaceOp !== 'append') return
      for (const block of event.data.message.content) bridge.settle(block.toolCallId, block)
    })
    this.bridges.set(agent.id, { bridge, stop })
    return bridge
  }

  private closeBridge(id: SessionId): void {
    const entry = this.bridges.get(id)
    if (entry === undefined) return
    this.bridges.delete(id)
    entry.stop()
    entry.bridge.close(new Error('This chat\'s Claude Code session ended before the tool returned.'))
  }

  /** Render one logged Aeven tool result as the MCP result Claude Code receives. */
  private async bridgeResult(block: ToolResultBlock, signal: AbortSignal): Promise<CallToolResult> {
    const content: CallToolResult['content'] = []
    for (const part of block.content) {
      switch (part.type) {
        case 'text':
          content.push({ type: 'text', text: part.text })
          break
        case 'image': {
          const image = await this.readImage(part.attachment, signal)
          content.push({ type: 'image', data: Buffer.from(image.data).toString('base64'), mimeType: image.mediaType })
          break
        }
        default:
          // Other result blocks carry nothing Claude Code can read.
          break
      }
    }
    return { content, ...block.isError === true ? { isError: true } : {} }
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
    // Another route's model can name a mirror; only a call Claude Code itself made has a result coming.
    if (session?.alive !== true || !session.issued(exec.callId)) {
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
    const executable = this.config.binaryPath ?? claudeCodeExecutable()
    const authEnv = this.config.authEnv === undefined ? this.config.env : this.config.authEnv()
    const answer = officialQuery({
      prompt: transcript(options.messages),
      options: {
        abortController: controller,
        cwd,
        model: options.model,
        env: claudeChildEnvironment(authEnv),
        ...executable === undefined ? {} : { pathToClaudeCodeExecutable: executable },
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
