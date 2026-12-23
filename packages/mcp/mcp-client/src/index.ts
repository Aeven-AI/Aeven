/**
 * MCP client bridge plugin: connects to an external MCP server and registers
 * its tools on `ctx.tools` under server-qualified public names
 * (`mcp__<serverName>__<rawName>`). Each plugin instance connects to one MCP
 * server; load multiple instances in `cordis.yml` for multiple servers.
 *
 * Namespace plugin (named exports, no default export). Lifecycle is
 * effect-scoped: disposal disconnects from the server, unregisters all tools,
 * and releases the `serverName` namespace reservation. HMR hot-swaps by
 * disposing the old instance and creating a new one; identical `serverName`
 * reproduces identical public tool names.
 *
 * @module @aeven/mcp-client
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { scopeOf } from '@aeven/scope'
import { MAX_TIMER_DELAY_MS } from '@aeven/timeout'
import { RECONNECT_DEFAULTS, resolveReconnectPolicy, startConnection } from './connection.ts'
import type { ConnectionStatus, ReconnectConfig } from './connection.ts'
import type { McpServerReport } from './types.ts'
// Side-effect type import: declaration-merges `ctx.tools` onto Context.
import type {} from '@aeven/tools'

export type { McpResult } from './tools.ts'
export { publicToolName } from './tools.ts'
export type { ConnectionState, ConnectionStatus, ReconnectConfig, ResolvedReconnectPolicy } from './connection.ts'
export type { McpServerReport } from './types.ts'

/** Cordis plugin name used by loader diagnostics. */
export const name = 'mcp-client'

/** Services required by this plugin. */
export const inject = ['tools']

/** Default timeout for individual MCP tool calls (ms). */
const DEFAULT_TOOL_CALL_TIMEOUT_MS = 60_000

/** Valid `serverName`, kept below the public tool-name budget. */
const SERVER_NAME_PATTERN = /^[A-Za-z0-9_-]{1,32}$/

/**
 * Live `serverName` reservations per registration scope. Agent-scoped MCP
 * servers may reuse a namespace in another Agent, while global instances and
 * duplicates inside one Agent remain mutually exclusive.
 */
const activeServerNames = new WeakMap<object, Set<string>>()

// ---- Config ----

/** Config for connecting to an MCP server via a spawned child process over stdio. */
export interface StdioConfig {
  /** Selects child-process stdio transport. */
  transport: 'stdio'
  /**
   * Stable local namespace for this server's model-facing tool names
   * (`mcp__<serverName>__<rawName>`). Must match `[A-Za-z0-9_-]{1,32}` and be
   * unique across live mcp-client instances.
   */
  serverName: string
  /** What the server's tools act on, for the model's tool index (`Chrome the user can see`); omission shows the server name. */
  title?: string
  /** Executable used to start the server. */
  command: string
  /** Arguments passed directly, without shell interpolation. */
  args: string[]
  /** Extra env vars merged on top of scrubbed ambient env. */
  env: Record<string, string>
  /** Working directory for the child process. */
  cwd: string
  /**
   * Start the server through the mounted subprocess provider (`ctx.subprocess`), which owns how it starts and ends its
   * whole process tree. Absent or false, the MCP SDK forks the Host for it, which holds the event loop of a large Host
   * for tens of milliseconds per server. On, a missing provider fails the connection.
   */
  managedProcess?: boolean
  /** Raw MCP tool names admitted to the registry; omission admits every discovered tool. */
  allowedTools?: string[]
  /** Per-tool-call timeout in milliseconds. */
  toolCallTimeoutMs: number
  /**
   * A note appended to a tool's result, by raw tool name: `{arg}` is replaced by that call argument and
   * `{arg|fallback}` by the argument or, when it is absent or empty, the fallback. For a tool whose result covers
   * only the range it was asked for, the note says which range, so the result cannot be read as wider than it is.
   */
  resultNotes?: Record<string, string>
  /**
   * Type long or multi-line `fill` / `fill_form` text values with keystrokes. chrome-devtools-mcp only: its fill
   * assigns a value of 100 characters or more to the element directly, which a framework-controlled field (React,
   * HubSpot forms) drops on its next render, and types a shorter one with a plain Enter per line break, which sends a
   * chat message or submits a form. On, each such value is sent as `click`, select-all `press_key`, then `type_text`
   * per line with a `Shift+Enter` `press_key` between lines; other values and elements keep the single fill call.
   * Absent or false sends every call unchanged.
   */
  fillByTyping?: boolean
  /** Fail plugin activation when the initial connection or tool synchronization fails. */
  failOnStartupError: boolean
  /**
   * Hold plugin activation until the initial connection and tool discovery settle. Off, the plugin activates at
   * once and the server's tools register when it connects, so a slow server does not delay its tree's readiness;
   * `failOnStartupError` then cannot apply and is refused at load. Absent waits.
   */
  awaitStartup?: boolean
  /** Automatic reconnect policy after a lost connection; omission uses the defaults. */
  reconnect?: ReconnectConfig
}

