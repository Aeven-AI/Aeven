/**
 * @aeven/host-webserver — node:http route registration with optional
 * gzip, index injection, and one fallback seat. It knows no harness concepts
 * and serves no files; the composing application owns dist serving. Electron
 * uses file:// plus IPC instead, and this package never prints the URL.
 * Route handlers retain direct response ownership.
 */

import { createServer } from 'node:http'
import type { IncomingMessage, ServerResponse, Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { Duplex } from 'node:stream'
import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import compressionMiddleware from 'compression'
import Negotiator from 'negotiator'
import { renderIndexInjections, type IndexInjection } from './injections.ts'

export { renderIndexInjections } from './injections.ts'
export { isLoopbackHost, requestOrigin, sameDeploymentUrl, sameHostLoopbackUrl } from './origin.ts'
export type { IndexInjection, IndexInjectionPlacement } from './injections.ts'

/** The headers of the page request an index render answers. */
export interface IndexRequest {
  readonly headers: Readonly<Record<string, string | readonly string[] | undefined>>
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    webServer: WebServer
  }
  interface Events {
    /**
     * Collect the structured index injection table. Emitted on every index
     * render and every worker boot-payload request; listeners push their
     * current rows, so a row's data is read fresh at emit time.
     * @param table - Mutable row table; listeners append in activation order.
     * @param origin - Origin the request was addressed to, absent when the
     * emission has no request (a worker boot payload) or it states no host.
     * @param request - The page request's headers, absent when the emission
     * has no request; a subscriber that shows the reader's own preference
     * identifies the reader from them.
     * @mode emit
     */
    'webserver/index-inject'(table: IndexInjection[], origin?: string, request?: IndexRequest): void
  }
}

/** Route match kind: 'exact' matches the pathname verbatim; 'prefix' p matches p and p/<anything>. */
export type WebRouteKind = 'exact' | 'prefix'

/** One named route registration. */
export interface WebRoute {
  kind: WebRouteKind
  /** Absolute pathname, no trailing slash. */
  path: string
  /** Owns the full response lifecycle (may hold the response open, e.g. SSE). */
  handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>
}

/** One registration that answers every request addressed to the host names it claims, before any path route. */
export interface WebHostRoute {
  /**
   * Whether this route answers a request's host name.
   * @param hostname - the request's `Host` header without its port, lowercased.
   * @returns true to claim the request.
   */
  claims: (hostname: string) => boolean
  /** Owns the full response lifecycle of every request it claims, whatever its path. */
  handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>
  /**
   * Owns every HTTP upgrade addressed to a host name it claims, whatever its path. Absent, such an upgrade is
   * refused; the path upgrade routes never answer a claimed name.
   */
  upgrade?: (req: IncomingMessage, socket: Duplex, head: Buffer) => void | Promise<void>
}

/** One exact-path HTTP upgrade registration. */
export interface WebUpgradeRoute {
  /** Absolute pathname, no trailing slash. */
  path: string
  /** Owns protocol negotiation and the upgraded socket after dispatch. */
  handler: (req: IncomingMessage, socket: Duplex, head: Buffer) => void | Promise<void>
}

/** Web server listen and response-compression config. */
export interface Config {
  /** Listen host; the two supported values are loopback and all-interfaces. */
  host: '127.0.0.1' | '0.0.0.0'
  /** Listen port; zero requests an OS-assigned port. */
  port: number
  /**
   * What happens when another process already holds `port`: `fail` rejects
   * activation, `os-assigned` listens on a port the OS picks and reports it
   * through {@link WebServer.port}. @default 'fail'
   */
  portInUse?: 'fail' | 'os-assigned'
  /** Response compression for socket-backed HTTP requests. @default 'none' */
  compression?: 'none' | 'gzip'
  /** Gzip DEFLATE level from 0 through 9. @default 1 */
  compressionLevel?: number
  /** Minimum known response length eligible for gzip; unknown-length streams are eligible. @default 1024 */
  compressionThresholdBytes?: number
  /**
   * How long an idle keep-alive connection stays open for its next request, in milliseconds. Behind a reverse proxy
   * that pools connections to this server, it must exceed the proxy's idle timeout for those connections, so the
   * proxy always closes an idle connection first; a connection this server closes while the proxy sends a request on
   * it answers that request with a reset, which the proxy reports as 502. @default 5000
   */
  keepAliveTimeoutMs?: number
}

const DEFAULT_COMPRESSION = 'none' as const
const DEFAULT_PORT_IN_USE = 'fail' as const
const DEFAULT_COMPRESSION_LEVEL = 1
const DEFAULT_COMPRESSION_THRESHOLD_BYTES = 1024
/** Node's own idle keep-alive timeout. */
const DEFAULT_KEEP_ALIVE_TIMEOUT_MS = 5000

