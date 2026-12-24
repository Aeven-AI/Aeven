/**
 * Projects a preview runs through their own dev server, such as a Vite or TanStack project whose page is source the
 * browser cannot run as it is on disk, or an Expo project, whose one dev server answers the browser, the iOS
 * Simulator and the Android Emulator. A site whose folder holds such a project starts the project's dev script when
 * its preview loads, passes the preview's requests and live-reload connection through to it, and stops it once no
 * preview is connected; a publish runs the project's `build` script and publishes what it writes.
 * @module
 */
import { readdir, rm, stat } from 'node:fs/promises'
import { request as httpRequest, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from 'node:http'
import { connect, createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FILE_CONCURRENCY, mapBounded } from './bounded.ts'
import { trimCache } from './dev-cache.ts'
import type { Duplex, Readable } from 'node:stream'
import type { SubprocessHandle, SubprocessSpawnSpec } from '@aeven/subprocess'

/** A package manager a project names by its `packageManager` field or its lockfile. */
export type PackageManager = 'pnpm' | 'npm' | 'yarn' | 'bun'

/** What a project's dev server is: Vite's, for a website or web app, or Expo's, for a phone app. */
export type DevProjectKind = 'vite' | 'expo'

/** A project folder the preview runs through its dev server. */
export interface DevProject {
  /** The project folder, as a process opens it. */
  readonly root: string
  /** The package manager that runs its scripts. */
  readonly manager: PackageManager
  /** What its dev server is. */
  readonly kind: DevProjectKind
  /** The `package.json` script that starts its dev server. */
  readonly script: string
  /** Whether its `package.json` has a `build` script, which a publish runs. */
  readonly builds: boolean
}

/** Lockfiles in the order a project's package manager is read from them. */
export const LOCKFILES: ReadonlyArray<readonly [string, PackageManager]> = [
  ['pnpm-lock.yaml', 'pnpm'], ['bun.lock', 'bun'], ['bun.lockb', 'bun'], ['yarn.lock', 'yarn'], ['package-lock.json', 'npm'],
]

/** Folders a build writes its site to, by the frameworks that write them, each holding an `index.html`. */
export const BUILD_OUTPUTS: readonly string[] = ['dist', 'dist/client', '.output/public', 'build']

/** The scripts an Expo project starts its dev server with, in the order they are looked for; Expo's starters name it `start`. */
const EXPO_SCRIPTS: readonly string[] = ['dev', 'start']

/**
 * Read whether a folder's `package.json` makes it a dev-server project: one that depends on Vite and has a `dev`
 * script, or one that depends on Expo and `react-native-web`, without which it has no web page to preview, and has a
 * script that runs `expo start`.
 * @param manifest - the text of the folder's `package.json`.
 * @param lockfile - the first of {@link LOCKFILES} the folder holds, if any.
 * @returns the package manager, the dev server's kind and script, and whether it builds, or undefined for a folder the
 * preview serves as files.
 */
export function devProjectOf(manifest: string, lockfile: PackageManager | undefined): Omit<DevProject, 'root'> | undefined {
  let parsed: unknown
  try {
    parsed = JSON.parse(manifest)
  } catch {
    // A malformed package.json is no project the preview can run; the folder is served as files.
    return undefined
  }
  if (parsed === null || typeof parsed !== 'object') return undefined
  const { scripts, dependencies, devDependencies, packageManager } = parsed as Record<string, unknown>
  const scriptOf = (key: string): string | undefined => {
    const script = (scripts as Record<string, unknown> | null | undefined)?.[key]
    return typeof script === 'string' ? script : undefined
  }
  const depends = (name: string): boolean => [dependencies, devDependencies]
    .some(list => list !== null && typeof list === 'object' && name in list)
  const expo = depends('expo') && depends('react-native-web')
    ? EXPO_SCRIPTS.find(key => /\bexpo start\b/.test(scriptOf(key) ?? ''))
    : undefined
  if (expo === undefined && (scriptOf('dev') === undefined || !depends('vite'))) return undefined
  const named = typeof packageManager === 'string' ? /^(pnpm|npm|yarn|bun)@/.exec(packageManager)?.[1] as PackageManager | undefined : undefined
  return {
    manager: named ?? lockfile ?? 'npm',
    kind: expo === undefined ? 'vite' : 'expo',
    script: expo ?? 'dev',
    builds: scriptOf('build') !== undefined,
  }
}

/**
 * The command that runs a project's script with extra arguments appended to the script's command line. npm passes
 * arguments after `--`; pnpm, yarn and bun append them as given, and would pass a `--` on literally.
 * @param manager - the project's package manager.
 * @param script - the script's name.
 * @param extra - arguments for the script's command.
 * @returns the argv, with the bare package manager name first.
 */
export function scriptArgv(manager: PackageManager, script: string, extra: readonly string[]): string[] {
  return manager === 'npm' ? ['npm', 'run', script, ...extra.length === 0 ? [] : ['--', ...extra]] : [manager, 'run', script, ...extra]
}

/**
 * The command that installs a project's packages from its lockfile's versions.
 * @param manager - the project's package manager.
 * @returns the argv, with the bare package manager name first.
 */
export function installArgv(manager: PackageManager): string[] {
  return manager === 'npm' ? ['npm', 'install', '--no-audit', '--no-fund', '--prefer-offline'] : [manager, 'install']
}

/** Terminal colour and cursor sequences, which a script's output may hold despite `NO_COLOR`. */
const ESCAPES = /\u001b\[[0-9;?]*[A-Za-z]/g

/** The local address a dev server prints once it answers, such as Vite's `Local:   http://127.0.0.1:5199/`. */
const LISTENING = /\bhttps?:\/\/(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0):(\d{2,5})\b/

/**
 * Read where a dev server listens from a line of its output.
 * @param line - one line of output.
 * @returns the host and port to connect to, or undefined for a line that names none.
 */
export function listeningIn(line: string): { readonly host: string; readonly port: number } | undefined {
  const match = LISTENING.exec(line.replace(ESCAPES, ''))
  if (match === null) return undefined
  const host = match[1] as string
  return { host: host === '0.0.0.0' ? '127.0.0.1' : host === '[::1]' ? '::1' : host, port: Number(match[2]) }
}

/** Arguments that put a dev server on one loopback port. Expo moves to no other port, so it has no flag to forbid it. */
const LISTEN_ARGS: Readonly<Record<DevProjectKind, (port: string) => readonly string[]>> = {
  vite: port => ['--port', port, '--strictPort', '--host', '127.0.0.1'],
  expo: port => ['--port', port, '--localhost'],
}

/**
 * The `host` and `origin` a dev server on a loopback port is asked with. Expo refuses a request that names another
 * host, so it is asked by its own address, and the preview site's own origin becomes the server's; any other origin
 * stays as it is, for the server to refuse. Vite takes a preview's headers as they are.
 * @param kind - what the dev server is.
 * @param port - where it listens.
 * @param headers - the preview's request headers.
 * @returns the headers to replace, by lower-case name.
 */
export function localHeaders(
  kind: DevProjectKind, port: number, headers: Pick<IncomingHttpHeaders, 'host' | 'origin'>,
): Readonly<Record<string, string>> {
  if (kind !== 'expo') return {}
  const local = `localhost:${String(port)}`
  const { host, origin } = headers
  const own = host !== undefined && (origin === `http://${host}` || origin === `https://${host}`)
  return { host: local, ...own ? { origin: `http://${local}` } : {} }
}

/** Request headers that describe one connection, not the request, and are not passed on. */
const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'transfer-encoding', 'upgrade', 'te', 'trailer'])

