/**
 * One long-lived Claude Code session behind one Aeven chat: the official
 * Agent SDK in streaming-input mode, a reader that sorts its messages, and the
 * translation of each Claude API response into one model step.
 *
 * @module @aeven/llm-claude-code/session
 */

import {
  query as officialQuery,
  type CanUseTool,
  type EffortLevel,
  type McpServerConfig,
  type Options,
  type Query,
  type SDKMessage,
  type SDKPartialAssistantMessage,
  type SDKResultMessage,
  type SDKUserMessage,
  type SpawnOptions,
} from '@anthropic-ai/claude-agent-sdk'
import { ToolCallId, type ContentBlock, type StreamChunk } from '@aeven/llm'
import {
  claudeChildEnvironment,
  claudeCodeExecutable,
  claudeSpawnSpec,
  ManagedClaudeCodeProcess,
} from '@aeven/subagent-claude-code'
import type { SubprocessHandle, SubprocessSpawnSpec } from '@aeven/subprocess'
import { AsyncQueue } from './queue.ts'

/** Claude Code permission modes a chat may run under. */
export const CLAUDE_CODE_PERMISSION_MODES = [
  'default',
  'acceptEdits',
  'auto',
  'plan',
  'dontAsk',
  'bypassPermissions',
] as const satisfies readonly NonNullable<Options['permissionMode']>[]

/** One Claude Code permission mode. */
export type ClaudeCodePermissionMode = typeof CLAUDE_CODE_PERMISSION_MODES[number]

/** Settings sources a chat session loads, so CLAUDE.md, skills, and permission rules apply as in the terminal. */
const SETTING_SOURCES = ['user', 'project', 'local'] as const satisfies NonNullable<Options['settingSources']>

/** Claude Code tools that wait on a terminal dialog Aeven does not render. */
export const DIALOG_TOOLS = ['AskUserQuestion']

/** The failure code a Claude Code turn error carries on its terminal `finish` chunk. */
export const CLAUDE_CODE_ERROR = 'CLAUDE_CODE_ERROR'

/** Resolved inputs for one Claude Code session. */
export interface ClaudeCodeSessionSpec {
  /** Directory the CLI runs in: the chat's project folder on this device. */
  readonly cwd: string
  /**
   * Absolute folders beside `cwd` whose files the CLI reads, and changes in a mode that accepts edits, without asking;
   * fixed for the session's life.
   */
  readonly additionalDirectories: readonly string[]
  /** Claude model id or alias the session starts with. */
  readonly model: string
  /** Effort level the session starts with; absent runs Claude Code's default for the model. */
  readonly effort?: EffortLevel
  /** Claude session id to continue, read from the chat's log after a restart. */
  readonly resume?: string
  /** Permission mode the CLI starts in; {@link ClaudeCodeSession.setPermissionMode} switches it later. */
  readonly permissionMode: ClaudeCodePermissionMode
  /** Explicit deployment entries layered over the inherited environment. */
  readonly env: Record<string, string>
  /** Explicit path to the `claude` CLI executable; overrides auto-detection. */
  readonly binaryPath?: string
  /** Optional argv wrapper (e.g. `ctx.sandbox.confine`) for running `claude` inside a per-account jail. */
  readonly confine?: (argv: readonly string[], env: Readonly<Record<string, string | undefined>>) => string[]
  /** Grace in milliseconds before the process tree is killed. */
  readonly disposeGraceMs: number
  /** Shared subprocess service spawn operation. */
  readonly spawn: (spec: SubprocessSpawnSpec) => SubprocessHandle
  /** Decides each tool permission the CLI asks for. */
  readonly canUseTool: CanUseTool
  /** In-process MCP servers the CLI connects to. */
  readonly mcpServers: Record<string, McpServerConfig>
  /** Claude Code's own tools the session leaves out. */
  readonly disallowedTools: readonly string[]
}

/** How the route surfaces one Claude Code tool call to the Aeven loop. */
export interface SurfacedToolCall {
  /** Tool name the Aeven loop dispatches. */
  readonly name: string
  /** Whether the Aeven loop runs the tool itself, so Claude Code's own result for it is not awaited. */
  readonly bridged: boolean
}

