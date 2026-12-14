/**
 * One Antigravity ACP chat session: manages its ACP session id, translates
 * `session/update` notifications into Aeven `StreamChunk`s, resolves mirror
 * tool results, and handles cancellation.
 *
 * @module @aeven/llm-antigravity/session
 */

import { ToolCallId, type ContentBlock, type StreamChunk } from '@aeven/llm'
import type { AcpClient, AcpPromptBlock, AcpSessionResult, AntigravityEffort, AntigravityMode } from './acp-client.ts'
import { AsyncQueue } from './queue.ts'
import type { AntigravityToolOutcome } from './tools.ts'

/** Failure code carried on a terminal `finish` chunk when an Antigravity turn errors. */
export const ANTIGRAVITY_ERROR = 'ANTIGRAVITY_ERROR'

/** Adapter-private replay state stored on each assistant message this route produces. */
export interface AntigravityReplayState {
  /** The Antigravity ACP session id; a later request resumes it. */
  readonly antigravitySessionId: string
}

/** How one Antigravity tool call surfaces to the Aeven loop: as a real Aeven tool or as a mirror. */
export interface SurfacedToolCall {
  readonly name: string
  readonly args: unknown
  readonly bridged: boolean
}

/** Internal event queued for the active step reader. */
type SessionEvent =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'thought'; readonly text: string }
  | { readonly kind: 'tool-call'; readonly id: string; readonly name: string; readonly input: unknown }
  | { readonly kind: 'turn-end'; readonly stopReason?: string }
  | { readonly kind: 'turn-error'; readonly message: string }

function extractTextContent(content: unknown): string {
  if (typeof content === 'string') return content
  if (typeof content === 'object' && content !== null) {
    const obj = content as { type?: unknown; text?: unknown; content?: unknown }
    if (obj.type === 'text' && typeof obj.text === 'string') return obj.text
    if (typeof obj.text === 'string') return obj.text
    if (Array.isArray(obj.content)) return extractTextContent(obj.content)
  }
  if (Array.isArray(content)) {
    return content.map(extractTextContent).filter(part => part.length > 0).join('\n')
  }
  return ''
}

function extractToolResultText(update: Record<string, unknown>): string {
  const rawOutput = update['rawOutput']
  if (typeof rawOutput === 'string') return rawOutput
  if (rawOutput !== undefined && rawOutput !== null) {
    const text = extractTextContent(rawOutput)
    if (text.length > 0) return text
    try {
      return JSON.stringify(rawOutput)
    } catch {
      // Fall through to content extraction.
    }
  }
  const content = update['content']
  const fromContent = extractTextContent(content)
  if (fromContent.length > 0) return fromContent
  return ''
}

/**
 * Wraps one ACP session id on a shared {@link AcpClient}.
 * Translates ACP streaming updates into Aeven's step-by-step `StreamChunk` protocol.
 */
export class AntigravitySession {
  /** ACP session id on the shared `agy acp` process. */
  readonly acpSessionId: string
  private readonly events = new AsyncQueue<SessionEvent>()
  private readonly toolResults = new Map<string, PromiseWithResolvers<AntigravityToolOutcome>>()
  private readonly ownCalls = new Set<string>()
  private readonly seenCalls = new Set<string>()
  private currentModel: string
  private currentEffort: AntigravityEffort | undefined
  private currentMode: AntigravityMode
  /** Number of `session/prompt` RPCs currently in flight on `agy acp`. */
  private activePrompts = 0
  private closed = false

  constructor(
    private readonly client: AcpClient,
    sessionResult: AcpSessionResult,
    model: string,
    effort: AntigravityEffort | undefined,
    mode: AntigravityMode,
  ) {
    this.acpSessionId = sessionResult.sessionId
    this.currentModel = model
    this.currentEffort = effort
    this.currentMode = mode
  }

  /** Whether the session is open and its ACP process is still live. */
  get alive(): boolean {
    return !this.closed && this.client.alive
  }

  /** Model id last applied to the session. */
  get model(): string {
    return this.currentModel
  }

  /** Effort level last applied to the session; `undefined` keeps the CLI's default. */
  get effort(): AntigravityEffort | undefined {
    return this.currentEffort
  }

  /** Execution mode last applied to the session. */
  get mode(): AntigravityMode {
    return this.currentMode
  }

  /** Whether at least one prompt turn is open on `agy acp`. */
  get awaitingResult(): boolean {
    return this.activePrompts > 0
  }

  /**
   * Whether this session emitted the given tool-call id and has not yet settled it.
   * @param callId - tool-call id from a `tool_call` update.
   * @returns `true` for an unsettled non-bridged call of this session.
   */
  issued(callId: string): boolean {
    return this.ownCalls.has(callId)
  }

  /**
   * Apply the `model` config option.
   * @param model - base model id from `agy models`.
   */
  async setModel(model: string): Promise<void> {
    await this.client.setConfigOption(this.acpSessionId, 'model', model)
    this.currentModel = model
  }