/** Settings for one {@link DevServers}. */
export interface DevServersOptions {
  /** Start a process: the subprocess capability's `spawn`. */
  readonly spawn: (spec: SubprocessSpawnSpec) => SubprocessHandle
  /** Resolve a package manager's executable: the subprocess capability's `resolveExecutable`. */
  readonly resolve: (command: string) => Promise<string>
  /** How long a dev server may take to print its address, in milliseconds. */
  readonly startTimeoutMs: number
  /** How long installing a project's packages may take, in milliseconds. */
  readonly installTimeoutMs: number
  /** How long a dev server keeps running with no preview connected, no request and no loan, in milliseconds. */
  readonly idleMs: number
  /** Most dev servers kept running with no preview connected, for the next opening of their app. */
  readonly maxIdle: number
  /** How long a stopped process tree has between SIGTERM and SIGKILL, in milliseconds. */
  readonly graceMs: number
  /** Most bytes of a script's output kept for the report of a failure. */
  readonly outputBytes: number
  /** Where Expo keeps the files it compiled, and the most bytes kept there; absent, Expo keeps them in its own place. */
  readonly cache?: { readonly folder: string; readonly maxBytes: number } | undefined
  /** Report a dev server that failed to start, or an install or a build that failed, with the end of its output. */
  readonly report: (message: string) => void
}

