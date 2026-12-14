/**
 * Per-chat Antigravity ACP sessions behind the route: lazy shared `agy acp`
 * process management with idle shutdown, session resume, permission routing
 * through `ctx.approval`, mirror tools, and one-shot auxiliary calls.
 *
 * @module @aeven/llm-antigravity/runtime
 */

import { randomUUID } from 'node:crypto'
import { mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@aeven/agent'
import type { ImageAttachmentRef, ImageRequestPolicy, RequestImageAttachment } from '@aeven/attachment'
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
import type {} from '@aeven/sandbox'
import type {} from '@aeven/sandbox-policy'
import type { SessionId } from '@aeven/session'
import type { ToolRunContext } from '@aeven/tools'
import type {} from '@aeven/user-approval'
import { sessionDirectory } from '@aeven/working-directory'
import {
  AcpClient,
  AcpRpcError,
  type AcpPermissionRequest,
  type AcpPermissionResponse,
  type AcpPromptBlock,
  type AntigravityEffort,
  type AntigravityMode,
} from './acp-client.ts'
import type { AntigravityAccount } from './account.ts'
import { BridgeHost, ToolBridge, unwrapBridgeCall } from './bridge.ts'
import { antigravityChildEnvironment } from './runtime-installer.ts'
import { ANTIGRAVITY_ERROR, AntigravitySession, type SurfacedToolCall } from './session.ts'
import { mirrorTool, type AntigravityToolOutcome } from './tools.ts'

/** Character budgets of the conversation handed over when Antigravity takes a chat from another route. */
export interface HandoffLimits {
  readonly maxChars: number
  readonly toolTextMaxChars: number
}

/** Deployment settings shared across every session of the Antigravity route. */
export interface AntigravityRuntimeConfig {
  readonly route: string
  /** Account owner when running in multi-account hosted mode. */
  readonly account?: string
  readonly permissionMode: AntigravityMode
  readonly workspaceWritePermissionMode: AntigravityMode
  readonly env: Readonly<Record<string, string>>
  readonly profileHome?: string
  /** Confine every `agy` call inside the calling account's `ctx.sandbox` jail and bridge MCP over a Unix socket. */
  readonly sandboxed?: boolean
  /** Path to `aeven-mcp-relay.mjs` visible inside the jail when `sandboxed` is true. */
  readonly bridgeRelayScript?: string
  /** Path to Node.js visible inside the jail when `sandboxed` is true. */
  readonly bridgeNodePath?: string
  readonly disposeGraceMs: number
  readonly idleTimeoutMs: number
  readonly disableTelemetry: boolean
  readonly imagePolicy: ImageRequestPolicy
  readonly handoff: HandoffLimits
  /** Aeven tools never offered to Antigravity because it has its own tool for the same work. */
  readonly bridgeExcludedTools: readonly string[]
}

const HANDOFF_PREAMBLE = 'Another assistant model held this conversation before you joined it. '
  + 'Here is the conversation so far, so you can continue where it left off. '
  + 'Its calls of the Æven app\'s tools and connected accounts (such as preview_navigate, todo_write, skill, or mcp__* connectors) '
  + 'are available to you on the `aeven` MCP server; for shell, file, and web work use your own tools.'

const SKILL_CATALOG = 'skill-catalog'
const SKILL_INVOCATION = 'skill-invocation'

const SKILL_NOTE = 'The Æven app added the following message. Where it, or a skill\'s instructions, names a tool of the app, '
  + 'such as `skill` or a connected account tool, call that tool on the `aeven` MCP server.'

type ImageReader = (ref: ImageAttachmentRef, signal: AbortSignal) => Promise<RequestImageAttachment>

/* jscpd:ignore-start -- parallel to llm-claude-code:
   sibling agent-CLI providers keep symmetric pending-message, handoff, and skill-catalog assembly. */
function pendingStart(messages: readonly Message[]): number {
  let start = messages.length
  // oxlint-disable-next-line typescript/no-non-null-assertion -- bounded by the loop condition
  while (start > 0 && messages[start - 1]!.role === 'user' && messages[start - 1]!.source.kind !== 'tool') start -= 1
  return start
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
        return ''
    }
  }).filter(part => part.length > 0).join('\n')
}

/**
 * Find the most recent Antigravity ACP session id stored in the chat's durable log.
 * @param messages - ordered chat history.
 * @param route - this runtime's provider route.
 * @returns the ACP session id, or `undefined` if none was logged yet.
 */