/** The text and failure state Claude Code produced for one of its tool calls. */
export interface ClaudeToolOutcome {
  readonly text: string
  readonly isError: boolean
}

/** Adapter-private replay state stored on each assistant message this route produces. */
export interface ClaudeCodeReplayState {
  /** The Claude session the message belongs to; a later request resumes it. */
  readonly claudeSessionId: string
}

type StreamEvent = SDKPartialAssistantMessage['event']

/** Content of one user message as the Claude Messages API takes it. */
export type UserContent = SDKUserMessage['message']['content']

/** One content block being assembled from stream events. */
type OpenBlock =
  | { readonly kind: 'text'; text: string }
  | { readonly kind: 'reasoning'; text: string }
  | { readonly kind: 'tool-call'; readonly id: ToolCallId; readonly name: string; json: string }

function thrown(value: unknown): Error {
  return value instanceof Error ? value : new Error(String(value))
}

/**
 * Render one Claude tool result's content as text.
 * @param content - the `tool_result` block's content.
 * @returns the text blocks joined, with a marker for each image.
 */
function toolResultText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content.map((part: unknown) => {
    if (typeof part !== 'object' || part === null) return ''
    const block = part as { type?: unknown; text?: unknown }
    if (block.type === 'text' && typeof block.text === 'string') return block.text
    if (block.type === 'image') return '[image]'
    return ''
  }).join('\n')
}

/**
 * Explain a failed Claude Code turn in the words the person can act on.
 * @param result - the turn's result message.
 * @returns the failure text, with the sign-in step when the CLI asks for one.
 */
function turnFailureText(result: SDKResultMessage): string {
  const text = result.subtype === 'success'
    ? result.result
    : result.errors.join('; ') || `Claude Code stopped (${result.subtype}).`
  return /\/login|not logged in|invalid api key/i.test(text)
    ? `${text}\nSign in to Claude Code first: run \`claude\` in a terminal and enter /login.`
    : text
}

/**
 * A live Claude Code CLI driven through one SDK query. Requests call
 * {@link send} with new input and then read one step at a time with
 * {@link readStep}; the CLI's own tool results reach the waiting mirror tools
 * through {@link awaitToolResult}.
 */
export class ClaudeCodeSession {
  private readonly input = new AsyncQueue<SDKUserMessage>()
  private readonly output = new AsyncQueue<SDKMessage>()
  private readonly toolResults = new Map<string, PromiseWithResolvers<ClaudeToolOutcome>>()
  /** Bridged calls whose Claude-side results the session drops. */
  private readonly bridgedCalls = new Set<string>()
  /** Calls of Claude Code's own tools this session streamed whose result no mirror has taken yet. */
  private readonly ownCalls = new Set<string>()
  private readonly controller = new AbortController()
  private readonly query: Query
  private child: SubprocessHandle | undefined
  private currentModel: string
  private currentEffort: EffortLevel | undefined
  private claudeSessionId: string | undefined
  private currentPermissionMode: ClaudeCodePermissionMode
  /** A turn holds input the CLI has not yet answered with a result. */
  private turnOpen = false
  /** Results still owed by interrupted turns; their messages are skipped. */
  private staleResults = 0
  private failure: Error | undefined
  private disposal: Promise<void> | undefined

  /**
   * Start the CLI and the reader.
   * @param spec - workspace, model, permission policy, and process service.
   */
  constructor(private readonly spec: ClaudeCodeSessionSpec) {
    this.currentModel = spec.model
    this.currentEffort = spec.effort
    this.claudeSessionId = spec.resume
    this.currentPermissionMode = spec.permissionMode
    this.query = officialQuery({ prompt: this.input, options: this.options() })
    void this.read()
  }

  /** Whether the CLI is still running and accepting input. */
  get alive(): boolean {
    return this.failure === undefined && this.disposal === undefined
  }

  /** The model the CLI currently answers with. */
  get model(): string {
    return this.currentModel
  }