/** One running dev server. */
interface Running {
  /** What it is, which decides the headers it is asked with. */
  readonly kind: DevProjectKind
  /** Its process, once spawned. */
  readonly handle: SubprocessHandle | undefined
  /** Aborted as the server is stopped, which ends a start still under way. */
  readonly stop: AbortController
  /** Where it listens, once it printed its address. */
  readonly listening: Promise<{ readonly host: string; readonly port: number }>
  /** Live-reload connections of its previews. */
  readonly sockets: Set<Duplex>
  /** Readers outside the preview holding it, such as a card picture being drawn; it keeps running while any does. */
  loans: number
  /** Requests being answered; a first bundle can take longer than the idle time. */
  requests: number
  /** Whether a person opened the app on it, rather than only a card picture being drawn from it. */
  opened: boolean
  /** The project's settings files as it read them when it started, by {@link settingsOf}. */
  settings: Promise<string>
  /** Its place in the order servers were last used, once it is kept only for the next opening of its app. */
  idleSince: number | undefined
  timer: NodeJS.Timeout | undefined
}

/** Who borrows a dev server: a `person` whose phone shows the app, or the `picture` of its card. */
export type DevServerReader = 'person' | 'picture'

/**
 * How long an opened page may pause between two of its requests before it connects for live reload; its server counts
 * as idle only after that, so opening another app never stops one that is still loading.
 */
const PAGE_PAUSE_MS = 15_000

/** Files a dev server reads once, as it starts: package lists, the tools' configuration and environment files. */
const SETTINGS = new RegExp(`^(?:${[
  'package\\.json', 'app\\.json', '\\.babelrc', '\\.env(?:\\..+)?', '.+\\.config\\.[cm]?[jt]s',
  ...LOCKFILES.map(([name]) => name.replaceAll('.', '\\.')),
].join('|')})$`)

/**
 * The state of the files a dev server read as it started.
 * @param root - the project folder.
 * @returns a text that changes when one of them is added, removed or written.
 */
async function settingsOf(root: string): Promise<string> {
  const names = (await readdir(root).catch(() => [])).filter(name => SETTINGS.test(name)).sort()
  return (await Promise.all(names.map(async (name) => {
    const entry = await stat(join(root, name)).catch(() => undefined)
    return `${name}:${String(entry?.mtimeMs)}:${String(entry?.size)}`
  }))).join('\n')
}

/** A running dev server lent to a reader outside the preview. */
export interface DevServerLoan {
  /** Where it answers, such as `http://127.0.0.1:5173`. */
  readonly origin: string
  /** Give it back, which starts the server's idle time unless something else uses it. Once only. */
  release(): void
}

/**
 * Keep the end of a stream's text and hand each line to a reader, until the stream ends.
 * @returns the kept text.
 */
function follow(stream: Readable | undefined, keep: number, onLine: (line: string) => void): () => string {
  let kept = ''
  let partial = ''
  stream?.setEncoding('utf8')
  stream?.on('data', (chunk: string) => {
    kept = (kept + chunk).slice(-keep)
    const lines = (partial + chunk).split(/\r?\n/)
    partial = (lines.pop() as string).slice(-keep)
    for (const line of lines) onLine(line)
  })
  return () => kept
}

/**
 * The dev servers of the projects whose previews are open, one per project folder, each started by the first request
 * that needs it and stopped once {@link DevServersOptions.idleMs} passes with no live-reload connection, no request
 * and no loan. Until then the next opening of the app finds it running; past {@link DevServersOptions.maxIdle} such
 * servers, the ones only a card picture used stop first, then the least recently used. An idle server whose project's
 * settings files changed is started anew. A site's preview and a reader outside it, such as a card picture, share one
 * project's server.
 */
export class DevServers {
  /** By project folder. */
  private readonly running = new Map<string, Running>()
  /** Each site's project folder, as its last forwarded request named it, for its live-reload connections. */
  private readonly roots = new Map<string, string>()
  /** Running installs by project folder, which every caller of the same project waits for. */
  private readonly installs = new Map<string, Promise<boolean>>()
  /** Servers being stopped, which the preview's own stop waits for. */
  private readonly stopping = new Set<Promise<void>>()
  /** Counts the servers' uses, which orders them. */
  private uses = 0
  /** Ends the installs when the preview stops. */
  private readonly closing = new AbortController()

