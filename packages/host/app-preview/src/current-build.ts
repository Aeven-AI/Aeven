/**
 * An app's last build, shown in place of its dev server while the build holds what the source holds. Reading a build
 * from the disk takes a few milliseconds, where a dev server takes seconds to start and hundreds of megabytes to keep.
 * The page of such a build holds a connection to this Host, which has it load again, from the dev server, at the
 * first change to the source.
 * @module
 */
import { createHash } from 'node:crypto'
import { watch, type FSWatcher } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import type { IncomingMessage } from 'node:http'
import { join } from 'node:path'
import type { Duplex } from 'node:stream'
import { BUILD_OUTPUTS, LOCKFILES, type DevProject } from './dev-server.ts'

/** The folder a build is shown from. The other {@link BUILD_OUTPUTS} belong to frameworks whose pages can need their server. */
const SHOWN_OUTPUT = 'dist'

/** Folders of an app that hold no source: its packages and what its builds write. */
const NOT_SOURCE: ReadonlySet<string> = new Set(['node_modules', ...BUILD_OUTPUTS.map(output => output.split('/')[0] as string)])

/**
 * Files beside an app's source that are not part of its page: lockfiles, which an install writes again, type
 * declarations, the project's own README and its store page.
 */
const NOT_BUILT: ReadonlySet<string> = new Set([...LOCKFILES.map(([name]) => name), 'expo-env.d.ts', 'README.md', 'store.config.json'])

/** Files whose name starts with a dot and that a build reads. */
const DOT_SOURCE = /^\.(?:env(?:\..+)?|babelrc)$/

/** Scripts that start nothing but the dev server: a script that also starts another one offers what no build has. */
// oxlint-disable-next-line @stylistic/max-len -- one pattern reads better whole.
const PLAIN_SCRIPT = /^(?:vite(?: dev| serve)?|expo start)(?: --?(?:host|port|open|strictPort|web|localhost|lan|clear|c|w)(?:[= ][\w.:]+)?)*$/

/** What a tool's configuration names when its dev server answers what the build's files do not, or builds for another address. */
const SERVES_MORE = /\b(?:proxy|configureServer|middlewares?|enhanceMiddleware|base)\b/

/** Packages that can answer requests in the dev server alone. */
const SERVING_PACKAGE = /vite-plugin|unplugin|mock|\bmsw\b/

/** Where a dependency's version names a folder beside the project, whose changes the project's own files do not show. */
const BESIDE = /^(?:workspace|file|link|portal):/

/** An Expo Router file that runs on a server. */
const SERVER_ROUTE = /\+(?:api|middleware)\.[cm]?[jt]sx?$/

/** A build's own service worker, which would replace the one that carries the preview's credential. */
const OWN_WORKER = /^(?:sw|service-?worker|registerSW)\.js$/i

/** How a page built in Æven's cloud names its packages, which it loads from the internet where a dev server has them here. */
const SHARED_PACKAGES = /<script[^>]+type="importmap"/

/** How long file sync may take to bring the rest of an app after its build's page. */
const ARRIVAL_MS = 60_000

/** How long after a change the source is read again, so one save or one command is one change. */
const SETTLE_MS = 100

/** An app's source files as they are on disk. */
interface Source {
  /** When a file last changed, in milliseconds since the epoch. */
  readonly changedAt: number
  /**
   * When a folder below the project's own last gained or lost an entry, which is all a removed or renamed file leaves.
   * The project's own folder also changes with each build and install.
   */
  readonly movedAt: number
  /** A text that changes when a file is added, removed or written. */
  readonly stamp: string
  /** The folders that hold the files, the project's own first. */
  readonly folders: readonly string[]
  /** Whether a file runs on a server. */
  readonly server: boolean
}

/** A build that holds what its project's source holds. */
export interface CurrentBuild {
  /** The folder the build wrote, as an absolute path. */
  readonly folder: string
  /** Names the build: its index page's time and size. */
  readonly tag: string
  /** The source the build was found current for, as its {@link Source.stamp}. */
  readonly stamp: string
}

/**
 * Read an app's source files' times.
 * @param root - the project folder.
 * @param limit - the most files read.
 * @returns the source, or undefined past the limit, for a folder reached through a link, or when a file goes meanwhile.
 */
