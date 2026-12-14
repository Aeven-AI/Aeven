/**
 * Aeven's own tools and connectors offered to each chat's Antigravity ACP
 * session through a local Streamable HTTP MCP server. Antigravity calls a
 * bridged tool through `call_mcp_tool` on the `aeven` server; the route
 * surfaces that call to the Aeven loop under the Aeven tool's own name, the
 * loop runs it through its normal tool and approval pipeline, and the logged
 * result answers Antigravity's MCP call.
 *
 * @module @aeven/llm-antigravity/bridge
 */

import { randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { chmod, mkdir, unlink } from 'node:fs/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { dirname } from 'node:path'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
  type Tool,
} from '@modelcontextprotocol/sdk/types.js'
import type { ToolResultBlock, ToolSchema } from '@aeven/llm'

/** MCP server name exposed to Antigravity ACP sessions. */
export const BRIDGE_SERVER = 'aeven'

/** Matches `aeven` or Antigravity's per-session hashed alias `aeven_<hex>` (e.g. `aeven_b640157f`). */
const BRIDGE_SERVER_PATTERN = /^aeven(?:_[0-9a-f]+)?$/iu

/** Matches `mcp__aeven__<tool>` or `mcp__aeven_<hex>__<tool>`. */
const BRIDGE_PREFIX_PATTERN = /^mcp__aeven(?:_[0-9a-f]+)?__(.+)$/iu

/** Instructions Antigravity shows the model for the Aeven bridge server. */
const BRIDGE_INSTRUCTIONS = 'These are the Æven app\'s own tools and connected accounts for this chat: '
  + 'the person\'s connected services (such as WhatsApp, Google Drive, Notion, Slack, or other mcp__* connectors), '
  + 'the app\'s skills (`skill`), the in-app browser beside the conversation (`preview_*`), '
  + 'the Files view beside it (`sidebar_files`), the to-do panel the person sees (`todo_write`), '
  + 'the chat\'s goal, questions to the person, and `tool_search`. '
  + 'Keep the chat\'s plan with `todo_write`. The app runs each call with its own permission checks.'

/** ACP HTTP MCP server descriptor passed to `session/new` and `session/resume`. */
export interface AcpHttpMcpServer {
  readonly type: 'http'
  readonly name: string
  readonly url: string
  readonly headers: ReadonlyArray<{ readonly name: string; readonly value: string }>
}

/** ACP stdio MCP server descriptor passed to `session/new` and `session/resume` inside network-isolated jails. */
export interface AcpStdioMcpServer {
  readonly name: string
  readonly command: string
  readonly args: readonly string[]
  readonly env: ReadonlyArray<{ readonly name: string; readonly value: string }>
}

/** Any ACP MCP server descriptor accepted by `agy acp`. */
export type AcpMcpServer = AcpHttpMcpServer | AcpStdioMcpServer

/**
 * Self-contained Node.js ESM relay script used inside `--unshare-net` jails:
 * reads newline-delimited JSON-RPC from stdin (MCP stdio transport), forwards
 * each request over a bind-mounted Unix domain socket to the Host's
 * {@link BridgeHost}, and writes JSON-RPC responses back to stdout.
 */