  /** @param options - process capability, timing and reporting. */
  constructor(private readonly options: DevServersOptions) {}

  /**
   * Pass one request of a site's preview to the site's dev server, starting it first when none runs. An HTML answer
   * gets the page script the preview's pages run first.
   * @param site - the site's name.
   * @param project - the site's project.
   * @param req - the request, without the preview's credential headers, which are dropped.
   * @param res - its response.
   * @param withPage - adds the preview's page script to an HTML document.
   * @param dropped - request headers not passed on, such as the preview's credential.
   * @returns false when the dev server could not start, with nothing sent.
   */
  async forward(
    site: string, project: DevProject, req: IncomingMessage, res: ServerResponse,
    withPage: (html: string) => string, dropped: ReadonlySet<string>,
  ): Promise<boolean> {
    this.roots.set(site, project.root)
    const server = await this.current(project)
    server.opened = true
    server.requests += 1
    this.touch(server, project.root)
    try {
      let where: { host: string; port: number }
      try {
        where = await server.listening
      } catch {
        // The start failed and was reported; the site is served as files.
        return false
      }
      await this.pass(project.kind, where, req, res, withPage, dropped)
      return true
    } finally {
      server.requests -= 1
      this.touch(server, project.root)
    }
  }

  /** Pass one request to a dev server and its answer back, resolving once the answer ended. */
  private async pass(
    kind: DevProjectKind, where: { readonly host: string; readonly port: number }, req: IncomingMessage, res: ServerResponse,
    withPage: (html: string) => string, dropped: ReadonlySet<string>,
  ): Promise<void> {
    const headers: IncomingHttpHeaders = {}
    for (const [key, value] of Object.entries(req.headers)) if (!HOP_BY_HOP.has(key) && !dropped.has(key)) headers[key] = value
    // An answer the page script is added to must be readable as it is.
    headers['accept-encoding'] = 'identity'
    Object.assign(headers, localHeaders(kind, where.port, req.headers))
    await new Promise<void>((resolve) => {
      const upstream = httpRequest({ host: where.host, port: where.port, method: req.method, path: req.url, headers }, (answer) => {
        const type = answer.headers['content-type'] ?? ''
        const kept: Record<string, string | string[]> = {}
        for (const [key, value] of Object.entries(answer.headers)) if (value !== undefined && !HOP_BY_HOP.has(key)) kept[key] = value
        // An answer that carries no page has no place for the page script.
        if (!type.startsWith('text/html') || req.method === 'HEAD' || answer.statusCode === 204 || answer.statusCode === 304) {
          res.writeHead(answer.statusCode ?? 502, kept)
          answer.pipe(res)
          answer.once('end', resolve)
          answer.once('error', () => { res.destroy(); resolve() })
          return
        }
        const chunks: Buffer[] = []
        answer.on('data', (chunk: Buffer) => { chunks.push(chunk) })
        answer.once('error', () => { res.destroy(); resolve() })
        answer.once('end', () => {
          const page = Buffer.from(withPage(Buffer.concat(chunks).toString('utf8')), 'utf8')
          delete kept['content-length']
          delete kept.etag
          res.writeHead(answer.statusCode ?? 200, { ...kept, 'content-length': String(page.byteLength) })
          res.end(page)
          resolve()
        })
      })
      upstream.once('error', () => {
        if (!res.headersSent) res.writeHead(502, { 'content-type': 'text/plain; charset=utf-8' })
        res.end()
        resolve()
      })
      res.once('close', () => { upstream.destroy(); resolve() })
      req.pipe(upstream)
    })
  }