  /**
   * Apply the `thought_level` config option; `undefined` sends nothing and records no explicit level.
   * @param effort - effort level, or `undefined` for the CLI default.
   */
  async setEffort(effort: AntigravityEffort | undefined): Promise<void> {
    if (effort !== undefined) {
      await this.client.setConfigOption(this.acpSessionId, 'thought_level', effort)
    }
    this.currentEffort = effort
  }

  /**
   * Apply the ACP execution mode.
   * @param mode - execution mode.
   */
  async setMode(mode: AntigravityMode): Promise<void> {
    await this.client.setMode(this.acpSessionId, mode)
    this.currentMode = mode
  }

  /**
   * Start a prompt turn against `agy acp`; updates arrive via {@link handleUpdate}.
   * When a steering prompt starts while an earlier prompt is still in flight,
   * `turn-end` is only emitted once the last in-flight prompt finishes so the
   * event queue cannot fall out of sync with the Aeven loop.
   * @param blocks - the turn's prompt content blocks.
   */
  startPrompt(blocks: readonly AcpPromptBlock[]): void {
    this.activePrompts += 1
    void this.client.prompt(this.acpSessionId, blocks).then(
      (result) => {
        this.activePrompts = Math.max(0, this.activePrompts - 1)
        if (this.activePrompts === 0) {
          this.events.push({ kind: 'turn-end', ...result.stopReason === undefined ? {} : { stopReason: result.stopReason } })
        }
      },
      (error: unknown) => {
        this.activePrompts = Math.max(0, this.activePrompts - 1)
        const raw = error instanceof Error ? error.message : String(error)
        const message = /authentication required|-32000/iu.test(raw)
          ? 'Antigravity is not signed in. Sign in with Google in Settings → Models → Antigravity.'
          : raw
        this.events.push({ kind: 'turn-error', message })
      },
    )
  }

  /**
   * Route one incoming ACP `session/update` payload belonging to this session.
   * @param update - the notification's `update` object.
   */
  handleUpdate(update: Record<string, unknown>): void {
    const kind = update['sessionUpdate']
    if (typeof kind !== 'string') return

    switch (kind) {
      case 'agent_message_chunk': {
        const text = extractTextContent(update['content'])
        if (text.length > 0) this.events.push({ kind: 'text', text })
        break
      }
      case 'agent_thought_chunk': {
        const text = extractTextContent(update['content'])
        if (text.length > 0) this.events.push({ kind: 'thought', text })
        break
      }
      case 'tool_call': {
        const id = update['toolCallId']
        if (typeof id !== 'string' || id.length === 0) break
        if (!this.seenCalls.has(id)) {
          this.seenCalls.add(id)
          const rawName = typeof update['name'] === 'string' && update['name'].length > 0
            ? update['name']
            : typeof update['kind'] === 'string' && update['kind'].length > 0
              ? update['kind']
              : typeof update['title'] === 'string' && update['title'].length > 0
                ? update['title']
                : 'antigravity_tool'
          this.events.push({
            kind: 'tool-call',
            id,
            name: rawName,
            input: update['rawInput'] ?? update['args'] ?? {},
          })
        }
        break
      }
      case 'tool_call_update': {
        const id = update['toolCallId']
        const status = update['status']
        if (typeof id !== 'string' || id.length === 0) break
        if (status === 'completed' || status === 'failed') {
          const outcome: AntigravityToolOutcome = {
            text: extractToolResultText(update) || (status === 'failed' ? 'Tool failed.' : ''),
            isError: status === 'failed',
          }
          this.resolveToolResult(id, outcome)
        }
        break
      }
      default:
        // Plan, mode, and command updates do not emit assistant message chunks.
        break
    }
  }

