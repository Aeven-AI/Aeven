/**
 * ACP v1 JSON-RPC stdio client for driving a managed `agy acp` subprocess.
 * Supports multiplexing multiple chat sessions over one `agy acp` process
 * (+4 MiB per extra session) and automatic shutdown after inactivity.
 *
 * @module @aeven/llm-antigravity/acp-client
 */

import type { SubprocessHandle, SubprocessSpawnSpec } from '@aeven/subprocess'
import type { AcpMcpServer } from './bridge.ts'
import { antigravityChildEnvironment } from './runtime-installer.ts'

/** ACP execution modes supported by `agy acp`. */
export const ANTIGRAVITY_MODES = ['default', 'accept-edits', 'auto', 'plan'] as const

/** One ACP execution mode. */
export type AntigravityMode = typeof ANTIGRAVITY_MODES[number]

/** ACP thinking/effort levels supported by `agy acp`. */
export const ANTIGRAVITY_EFFORTS = ['none', 'low', 'medium', 'high', 'xhigh', 'max'] as const

/** One ACP thinking/effort level. */
export type AntigravityEffort = typeof ANTIGRAVITY_EFFORTS[number]

/** JSON-RPC 2.0 error returned by `agy acp`. */
export class AcpRpcError extends Error {
  constructor(
    readonly code: number,
    message: string,
    readonly data?: unknown,
  ) {
    super(message)
    this.name = 'AcpRpcError'
  }
}

/** One ACP session config option value returned in `session/new`. */
export interface AcpConfigOptionValue {
  readonly value: string
  readonly name: string
  readonly description?: string
}

/** One ACP session config option returned in `session/new`. */
export interface AcpConfigOption {
  readonly id: string
  readonly name: string
  readonly category?: string
  readonly type: string
  readonly currentValue?: string
  readonly options?: readonly AcpConfigOptionValue[]
}

/** Result of `session/new`, `session/resume`, or `session/load`. */
export interface AcpSessionResult {
  readonly sessionId: string
  readonly models?: {
    readonly currentModelId?: string
    readonly availableModels?: ReadonlyArray<{
      readonly modelId: string
      readonly name: string
      readonly description?: string
    }>
  }
  readonly modes?: {
    readonly currentModeId?: string
    readonly availableModes?: ReadonlyArray<{
      readonly id: string
      readonly name: string
      readonly description?: string
    }>
  }
  readonly configOptions?: readonly AcpConfigOption[]
}

/** One ACP prompt content block sent in `session/prompt`. */
export type AcpPromptBlock =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'image'; readonly mimeType: string; readonly data: string }

/** Result of `session/prompt`. */
export interface AcpPromptResult {
  readonly stopReason?: string
}

/** Permission option offered by `agy acp` in `session/request_permission`. */
export interface AcpPermissionOption {
  readonly optionId: string
  readonly name: string
  readonly kind: string
}

/** Parameters of an incoming `session/request_permission` request from `agy acp`. */
export interface AcpPermissionRequest {
  readonly sessionId: string
  readonly toolCall: {
    readonly toolCallId: string
    readonly name?: string
    readonly title?: string
    readonly kind?: string
    readonly rawInput?: unknown
  }
  readonly options: readonly AcpPermissionOption[]
}

/** Response sent back to `agy acp` for `session/request_permission`. */
export type AcpPermissionResponse =
  | { readonly outcome: { readonly outcome: 'selected'; readonly optionId: string } }
  | { readonly outcome: { readonly outcome: 'cancelled' } }

/** Incoming `session/update` notification payload from `agy acp`. */
export interface AcpSessionUpdateParams {
  readonly sessionId: string
  readonly update: Record<string, unknown>
}

/** Configuration for spawning and driving one `agy acp` subprocess. */
export interface AcpClientOptions {
  readonly binaryPath: string
  readonly cwd: string
  readonly env: Readonly<Record<string, string>>
  readonly profileHome?: string
  readonly graceMs: number
  readonly disableTelemetry?: boolean
  readonly dangerouslySkipPermissions?: boolean
  readonly additionalDirectories?: readonly string[]
  /** Optional argv wrapper (e.g. `ctx.sandbox.confine`) for running `agy acp` inside a per-account jail. */
  readonly confine?: (argv: readonly string[]) => string[]
  readonly spawn: (spec: SubprocessSpawnSpec) => SubprocessHandle
  readonly onSessionUpdate: (params: AcpSessionUpdateParams) => void
  readonly onPermissionRequest: (request: AcpPermissionRequest) => Promise<AcpPermissionResponse>
  readonly onExit?: (error: Error) => void
}

interface PendingRpc {
  readonly resolve: (result: unknown) => void
  readonly reject: (error: Error) => void
}

/** JSON-RPC 2.0 stdio client for one live `agy acp` subprocess. */
export class AcpClient {
  private readonly child: SubprocessHandle
  private readonly pending = new Map<number, PendingRpc>()
  private nextId = 1
  private lineBuffer = ''
  private closed = false
  private disposal: Promise<void> | undefined