  /**
   * Pass a live-reload connection of a site's preview to the site's running dev server. While it is open the dev
   * server keeps running; once the last one closes, the idle time starts.
   * @param site - the site's name.
   * @param req - the upgrade request.
   * @param socket - its socket.
   * @param head - bytes read past the request's head.
   * @param dropped - request headers not passed on.
   * @returns false when no dev server of the site runs or the socket closed meanwhile, with the socket untouched.
   */
  async connect(site: string, req: IncomingMessage, socket: Duplex, head: Buffer, dropped: ReadonlySet<string>): Promise<boolean> {
    const root = this.roots.get(site)
    const server = root === undefined ? undefined : this.running.get(root)
    if (root === undefined || server === undefined) return false
    const where = await server.listening.catch(() => undefined)
    if (where === undefined || socket.destroyed || this.running.get(root) !== server) return false
    const upstream = connect(where.port, where.host)
    const lines = [`${req.method ?? 'GET'} ${req.url ?? '/'} HTTP/1.1`]
    const local = localHeaders(server.kind, where.port, req.headers)
    for (let at = 0; at < req.rawHeaders.length; at += 2) {
      const key = req.rawHeaders[at] as string
      if (!dropped.has(key.toLowerCase())) lines.push(`${key}: ${local[key.toLowerCase()] ?? req.rawHeaders[at + 1] ?? ''}`)
    }
    upstream.write(`${lines.join('\r\n')}\r\n\r\n`)
    if (head.byteLength > 0) upstream.write(head)
    socket.pipe(upstream).pipe(socket)
    server.sockets.add(socket)
    server.opened = true
    this.touch(server, root)
    let closed = false
    const close = (): void => {
      if (closed) return
      closed = true
      upstream.destroy()
      socket.destroy()
      if (server.sockets.delete(socket)) this.touch(server, root)
    }
    socket.once('close', close)
    socket.on('error', close)
    upstream.once('close', close)
    upstream.on('error', close)
    return true
  }

  /**
   * Start a project's dev server ahead of the page a person is opening, when none runs, so it starts while the page's
   * frame does. Nothing waits for it; a failed start is reported, and the page's own request tries again.
   * @param project - the project.
   */
  warm(project: DevProject): void {
    void this.current(project).then(async (server) => {
      server.opened = true
      if (await server.listening.then(() => true, () => false)) this.touch(server, project.root)
    })
  }

  /**
   * Start a project's dev server before anyone asks for its page, such as when its conversation opens, and have it
   * compile the page and the scripts the page names, which is most of a first opening's wait. Until a page uses it, it
   * counts as a server no person opened: its idle time starts once that is read, and it is the first stopped past
   * {@link DevServersOptions.maxIdle}. A failed start is reported.
   * @param project - the project.
   */
  ahead(project: DevProject): void {
    void this.current(project).then(async (server) => {
      const where = await server.listening.catch(() => undefined)
      if (where === undefined) return
      // Held as by a request while its page is read.
      server.requests += 1
      try {
        await readPage(`http://${where.host}:${String(where.port)}`, server.kind, server.stop.signal)
      } finally {
        server.requests -= 1
        this.touch(server, project.root)
      }
    })
  }

  /**
   * Lend a project's dev server to a reader outside the preview, starting it when none runs. It keeps running until
   * the loan is given back.
   * @param project - the project.
   * @param reader - who borrows it.
   * @returns the loan, or undefined when the server could not start, which was reported.
   */
  async lend(project: DevProject, reader: DevServerReader): Promise<DevServerLoan | undefined> {
    const server = await this.current(project)
    if (reader === 'person') server.opened = true
    server.loans += 1
    this.touch(server, project.root)
    let returned = false
    const release = (): void => {
      if (returned) return
      returned = true
      server.loans -= 1
      this.touch(server, project.root)
    }
    const where = await server.listening.catch(() => undefined)
    if (where === undefined) {
      release()
      return undefined
    }
    return { origin: `http://${where.host.includes(':') ? `[${where.host}]` : where.host}:${String(where.port)}`, release }
  }

  /**
   * Install a project's packages when its folder holds no `node_modules`, such as an app made on another device, which
   * file sync brings without them. The install goes on when the caller stops waiting, so the next one finds it done.
   * @param project - the project.
   * @returns true when the packages are there; false when the install failed, which was reported and leaves no
   * `node_modules` behind.
   */
  async install(project: DevProject): Promise<boolean> {
    const current = this.installs.get(project.root)
    if (current !== undefined) return await current
    const packages = join(project.root, 'node_modules')
    const run = async (): Promise<boolean> => {
      if (await stat(packages).then(() => true, () => false)) return true
      const signal = AbortSignal.any([this.closing.signal, AbortSignal.timeout(this.options.installTimeoutMs)])
      if (await this.complete(project, installArgv(project.manager), 'install', { NO_COLOR: '1', FORCE_COLOR: '0' }, signal)) return true
      // A part of the packages would read as an installed project.
      await rm(packages, { recursive: true, force: true })
      return false
    }
    const installing = run().finally(() => { this.installs.delete(project.root) })
    this.installs.set(project.root, installing)
    return await installing
  }