async function readSource(root: string, limit: number): Promise<Source | undefined> {
  const files: string[] = []
  const folders: string[] = []
  let changedAt = 0
  let movedAt = 0
  let server = false
  const walk = async (folder: string, top: boolean): Promise<boolean> => {
    folders.push(folder)
    const [entries, own] = await Promise.all([readdir(folder, { withFileTypes: true }), stat(folder)])
    if (!top) movedAt = Math.max(movedAt, own.mtimeMs)
    if (files.length + entries.length > limit) return false
    const read = await Promise.all(entries.map(async (entry) => {
      const { name } = entry
      if (name.startsWith('.') ? !(top && DOT_SOURCE.test(name)) : top && (NOT_SOURCE.has(name) || NOT_BUILT.has(name))) return true
      const path = join(folder, name)
      if (entry.isDirectory()) return name === 'node_modules' || await walk(path, false)
      const info = await stat(path)
      if (!info.isFile()) return false
      files.push(`${path}\0${String(info.mtimeMs)}\0${String(info.size)}`)
      changedAt = Math.max(changedAt, info.mtimeMs)
      server ||= SERVER_ROUTE.test(name)
      return true
    }))
    return !read.includes(false) && files.length <= limit
  }
  try {
    if (!await walk(root, true)) return undefined
  } catch {
    // A file or folder went while it was read, so the source is changing now.
    return undefined
  }
  return { changedAt, movedAt, stamp: createHash('sha256').update(files.sort().join('\n')).digest('base64url'), folders, server }
}

/**
 * Whether the files a project's build writes answer all its dev server does.
 * @param project - the project.
 * @returns false when its script, configuration or packages name anything that runs beside the page.
 */
async function buildSuffices(project: DevProject): Promise<boolean> {
  let manifest: { scripts?: Record<string, unknown>; dependencies?: unknown; devDependencies?: unknown }
  try {
    manifest = JSON.parse(await readFile(join(project.root, 'package.json'), 'utf8')) as typeof manifest
  } catch {
    // The manifest went or broke since the project was found, so nothing is known of its build.
    return false
  }
  const script = manifest.scripts?.[project.script]
  if (typeof script !== 'string' || !PLAIN_SCRIPT.test(script.trim())) return false
  for (const list of [manifest.dependencies, manifest.devDependencies]) {
    for (const [name, version] of Object.entries(list ?? {})) {
      if (SERVING_PACKAGE.test(name) || typeof version !== 'string' || BESIDE.test(version)) return false
    }
  }
  const names = await readdir(project.root)
  const settings = names.filter(name => /^(?:vite|metro)\.config\.[cm]?[jt]s$/.test(name))
  const texts = await Promise.all(settings.map(name => readFile(join(project.root, name), 'utf8')))
  return !texts.some(text => SERVES_MORE.test(text))
}

/**
 * Find a project's build that shows the project as its source is now.
 * @param project - the project.
 * @param limit - the most source files read to tell; 0 finds none.
 * @returns the build, or undefined when there is none, a source file is as new as it, or its page needs a server.
 */
export async function currentBuild(project: DevProject, limit: number): Promise<CurrentBuild | undefined> {
  if (limit === 0) return undefined
  const folder = join(project.root, SHOWN_OUTPUT)
  try {
    const page = join(folder, 'index.html')
    const index = await stat(page)
    if (!index.isFile() || !await buildSuffices(project)) return undefined
    const [source, built, html] = await Promise.all([readSource(project.root, limit), readdir(folder), readFile(page, 'utf8')])
    if (source === undefined || source.server || built.some(name => OWN_WORKER.test(name)) || SHARED_PACKAGES.test(html)) return undefined
    // File sync keeps the times of files, while a folder's time is when its entries arrived here, as the build's page
    // did at its change time, long after it was written.
    const arrived = index.ctimeMs - index.mtimeMs > ARRIVAL_MS ? index.ctimeMs + ARRIVAL_MS : index.ctimeMs
    if (source.changedAt >= index.mtimeMs || source.movedAt > arrived) return undefined
    return { folder, tag: `${String(index.mtimeMs)}:${String(index.size)}`, stamp: source.stamp }
  } catch {
    // No build, or one being written now.
    return undefined
  }
}