  constructor(private readonly options: AcpClientOptions) {
    const argv = [options.binaryPath, 'acp']
    if (options.disableTelemetry !== false) argv.push('--disable-telemetry')
    if (options.dangerouslySkipPermissions === true) argv.push('--dangerously-skip-permissions')
    for (const dir of options.additionalDirectories ?? []) argv.push('--add-dir', dir)
    const launchArgv = options.confine === undefined ? argv : options.confine(argv)

    this.child = options.spawn({
      argv: launchArgv,
      cwd: options.cwd,
      stdio: { stdin: 'pipe', stdout: 'pipe', stderr: { maxBytes: 32_768 } },
      graceMs: options.graceMs,
      env: antigravityChildEnvironment(options.env, options.profileHome),
    })

    const stdout = this.child.stdout
    if (stdout === undefined) {
      throw new Error('llm-antigravity: agy acp started without a piped stdout stream')
    }
    stdout.setEncoding('utf8')
    stdout.on('data', (chunk: string) => { this.handleChunk(chunk) })
    stdout.on('error', (error: Error) => { this.failAll(error) })

    void this.child.done.then(
      (outcome) => {
        const stderr = this.child.collected.stderr?.readFrom(0).text.trim() ?? ''
        const detail = stderr.length > 0 ? `: ${stderr}` : ''
        const error = new Error(
          `Antigravity ACP server exited (code ${outcome.exitCode ?? 'null'}, signal ${outcome.signal ?? 'none'})${detail}`,
        )
        this.failAll(error)
      },
      (error: unknown) => {
        this.failAll(error instanceof Error ? error : new Error(String(error)))
      },
    )
  }

  /** Whether the underlying `agy acp` process is still live. */
  get alive(): boolean {
    return !this.closed && this.disposal === undefined
  }

  /**
   * Perform the ACP v1 `initialize` handshake.
   * @returns the agent's `initialize` result object; `{}` when it returns a non-object.
   */
  async initialize(): Promise<Record<string, unknown>> {
    const result = await this.request('initialize', {
      protocolVersion: 1,
      clientCapabilities: {},
      clientInfo: { name: 'aeven', version: '0.3.90-alpha' },
    })
    return (typeof result === 'object' && result !== null ? result : {}) as Record<string, unknown>
  }

  /**
   * Start a new ACP session in `cwd`.
   * @param cwd - session working directory.
   * @param mcpServers - MCP servers the agent connects to for this session.
   * @returns the new session id with its models, modes, and config options.
   */
  async newSession(cwd: string, mcpServers: readonly AcpMcpServer[] = []): Promise<AcpSessionResult> {
    return await this.request('session/new', { cwd, mcpServers }) as AcpSessionResult
  }

  /**
   * Resume an existing ACP session without replaying history.
   * @param sessionId - ACP session id from an earlier `session/new`.
   * @param cwd - session working directory.
   * @param mcpServers - MCP servers the agent connects to for this session.
   * @returns the resumed session with its models, modes, and config options.
   */
  async resumeSession(sessionId: string, cwd: string, mcpServers: readonly AcpMcpServer[] = []): Promise<AcpSessionResult> {
    return await this.request('session/resume', { sessionId, cwd, mcpServers }) as AcpSessionResult
  }

  /**
   * Close an active ACP session.
   * @param sessionId - ACP session id to close.
   */
  async closeSession(sessionId: string): Promise<void> {
    await this.request('session/close', { sessionId })
  }

  /**
   * Set the execution mode (`default`, `accept-edits`, `auto`, `plan`) on a session.
   * @param sessionId - ACP session id.
   * @param modeId - execution mode to apply.
   */
  async setMode(sessionId: string, modeId: AntigravityMode): Promise<void> {
    await this.request('session/set_mode', { sessionId, modeId })
  }

  /**
   * Set a config option (`model`, `thought_level`, `mode`) on a session.
   * @param sessionId - ACP session id.
   * @param configId - config option id from `session/new`.
   * @param value - option value id.
   */
  async setConfigOption(sessionId: string, configId: string, value: string): Promise<void> {
    await this.request('session/set_config_option', { sessionId, configId, value })
  }

  /**
   * Send a prompt turn to an ACP session and wait for the turn to settle.
   * @param sessionId - ACP session id.
   * @param prompt - text and image content blocks for the turn.
   * @returns the turn's stop reason when the agent reports a string one.
   */
  async prompt(sessionId: string, prompt: readonly AcpPromptBlock[]): Promise<AcpPromptResult> {
    const result = await this.request('session/prompt', { sessionId, prompt })
    if (typeof result !== 'object' || result === null) return {}
    const stopReason = (result as { stopReason?: unknown }).stopReason
    return typeof stopReason === 'string' ? { stopReason } : {}
  }

  /**
   * Cancel an in-flight prompt turn on an ACP session.
   * @param sessionId - ACP session id.
   */
  cancel(sessionId: string): void {
    this.notify('session/cancel', { sessionId })
  }