  /**
   * Run a project's `build` script to completion.
   * @param project - the project.
   * @param signal - stops the build.
   * @returns true when the script exited with status 0.
   */
  async build(project: DevProject, signal: AbortSignal): Promise<boolean> {
    return await this.complete(project, scriptArgv(project.manager, 'build', []), 'build', {
      NO_COLOR: '1', FORCE_COLOR: '0', NODE_ENV: 'production', EXPO_NO_TELEMETRY: '1', ...this.cacheEnv(project),
    }, signal)
  }

  /**
   * Run one command of a project's package manager to completion.
   * @param argv - the command, with the bare package manager name first.
   * @param what - names the command in the report of a failure.
   * @returns true when it exited with status 0; any other end was reported.
   */
  private async complete(
    project: DevProject, argv: readonly string[], what: string, env: Readonly<Record<string, string>>, signal: AbortSignal,
  ): Promise<boolean> {
    return (await this.run(project, project.manager, argv.slice(1), what, env, signal)).ok
  }

  /**
   * Run one program in a project's folder to completion.
   * @param project - the project.
   * @param program - the program: a name to look up, or an absolute path.
   * @param args - its arguments.
   * @param what - names the command in the report of a failure.
   * @param env - environment entries added to this Host's.
   * @param signal - stops the program.
   * @returns whether it exited with status 0, with the end of its output; any other end was reported.
   */
  async run(
    project: DevProject, program: string, args: readonly string[], what: string,
    env: Readonly<Record<string, string>>, signal: AbortSignal,
  ): Promise<{ readonly ok: boolean; readonly output: string }> {
    let handle: SubprocessHandle
    try {
      handle = this.options.spawn({
        argv: [await this.options.resolve(program), ...args],
        cwd: project.root,
        stdio: { stdin: 'ignore', stdout: { maxBytes: this.options.outputBytes }, stderr: { maxBytes: this.options.outputBytes } },
        graceMs: this.options.graceMs,
        signal,
        env,
      })
    } catch (error: unknown) {
      this.options.report(`app-preview: the ${what} of ${project.root} did not start: ${String(error)}`)
      return { ok: false, output: String(error) }
    }
    const outcome = await handle.done.catch(() => undefined)
    const output = `${handle.collected.stdout?.readFrom(0).text ?? ''}${handle.collected.stderr?.readFrom(0).text ?? ''}`.replace(ESCAPES, '')
    if (outcome?.exitCode === 0) return { ok: true, output }
    this.options.report(`app-preview: the ${what} of ${project.root} failed:\n${output}`)
    return { ok: false, output }
  }

  /**
   * Whether this computer has a working program.
   * @param program - the program's name.
   * @param args - arguments that make it only tell about itself.
   * @returns true when it exited with status 0; a program that is absent is an ordinary answer, not a failure.
   */
  async offers(program: string, args: readonly string[]): Promise<boolean> {
    try {
      const handle = this.options.spawn({
        argv: [await this.options.resolve(program), ...args], cwd: tmpdir(),
        stdio: { stdin: 'ignore', stdout: { maxBytes: this.options.outputBytes }, stderr: { maxBytes: this.options.outputBytes } }, graceMs: this.options.graceMs, signal: this.closing.signal,
      })
      return (await handle.done).exitCode === 0
    } catch {
      // The program is not installed, or does not start.
      return false
    }
  }

  /**
   * Whether a project's dev server runs or is starting.
   * @param root - the project folder.
   * @returns true until it stops.
   */
  runs(root: string): boolean {
    return this.running.has(root)
  }

  /** What tells a project's tool where to keep the files it compiled. */
  private cacheEnv(project: DevProject): Readonly<Record<string, string>> {
    return project.kind === 'expo' && this.options.cache !== undefined ? { EXPO_METRO_CACHE_OUTPUT_DIR: this.options.cache.folder } : {}
  }

  /** Stop every dev server and install, and wait until their process trees are gone. */
  async stopAll(): Promise<void> {
    this.closing.abort()
    for (const root of this.running.keys()) this.stop(root)
    await Promise.all([...this.installs.values(), ...this.stopping])
  }