export function lastAntigravitySessionId(messages: readonly Message[], route: string): string | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    // oxlint-disable-next-line typescript/no-non-null-assertion -- bounded by the loop condition
    const { role, source } = messages[index]!
    if (role !== 'assistant' || source.kind !== 'model' || source.provider !== route) continue
    const replay = source.replayState as { response?: { antigravitySessionId?: unknown } } | undefined
    const id = replay?.response?.antigravitySessionId
    if (typeof id === 'string' && id.length > 0) return id
  }
  return undefined
}

/**
 * Render the conversation another model route held since Antigravity last answered.
 * @param messages - ordered chat history.
 * @param route - this runtime's provider route.
 * @param limits - character budgets.
 * @returns handoff prompt text, or `undefined` when no other route answered since this one.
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

function sourceKind(message: Message): string {
  return message.source.kind
}

function inUserRun(message: Message): boolean {
  return message.role === 'user' && message.source.kind !== 'tool'
}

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
 * Collect the person's pending messages along with any invoked skills and the
 * newest undelivered skill catalog, each skill message prefixed with {@link SKILL_NOTE}.
 * @param messages - the request's full message list.
 * @param route - this provider's route name; a catalog counts as delivered once a model answer on this route follows it.
 * @param readImage - loads an image attachment's bytes.
 * @param signal - aborts image reads.
 * @returns ACP text and base64 image blocks; empty when no person message is pending.
 */