export const BRIDGE_STDIO_RELAY_SOURCE = `import { request } from 'node:http'
import { createInterface } from 'node:readline'

const socketPath = process.env.AEVEN_BRIDGE_SOCKET
const token = process.env.AEVEN_BRIDGE_TOKEN
if (!socketPath || !token) process.exit(1)

let sessionId
const rl = createInterface({ input: process.stdin, crlfDelay: Infinity })

function post(body) {
  return new Promise((resolve, reject) => {
    const headers = {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      authorization: 'Bearer ' + token,
      'content-length': Buffer.byteLength(body),
    }
    if (sessionId) headers['mcp-session-id'] = sessionId
    const req = request({ socketPath, path: '/mcp', method: 'POST', headers }, (res) => {
      const sid = res.headers['mcp-session-id']
      if (typeof sid === 'string' && sid.length > 0) sessionId = sid
      const chunks = []
      res.on('data', chunk => chunks.push(chunk))
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }))
    })
    req.on('error', reject)
    req.end(body)
  })
}

rl.on('line', (line) => {
  const trimmed = line.trim()
  if (trimmed.length === 0) return
  void post(trimmed).then(({ text }) => {
    const out = text.trim()
    if (out.length > 0) process.stdout.write(out + '\\n')
  }, (err) => {
    try {
      const parsed = JSON.parse(trimmed)
      if (parsed && parsed.id !== undefined) {
        process.stdout.write(JSON.stringify({
          jsonrpc: '2.0',
          id: parsed.id,
          error: { code: -32000, message: err instanceof Error ? err.message : String(err) },
        }) + '\\n')
      }
    } catch {
      // Ignore malformed input lines.
    }
  })
})
`

/** A bridged Aeven tool call unwrapped from an Antigravity ACP `tool_call` payload. */
export interface UnwrappedBridgeCall {
  readonly name: string
  readonly args: Record<string, unknown>
}

/** Renders one logged Aeven tool result as the MCP result Antigravity receives. */
export type BridgeResultRenderer = (block: ToolResultBlock, signal: AbortSignal) => Promise<CallToolResult>

/**
 * Unwrap an Antigravity ACP tool call if it targets the Aeven MCP bridge.
 * Handles `call_mcp_tool({ ServerName: 'aeven' | 'aeven_<hex>', ToolName, Arguments })`,
 * permission payloads where `name` is omitted but `rawInput` carries that bridge envelope,
 * and direct `mcp__aeven__<tool>` / `mcp__aeven_<hex>__<tool>` names.
 * @param name - the ACP tool call name (empty string when omitted on a permission request).
 * @param input - the ACP tool call raw input / arguments.
 * @returns the unwrapped Aeven tool name and arguments, or `undefined` for Antigravity's own tools.
 */
export function unwrapBridgeCall(name: string, input: unknown): UnwrappedBridgeCall | undefined {
  if ((name === 'call_mcp_tool' || name === '') && typeof input === 'object' && input !== null) {
    const record = input as Record<string, unknown>
    const serverName = record['ServerName']
    if (typeof serverName !== 'string' || !BRIDGE_SERVER_PATTERN.test(serverName)) return undefined
    const toolName = record['ToolName']
    if (typeof toolName !== 'string' || toolName.length === 0) return undefined
    const rawArgs = record['Arguments']
    const args = typeof rawArgs === 'object' && rawArgs !== null && !Array.isArray(rawArgs)
      ? rawArgs as Record<string, unknown>
      : {}
    return { name: toolName, args }
  }
  const prefixed = BRIDGE_PREFIX_PATTERN.exec(name)
  if (prefixed !== null) {
    // oxlint-disable-next-line typescript/no-non-null-assertion -- capture group 1 exists on match
    const toolName = prefixed[1]!
    const args = typeof input === 'object' && input !== null && !Array.isArray(input)
      ? input as Record<string, unknown>
      : {}
    return { name: toolName, args }
  }
  return undefined
}

/* jscpd:ignore-start -- parallel to llm-claude-code: sibling agent-CLI providers keep symmetric MCP tool listing shapes. */
function listed(tool: ToolSchema): Tool {
  return {
    name: tool.name,
    description: tool.description,
    inputSchema: { ...tool.parameters, type: 'object' },
  }
}

function failed(text: string): CallToolResult {
  return { content: [{ type: 'text', text }], isError: true }
}
/* jscpd:ignore-end */

function stableArgsKey(args: unknown): string {
  try {
    return JSON.stringify(args ?? {})
  } catch {
    return ''
  }
}