  /** The effort level the session runs at; undefined is Claude Code's default for the model. */
  get effort(): EffortLevel | undefined {
    return this.currentEffort
  }

  /**
   * Switch the effort level for the next API call.
   * @param effort - the level, or undefined for Claude Code's default for the model.
   */
  async setEffort(effort: EffortLevel | undefined): Promise<void> {
    await this.query.applyFlagSettings({ effortLevel: effort ?? null })
    this.currentEffort = effort
  }

  /** The permission mode the CLI currently runs under. */
  get permissionMode(): ClaudeCodePermissionMode {
    return this.currentPermissionMode
  }

  /**
   * Switch the permission mode for the CLI's next tool permission check.
   * @param mode - the mode to run under.
   */
  async setPermissionMode(mode: ClaudeCodePermissionMode): Promise<void> {
    await this.query.setPermissionMode(mode)
    this.currentPermissionMode = mode
  }

  /** Whether sent input still waits for the CLI's result. */
  get awaitingResult(): boolean {
    return this.turnOpen
  }

  /**
   * Switch the model for the next API call.
   * @param model - Claude model id or alias.
   */
  async setModel(model: string): Promise<void> {
    await this.query.setModel(model)
    this.currentModel = model
  }

  /**
   * Queue user input; the CLI starts a turn or folds it into the running one.
   * @param messages - user messages in order.
   */
  send(messages: readonly UserContent[]): void {
    for (const content of messages) {
      this.input.push({
        type: 'user',
        message: { role: 'user', content },
        parent_tool_use_id: null,
      })
    }
    this.turnOpen = true
  }