export async function promptBlocks(
  messages: readonly Message[],
  route: string,
  readImage: ImageReader,
  signal: AbortSignal,
): Promise<AcpPromptBlock[]> {
  const start = pendingStart(messages)
  const pending = messages.slice(start)
  if (!pending.some(message => message.source.kind === 'user')) return []
  const catalog = pending.filter(message => sourceKind(message) === SKILL_CATALOG).at(-1)
    ?? undeliveredCatalog(messages, start, route)
  const sent = pending.filter(message =>
    message.source.kind === 'user' || sourceKind(message) === SKILL_INVOCATION || message === catalog)
  if (catalog !== undefined && !sent.includes(catalog)) sent.unshift(catalog)
  const blocks: AcpPromptBlock[] = []
  for (const message of sent) {
    if (message.source.kind !== 'user') {
      blocks.push({ type: 'text', text: SKILL_NOTE })
    }
    for (const block of message.content) {
      if (block.type === 'text') {
        blocks.push({ type: 'text', text: block.text })
      } else if (block.type === 'image') {
        const image = await readImage(block.attachment, signal)
        blocks.push({
          type: 'image',
          mimeType: image.mediaType,
          data: Buffer.from(image.data).toString('base64'),
        })
      }
    }
  }
  return blocks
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
/* jscpd:ignore-end */

function requestedEffort(options: GenerateOptions): AntigravityEffort | undefined {
  return options.reasoningEffort as AntigravityEffort | undefined
}

/**
 * Join adjacent text blocks with blank lines so `agy acp` does not concatenate
 * separate prompt segments (such as a user message and the skill note) directly.
 * @param blocks - ordered ACP prompt blocks.
 * @returns blocks with adjacent text entries merged by `\\n\\n` and image blocks preserved in place.
 */
export function joinPromptTextBlocks(blocks: readonly AcpPromptBlock[]): AcpPromptBlock[] {
  const merged: AcpPromptBlock[] = []
  for (const block of blocks) {
    const previous = merged.at(-1)
    if (block.type === 'text' && previous?.type === 'text') {
      merged[merged.length - 1] = { type: 'text', text: `${previous.text}\n\n${block.text}` }
    } else {
      merged.push(block)
    }
  }
  return merged
}

/** Owns the lazily started `agy acp` process and all active chat sessions for this route. */
export class AntigravityRuntime {
  private client: AcpClient | undefined
  private clientReady: Promise<AcpClient> | undefined
  private idleTimer: ReturnType<typeof setTimeout> | undefined
  private readonly bridgeHost = new BridgeHost()
  private readonly sessions = new Map<SessionId, AntigravitySession>()
  private readonly byAcpId = new Map<string, { readonly agent: Agent; readonly session: AntigravitySession }>()
  private readonly mirrors = new Map<SessionId, Map<string, () => void>>()
  private readonly pendingPermissions = new Map<string, Promise<AcpPermissionResponse>>()
  private readonly bridges = new Map<SessionId, {
    readonly bridge: ToolBridge
    readonly stop: () => void
    readonly unmount: () => void
  }>()

  constructor(
    private readonly ctx: Context,
    private readonly account: AntigravityAccount,
    private readonly config: AntigravityRuntimeConfig,
  ) {}

  /* jscpd:ignore-start -- parallel to llm-claude-code: sibling agent-CLI providers keep symmetric request and chat-disposal shapes. */
  /**
   * Serve one model request through `agy acp` (or one-shot print mode for auxiliary requests).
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
    const mode = this.modeFor(agent)
    if (session.mode !== mode) await session.setMode(mode)

    const signal = options.signal ?? new AbortController().signal
    const blocks = await promptBlocks(options.messages, this.config.route, (ref, imgSignal) => this.readImage(ref, imgSignal), signal)
    if (blocks.length > 0) {
      const handoff = handoffText(options.messages, this.config.route, this.config.handoff)
      const fullPrompt: AcpPromptBlock[] = handoff === undefined ? blocks : [{ type: 'text', text: handoff }, ...blocks]
      session.startPrompt(joinPromptTextBlocks(fullPrompt))
    } else if (!session.awaitingResult) {
      yield { type: 'finish', reason: { kind: 'stop' } }
      return
    }
    yield* session.readStep(signal, (name, callId, input) => this.surface(agent, bridge, name, callId, input))
  }

  /**
   * Close one chat's ACP session and withdraw its mirror tools and MCP bridge.
   * @param id - the chat's session id.
   */
  async disposeChat(id: SessionId): Promise<void> {
    this.closeBridge(id)
    const names = this.mirrors.get(id)
    this.mirrors.delete(id)
    for (const dispose of names?.values() ?? []) dispose()
    const session = this.sessions.get(id)
    this.sessions.delete(id)
    if (session !== undefined) {
      this.byAcpId.delete(session.acpSessionId)
      await session.dispose()
    }
    this.scheduleIdleReap()
  }
  /* jscpd:ignore-end */

  /** Shut down every session, the shared `agy acp` process, and the bridge HTTP server cleanly. */
  async disposeAll(): Promise<void> {
    this.clearIdleTimer()
    const ids = new Set([...this.sessions.keys(), ...this.mirrors.keys(), ...this.bridges.keys()])
    await Promise.all([...ids].map(id => this.disposeChat(id)))
    const client = this.client
    this.client = undefined
    this.clientReady = undefined
    await client?.dispose()
    await this.bridgeHost.dispose()
  }

  private async ensureClient(cwd?: string, sessionId?: SessionId): Promise<AcpClient> {
    this.clearIdleTimer()
    if (this.client?.alive === true) return this.client
    if (this.clientReady !== undefined) return this.clientReady

    this.clientReady = (async () => {
      const binaryPath = await this.account.resolveBinaryPath()
      if (binaryPath === undefined) {
        throw new Error('Antigravity CLI is not installed. Connect Antigravity in Settings → Models first.')
      }
      if (this.config.profileHome !== undefined) {
        await mkdir(this.config.profileHome, { recursive: true })
      }
      const confine = this.config.sandboxed === true
        ? (argv: readonly string[]): string[] => {
          const sandbox = this.ctx.get('sandbox')
          if (sandbox === undefined) {
            throw new Error('llm-antigravity: sandboxed mode requires the sandbox service, which is not mounted')
          }
          const workspaceRoot = cwd ?? this.config.profileHome
          if (workspaceRoot === undefined) {
            throw new Error('llm-antigravity: sandboxed mode requires a workspace folder')
          }
          const additionalWritableRoots = this.config.profileHome === undefined || this.config.profileHome === workspaceRoot
            ? []
            : [this.config.profileHome]
          // Preserve per-account HOME inside the jail so `agy acp` reads its isolated Google OAuth state.
          const wrapped = this.config.profileHome === undefined
            ? argv
            : ['/usr/bin/env', `HOME=${this.config.profileHome}`, ...argv]
          return sandbox.confine(wrapped, {
            mode: 'workspace-write',
            workspaceRoot,
            ...additionalWritableRoots.length === 0 ? {} : { additionalWritableRoots },
            ...sessionId === undefined ? {} : { sessionId },
            ...this.config.account === undefined ? {} : { account: this.config.account },
          }).argv
        }
        : undefined
      const client = new AcpClient({
        binaryPath,
        cwd: cwd ?? homedir(),
        env: this.config.env,
        ...this.config.profileHome === undefined ? {} : { profileHome: this.config.profileHome },
        ...confine === undefined ? {} : { confine },
        graceMs: this.config.disposeGraceMs,
        disableTelemetry: this.config.disableTelemetry,
        spawn: spec => this.ctx.subprocess.spawn(spec),
        onSessionUpdate: (params) => {
          this.byAcpId.get(params.sessionId)?.session.handleUpdate(params.update)
        },
        onPermissionRequest: request => this.handlePermission(request),
        onExit: (error) => {
          if (this.client === client) {
            this.client = undefined
            this.clientReady = undefined
          }
          for (const entry of this.byAcpId.values()) entry.session.fail(error)
          this.byAcpId.clear()
          this.sessions.clear()
          for (const id of [...this.bridges.keys()]) this.closeBridge(id)
        },
      })
      await client.initialize()
      this.client = client
      return client
    })().finally(() => {
      this.clientReady = undefined
    })

    return this.clientReady
  }

  private async acquire(agent: Agent, options: GenerateOptions): Promise<AntigravitySession> {
    const existing = this.sessions.get(agent.id)
    if (existing?.alive === true) return existing
    if (existing !== undefined) {
      this.byAcpId.delete(existing.acpSessionId)
      await existing.dispose()
    }
    this.closeBridge(agent.id)
    const cwd = sessionDirectory(this.ctx, agent.session)
    if (cwd === undefined) {
      throw new Error('Antigravity needs a folder to work in. Start this chat in a project folder.')
    }
    const client = await this.ensureClient(cwd, agent.id)
    const { bridge, server } = await this.openBridge(agent, cwd)
    bridge.offer(this.bridgeable(agent, options.tools))
    const mcpServers = [server]
    const resumeId = lastAntigravitySessionId(options.messages, this.config.route)
    let result
    try {
      if (resumeId !== undefined) {
        try {
          result = await client.resumeSession(resumeId, cwd, mcpServers)
        } catch (error: unknown) {
          // -32002 means the previous ACP session no longer exists on disk; open a fresh session instead.
          if (error instanceof AcpRpcError && error.code === -32002) {
            result = await client.newSession(cwd, mcpServers)
          } else {
            throw error
          }
        }
      } else {
        result = await client.newSession(cwd, mcpServers)
      }
    } catch (error: unknown) {
      this.closeBridge(agent.id)
      throw error
    }

    const mode = this.modeFor(agent)
    const effort = requestedEffort(options)
    const session = new AntigravitySession(client, result, options.model, effort, mode)
    await session.setModel(options.model).catch(() => undefined)
    if (effort !== undefined) await session.setEffort(effort).catch(() => undefined)
    await session.setMode(mode).catch(() => undefined)

    this.sessions.set(agent.id, session)
    this.byAcpId.set(session.acpSessionId, { agent, session })
    return session
  }

  private async handlePermission(request: AcpPermissionRequest): Promise<AcpPermissionResponse> {
    const entry = this.byAcpId.get(request.sessionId)
    const allowOnce = request.options.find(opt => opt.kind === 'allow_once') ?? request.options[0]
    const rejectOnce = request.options.find(opt => opt.kind === 'reject_once')
    // A bridged call runs as the real Aeven tool, whose own pipeline asks the person when that tool needs approval.
    if (unwrapBridgeCall(request.toolCall.name ?? '', request.toolCall.rawInput) !== undefined && allowOnce !== undefined) {
      return { outcome: { outcome: 'selected', optionId: allowOnce.optionId } }
    }
    if (entry === undefined) {
      return rejectOnce === undefined
        ? { outcome: { outcome: 'cancelled' } }
        : { outcome: { outcome: 'selected', optionId: rejectOnce.optionId } }
    }
    const approval = this.ctx.get('approval')
    if (approval === undefined) {
      return rejectOnce === undefined
        ? { outcome: { outcome: 'cancelled' } }
        : { outcome: { outcome: 'selected', optionId: rejectOnce.optionId } }
    }

    const key = `${request.sessionId}:${request.toolCall.toolCallId}`
    const existing = this.pendingPermissions.get(key)
    if (existing !== undefined) return existing

    const toolName = request.toolCall.kind ?? request.toolCall.title ?? 'antigravity_action'
    const pending = approval.request({
      agent: entry.agent,
      toolName,
      callId: ToolCallId(request.toolCall.toolCallId),
      reason: request.toolCall.title ?? `Antigravity wants to run ${toolName}.`,
      allowSession: `antigravity:${toolName}`,
      allowSessionCoverage: 'action',
    }).then((outcome): AcpPermissionResponse => {
      if (outcome === 'allowed-once' && allowOnce !== undefined) {
        return { outcome: { outcome: 'selected', optionId: allowOnce.optionId } }
      }
      if (outcome === 'cancelled') {
        return { outcome: { outcome: 'cancelled' } }
      }
      return rejectOnce === undefined
        ? { outcome: { outcome: 'cancelled' } }
        : { outcome: { outcome: 'selected', optionId: rejectOnce.optionId } }
    }).finally(() => {
      if (this.pendingPermissions.get(key) === pending) this.pendingPermissions.delete(key)
    })
    this.pendingPermissions.set(key, pending)
    return pending
  }

  private modeFor(agent: Agent): AntigravityMode {
    const sandbox = this.ctx.get('sandboxPolicy')?.resolve({ session: agent.session }).mode
    if (sandbox === 'danger-full-access') return 'auto'
    return sandbox === 'workspace-write' ? this.config.workspaceWritePermissionMode : this.config.permissionMode
  }

  private agentFor(options: GenerateOptions): Agent {
    const sessionId = options.sessionId
    const agent = sessionId === undefined ? undefined : this.ctx.agents.get(sessionId)
    if (agent === undefined) {
      throw new Error(`llm-antigravity: route "${this.config.route}" serves chat requests only; this request names no live chat`)
    }
    return agent
  }

  private readImage(ref: ImageAttachmentRef, signal: AbortSignal): Promise<RequestImageAttachment> {
    const attachments = this.ctx.get('attachments')
    if (attachments === undefined) {
      return Promise.reject(new Error('llm-antigravity: an image needs the attachment service, which this composition does not mount'))
    }
    return attachments.readImageRequest(ref, this.config.imagePolicy, signal)
  }

  /**
   * The Aeven tools a chat offers Antigravity: every non-excluded tool registered
   * on the agent (including deferred `mcp__*` connectors and `skill`, which
   * Antigravity lazy-loads by name) plus any request-only schemas, excluding the
   * chat's mirrors of Antigravity's own tools.
   */
  private bridgeable(agent: Agent, tools: readonly ToolSchema[] | undefined): ToolSchema[] {
    const mirrors = this.mirrors.get(agent.id)
    const seen = new Set<string>()
    const combined: ToolSchema[] = []
    for (const tool of [...agent.ctx.tools.schemas(agent), ...(tools ?? [])]) {
      if (seen.has(tool.name)) continue
      seen.add(tool.name)
      if (this.config.bridgeExcludedTools.includes(tool.name)) continue
      if (mirrors?.has(tool.name) === true) continue
      combined.push(tool)
    }
    return combined
  }

  /** Name one Antigravity tool call for the Aeven loop: a bridged call runs the real Aeven tool, any other a mirror. */
  private surface(
    agent: Agent,
    bridge: ToolBridge | undefined,
    acpName: string,
    callId: string,
    input: unknown,
  ): SurfacedToolCall {
    const unwrapped = unwrapBridgeCall(acpName, input)
    if (unwrapped !== undefined && bridge !== undefined) {
      bridge.expect(callId, unwrapped.name, unwrapped.args)
      return { name: unwrapped.name, args: unwrapped.args, bridged: true }
    }
    this.ensureMirror(agent, acpName)
    return { name: acpName, args: input, bridged: false }
  }

  private async openBridge(
    agent: Agent,
    cwd: string,
  ): Promise<{ readonly bridge: ToolBridge; readonly server: Awaited<ReturnType<BridgeHost['mount']>>['server'] }> {
    const bridge = new ToolBridge((block, signal) => this.bridgeResult(block, signal))
    const { server, unmount } = this.config.sandboxed === true
      ? await this.bridgeHost.mountUnixSocket(
        bridge,
        join(this.config.profileHome ?? cwd, `bridge-${randomUUID().slice(0, 8)}.sock`),
        this.config.bridgeRelayScript ?? '/opt/aeven-sandbox/shim/aeven-mcp-relay.mjs',
        this.config.bridgeNodePath ?? '/usr/bin/node',
      )
      : await this.bridgeHost.mount(bridge)
    /* jscpd:ignore-start -- parallel to llm-claude-code:
       sibling agent-CLI providers keep symmetric bridge result settlement and mirror-tool shapes. */
    const stop = agent.ctx.on('session/event', (session, event) => {
      if (session !== agent.session) return
      if (event.type === 'request/header') {
        if (event.data.header.config.provider !== this.config.route) this.sessions.get(agent.id)?.interrupt()
        return
      }
      if (event.type !== 'tool/result' || event.surfaceOp !== 'append') return
      for (const block of event.data.message.content) bridge.settle(block.toolCallId, block)
    })
    this.bridges.set(agent.id, { bridge, stop, unmount })
    return { bridge, server }
  }

  private closeBridge(id: SessionId): void {
    const entry = this.bridges.get(id)
    if (entry === undefined) return
    this.bridges.delete(id)
    entry.stop()
    entry.unmount()
    entry.bridge.close(new Error('This chat\'s Antigravity session ended before the tool returned.'))
  }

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
          // Other result blocks carry nothing Antigravity can read.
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

  private toolOutcome(exec: ToolRunContext): Promise<AntigravityToolOutcome> {
    const session = exec.agent === undefined ? undefined : this.sessions.get(exec.agent.id)
    if (session?.alive !== true || !session.issued(exec.callId)) {
      return Promise.reject(new Error(`Only Antigravity can run ${exec.name}. Switch this chat back to an Antigravity model.`))
    }
    return session.awaitToolResult(exec.callId, exec.signal)
  }
  /* jscpd:ignore-end */

  private scheduleIdleReap(): void {
    this.clearIdleTimer()
    if (this.sessions.size > 0 || this.client === undefined) return
    this.idleTimer = setTimeout(() => {
      this.idleTimer = undefined
      if (this.sessions.size > 0) return
      const client = this.client
      this.client = undefined
      this.clientReady = undefined
      void client?.dispose()
    }, this.config.idleTimeoutMs)
    this.idleTimer.unref()
  }

  private clearIdleTimer(): void {
    if (this.idleTimer !== undefined) {
      clearTimeout(this.idleTimer)
      this.idleTimer = undefined
    }
  }

  /** Answer one-shot auxiliary requests (such as title generation or compaction) via `agy -p`. */
  private async *answerOnce(options: GenerateOptions): AsyncGenerator<StreamChunk> {
    const binaryPath = await this.account.resolveBinaryPath()
    if (binaryPath === undefined) {
      yield {
        type: 'finish',
        reason: { kind: 'error', failure: { message: 'Antigravity CLI is not installed.', code: ANTIGRAVITY_ERROR } },
      }
      return
    }
    const prompt = [options.system, transcript(options.messages)].filter(part => part !== undefined && part.length > 0).join('\n\n')
    const child = this.ctx.subprocess.spawn({
      argv: [binaryPath, '-p', prompt, '--model', options.model, '--output-format', 'json', '--disable-slash-commands'],
      cwd: homedir(),
      stdio: { stdin: 'ignore', stdout: { maxBytes: 512 * 1024 }, stderr: { maxBytes: 16_384 } },
      graceMs: this.config.disposeGraceMs,
      env: antigravityChildEnvironment(this.config.env, this.config.profileHome),
      ...options.signal === undefined ? {} : { signal: options.signal },
    })
    const outcome = await child.done
    const raw = child.collected.stdout?.readFrom(0).text ?? ''
    if (outcome.exitCode !== 0) {
      const stderr = child.collected.stderr?.readFrom(0).text.trim() ?? ''
      yield {
        type: 'finish',
        reason: { kind: 'error', failure: { message: stderr || 'Antigravity CLI failed.', code: ANTIGRAVITY_ERROR } },
      }
      return
    }
    let text = raw.trim()
    try {
      const parsed = JSON.parse(raw) as { response?: unknown }
      if (typeof parsed.response === 'string') text = parsed.response
    } catch {
      // Keep raw stdout when print mode returns plain text.
    }
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'text-delta', index: 0, text }
    yield { type: 'block-end', index: 0, block: { type: 'text', text } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}