function bearerMatches(header: string | undefined, expected: string): boolean {
  if (header === undefined || !header.startsWith('Bearer ')) return false
  const actual = Buffer.from(header.slice('Bearer '.length), 'utf8')
  const target = Buffer.from(expected, 'utf8')
  return actual.length === target.length && timingSafeEqual(actual, target)
}

/**
 * Answer 500 with the error message when request handling rejects before headers were sent.
 * @param handling - the request handler's settlement.
 * @param res - the request's response.
 */
function answerFailure(handling: Promise<void>, res: ServerResponse): void {
  void handling.catch((error: unknown) => {
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        error: error instanceof Error ? error.message : String(error),
      }))
    }
  })
}

async function readJsonBody(req: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  for await (const chunk of req) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : Buffer.from(chunk as Uint8Array))
  }
  if (chunks.length === 0) return undefined
  return JSON.parse(Buffer.concat(chunks).toString('utf8'))
}

interface ExpectedCall {
  readonly callId: string
  readonly toolName: string
  readonly argsKey: string
  claimed: boolean
  settled: boolean
}

interface WaitingMcpCall {
  readonly toolName: string
  readonly argsKey: string
  readonly resolve: (callId: string) => void
  readonly reject: (error: Error) => void
}

interface McpHttpSession {
  readonly mcp: McpServer
  readonly transport: StreamableHTTPServerTransport
}

/** One chat's tool bridge: offered Aeven tools, call matching, and result settlement. */
export class ToolBridge {
  private tools: readonly ToolSchema[] = []
  private readonly expected: ExpectedCall[] = []
  private readonly waiters: WaitingMcpCall[] = []
  private readonly results = new Map<string, PromiseWithResolvers<ToolResultBlock>>()
  private readonly mcpSessions = new Map<string, McpHttpSession>()
  private closed: Error | undefined

  /**
   * @param render - renders a logged Aeven tool result as the MCP result Antigravity receives.
   */
  constructor(private readonly render: BridgeResultRenderer) {}

  /** Names of the tools currently offered. */
  get offered(): ReadonlySet<string> {
    return new Set(this.tools.map(tool => tool.name))
  }

  /**
   * Replace the offered tools for this chat.
   * @param tools - the Aeven tools to offer through the bridge.
   */
  offer(tools: readonly ToolSchema[]): void {
    this.tools = tools
  }

  /**
   * Record a bridged call emitted by Antigravity so its Aeven `tool/result`
   * can be routed back to the matching HTTP MCP `tools/call` request.
   * @param callId - the ACP `toolCallId`.
   * @param toolName - the unwrapped Aeven tool name.
   * @param args - the unwrapped Aeven tool arguments.
   */
  expect(callId: string, toolName: string, args: unknown): void {
    if (this.closed !== undefined) return
    const argsKey = stableArgsKey(args)
    const waiterIndex = this.findMatchIndex(this.waiters, toolName, argsKey)
    if (waiterIndex >= 0) {
      const [waiter] = this.waiters.splice(waiterIndex, 1)
      this.expected.push({ callId, toolName, argsKey, claimed: true, settled: false })
      waiter?.resolve(callId)
      return
    }
    this.expected.push({ callId, toolName, argsKey, claimed: false, settled: false })
  }

  /**
   * Deliver the result the Aeven loop logged for a call; results of calls the
   * bridge does not expect are ignored.
   * @param callId - the call's tool-call id.
   * @param block - the logged tool result.
   */
  settle(callId: string, block: ToolResultBlock): void {
    const index = this.expected.findIndex(entry => entry.callId === callId && !entry.settled)
    if (index < 0) return
    // oxlint-disable-next-line typescript/no-non-null-assertion -- bounded by index >= 0
    const entry = this.expected[index]!
    entry.settled = true
    if (entry.claimed) this.expected.splice(index, 1)
    this.result(callId).resolve(block)
  }