  /**
   * Stream the next Claude API response as one step. The step ends at the
   * response's end when it calls tools, and otherwise at the turn's result,
   * so a text-only answer closes the Aeven turn together with the Claude turn.
   * @param signal - aborting interrupts the Claude turn and rejects the read.
   * @param onToolUse - called with each tool call's Claude name and id before the call is emitted; names how it surfaces.
   * @returns raw stream chunks ending in one `finish`.
   */
  async *readStep(
    signal: AbortSignal,
    onToolUse: (name: string, callId: string) => SurfacedToolCall,
  ): AsyncGenerator<StreamChunk> {
    const open = new Map<number, OpenBlock>()
    let offset = 0
    let nextIndex = 0
    let emitted = 0
    let toolCalls = 0
    const onAbort = (): void => { void this.interrupt() }
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      while (true) {
        const next = await this.output.next(signal)
        if (next.done === true) throw this.failure ?? new Error('Claude Code exited.')
        const message = next.value
        if (message.type === 'result') {
          if (this.staleResults > 0) {
            this.staleResults -= 1
            continue
          }
          this.turnOpen = false
          if (message.subtype !== 'success' || message.is_error) {
            yield {
              type: 'finish',
              reason: { kind: 'error', failure: { message: turnFailureText(message), code: CLAUDE_CODE_ERROR } },
            }
            return
          }
          if (emitted === 0 && message.result.trim().length > 0) {
            yield { type: 'block-start', index: nextIndex, blockType: 'text' }
            yield { type: 'text-delta', index: nextIndex, text: message.result }
            yield { type: 'block-end', index: nextIndex, block: { type: 'text', text: message.result } }
          }
          yield this.finish({ kind: 'stop' })
          return
        }
        if (message.type !== 'stream_event' || this.staleResults > 0) continue
        const event: StreamEvent = message.event
        switch (event.type) {
          case 'message_start':
            offset = nextIndex
            break
          case 'content_block_start': {
            const index = offset + event.index
            nextIndex = Math.max(nextIndex, index + 1)
            const block = event.content_block
            if (block.type === 'text') {
              open.set(index, { kind: 'text', text: block.text })
              yield { type: 'block-start', index, blockType: 'text' }
              if (block.text.length > 0) yield { type: 'text-delta', index, text: block.text }
            } else if (block.type === 'thinking') {
              open.set(index, { kind: 'reasoning', text: block.thinking })
              yield { type: 'block-start', index, blockType: 'reasoning' }
              if (block.thinking.length > 0) yield { type: 'reasoning-delta', index, text: block.thinking }
            } else if (block.type === 'tool_use') {
              const surfaced = onToolUse(block.name, block.id)
              if (surfaced.bridged) this.bridgedCalls.add(block.id)
              else this.ownCalls.add(block.id)
              const id = ToolCallId(block.id)
              open.set(index, { kind: 'tool-call', id, name: surfaced.name, json: '' })
              yield { type: 'block-start', index, blockType: 'tool-call' }
              yield { type: 'tool-call-delta', index, id, name: surfaced.name, argumentsDelta: '' }
            }
            // Server tool calls, redacted thinking, and other block kinds stay inside Claude Code.
            break
          }
          case 'content_block_delta': {
            const index = offset + event.index
            const block = open.get(index)
            if (block === undefined) break
            const delta = event.delta
            if (delta.type === 'text_delta' && block.kind === 'text') {
              block.text += delta.text
              yield { type: 'text-delta', index, text: delta.text }
            } else if (delta.type === 'thinking_delta' && block.kind === 'reasoning') {
              block.text += delta.thinking
              yield { type: 'reasoning-delta', index, text: delta.thinking }
            } else if (delta.type === 'input_json_delta' && block.kind === 'tool-call') {
              block.json += delta.partial_json
              yield { type: 'tool-call-delta', index, id: block.id, argumentsDelta: delta.partial_json }
            }
            break
          }
          case 'content_block_stop': {
            const index = offset + event.index
            const block = open.get(index)
            if (block === undefined) break
            open.delete(index)
            emitted += 1
            yield { type: 'block-end', index, block: this.assembled(block) }
            if (block.kind === 'tool-call') toolCalls += 1
            break
          }
          case 'message_stop':
            if (toolCalls > 0) {
              yield this.finish({ kind: 'tool-calls' })
              return
            }
            break
          default:
            break
        }
      }
    } finally {
      signal.removeEventListener('abort', onAbort)
    }
  }

  /**
   * Whether Claude Code itself made a tool call, so a result for it is on its way.
   * @param callId - the tool-use id the loop dispatched.
   * @returns true for a call of Claude Code's own tools this session streamed and no mirror has answered yet.
   */
  issued(callId: string): boolean {
    return this.ownCalls.has(callId)
  }

  /**
   * Wait for the result Claude Code produced for one of its tool calls.
   * @param callId - the Claude tool-use id.
   * @param signal - aborting interrupts the Claude turn and rejects the wait.
   * @returns the tool's text and failure state.
   */
  async awaitToolResult(callId: string, signal: AbortSignal): Promise<ClaudeToolOutcome> {
    const pending = this.toolResult(callId)
    const aborted = Promise.withResolvers<never>()
    const onAbort = (): void => {
      void this.interrupt()
      aborted.reject(signal.reason)
    }
    signal.addEventListener('abort', onAbort, { once: true })
    if (signal.aborted) onAbort()
    try {
      return await Promise.race([pending.promise, aborted.promise])
    } finally {
      signal.removeEventListener('abort', onAbort)
      this.toolResults.delete(callId)
      this.ownCalls.delete(callId)
    }
  }

  /** Stop the running Claude turn; its late messages are skipped. */
  async interrupt(): Promise<void> {
    if (!this.alive || !this.turnOpen) return
    this.turnOpen = false
    this.staleResults += 1
    try {
      await this.query.interrupt()
    } catch (error: unknown) {
      this.fail(thrown(error))
    }
  }

  /**
   * Close the query and wait until the CLI process tree has exited.
   * @returns fulfillment once the process is gone.
   */
  dispose(): Promise<void> {
    return this.disposal ??= (async () => {
      this.fail(new Error('Claude Code session closed.'))
      this.input.end()
      try {
        this.query.close()
      } catch {
        // Closing an already-finished query throws nothing the process teardown below cannot also observe.
      }
      const child = this.child
      if (child === undefined) return
      child.terminate()
      await child.done
    })()
  }

  private options(): Options {
    const { spec } = this
    const executable = spec.binaryPath ?? claudeCodeExecutable()
    return {
      abortController: this.controller,
      cwd: spec.cwd,
      additionalDirectories: [...spec.additionalDirectories],
      model: spec.model,
      ...spec.effort === undefined ? {} : { effort: spec.effort },
      ...spec.resume === undefined ? {} : { resume: spec.resume },
      ...executable === undefined ? {} : { pathToClaudeCodeExecutable: executable },
      env: claudeChildEnvironment(spec.env),
      includePartialMessages: true,
      persistSession: true,
      systemPrompt: { type: 'preset', preset: 'claude_code' },
      settingSources: [...SETTING_SOURCES],
      disallowedTools: [...spec.disallowedTools],
      mcpServers: spec.mcpServers,
      permissionMode: spec.permissionMode,
      // A chat's mode follows its sandbox mode while the CLI runs, so the CLI
      // must accept a later switch to bypassPermissions; canUseTool answers
      // the checks every other mode asks.
      allowDangerouslySkipPermissions: true,
      canUseTool: spec.canUseTool,
      onElicitation: () => Promise.resolve({ action: 'decline' }),
      onUserDialog: () => Promise.resolve({ behavior: 'cancelled' as const }),
      spawnClaudeCodeProcess: (options: SpawnOptions) => {
        const baseSpec = claudeSpawnSpec(options, spec.disposeGraceMs)
        const finalSpec = spec.confine === undefined
          ? baseSpec
          : { ...baseSpec, argv: spec.confine(baseSpec.argv, baseSpec.env ?? {}) }
        const child = spec.spawn(finalSpec)
        this.child = child
        return new ManagedClaudeCodeProcess(child)
      },
    }
  }

  private async read(): Promise<void> {
    try {
      for await (const message of this.query) this.route(message)
      this.fail(new Error('Claude Code exited.'))
    } catch (error: unknown) {
      this.fail(thrown(error))
    }
  }

  private route(message: SDKMessage): void {
    switch (message.type) {
      case 'system':
        if (message.subtype === 'init') this.claudeSessionId = message.session_id
        return
      case 'user':
        if (message.parent_tool_use_id === null) this.routeToolResults(message.message.content)
        return
      case 'stream_event':
        if (message.parent_tool_use_id === null) this.output.push(message)
        return
      case 'result':
        this.claudeSessionId = message.session_id
        this.output.push(message)
        return
      default:
        return
    }
  }

  private routeToolResults(content: UserContent): void {
    if (typeof content === 'string') return
    for (const block of content) {
      if (block.type !== 'tool_result') continue
      if (this.bridgedCalls.delete(block.tool_use_id)) continue
      this.toolResult(block.tool_use_id).resolve({
        text: toolResultText(block.content),
        isError: block.is_error === true,
      })
    }
  }

  private toolResult(callId: string): PromiseWithResolvers<ClaudeToolOutcome> {
    let pending = this.toolResults.get(callId)
    if (pending === undefined) {
      pending = Promise.withResolvers<ClaudeToolOutcome>()
      this.toolResults.set(callId, pending)
    }
    return pending
  }

  private fail(error: Error): void {
    if (this.failure !== undefined) return
    this.failure = error
    this.turnOpen = false
    this.output.fail(error)
    for (const pending of this.toolResults.values()) {
      pending.resolve({ text: `Claude Code stopped before this tool returned: ${error.message}`, isError: true })
    }
  }

  private assembled(block: OpenBlock): ContentBlock {
    switch (block.kind) {
      case 'text':
        return { type: 'text', text: block.text }
      case 'reasoning':
        return { type: 'reasoning', text: block.text }
      case 'tool-call':
        return { type: 'tool-call', id: block.id, name: block.name, arguments: block.json || '{}' }
    }
  }

  private finish(reason: { kind: 'stop' } | { kind: 'tool-calls' }): StreamChunk {
    const sessionId = this.claudeSessionId
    if (sessionId === undefined) return { type: 'finish', reason }
    const response: ClaudeCodeReplayState = { claudeSessionId: sessionId }
    return { type: 'finish', reason, replayState: { response } }
  }
}