interface ResolvedConfig extends Config {
  portInUse: 'fail' | 'os-assigned'
  compression: 'none' | 'gzip'
  compressionLevel: number
  compressionThresholdBytes: number
  keepAliveTimeoutMs: number
}

type NodeMiddleware = (
  req: IncomingMessage,
  res: ServerResponse,
  next: () => void,
) => void

function createGzipMiddleware(config: ResolvedConfig): NodeMiddleware {
  // `compression` is typed for Express, but its runtime uses only the
  // node:http request and response members supplied here.
  const middleware = compressionMiddleware({
    level: config.compressionLevel,
    threshold: config.compressionThresholdBytes,
    filter(request, response) {
      if (response.getHeader('content-range') !== undefined) return false
      const contentType = response.getHeader('content-type')
      if (typeof contentType === 'string' && contentType.toLowerCase().startsWith('text/event-stream')) return false
      return compressionMiddleware.filter(request, response)
    },
  }) as unknown as NodeMiddleware

  return (req, res, next) => {
    // The Web Worker tunnel has no socket and transfers identity bytes.
    if ((res as { socket?: unknown }).socket === undefined) {
      next()
      return
    }
    const encoding = new Negotiator(req).encoding(['gzip', 'identity'])
    const gzipRequest = Object.create(req) as IncomingMessage
    Object.defineProperty(gzipRequest, 'headers', {
      value: { ...req.headers, 'accept-encoding': encoding === 'gzip' ? 'gzip' : 'identity' },
    })
    middleware(gzipRequest, res, next)
  }
}

/**
 * The host name a request was addressed to.
 * @param header - the request's `Host` header.
 * @returns the name without its port, lowercased; empty when the request states none.
 */
function hostnameOf(header: string | undefined): string {
  if (header === undefined) return ''
  const bracket = header.startsWith('[') ? header.indexOf(']') : -1
  const end = bracket >= 0 ? bracket + 1 : header.lastIndexOf(':') < 0 ? header.length : header.lastIndexOf(':')
  return header.slice(0, end).toLowerCase()
}

/**
 * The browser HTTP carrier service. Activation listens immediately. Route
 * registration order does not affect requests because configured named routes
 * must be distinct, and the fallback handler answers anything not yet claimed
 * during startup with 404 until its owner registers. A listen failure rejects
 * initialization, and the boot process reports the failed fiber.
 */
/** Node error codes a request path alone causes: a NUL byte in it, or a name longer than the file system allows. */
const CLIENT_PATH_ERROR_CODES = new Set(['ERR_INVALID_ARG_VALUE', 'ERR_INVALID_ARG_TYPE', 'ENAMETOOLONG'])

/**
 * Whether a request failure came from the request itself rather than from this Host.
 * @param err - the failure a request handler rejected with.
 * @returns true for a malformed %-escape or a path the file system refuses as written.
 */
function isClientRequestError(err: unknown): boolean {
  return err instanceof URIError || CLIENT_PATH_ERROR_CODES.has(String((err as NodeJS.ErrnoException | undefined)?.code))
}

export class WebServer extends Service {
  static Config: z<Config> = z.object({
    host: z.union([z.const('127.0.0.1'), z.const('0.0.0.0')]).required(),
    port: z.natural().max(65535).required(),
    portInUse: z.union([z.const('fail'), z.const('os-assigned')]).default(DEFAULT_PORT_IN_USE),
    compression: z.union([z.const('none'), z.const('gzip')]).default(DEFAULT_COMPRESSION),
    compressionLevel: z.number().step(1).min(0).max(9).default(DEFAULT_COMPRESSION_LEVEL),
    compressionThresholdBytes: z.natural().default(DEFAULT_COMPRESSION_THRESHOLD_BYTES),
    keepAliveTimeoutMs: z.natural().min(1).default(DEFAULT_KEEP_ALIVE_TIMEOUT_MS),
  })

  private readonly exact = new Map<string, WebRoute>()
  private readonly prefixes = new Map<string, WebRoute>()
  private readonly upgrades = new Map<string, WebUpgradeRoute>()
  private readonly hosts = new Set<WebHostRoute>()
  private readonly upgradedSockets = new Set<Duplex>()
  private readonly indexTaps: ((html: string) => string)[] = []
  private fallback: WebRoute['handler'] | undefined
  private server!: Server
  private listenedPort!: number
  private readonly gzip: NodeMiddleware | undefined

  constructor(ctx: Context, private config: Config) {
    super(ctx, 'webServer')
    const resolved = config as ResolvedConfig
    this.gzip = resolved.compression === 'gzip' ? createGzipMiddleware(resolved) : undefined
  }