  /**
   * Send an RPC request to `agy acp` and await its response.
   * @param method - JSON-RPC method name.
   * @param params - request params; omitted from the message when `undefined`.
   * @returns the response `result`; rejects with {@link AcpRpcError} on a JSON-RPC error and with `Error` once the process is closed.
   */
  request(method: string, params?: unknown): Promise<unknown> {
    if (this.closed) {
      return Promise.reject(new Error(`Antigravity ACP server is closed (cannot call ${method}).`))
    }
    const id = this.nextId++
    const deferred = Promise.withResolvers<unknown>()
    this.pending.set(id, { resolve: deferred.resolve, reject: deferred.reject })
    this.writeJson({ jsonrpc: '2.0', id, method, ...params === undefined ? {} : { params } })
    return deferred.promise
  }

  /**
   * Send a JSON-RPC notification (no response expected); a no-op once the process is closed.
   * @param method - JSON-RPC method name.
   * @param params - notification params; omitted from the message when `undefined`.
   */
  notify(method: string, params?: unknown): void {
    if (this.closed) return
    this.writeJson({ jsonrpc: '2.0', method, ...params === undefined ? {} : { params } })
  }

  /** Terminate the `agy acp` subprocess tree and await exit. */
  dispose(): Promise<void> {
    if (this.disposal !== undefined) return this.disposal
    this.closed = true
    this.disposal = (async () => {
      try {
        this.child.stdin?.end()
      } catch {
        // Stdin may already be closed when the process exited first.
      }
      this.child.terminate()
      await this.child.done.catch(() => undefined)
      this.failAll(new Error('Antigravity ACP server was disposed.'))
    })()
    return this.disposal
  }

  private writeJson(payload: Record<string, unknown>): void {
    const stdin = this.child.stdin
    if (stdin === undefined || stdin.destroyed) return
    stdin.write(`${JSON.stringify(payload)}\n`)
  }

  private handleChunk(chunk: string): void {
    this.lineBuffer += chunk
    let nl = this.lineBuffer.indexOf('\n')
    while (nl >= 0) {
      const line = this.lineBuffer.slice(0, nl).trim()
      this.lineBuffer = this.lineBuffer.slice(nl + 1)
      if (line.length > 0) this.handleLine(line)
      nl = this.lineBuffer.indexOf('\n')
    }
  }

  private handleLine(line: string): void {
    let message: Record<string, unknown>
    try {
      const parsed: unknown = JSON.parse(line)
      if (typeof parsed !== 'object' || parsed === null) return
      message = parsed as Record<string, unknown>
    } catch {
      // Ignore non-JSON diagnostic lines on stdout if any appear.
      return
    }

    const id = message['id']
    const method = message['method']

    // Response to an outgoing request from Aeven
    if (typeof id === 'number' && typeof method !== 'string') {
      const pending = this.pending.get(id)
      if (pending === undefined) return
      this.pending.delete(id)
      const rawError = message['error']
      if (typeof rawError === 'object' && rawError !== null) {
        const error = rawError as { code?: unknown; message?: unknown; data?: unknown }
        const code = typeof error.code === 'number' ? error.code : -32000
        const text = typeof error.message === 'string' ? error.message : 'ACP request failed'
        pending.reject(new AcpRpcError(code, text, error.data))
      } else {
        pending.resolve(message['result'])
      }
      return
    }

    // Incoming notification from agy acp
    if (typeof method === 'string' && id === undefined) {
      if (method === 'session/update') {
        const rawParams = message['params']
        if (typeof rawParams === 'object' && rawParams !== null) {
          const params = rawParams as { sessionId?: unknown; update?: unknown }
          if (typeof params.sessionId === 'string' && typeof params.update === 'object' && params.update !== null) {
            this.options.onSessionUpdate({
              sessionId: params.sessionId,
              update: params.update as Record<string, unknown>,
            })
          }
        }
      }
      return
    }

    // Incoming agent -> client request (e.g., session/request_permission)
    if (typeof method === 'string' && (typeof id === 'number' || typeof id === 'string')) {
      void this.handleIncomingRequest(id, method, message['params'])
    }
  }

  private async handleIncomingRequest(id: number | string, method: string, params: unknown): Promise<void> {
    try {
      if (method === 'session/request_permission') {
        const response = await this.options.onPermissionRequest(params as AcpPermissionRequest)
        this.writeJson({ jsonrpc: '2.0', id, result: response })
        return
      }
      this.writeJson({
        jsonrpc: '2.0',
        id,
        error: { code: -32601, message: `Method not supported by Aeven ACP client: ${method}` },
      })
    } catch (error: unknown) {
      this.writeJson({
        jsonrpc: '2.0',
        id,
        error: { code: -32000, message: error instanceof Error ? error.message : String(error) },
      })
    }
  }

  private failAll(error: Error): void {
    const wasOpen = !this.closed
    this.closed = true
    for (const pending of this.pending.values()) pending.reject(error)
    this.pending.clear()
    if (wasOpen) this.options.onExit?.(error)
  }
}