/**
 * Wait for a project's source to change.
 * @param root - the project folder.
 * @param limit - the most source files read.
 * @param known - the {@link Source.stamp} of the source as last seen; a source that differs from it has changed already.
 * Undefined waits for a change to the source as it is now.
 * @param signal - ends the wait.
 * @returns `changed` once a source file was added, removed or written, or the signal aborted; `unknown` at once when the
 * source cannot be read or followed.
 */
async function sourceChanged(root: string, limit: number, known: string | undefined, signal: AbortSignal): Promise<'changed' | 'unknown'> {
  const before = await readSource(root, limit)
  if (before === undefined) return 'unknown'
  if (signal.aborted || (known !== undefined && before.stamp !== known)) return 'changed'
  const watchers: FSWatcher[] = []
  let timer: NodeJS.Timeout | undefined
  let done = (): void => {}
  try {
    return await new Promise((resolve) => {
      done = () => { resolve('changed') }
      const look = (): void => {
        clearTimeout(timer)
        timer = setTimeout(() => {
          void readSource(root, limit).then((now) => { if (now?.stamp !== before.stamp) done() })
        }, SETTLE_MS)
      }
      signal.addEventListener('abort', done, { once: true })
      try {
        for (const folder of before.folders) watchers.push(watch(folder, { persistent: false }, look).on('error', look))
      } catch {
        // A folder went, or the system watches no more of them.
        resolve('unknown')
        return
      }
      // A change between the first read and the watchers has no event.
      look()
    })
  } finally {
    clearTimeout(timer)
    signal.removeEventListener('abort', done)
    for (const watcher of watchers) watcher.close()
  }
}

/** What {@link BuildPages} needs from its plugin. */
export interface BuildPagesOptions {
  /** The most source files read to tell whether a build is current. */
  readonly limit: number
  /** Start a project's dev server for its pages; false when it did not start, which was reported. */
  readonly start: (project: DevProject) => Promise<boolean>
}

/** The open pages of apps shown from their current build, each told to load again once its app's source changes. */
export class BuildPages {
  private readonly open = new Map<Duplex, AbortController>()

  /** @param options - the file limit, and how a dev server starts. */
  constructor(private readonly options: BuildPagesOptions) {}

  /**
   * Take a page's connection and follow its project's source for as long as the connection lasts. The page is told to
   * load again once the dev server answers, so the build stays on screen until then; where the dev server does not
   * start, the build stays and the next change tries again.
   * @param req - the page's WebSocket request, whose origin the caller has checked.
   * @param socket - its socket, which this takes over.
   * @param project - the page's project.
   * @param tag - the build the page shows, by its {@link CurrentBuild.tag}.
   */
  accept(req: IncomingMessage, socket: Duplex, project: DevProject, tag: string | null): void {
    const key = req.headers['sec-websocket-key']
    if (key === undefined) {
      socket.destroy()
      return
    }
    const accepted = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accepted}\r\n\r\n`)
    const closed = new AbortController()
    this.open.set(socket, closed)
    socket.once('close', () => {
      closed.abort()
      this.open.delete(socket)
    })
    // The page sends nothing, so whatever arrives closes the connection.
    socket.on('data', () => { socket.destroy() })
    socket.on('error', () => { socket.destroy() })
    void this.follow(project, tag, closed.signal).then((reload) => {
      // One text frame, then a close frame.
      if (reload && !closed.signal.aborted) socket.end(Buffer.from([0x81, 6, ...Buffer.from('reload'), 0x88, 0]))
    })
  }

  /** Close every page's connection; the pages connect again to a Host that serves them. */
  closeAll(): void {
    for (const socket of this.open.keys()) socket.destroy()
  }

  /** @returns true once the page shows something else when it loads again; false when its connection closed first. */
  private async follow(project: DevProject, tag: string | null, signal: AbortSignal): Promise<boolean> {
    const { limit, start } = this.options
    const now = await currentBuild(project, limit)
    if (now !== undefined && now.tag !== tag) return true
    // A source that cannot be followed is taken as changed once; after a failed start only a change is worth another.
    let failed = false
    let changed = now === undefined
    for (;;) {
      // The build was found current for one source, and a change since then counts although nothing followed it yet.
      if (!changed && await sourceChanged(project.root, limit, failed ? undefined : now?.stamp, signal) === 'unknown' && failed) return false
      if (signal.aborted) return false
      if (await start(project)) return true
      failed = true
      changed = false
    }
  }
}