  /** The listening port (the OS-assigned value when config.port is 0). */
  get port(): number {
    return this.listenedPort
  }

  /** The configured bind host (the loopback or all-interfaces literal). */
  get host(): Config['host'] {
    return this.config.host
  }

  /**
   * Register a named route. Duplicate (kind, path) throws — route patterns are
   * a composition-level contract, so a collision is a misconfiguration.
   * @param route - kind, path, and the owning handler.
   * @returns the disposer removing the route.
   */
  register(route: WebRoute): () => void {
    const table = route.kind === 'exact' ? this.exact : this.prefixes
    if (table.has(route.path)) {
      throw new Error(`webserver: duplicate ${route.kind} route "${route.path}"`)
    }
    table.set(route.path, route)
    return () => { table.delete(route.path) }
  }

  /**
   * Register a host route: requests addressed to a host name it claims go to its handler instead of the path
   * routes and the fallback, so one listener can serve a second site under other names. The first registered route
   * that claims a name answers.
   * @param route - the claim and the owning handler.
   * @returns the disposer removing the route.
   */
  registerHost(route: WebHostRoute): () => void {
    this.hosts.add(route)
    return () => { this.hosts.delete(route) }
  }

  /**
   * Register an exact-path HTTP upgrade route. Duplicate paths throw because
   * one socket can have only one protocol owner.
   * @param route - pathname and handler owning negotiation plus socket use.
   * @returns the disposer removing the route.
   */
  registerUpgrade(route: WebUpgradeRoute): () => void {
    if (this.upgrades.has(route.path)) {
      throw new Error(`webserver: duplicate upgrade route "${route.path}"`)
    }
    this.upgrades.set(route.path, route)
    return () => { this.upgrades.delete(route.path) }
  }

  /**
   * Claim the fallback seat: the handler answering every request no named
   * route matches (the SPA dist server in the shipped Web composition). One
   * owner only — a second registration throws, because two fallbacks cannot
   * compose.
   * @param handler - owns the full response lifecycle of unmatched requests.
   * @returns the disposer releasing the seat.
   */
  registerFallback(handler: WebRoute['handler']): () => void {
    if (this.fallback !== undefined) {
      throw new Error('webserver: fallback already registered')
    }
    this.fallback = handler
    return () => { this.fallback = undefined }
  }

  /**
   * Register a raw-HTML index transform, the escape hatch for markup no
   * {@link IndexInjection} row expresses: {@link renderIndex} applies taps in
   * registration order after rendering the structured rows.
   * @param transform - pure html-to-html function.
   * @returns the disposer removing the transform.
   */
  tapIndex(transform: (html: string) => string): () => void {
    this.indexTaps.push(transform)
    return () => {
      const at = this.indexTaps.indexOf(transform)
      if (at !== -1) this.indexTaps.splice(at, 1)
    }
  }

  /** Listen; resolves once the socket is bound (rejection = FAILED fiber). */
  async [Service.init](): Promise<void> {
    const handle = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
      /* v8 ignore next -- `?? '/'` arm: node:http always sets url on server
      requests; the field is only optional on the client-side IncomingMessage type */
      const rawPath = new URL(req.url ?? '/', 'http://x').pathname
      const hostname = hostnameOf(req.headers.host)
      for (const host of this.hosts) {
        if (!host.claims(hostname)) continue
        await host.handler(req, res)
        return
      }
      const route = this.match(rawPath)
      if (route !== undefined) {
        await route.handler(req, res)
        return
      }
      const fallback = this.fallback
      if (fallback === undefined) {
        res.writeHead(404)
        res.end()
        return
      }
      await fallback(req, res)
    }
    // Last-resort guard: handle() rejecting would otherwise be an unhandled
    // rejection killing the process on one malformed request (bad %-escape,
    // client dropping mid-body). Per-request failures log and answer 400 when
    // the request itself was malformed, otherwise 500 — never a process exit.
    this.server = createServer((req, res) => {
      const next = (): void => {
        void handle(req, res).catch((err: unknown) => {
          this.ctx.logger.warn(err instanceof Error ? err : new Error(String(err)))
          if (res.headersSent) {
            res.destroy()
            return
          }
          res.writeHead(isClientRequestError(err) ? 400 : 500)
          res.end()
        })
      }
      if (this.gzip === undefined) next()
      else this.gzip(req, res, next)
    })
    const keepAliveTimeoutMs = (this.config as ResolvedConfig).keepAliveTimeoutMs
    this.server.keepAliveTimeout = keepAliveTimeoutMs
    // Node's headersTimeout must exceed keepAliveTimeout to avoid dropping idle keep-alive sockets first.
    this.server.headersTimeout = Math.max(this.server.headersTimeout, keepAliveTimeoutMs + 1000)
    this.server.on('upgrade', (req, socket, head) => {
      const onError = (error: Error): void => {
        this.ctx.logger.warn(error)
        socket.destroy()
      }
      socket.on('error', onError)
      socket.once('close', () => {
        socket.off('error', onError)
        this.upgradedSockets.delete(socket)
      })
      let route: Pick<WebUpgradeRoute, 'handler'> | undefined
      try {
        const hostname = hostnameOf(req.headers.host)
        const host = [...this.hosts].find(candidate => candidate.claims(hostname))
        /* v8 ignore next -- node:http always sets url on server requests. */
        route = host === undefined ? this.upgrades.get(new URL(req.url ?? '/', 'http://x').pathname) : host.upgrade && { handler: host.upgrade }
      } catch (error) {
        this.ctx.logger.warn(error instanceof Error ? error : new Error(String(error)))
        socket.destroy()
        return
      }
      if (route === undefined) {
        socket.destroy()
        return
      }
      this.upgradedSockets.add(socket)
      try {
        Promise.resolve(route.handler(req, socket, head)).catch((error: unknown) => {
          this.ctx.logger.warn(error instanceof Error ? error : new Error(String(error)))
          socket.destroy()
        })
      } catch (error) {
        this.ctx.logger.warn(error instanceof Error ? error : new Error(String(error)))
        socket.destroy()
      }
    })