  /**
   * Fail every waiting call and close active MCP HTTP sessions; later calls fail at once.
   * @param error - why the bridge closed.
   */
  close(error: Error): void {
    if (this.closed !== undefined) return
    this.closed = error
    this.expected.length = 0
    for (const waiter of this.waiters.splice(0)) waiter.reject(error)
    for (const pending of this.results.values()) pending.reject(error)
    this.results.clear()
    for (const session of this.mcpSessions.values()) {
      void session.transport.close().catch(() => undefined)
      void session.mcp.close().catch(() => undefined)
    }
    this.mcpSessions.clear()
  }

  /**
   * Handle one authenticated HTTP request addressed to this chat's bridge endpoint.
   * Answers 410 after {@link close}, 405 for methods other than POST and session DELETE.
   * @param req - incoming MCP Streamable HTTP request.
   * @param res - response the MCP transport writes to.
   */
  async handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    if (this.closed !== undefined) {
      res.writeHead(410, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: this.closed.message }))
      return
    }
    const sid = typeof req.headers['mcp-session-id'] === 'string' ? req.headers['mcp-session-id'] : undefined
    if (req.method === 'DELETE' && sid !== undefined) {
      const existing = this.mcpSessions.get(sid)
      if (existing !== undefined) {
        this.mcpSessions.delete(sid)
        await existing.transport.handleRequest(req, res)
        await existing.mcp.close().catch(() => undefined)
        return
      }
      res.writeHead(404).end()
      return
    }
    if (req.method !== 'POST') {
      res.writeHead(405).end()
      return
    }
    let body: unknown
    try {
      body = await readJsonBody(req)
    } catch {
      res.writeHead(400, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        jsonrpc: '2.0',
        error: { code: -32700, message: 'Parse error' },
        id: null,
      }))
      return
    }
    if (sid !== undefined) {
      const existing = this.mcpSessions.get(sid)
      if (existing !== undefined) {
        await existing.transport.handleRequest(req, res, body)
        return
      }
      res.writeHead(404, { 'Content-Type': 'application/json' }).end(JSON.stringify({
        jsonrpc: '2.0',
        error: { code: -32000, message: 'Session not found' },
        id: null,
      }))
      return
    }
    /* jscpd:ignore-start -- parallel to llm-claude-code: sibling agent-CLI providers keep symmetric MCP server setup. */
    const mcp = new McpServer(
      { name: BRIDGE_SERVER, version: '1.0.0' },
      { capabilities: { tools: { listChanged: true } }, instructions: BRIDGE_INSTRUCTIONS },
    )
    mcp.server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: this.tools.map(listed) }))
    mcp.server.setRequestHandler(CallToolRequestSchema, (request, extra) =>
      this.call(request.params.name, request.params.arguments, extra.signal))
    /* jscpd:ignore-end */
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      enableJsonResponse: true,
      onsessioninitialized: (sessionId) => {
        this.mcpSessions.set(sessionId, { mcp, transport })
      },
    })
    transport.onclose = () => {
      if (transport.sessionId !== undefined) this.mcpSessions.delete(transport.sessionId)
    }
    await mcp.connect(transport)
    await transport.handleRequest(req, res, body)
  }

  /**
   * Wait for the Aeven loop to run and log the result of one bridged MCP tool call.
   * @param toolName - the Aeven tool name requested over MCP.
   * @param args - the tool arguments requested over MCP.
   * @param signal - aborts the wait if the HTTP request is cancelled.
   * @returns the MCP `CallToolResult` returned to Antigravity.
   */
  async call(toolName: string, args: unknown, signal: AbortSignal): Promise<CallToolResult> {
    if (this.closed !== undefined) return failed(this.closed.message)
    const aborted = Promise.withResolvers<never>()
    const onAbort = (): void => {
      aborted.reject(signal.reason instanceof Error ? signal.reason : new Error('Tool call aborted.'))
    }
    if (signal.aborted) return failed('Tool call aborted.')
    signal.addEventListener('abort', onAbort, { once: true })
    let callId: string | undefined
    /* jscpd:ignore-start -- parallel to llm-claude-code: sibling agent-CLI providers keep symmetric bridged-call settlement. */
    try {
      callId = await Promise.race([this.claimCallId(toolName, args), aborted.promise])
      const pending = this.result(callId)
      const block = await Promise.race([pending.promise, aborted.promise])
      return await this.render(block, signal)
    } catch (error: unknown) {
      return failed(error instanceof Error ? error.message : String(error))
    } finally {
      signal.removeEventListener('abort', onAbort)
      if (callId !== undefined) this.results.delete(callId)
    }
    /* jscpd:ignore-end */
  }

  private claimCallId(toolName: string, args: unknown): Promise<string> {
    const argsKey = stableArgsKey(args)
    const unclaimed = this.expected.filter(entry => !entry.claimed)
    const matchIndex = this.findMatchIndex(unclaimed, toolName, argsKey)
    if (matchIndex >= 0) {
      // oxlint-disable-next-line typescript/no-non-null-assertion -- bounded by matchIndex >= 0
      const entry = unclaimed[matchIndex]!
      entry.claimed = true
      if (entry.settled) {
        const index = this.expected.indexOf(entry)
        if (index >= 0) this.expected.splice(index, 1)
      }
      return Promise.resolve(entry.callId)
    }
    return new Promise<string>((resolve, reject) => {
      this.waiters.push({ toolName, argsKey, resolve, reject })
    })
  }

  private findMatchIndex(
    list: ReadonlyArray<{ readonly toolName: string; readonly argsKey: string }>,
    toolName: string,
    argsKey: string,
  ): number {
    const exact = list.findIndex(entry => entry.toolName === toolName && entry.argsKey === argsKey)
    if (exact >= 0) return exact
    return list.findIndex(entry => entry.toolName === toolName)
  }

  private result(callId: string): PromiseWithResolvers<ToolResultBlock> {
    let pending = this.results.get(callId)
    if (pending === undefined) {
      pending = Promise.withResolvers<ToolResultBlock>()
      this.results.set(callId, pending)
    }
    return pending
  }
}