/** Config for connecting to an MCP server over Streamable HTTP (SSE). */
export interface StreamableHttpConfig {
  /** Selects Streamable HTTP transport. */
  transport: 'streamable-http'
  /**
   * Stable local namespace for this server's model-facing tool names
   * (`mcp__<serverName>__<rawName>`). Must match `[A-Za-z0-9_-]{1,32}` and be
   * unique across live mcp-client instances.
   */
  serverName: string
  /** What the server's tools act on, for the model's tool index (`Chrome the user can see`); omission shows the server name. */
  title?: string
  /** MCP endpoint URL. */
  url: string
  /** Additional headers attached to MCP requests. */
  headers: Record<string, string>
  /** Per-tool-call timeout in milliseconds. */
  toolCallTimeoutMs: number
  /**
   * A note appended to a tool's result, by raw tool name: `{arg}` is replaced by that call argument and
   * `{arg|fallback}` by the argument or, when it is absent or empty, the fallback. For a tool whose result covers
   * only the range it was asked for, the note says which range, so the result cannot be read as wider than it is.
   */
  resultNotes?: Record<string, string>
  /**
   * Type long or multi-line `fill` / `fill_form` text values with keystrokes. chrome-devtools-mcp only: its fill
   * assigns a value of 100 characters or more to the element directly, which a framework-controlled field (React,
   * HubSpot forms) drops on its next render, and types a shorter one with a plain Enter per line break, which sends a
   * chat message or submits a form. On, each such value is sent as `click`, select-all `press_key`, then `type_text`
   * per line with a `Shift+Enter` `press_key` between lines; other values and elements keep the single fill call.
   * Absent or false sends every call unchanged.
   */
  fillByTyping?: boolean
  /** Fail plugin activation when the initial connection or tool synchronization fails. */
  failOnStartupError: boolean
  /**
   * Hold plugin activation until the initial connection and tool discovery settle. Off, the plugin activates at
   * once and the server's tools register when it connects, so a slow server does not delay its tree's readiness;
   * `failOnStartupError` then cannot apply and is refused at load. Absent waits.
   */
  awaitStartup?: boolean
  /** Automatic reconnect policy after a lost connection; omission uses the defaults. */
  reconnect?: ReconnectConfig
}

/** Configuration for one stdio or Streamable HTTP MCP server. */
export type Config = StdioConfig | StreamableHttpConfig

type StdioConfigInput = Omit<StdioConfig, 'args' | 'env' | 'cwd' | 'toolCallTimeoutMs' | 'failOnStartupError' | 'awaitStartup'>
  & Partial<Pick<StdioConfig, 'args' | 'env' | 'cwd' | 'toolCallTimeoutMs' | 'failOnStartupError' | 'awaitStartup'>>
type StreamableHttpConfigInput = Omit<StreamableHttpConfig, 'headers' | 'toolCallTimeoutMs' | 'failOnStartupError' | 'awaitStartup'>
  & Partial<Pick<StreamableHttpConfig, 'headers' | 'toolCallTimeoutMs' | 'failOnStartupError' | 'awaitStartup'>>
type ConfigInput = StdioConfigInput | StreamableHttpConfigInput

const Reconnect: z<ReconnectConfig> = z.object({
  enabled: z.boolean().default(RECONNECT_DEFAULTS.enabled),
  initialDelayMs: z.number().min(1).max(MAX_TIMER_DELAY_MS).default(RECONNECT_DEFAULTS.initialDelayMs),
  maxDelayMs: z.number().min(1).max(MAX_TIMER_DELAY_MS).default(RECONNECT_DEFAULTS.maxDelayMs),
  maxAttempts: z.number().step(1).min(1).max(Number.MAX_SAFE_INTEGER).default(RECONNECT_DEFAULTS.maxAttempts),
})