    const listen = (port: number): Promise<void> => new Promise<void>((resolve, reject) => {
      this.server.once('error', reject)
      this.server.listen(port, this.config.host, () => {
        this.server.off('error', reject)
        resolve()
      })
    })
    try {
      await listen(this.config.port)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error
      const port = `${this.config.host}:${String(this.config.port)}`
      if ((this.config as ResolvedConfig).portInUse === 'fail') {
        throw new Error(`webserver: port ${port} is in use by another process`, { cause: error })
      }
      await listen(0)
      this.ctx.logger.warn(`port ${port} is in use by another process; listening on port ${String((this.server.address() as AddressInfo).port)}`)
    }
    this.server.on('error', (err) => { this.ctx.logger.error(err) })
    this.listenedPort = (this.server.address() as AddressInfo).port

    // Node does not include upgraded sockets in closeAllConnections(). The service
    // owns them with the other connections, so it tracks and destroys them explicitly.
    this.ctx.effect(() => async () => {
      const serverClosed = new Promise<void>((resolve) => {
        this.server.close(() => { resolve() })
      })
      this.server.closeAllConnections()
      const upgradedClosed = [...this.upgradedSockets].map(socket => new Promise<void>((resolve) => {
        socket.once('close', () => { resolve() })
        socket.destroy()
      }))
      await Promise.all([serverClosed, ...upgradedClosed])
    }, 'webServer.listen')
  }

  /** Longest-prefix-wins over the prefix table after an exact-table miss. */
  private match(pathname: string): WebRoute | undefined {
    const exact = this.exact.get(pathname)
    if (exact !== undefined) return exact
    let best: WebRoute | undefined
    for (const [prefix, route] of this.prefixes) {
      if (pathname !== prefix && !pathname.startsWith(`${prefix}/`)) continue
      if (best === undefined || prefix.length > best.path.length) best = route
    }
    return best
  }

  /**
   * Run an index.html body through the registered taps in registration order
   * — called by the fallback owner on every index response it renders.
   * @param html - the raw index.html body.
   * @returns the transformed body.
   */
  applyIndexTaps(html: string): string {
    let out = html
    for (const transform of this.indexTaps) out = transform(out)
    return out
  }

  /**
   * Gather the structured injection table: one `webserver/index-inject` emit,
   * every subscriber pushes its current rows. Fresh per call, so subscribers
   * read live state (module graph, theme preference) at emit time.
   * @param origin - Origin the request was addressed to, so a subscriber can
   * state deployment URLs under the spelling the reader arrived on.
   * @param request - The page request's headers, when a request is behind the render.
   * @returns rows in subscriber activation order.
   */
  collectIndexInjections(origin?: string, request?: IndexRequest): IndexInjection[] {
    const table: IndexInjection[] = []
    this.ctx.emit('webserver/index-inject', table, origin, request)
    return table
  }

  /**
   * Render one index.html body: the structured injection table first, then
   * the raw `tapIndex` transforms over the result.
   * @param html - the raw index.html body.
   * @param origin - Origin the request was addressed to, forwarded to the
   * injection table; absent for renders with no request behind them.
   * @param request - The page request's headers, forwarded to the injection table.
   * @returns the transformed body.
   */
  renderIndex(html: string, origin?: string, request?: IndexRequest): string {
    return this.applyIndexTaps(renderIndexInjections(html, this.collectIndexInjections(origin, request)))
  }
}

export default WebServer