interface MountedBridge {
  readonly bridge: ToolBridge
  readonly secret: string
}

/**
 * Shared loopback HTTP host for one Antigravity runtime. Binds a single
 * `127.0.0.1` ephemeral port lazily and routes each chat's `/mcp/<routeId>`
 * endpoint (guarded by a per-chat bearer token) to its {@link ToolBridge}.
 */
export class BridgeHost {
  private server: Server | undefined
  private port: number | undefined
  private listening: Promise<number> | undefined
  private readonly routes = new Map<string, MountedBridge>()
  private readonly unixServers = new Set<() => Promise<void>>()

  /**
   * Register one chat's bridge over loopback HTTP and return its ACP server descriptor.
   * @param bridge - the chat's tool bridge.
   * @returns the MCP server spec to pass to `session/new` / `session/resume` and an unmount disposer.
   */
  async mount(bridge: ToolBridge): Promise<{ readonly server: AcpMcpServer; readonly unmount: () => void }> {
    const port = await this.ensureListening()
    const routeId = randomUUID()
    const secret = randomBytes(24).toString('base64url')
    this.routes.set(routeId, { bridge, secret })
    return {
      server: {
        type: 'http',
        name: BRIDGE_SERVER,
        url: `http://127.0.0.1:${port}/mcp/${routeId}`,
        headers: [{ name: 'Authorization', value: `Bearer ${secret}` }],
      },
      unmount: () => {
        this.routes.delete(routeId)
      },
    }
  }