/** Fields both transports accept, after each transport's own connection fields. */
const serverFields = {
  toolCallTimeoutMs: z.number().default(DEFAULT_TOOL_CALL_TIMEOUT_MS),
  resultNotes: z.dict(String).default(undefined as unknown as Record<string, string>),
  fillByTyping: z.boolean().default(false),
  failOnStartupError: z.boolean().default(false),
  awaitStartup: z.boolean().default(true),
  reconnect: Reconnect,
}

export const Config = z.union([
  z.object({
    transport: z.const('stdio'),
    serverName: z.string().required().pattern(SERVER_NAME_PATTERN),
    title: z.string(),
    command: z.string().required(),
    args: z.array(String).default([]),
    env: z.dict(String).default({}),
    cwd: z.string().default(''),
    managedProcess: z.boolean().default(false),
    // Omitted must stay absent: a schemastery array otherwise defaults to [], which admits no tool.
    allowedTools: z.array(String).default(undefined as unknown as string[]),
    ...serverFields,
  }),
  z.object({
    transport: z.const('streamable-http'),
    serverName: z.string().required().pattern(SERVER_NAME_PATTERN),
    title: z.string(),
    url: z.string().required(),
    headers: z.dict(String).default({}),
    ...serverFields,
  }),
]) as unknown as z<ConfigInput, Config>

// ---- Plugin apply ----

/**
 * Connect one MCP server and, with `awaitStartup` (the default), publish its initial tool generation before activation.
 * This entry remains explicitly `async`: Cordis treats a prototype-bearing
 * ordinary function as a constructor, whose returned Promise is not startup work.
 * @param ctx - plugin context carrying the tool registry.
 * @param config - resolved transport and server namespace configuration.
 * @returns startup readiness: after connection and initial tool discovery settle, or at once without `awaitStartup`.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  // Fail loud at load: reconnect misconfiguration (including programmatic
  // construction that bypassed Schemastery) rejects THIS instance before any
  // effect registers.
  const reconnect = resolveReconnectPolicy(config.reconnect, `mcp-client(${config.serverName}): reconnect`)
  if (config.awaitStartup === false && config.failOnStartupError) {
    throw new Error(`mcp-client(${config.serverName}): failOnStartupError needs awaitStartup, because an activation that does not wait cannot fail on the connection`)
  }

  // Reserve the namespace next: a duplicate `serverName` fails THIS instance
  // at load with an actionable error and leaves the earlier instance intact.
  ctx.effect(() => {
    const owner = scopeOf(ctx) ?? ctx.root
    let names = activeServerNames.get(owner)
    if (!names) {
      names = new Set()
      activeServerNames.set(owner, names)
    }
    if (names.has(config.serverName)) {
      throw new Error(
        `mcp-client: serverName "${config.serverName}" is already in use by another mcp-client instance — pick a unique serverName in cordis.yml`,
      )
    }
    names.add(config.serverName)
    return () => void names.delete(config.serverName)
  }, 'mcp-client.serverName')

  // The supervisor owns the client/transport generations, the reconnect
  // loop, and the live tool registrations; disposal stops reconnection,
  // quiesces in-flight work, and unregisters the current generation.
  const connection = startConnection(ctx, config, reconnect)

  ctx.effect(() => {
    return () => connection.dispose()
  }, 'mcp-client.connection')

  // Report this server to whoever lists the agent's tool sources. Registered
  // through this plugin's context, so a server mounted in an agent scope
  // answers only for that agent.
  ctx.on('mcp/servers', async (_request, next) => {
    const reports = await next()
    const report = (status: ConnectionStatus, instructions: string | undefined): McpServerReport => ({
      serverName: config.serverName,
      toolPrefix: `mcp__${config.serverName}__`,
      ...config.title === undefined ? {} : { title: config.title },
      ...instructions === undefined ? {} : { instructions },
      ...status,
      restart: () => connection.restart(),
    })
    return [...reports, report(connection.status(), connection.instructions())]
  })

  // Block plugin activation on the initial connection + tool discovery so
  // Cordis consumers observe the tools immediately after the fiber activates.
  // When failOnStartupError is true, a failed initial attempt rejects the
  // fiber (Cordis rolls it back); otherwise the error is logged and the
  // supervisor enters its reconnect loop. With awaitStartup off the tools
  // register when the connection lands.
  if (config.awaitStartup === false) return
  const outcome = await connection.ready
  if (outcome.error !== undefined && config.failOnStartupError) {
    throw new Error(`mcp-client(${config.serverName}): initial connection or tool synchronization failed`, { cause: outcome.error })
  }
}