  /** The dev server a project's next reader uses: an idle one whose project's settings changed since is started anew. */
  private async current(project: DevProject): Promise<Running> {
    const known = this.running.get(project.root)
    if (known?.idleSince !== undefined && await settingsOf(project.root) !== await known.settings
      && this.running.get(project.root) === known && !inUse(known)) this.stop(project.root)
    return this.started(project.root, project)
  }

  /** The project's running dev server, started now when none runs. */
  private started(root: string, project: DevProject): Running {
    const current = this.running.get(root)
    if (current !== undefined) return current
    const slot: { handle: SubprocessHandle | undefined } = { handle: undefined }
    const stop = new AbortController()
    const listening = this.launch(project, slot, AbortSignal.any([this.closing.signal, stop.signal]))
    const server: Running = {
      kind: project.kind,
      get handle() { return slot.handle },
      stop,
      listening,
      sockets: new Set(),
      loans: 0,
      requests: 0,
      opened: false,
      // Read once it listens, since starting it may write some of them.
      settings: listening.then(() => settingsOf(root), () => ''),
      idleSince: undefined,
      timer: undefined,
    }
    this.running.set(root, server)
    // A server that fails to start, or exits, leaves the root for the next request to start again.
    void listening.then(
      () => slot.handle?.done.catch(() => undefined).finally(() => { if (this.running.get(root) === server) this.forget(root, server) }),
      () => { if (this.running.get(root) === server) this.forget(root, server) },
    )
    return server
  }

  /**
   * Start a project's dev script on a free loopback port and wait until it prints the address it answers at.
   * @param project - the project.
   * @param slot - receives the process once it is spawned.
   * @param signal - ends the start; nothing is reported then.
   * @returns where the dev server listens; rejects, with the process stopped and the failure reported, when it
   * exits first or prints no address within {@link DevServersOptions.startTimeoutMs}.
   */
  private async launch(
    project: DevProject, slot: { handle: SubprocessHandle | undefined }, signal: AbortSignal,
  ): Promise<{ host: string; port: number }> {
    signal.throwIfAborted()
    const program = await this.options.resolve(project.manager)
    signal.throwIfAborted()
    const port = await freePort()
    signal.throwIfAborted()
    const started = this.options.spawn({
      argv: [program, ...scriptArgv(project.manager, project.script, LISTEN_ARGS[project.kind](String(port))).slice(1)],
      cwd: project.root,
      stdio: { stdin: 'ignore', stdout: 'pipe', stderr: 'pipe' },
      graceMs: this.options.graceMs,
      // A dev server that would open a browser tab of its own opens none, and Expo reports no use of it.
      env: { NO_COLOR: '1', FORCE_COLOR: '0', BROWSER: 'none', EXPO_NO_TELEMETRY: '1', ...this.cacheEnv(project) },
    })
    slot.handle = started
    return await new Promise<{ host: string; port: number }>((resolve, reject) => {
      let settled = false
      const end = (): void => {
        settled = true
        clearTimeout(timer)
        signal.removeEventListener('abort', stopped)
      }
      const stopped = (): void => {
        end()
        started.terminate()
        reject(signal.reason instanceof Error ? signal.reason : new Error('the start was stopped'))
      }
      signal.addEventListener('abort', stopped)
      const timer = setTimeout(() => { fail('did not print its address in time') }, this.options.startTimeoutMs)
      const onLine = (line: string): void => {
        const found = listeningIn(line)
        if (found === undefined || settled) return
        end()
        resolve(found)
      }
      const out = follow(started.stdout, this.options.outputBytes, onLine)
      const err = follow(started.stderr, this.options.outputBytes, onLine)
      const fail = (why: string): void => {
        if (settled) return
        end()
        started.terminate()
        this.options.report(`app-preview: the dev server of ${project.root} ${why}:\n${(out() + err()).replace(ESCAPES, '')}`)
        reject(new Error(why))
      }
      started.done.then(
        (outcome) => { fail(`exited with ${outcome.signal ?? String(outcome.exitCode)}`) },
        (error: unknown) => { fail(`did not start: ${String(error)}`) },
      )
    })
  }

  /** Restart a server's idle time, which runs only while nothing uses it; one that stopped meanwhile has none. */
  private touch(server: Running, root: string): void {
    if (this.running.get(root) !== server) return
    clearTimeout(server.timer)
    server.timer = undefined
    server.idleSince = undefined
    if (inUse(server)) return
    const pause = server.opened ? Math.min(PAGE_PAUSE_MS, this.options.idleMs) : 0
    const rest = (): void => {
      server.timer = setTimeout(() => { this.stop(root) }, this.options.idleMs - pause)
      server.idleSince = this.uses++
      this.trim()
    }
    if (pause === 0) rest()
    else server.timer = setTimeout(rest, pause)
  }