  /**
   * Register one chat's bridge over a per-chat Unix domain socket inside the
   * account's jail-visible directory and return an ACP stdio MCP server spec
   * that relays stdio traffic over that socket (works inside `--unshare-net` jails).
   * @param bridge - the chat's tool bridge.
   * @param socketPath - host path where the Unix domain socket will be created.
   * @param relayScriptPath - path to `aeven-mcp-relay.mjs` visible inside the jail.
   * @param nodePath - Node.js executable visible inside the jail (defaults to `/usr/bin/node`).
   * @returns the stdio MCP server spec and an unmount disposer.
   */
  async mountUnixSocket(
    bridge: ToolBridge,
    socketPath: string,
    relayScriptPath: string,
    nodePath = '/usr/bin/node',
  ): Promise<{ readonly server: AcpMcpServer; readonly unmount: () => void }> {
    await mkdir(dirname(socketPath), { recursive: true })
    await unlink(socketPath).catch(() => undefined)
    const secret = randomBytes(24).toString('base64url')
    const unixServer = createServer((req, res) => {
      if (!bearerMatches(req.headers.authorization, secret)) {
        res.writeHead(401).end()
        return
      }
      answerFailure(bridge.handleHttp(req, res), res)
    })
    await new Promise<void>((resolve, reject) => {
      unixServer.once('error', reject)
      unixServer.listen(socketPath, () => {
        unixServer.off('error', reject)
        resolve()
      })
    })
    // Allow the sandbox user in the shared group to connect to this account's socket.
    await chmod(socketPath, 0o660).catch(() => undefined)

    let closed = false
    const cleanup = async (): Promise<void> => {
      if (closed) return
      closed = true
      this.unixServers.delete(cleanup)
      await new Promise<void>((resolve) => { unixServer.close(() => { resolve() }) })
      await unlink(socketPath).catch(() => undefined)
    }
    this.unixServers.add(cleanup)

    return {
      server: {
        name: BRIDGE_SERVER,
        command: nodePath,
        args: [relayScriptPath],
        env: [
          { name: 'AEVEN_BRIDGE_SOCKET', value: socketPath },
          { name: 'AEVEN_BRIDGE_TOKEN', value: secret },
        ],
      },
      unmount: () => { void cleanup() },
    }
  }

  /** Shut down the loopback HTTP server and every Unix socket bridge. */
  async dispose(): Promise<void> {
    this.routes.clear()
    await Promise.all([...this.unixServers].map(fn => fn()))
    const server = this.server
    this.server = undefined
    this.port = undefined
    this.listening = undefined
    if (server === undefined) return
    await new Promise<void>((resolve) => {
      server.close(() => { resolve() })
    })
  }

  private ensureListening(): Promise<number> {
    if (this.port !== undefined) return Promise.resolve(this.port)
    if (this.listening !== undefined) return this.listening
    this.listening = new Promise<number>((resolve, reject) => {
      const server = createServer((req, res) => {
        answerFailure(this.dispatch(req, res), res)
      })
      server.once('error', (error) => {
        this.listening = undefined
        reject(error)
      })
      server.listen(0, '127.0.0.1', () => {
        const address = server.address() as AddressInfo | null
        if (address === null) {
          server.close()
          this.listening = undefined
          reject(new Error('llm-antigravity: bridge HTTP server bound without an address'))
          return
        }
        this.server = server
        this.port = address.port
        resolve(address.port)
      })
    })
    return this.listening
  }

  private async dispatch(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const pathname = (req.url ?? '').split('?')[0] ?? ''
    const match = /^\/mcp\/([^/]+)$/u.exec(pathname)
    if (match === null) {
      res.writeHead(404).end()
      return
    }
    // oxlint-disable-next-line typescript/no-non-null-assertion -- capture group 1 exists on match
    const mounted = this.routes.get(match[1]!)
    if (mounted === undefined) {
      res.writeHead(404).end()
      return
    }
    if (!bearerMatches(req.headers.authorization, mounted.secret)) {
      res.writeHead(401).end()
      return
    }
    await mounted.bridge.handleHttp(req, res)
  }
}