  /**
   * Stream one Aeven step (ending on tool calls or turn completion). Aborting `signal` cancels the ACP turn.
   * @param signal - aborts the read and the in-flight turn.
   * @param onToolCall - maps an ACP tool call to the Aeven tool name and arguments shown in the chat.
   * @returns stream chunks ending in one `finish`.
   */
  async *readStep(
    signal: AbortSignal,
    onToolCall: (name: string, callId: string, input: unknown) => SurfacedToolCall,
  ): AsyncGenerator<StreamChunk> {
    const onAbort = (): void => { this.interrupt() }
    signal.addEventListener('abort', onAbort, { once: true })

    let blockIndex = 0
    let openKind: 'text' | 'reasoning' | undefined
    let openText = ''

    const flushOpen = function* (): Generator<StreamChunk> {
      if (openKind === 'text') {
        yield { type: 'block-end', index: blockIndex++, block: { type: 'text', text: openText } }
      } else if (openKind === 'reasoning') {
        yield { type: 'block-end', index: blockIndex++, block: { type: 'reasoning', text: openText } }
      }
      openKind = undefined
      openText = ''
    }

    try {
      while (true) {
        const next = await this.events.next(signal)
        if (next.done) {
          yield* flushOpen()
          yield { type: 'finish', reason: { kind: 'stop' } }
          return
        }
        const event = next.value
        switch (event.kind) {
          case 'text': {
            if (openKind !== 'text') {
              yield* flushOpen()
              openKind = 'text'
              openText = ''
              yield { type: 'block-start', index: blockIndex, blockType: 'text' }
            }
            openText += event.text
            yield { type: 'text-delta', index: blockIndex, text: event.text }
            break
          }
          case 'thought': {
            if (openKind !== 'reasoning') {
              yield* flushOpen()
              openKind = 'reasoning'
              openText = ''
              yield { type: 'block-start', index: blockIndex, blockType: 'reasoning' }
            }
            openText += event.text
            yield { type: 'reasoning-delta', index: blockIndex, text: event.text }
            break
          }
          case 'tool-call': {
            yield* flushOpen()
            let callEvent: Extract<SessionEvent, { readonly kind: 'tool-call' }> = event
            while (true) {
              const surfaced = onToolCall(callEvent.name, callEvent.id, callEvent.input)
              if (!surfaced.bridged) this.ownCalls.add(callEvent.id)
              const serialized = JSON.stringify(surfaced.args ?? {})
              const block: ContentBlock = {
                type: 'tool-call',
                id: ToolCallId(callEvent.id),
                name: surfaced.name,
                arguments: serialized,
              }
              yield { type: 'block-start', index: blockIndex, blockType: 'tool-call' }
              yield { type: 'tool-call-delta', index: blockIndex, id: ToolCallId(callEvent.id), name: surfaced.name, argumentsDelta: serialized }
              yield { type: 'block-end', index: blockIndex++, block }
              if (this.events.peek()?.kind !== 'tool-call') break
              const nextTool = await this.events.next(signal)
              if (nextTool.done || nextTool.value.kind !== 'tool-call') break
              callEvent = nextTool.value
            }
            const replayState: AntigravityReplayState = { antigravitySessionId: this.acpSessionId }
            yield {
              type: 'finish',
              reason: { kind: 'tool-calls' },
              replayState: { response: replayState },
            }
            return
          }
          case 'turn-end': {
            yield* flushOpen()
            // Resolve any tool calls that finished without an explicit tool_call_update.
            for (const pendingId of [...this.toolResults.keys()]) {
              this.resolveToolResult(pendingId, { text: '', isError: false })
            }
            const replayState: AntigravityReplayState = { antigravitySessionId: this.acpSessionId }
            yield {
              type: 'finish',
              reason: { kind: 'stop' },
              replayState: { response: replayState },
            }
            return
          }
          case 'turn-error': {
            yield* flushOpen()
            yield {
              type: 'finish',
              reason: { kind: 'error', failure: { message: event.message, code: ANTIGRAVITY_ERROR } },
            }
            return
          }
        }
      }
    } finally {
      signal.removeEventListener('abort', onAbort)
    }
  }

  /**
   * Wait for Antigravity's own result for one mirror tool call.
   * @param callId - tool-call id.
   * @param signal - rejects the wait with its reason when aborted.
   * @returns the call's result text and error flag.
   */
  async awaitToolResult(callId: string, signal?: AbortSignal): Promise<AntigravityToolOutcome> {
    let pending = this.toolResults.get(callId)
    if (pending === undefined) {
      pending = Promise.withResolvers<AntigravityToolOutcome>()
      this.toolResults.set(callId, pending)
    }
    if (signal === undefined) {
      const outcome = await pending.promise
      this.toolResults.delete(callId)
      this.ownCalls.delete(callId)
      return outcome
    }
    signal.throwIfAborted()
    const aborted = Promise.withResolvers<never>()
    const onAbort = (): void => {
      aborted.reject(signal.reason instanceof Error ? signal.reason : new Error('Tool wait aborted.'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      const outcome = await Promise.race([pending.promise, aborted.promise])
      this.toolResults.delete(callId)
      this.ownCalls.delete(callId)
      return outcome
    } finally {
      signal.removeEventListener('abort', onAbort)
    }
  }

  /** Cancel an in-flight turn on `agy acp`. */
  interrupt(): void {
    if (this.activePrompts > 0 && this.client.alive) {
      this.client.cancel(this.acpSessionId)
    }
  }

  /**
   * Fail this session when its underlying ACP client exits unexpectedly.
   * @param error - rejects pending reads and tool-result waits.
   */
  fail(error: Error): void {
    this.closed = true
    this.activePrompts = 0
    this.events.fail(error)
    for (const pending of this.toolResults.values()) pending.reject(error)
    this.toolResults.clear()
    this.ownCalls.clear()
  }

  /** Close this ACP session cleanly on the server. */
  async dispose(): Promise<void> {
    if (this.closed) return
    this.closed = true
    this.interrupt()
    if (this.client.alive) {
      await this.client.closeSession(this.acpSessionId).catch(() => undefined)
    }
    this.events.end()
    const closedError = new Error('Antigravity session was closed.')
    for (const pending of this.toolResults.values()) pending.reject(closedError)
    this.toolResults.clear()
    this.ownCalls.clear()
  }

  private resolveToolResult(callId: string, outcome: AntigravityToolOutcome): void {
    let pending = this.toolResults.get(callId)
    if (pending === undefined) {
      pending = Promise.withResolvers<AntigravityToolOutcome>()
      this.toolResults.set(callId, pending)
    }
    pending.resolve(outcome)
  }
}