  /** Stop the idle servers past {@link DevServersOptions.maxIdle}: those no person opened first, then the least recently used. */
  private trim(): void {
    const idle = [...this.running].filter(([, server]) => server.idleSince !== undefined)
    const order = (server: Running): number => (server.opened ? this.uses : 0) + (server.idleSince ?? 0)
    idle.sort(([, left], [, right]) => order(left) - order(right))
    for (const [root] of idle.slice(0, Math.max(0, idle.length - this.options.maxIdle))) this.stop(root)
  }

  /** Stop a project's dev server; {@link DevServers.stopAll} waits until its process tree is gone. */
  private stop(root: string): void {
    const server = this.running.get(root)
    if (server === undefined) return
    this.forget(root, server)
    server.stop.abort()
    for (const socket of server.sockets) socket.destroy()
    const gone = (async () => {
      // A start that awaited the executable or a port ends without a process.
      await server.listening.catch(() => undefined)
      const { handle } = server
      if (handle === undefined) return
      handle.terminate()
      await handle.waitForExit()
      // While no server uses the cache, and not while the Host waits to end.
      const { cache } = this.options
      if (cache !== undefined && server.kind === 'expo' && this.running.size === 0 && !this.closing.signal.aborted) {
        await trimCache(cache.folder, cache.maxBytes)
      }
    })().finally(() => { this.stopping.delete(gone) })
    this.stopping.add(gone)
  }

  /** Drop a project's dev server from the table, with its idle timer. */
  private forget(root: string, server: Running): void {
    clearTimeout(server.timer)
    this.running.delete(root)
  }
}

/** The most files of one app a dev server is asked for ahead of its page. */
const AHEAD_FILES = 2_000

/** A module a compiled file imports, as Vite writes it: by a path, a relative one or an address. */
const IMPORTED = /(?:\bfrom|\bimport)\s*\(?\s*["']([^"'\s]+)["']/g

/**
 * Read a dev server's page and the scripts it names, so the server has compiled them before a browser asks. Vite
 * compiles each file when it is asked for, so there the files each one imports are read too, down to the last; Expo
 * answers its one script with all of them.
 * @param origin - where the server answers.
 * @param kind - the server's tool.
 * @param signal - ends the reading, such as when the server stops.
 */
async function readPage(origin: string, kind: DevProjectKind, signal: AbortSignal): Promise<void> {
  const read = async (): Promise<void> => {
    const html = await (await fetch(`${origin}/`, { headers: { Accept: 'text/html' }, signal })).text()
    const seen = new Set<string>()
    let next = [...html.matchAll(/<script[^>]+src="(\/[^"]+)"/g)].map(match => (match[1] as string).replaceAll('&amp;', '&'))
    while (next.length > 0) {
      const layer = [...new Set(next)].filter(path => !seen.has(path)).slice(0, AHEAD_FILES - seen.size)
      for (const path of layer) seen.add(path)
      next = []
      await mapBounded(layer, FILE_CONCURRENCY, async (path) => {
        const answer = await fetch(`${origin}${path}`, { signal })
        const text = await answer.text()
        if (kind !== 'vite' || answer.headers.get('content-type')?.includes('javascript') !== true) return
        for (const [, named] of text.matchAll(IMPORTED)) {
          const url = URL.parse(named as string, `${origin}${path}`)
          if (url?.origin === origin) next.push(`${url.pathname}${url.search}`)
        }
      })
    }
  }
  try {
    await read()
  } catch {
    // The server stopped, or the app does not compile, which its page shows when it opens.
  }
}

/** Whether a preview, a request or a loan uses a server now. */
function inUse(server: Running): boolean {
  return server.sockets.size > 0 || server.requests > 0 || server.loans > 0
}

/**
 * A TCP port on the loopback address nothing listens on now.
 * @returns the port.
 */
async function freePort(): Promise<number> {
  return await new Promise<number>((resolve, reject) => {
    const probe = createServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address()
      probe.close(() => {
        if (typeof address === 'object' && address !== null) resolve(address.port)
        else reject(new Error('the probe listened on no port'))
      })
    })
  })
}
