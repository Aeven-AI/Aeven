/**
 * Card pictures for the files Aeven made, served at `/api/artifact-preview?sessionId=…&path=…` for the Artifacts
 * page. Each picture has an id that every device of the account computes alike: for a file, from its Session, its
 * logged path, its modification time in seconds and its size, which file sync carries unchanged; for a stored copy,
 * from the copy's content address; both with the renderer's revision and the picture settings. A picture is drawn
 * once and kept under its id in the account's folder below `cacheDir`, which file sync shares with the account's
 * other devices where it runs, so a picture one device drew is not drawn again on another. A request naming the id of
 * a stored picture as `id` is answered from that folder before the Session or the file is looked at, and the browser
 * keeps the answer for good. A file that is not on this device, or that draws nothing here, is answered with the
 * picture another device last stored for it. `revision=1` answers the revision of the renderers and picture
 * settings, and `account=1` answers the caller's account id in `X-Aeven-Account`, for a proxy that caches pictures
 * per account. Drawing waits for a free slot in a small queue; a drawing that fails is tried again after a restart.
 *
 * A web page is screenshotted in a shared headless browser, and so is a Markdown or text file, set first as a white
 * document page and shot as soon as it is laid out; a PDF's first page is drawn by pdf.js in a worker thread; a
 * picture is scaled down; an Office or iWork file shows the picture of the PDF of the same name beside it, else the
 * thumbnail it carries. The file resolves through the workspace file service under the same ownership and read rules
 * as `/api/workspace-file`. With `copy=<attachmentId>` a file not on this device is drawn from that stored copy
 * instead, when the caller's Session log cites it among a result's produced files; a web page's copy gets no
 * picture, because it lacks the folder it loads its parts from.
 *
 * The plugin provides `artifactThumbs`, which gives the Artifacts list each file's picture id.
 * @module @aeven/host-artifact-previews
 */
import { access, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { hostname, tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, sep } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {} from '@aeven/client-connection'
import type {} from '@aeven/api-workspace-files'
import { AttachmentError, type AttachmentId } from '@aeven/attachment'
import type {} from '@aeven/identity-user'
import type {} from '@aeven/session-persistence'
import type { FileSyncFolderId } from '@aeven/file-sync'
import type { FsInfo, FsTarget } from '@aeven/fs'
import type {} from '@aeven/sync'
import type { AppProject, DevServerLoan } from '@aeven/host-app-preview'
import { brandString } from '@aeven/brand'
import { readableEvents, type SessionEvent, type SessionId } from '@aeven/session'
import { BrowserUnavailableError, PreviewBrowser, type Screenshot, type ScreenshotSource } from './browser.ts'
import { builtPage } from './built-page.ts'
import { DrawingQueue, PreviewCache, previewKey, type CachedPreview } from './cache.ts'
import { drawingCard } from './drawing.ts'
import { extensionOf, needsAppServer, previewKind, siblingPdf, type PreviewKind } from './kinds.ts'
import { embeddedThumbnail } from './office.ts'
import { documentPage } from './text.ts'
import { officeToPdf, pdfFirstPage, videoFrame, type ToolRun } from './tools.ts'
import { logTextReader } from './log-text.ts'
import { drawPdf } from './pdf.ts'

export { needsAppServer, previewKind, siblingPdf, type PreviewKind } from './kinds.ts'
export { embeddedThumbnail } from './office.ts'
export { logTextReader, rebuildTexts, type LogTextReader } from './log-text.ts'
export { PreviewCache, DrawingQueue, previewKey } from './cache.ts'

/** Cordis plugin name. */
export const name = 'artifact-previews'

/** The route answers HTTP and resolves files through the workspace file service. */
export const inject = ['connection', 'workspaceFiles', 'fs']

/** Finds a file of one Session on this device; answers undefined for a file not here. */
type ThumbLocate = (path: string) => Promise<{ target: FsTarget; info: FsInfo } | undefined>

/** The ids of card pictures, for the service that lists the files the pictures are of. */
export interface ArtifactThumbs {
  /**
   * The id of the picture of a file on this device. The picture is drawn in the background when the account's
   * folder holds none under that id, so the account's other devices receive it without a reader opening the card here.
   * @param sessionId - the Session that made the file.
   * @param path - the file's path as the Session logged it.
   * @param locate - finds a path of that Session on this device.
   * @param edited - for a page, when its Session last changed a file in the page's folder, in milliseconds since the
   * epoch. For a page that is the `index.html` of an app project, it gives the picture a new id, which is drawn when a
   * card asks for it, else in the background once the project has gone `projectQuietMs` without a change.
   * @returns the id, or undefined for a file of a kind no renderer draws or one not here.
   */
  idOf(
    sessionId: SessionId, path: string, locate: (path: string) => Promise<{ target: FsTarget; info: FsInfo } | undefined>,
    edited?: number,
  ): Promise<string | undefined>
  /**
   * The picture of a file, drawn now when the file is on this device and no picture is stored for its version; for
   * one not here, the picture another device of the account last stored for it. The picture is the card's: `width` by
   * `height` WebP, or a page's or text's screenshot of that size. The caller checks that the reader may reach the Session.
   * @param sessionId - the Session that made the file.
   * @param path - the file's path as the Session or its workspace names it.
   * @param locate - finds a path of that Session on this device.
   * @returns the WebP bytes, or undefined for a file of a kind no renderer draws, one neither here nor drawn by
   * another device, one larger than `maxSourceBytes`, or one whose drawing gave no picture or failed.
   */
  picture(
    sessionId: SessionId, path: string, locate: (path: string) => Promise<{ target: FsTarget; info: FsInfo } | undefined>,
  ): Promise<Uint8Array | undefined>
  /**
   * The picture of a stored copy the Session's log cites, such as a generated clip or a file no longer on this
   * device, drawn now when none is stored for the copy.
   * @param sessionId - the Session whose log cites the copy, read as the acting user.
   * @param path - the file's path, whose extension names its kind.
   * @param attachmentId - the copy's content address.
   * @returns the WebP bytes, or undefined for a kind whose copy has no picture, a copy the log does not cite or this
   * Host cannot read, or one whose drawing gave no picture.
   */
  pictureOfCopy(sessionId: SessionId, path: string, attachmentId: string): Promise<Uint8Array | undefined>
  /**
   * The id of the picture of a stored copy.
   * @param path - the file's path, whose extension names its kind.
   * @param attachmentId - the copy's content address.
   * @returns the id, or undefined for a kind whose copy has no picture.
   */
  idOfCopy(path: string, attachmentId: string): string | undefined
  /**
   * The id of the picture a device of the acting user's account last stored for a file.
   * @param sessionId - the Session that made the file.
   * @param path - the file's path as the Session logged it.
   * @returns the id, or undefined when no device stored one or the picture has not arrived here.
   */
  known(sessionId: SessionId, path: string): Promise<string | undefined>
  /**
   * Record the files this device holds for the acting user's account in the account's shared folder, which file sync
   * carries to its other devices, so they list the same files while this device is off. Written only when it changed.
   * @param files - every file of the account found on this device, each as the list shows it: at least its Session,
   * its path as the Session logged it, and its card picture's id when it has one.
   */
  publishPresent(files: readonly PresentFile[]): Promise<void>
  /**
   * The files the account's other devices last recorded as holding, each as that device's list showed it, so a file is
   * listed even where this Host's copy of its Session's log does not name it yet.
   * @returns the files by `<sessionId>\0<path>`, or undefined when no other device has recorded holding any.
   */
  presentElsewhere(): Promise<ReadonlyMap<string, PresentFile> | undefined>
}

/** One file a device holds, as that device's list showed it; fields besides these are the list's own. */
export interface PresentFile {
  /** The Session that made the file. */
  readonly sessionId: string
  /** The file's path as the Session logged it. */
  readonly path: string
  /** The id of the file's card picture, when it has one. */
  readonly thumb?: string | undefined
  readonly [field: string]: unknown
}

/** Format of a device's record of present files; a record of another format is ignored. */
const PRESENT_FORMAT = 2

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Ids of the card pictures of the files Aeven made. */
    artifactThumbs: ArtifactThumbs
  }
  interface Events {
    /**
     * Another device of an account or shared project recorded other files it holds, as {@link ArtifactThumbs.presentElsewhere}
     * answers them.
     * @mode emit
     * @param bucket - the account's id, or `project-<id>` for a shared project.
     */
    'artifact-previews/present'(bucket: string): void
  }
}

/** A picture id: the leading 40 hex characters of a SHA-256 digest. */
const THUMB_ID = /^[0-9a-f]{40}$/u

/** An account id usable as a directory name. */
const OWNER_NAME = /^[\w-]{1,64}$/u

/**
 * Whether a Session log names a stored copy in a tool result.
 * @param events - the Session log.
 * @param attachmentId - the copy's id.
 * @returns true when some result's metadata or content names it.
 */
function citesCopy(events: readonly SessionEvent[], attachmentId: string): boolean {
  return events.some((event) => {
    // A film's video may be added to its call after the result, by an event this package's event map does not declare.
    const added = event as { readonly type: string; readonly data?: { readonly file?: { readonly attachmentId?: unknown } } }
    if (added.type === 'tool/result-file') return added.data?.file?.attachmentId === attachmentId
    if (event.type !== 'tool/result') return false
    // A produced file names its copy in `meta.producedFiles`, a Motion film in `meta.film`, and a generated picture
    // or clip in the result's own content.
    return JSON.stringify(event.data.meta ?? null).includes(attachmentId)
      || JSON.stringify(event.data.message.content).includes(attachmentId)
  })
}

/**
 * What tells one state of the other devices' present records from the next.
 * @param directory - the folder holding one record per device.
 * @param own - this device's record, which is left out.
 * @returns the records' names, sizes and times; empty where no other device recorded anything.
 */
async function presentStamp(directory: string, own: string): Promise<string> {
  const names = (await readdir(directory).catch(() => [] as string[])).filter(name => name !== own && name.endsWith('.json')).sort()
  const stamps = await Promise.all(names.map(async (name) => {
    const entry = await stat(join(directory, name)).catch(() => undefined)
    return entry === undefined ? name : `${name}:${String(entry.mtimeMs)}:${String(entry.size)}`
  }))
  return stamps.join('|')
}

/**
 * @param left - one string.
 * @param right - another.
 * @returns their order by UTF-16 code units, the same on every device whatever its locale.
 */
function compareCodeUnits(left: string, right: string): number {
  if (left === right) return 0
  return left < right ? -1 : 1
}

/** Kinds a stored copy is drawn for: whole files. A page's copy lacks the folder it loads its parts from. */
const COPY_KINDS: ReadonlySet<PreviewKind> = new Set(['image', 'pdf', 'office', 'text', 'video'])

/** Bumped when a renderer changes what it draws, so every cached picture of that kind is drawn again. */
const RENDER_VERSION: Readonly<Record<PreviewKind, number>> = { image: 1, pdf: 1, office: 2, page: 8, text: 1, video: 2 }

/**
 * This Host names no program that draws a kind of file. The file may well have a picture, which a Host that names the
 * program draws, so the drawing is never recorded as "no picture".
 */
class NoRendererError extends Error {
  /** @param kind - the kind this Host cannot draw. */
  constructor(kind: PreviewKind) {
    super(`artifact-previews: this Host names no program that draws a ${kind} file`)
    this.name = 'NoRendererError'
  }
}

/** Path of the route. */
const ROUTE = '/api/artifact-preview'

/** Deployment settings. */
export interface Config {
  /** Directory the pictures are cached in. */
  cacheDir: string
  /** Chromium executable for page previews; omitted, an installed Chrome, Chromium, Edge or Brave. */
  browserPath?: string
  /** Directory a headless shell is downloaded into when no browser is installed; omitted, nothing is downloaded. */
  browserCacheDir?: string
  /** Picture width in pixels. */
  width: number
  /** Picture height in pixels; the Artifacts cards are 4:5. */
  height: number
  /** Width in pixels of a video's poster, the uncropped frame a player shows before it plays. */
  posterWidth: number
  /** WebP quality, 1 to 100. */
  quality: number
  /** Drawings that run at once. */
  concurrency: number
  /** Budget for drawing one picture, in milliseconds. */
  timeoutMs: number
  /** How long the headless browser stays open with no preview to draw, in milliseconds. */
  browserIdleMs: number
  /** The longest wait for a loaded page's network to go quiet before its screenshot, in milliseconds. */
  networkIdleMs: number
  /** How long a loaded page is given to finish drawing, such as a script-built scene, before its screenshot, in milliseconds. */
  settleMs: number
  /**
   * Largest file read for a picture, in bytes; a larger file gets none, except a page on this disk, of which this many
   * characters of its opening are read and which the browser opens by path.
   */
  maxSourceBytes: number
  /**
   * Built pages to show for an app's source page, relative to its folder and tried in order, such as a Vite or
   * Create React App build beside its `index.html`.
   */
  builtPages: string[]
  /**
   * How long an app project must go without a change before its new picture is drawn in the background, in
   * milliseconds; a card that asks sooner has it drawn at once.
   */
  projectQuietMs: number
  /** Characters of a Markdown or text file set on its document page; the page shows only its top. */
  documentChars: number
  /** Heap ceiling of the PDF worker, in megabytes. */
  maxWorkerHeapMb: number
  /** Characters of a text file's opening the route answers; the card shows fewer. */
  openingChars: number
  /**
   * A page screenshot whose colour channels all vary less than this, as a standard deviation over 0 to 255, while
   * the page shows no text, control or media inside it, is blank, such as a page that drew nothing, and gets no picture.
   */
  blankStdev: number
  /**
   * `pdftocairo` executable that draws a PDF's first page instead of pdf.js, which it outpaces; omitted, pdf.js
   * draws it. A drawing the program fails falls back to pdf.js.
   */
  pdfToolPath?: string
  /**
   * LibreOffice `soffice` executable that turns an Office or iWork file with neither a PDF beside it nor an embedded
   * thumbnail into a PDF to draw; omitted, such a file has no picture.
   */
  officePath?: string
  /** `ffmpeg` executable that takes a video's card picture from its frames; omitted, a video has no picture. */
  ffmpegPath?: string
  /** Directory the programs above work in, one private directory per run; defaults to the OS temp directory. */
  toolDirectory?: string
  /**
   * Argv the programs above run under, such as a bubblewrap jail that sees only `/usr` and `toolDirectory`; their
   * own argv follows it. Omitted, they run directly.
   */
  toolRunner?: string[]
}

export const Config: z<Config> = z.object({
  cacheDir: z.string().required(),
  browserPath: z.string(),
  browserCacheDir: z.string(),
  width: z.natural().min(64).default(480),
  height: z.natural().min(64).default(600),
  posterWidth: z.natural().min(64).default(1280),
  quality: z.natural().min(1).max(100).default(80),
  concurrency: z.natural().min(1).default(2),
  timeoutMs: z.natural().min(1000).default(15_000),
  browserIdleMs: z.natural().min(1000).default(60_000),
  networkIdleMs: z.natural().default(3000),
  settleMs: z.natural().default(800),
  maxSourceBytes: z.natural().min(1).default(64 * 1024 * 1024),
  builtPages: z.array(z.string()).default(['dist/index.html', 'build/index.html']),
  projectQuietMs: z.natural().default(5000),
  documentChars: z.natural().min(1).default(12_000),
  maxWorkerHeapMb: z.natural().min(64).default(512),
  openingChars: z.natural().min(1).default(4000),
  blankStdev: z.number().min(0).max(255).default(3),
  pdfToolPath: z.string(),
  officePath: z.string(),
  ffmpegPath: z.string(),
  toolDirectory: z.string(),
  toolRunner: z.array(z.string()),
})

/** Headers of every response: the caller's own files, revalidated by ETag on each view. */
const HEADERS = { 'Cache-Control': 'private, no-cache', 'X-Content-Type-Options': 'nosniff' }

/** Cache policy of a picture whose address names both the file version and the renderers' revision: it never changes. */
const KEPT = 'private, max-age=31536000, immutable'

/**
 * The version token the artifacts list reports for a file, from the same stat fields.
 * @param info - the file's stat.
 * @returns the token.
 */
function versionToken(info: FsInfo): string {
  return `${String(info.version)}:${String(info.size ?? '')}`
}

/** A plain-text response. */
function plain(status: number, text: string): Response {
  return new Response(text, { status, headers: { ...HEADERS, 'Content-Type': 'text/plain; charset=utf-8' } })
}

/**
 * The answer for a file with no picture: absent, foreign, of a kind no renderer draws, or drawn as none. It is an
 * empty success rather than an error, because "no picture" is an ordinary outcome the card shows as paper, and a
 * browser logs every error status of an image it loads.
 * @param etag - the version's ETag, when known, so a browser revalidates instead of asking again.
 */
function noPicture(etag?: string): Response {
  return new Response(null, { status: 204, headers: etag === undefined ? HEADERS : { ...HEADERS, ETag: etag } })
}

/**
 * Register the preview route.
 * @param ctx - context carrying the connection, the workspace file service and the filesystem.
 * @param config - validated deployment settings.
 */
export function apply(ctx: Context, config: Config): void {
  const queue = new DrawingQueue(config.concurrency)
  const pdfLimits = { timeoutMs: config.timeoutMs, maxHeapMb: config.maxWorkerHeapMb }
  const browser = new PreviewBrowser(
    { browserPath: config.browserPath, browserCacheDir: config.browserCacheDir },
    config.browserIdleMs,
    { networkIdleMs: config.networkIdleMs, settleMs: config.settleMs },
  )
  ctx.effect(() => () => browser.dispose(), 'artifact-previews: browser')
  const picture = { width: config.width, height: config.height, quality: config.quality }
  const logger = ctx.logger(name)
  // Everything a picture depends on besides its file: a change here gives every picture a new address.
  const revision = previewKey([JSON.stringify(RENDER_VERSION), config.width, config.height, config.quality]).slice(0, 16)

  /** The account whose pictures a request reads and writes; one shared folder where nobody is signed in. */
  const ownerOf = (): string => {
    const id = ctx.get('identityUsers')?.actingUser()?.id
    return id !== undefined && OWNER_NAME.test(id) ? id : 'local'
  }
  const projectOfSession = async (sessionId: SessionId): Promise<string | undefined> => {
    const live = ctx.get('sessions')?.get(sessionId)?.header.project
    if (live !== undefined) return live
    return (await ctx.get('sessionPersistence')?.snapshot(sessionId).catch(() => undefined))?.header.project
  }
  /** Sync bucket for a Session's pictures and present records: `project-<id>` when shared, else the acting account. */
  const scopeForSession = async (sessionId: SessionId): Promise<string> => {
    const project = await projectOfSession(sessionId)
    return project !== undefined && OWNER_NAME.test(`project-${project}`) ? `project-${project}` : ownerOf()
  }
  const folderOf = (owner: string): string => join(config.cacheDir, 'shared', owner)
  /** This device's name in the shared folder, the same on every run, unique to this machine and cache directory. */
  const deviceName = previewKey([hostname(), config.cacheDir]).slice(0, 16)
  const deviceRecord = `${deviceName}.json`
  const stores = new Map<string, PreviewCache>()
  /** Accounts whose folder file sync already shares. */
  const shared = new Set<string>()
  const folderIdOf = (owner: string): FileSyncFolderId => brandString<FileSyncFolderId>(`thumbs-${previewKey([owner]).slice(0, 20)}`)
  /** The account or shared project of each folder shared here. */
  const sharedFolders = new Map<FileSyncFolderId, string>()
  /** Share an account's pictures with its other devices, where file sync runs; tried again on the next use after a failure. */
  const share = async (owner: string): Promise<void> => {
    const fileSync = ctx.get('fileSync')
    if (fileSync === undefined || owner === 'local' || !OWNER_NAME.test(owner) || shared.has(owner)) return
    shared.add(owner)
    sharedFolders.set(folderIdOf(owner), owner)
    try {
      await mkdir(folderOf(owner), { recursive: true })
      await fileSync.share({ id: folderIdOf(owner), owner, path: folderOf(owner), derived: true })
    } catch (error) {
      shared.delete(owner)
      logger.warn('sharing the card pictures failed: %s', error instanceof Error ? error.message : String(error))
    }
  }
  // Shared as soon as sync serves the account or project, so its pictures and the files its other devices hold arrive
  // before anyone opens a page that shows them.
  ctx.on('sync/status', (owner) => {
    const state = ctx.get('sync')?.status(owner).state
    if (state !== undefined && state !== 'disabled' && state !== 'starting') void share(owner)
  })
  ctx.on('sync/project-status', (scope) => { void share(scope) })
  /** The state of the other devices' records of each account, as last announced. */
  const presentStamps = new Map<string, string>()
  ctx.on('file-sync/folder', (folder) => {
    const owner = sharedFolders.get(folder)
    if (owner === undefined) return
    void presentStamp(join(folderOf(owner), 'present'), deviceRecord).then((stamp) => {
      const before = presentStamps.get(owner)
      if (before === stamp) return
      presentStamps.set(owner, stamp)
      // The first reading after a start only sets what later ones compare with: the lists are read anew anyway.
      if (before !== undefined) ctx.emit('artifact-previews/present', owner)
    })
  })
  /** An account's pictures. The "no picture" markers stay outside the shared folder: they record what this device could not draw. */
  const storeOf = (owner: string): PreviewCache => {
    let store = stores.get(owner)
    if (store === undefined) {
      store = new PreviewCache(folderOf(owner), join(config.cacheDir, 'none'))
      stores.set(owner, store)
    }
    void share(owner)
    return store
  }

  const fileId = (kind: PreviewKind, sessionId: string, path: string, stamp: string): string =>
    previewKey(['file', RENDER_VERSION[kind], kind, config.width, config.height, config.quality, sessionId, path, stamp]).slice(0, 40)
  const copyId = (kind: PreviewKind, attachmentId: string): string =>
    previewKey(['copy', RENDER_VERSION[kind], kind, config.width, config.height, config.quality, attachmentId]).slice(0, 40)
  const posterId = (attachmentId: string): string =>
    previewKey(['poster', RENDER_VERSION.video, config.posterWidth, config.quality, attachmentId]).slice(0, 40)

  /**
   * What tells one version of a file from the next, the same on every device file sync keeps the file on: its
   * modification time in seconds and its size. A file not on a local disk falls back to its filesystem's own token.
   */
  const stampOf = async (target: FsTarget, info: FsInfo): Promise<string> => {
    if (isAbsolute(target.displayPath)) {
      try {
        const entry = await stat(target.displayPath)
        return `${String(Math.floor(entry.mtimeMs / 1000))}:${String(entry.size)}`
      } catch {
        // Not a file on this machine's own disk, such as one in a remote sandbox: its filesystem's token stands in.
      }
    }
    return versionToken(info)
  }

  /** The file a picture is drawn from: the file itself, or for an Office or iWork file the PDF beside it. */
  interface Subject {
    readonly id: string
    readonly kind: PreviewKind
    readonly path: string
    readonly target: FsTarget
    readonly info: FsInfo
    /** Set for the `index.html` of an app project: the picture is of its build or its dev server. */
    readonly project?: {
      readonly app: AppProject
      /** The latest change the picture shows: of the page, its Session's edits in its folder, or the build. */
      readonly changedAt: number
      /** The page's own modification time or its Session's latest edit in its folder, whichever is later. */
      readonly editedAt: number
    }
  }
  const subjectOf = async (
    sessionId: SessionId, path: string, locate: ThumbLocate, edited?: number,
  ): Promise<Subject | undefined> => {
    const kind = previewKind(path)
    if (kind === undefined) return undefined
    if (kind === 'office') {
      // The skills export a PDF beside a deck or CV, and its first page is that file's picture: one drawing for both.
      const pdfPath = siblingPdf(path)
      const pdf = await locate(pdfPath).catch(() => undefined)
      if (pdf !== undefined && pdf.info.type === 'file') {
        return { id: fileId('pdf', sessionId, pdfPath, await stampOf(pdf.target, pdf.info)), kind: 'pdf', path: pdfPath, ...pdf }
      }
    }
    const located = await locate(path)
    if (located === undefined || located.info.type !== 'file') {
      // An app with no page file of its own, such as a TanStack Start project: its folder's address is the page, and
      // its `package.json` stands for the file whose version the picture follows.
      if (located !== undefined || kind !== 'page' || basename(path) !== 'index.html') return undefined
      const manifest = await locate(join(dirname(path), 'package.json')).catch(() => undefined)
      if (manifest === undefined || !await onDisk(manifest.target)) return undefined
      // A Session with no working directory names the page relative to its own folder, where the manifest was found.
      const app = await ctx.get('appProjects')?.projectAt(isAbsolute(path) ? path : join(dirname(manifest.target.displayPath), 'index.html'))
      if (app === undefined) return undefined
      const built = app.built
      const editedAt = Math.max((await stat(manifest.target.displayPath)).mtimeMs, edited ?? 0)
      const project = { app, editedAt, changedAt: Math.max(editedAt, built?.mtimeMs ?? 0) }
      const builtStamp = (built === undefined ? '' : `${String(Math.floor(built.mtimeMs / 1000))}:${String(built.size)}`) + (app.phone === undefined ? '' : '|phone2')
      const stamp = await stampOf(manifest.target, manifest.info)
      return { id: fileId(kind, sessionId, path, `${stamp}|${String(edited ?? '')}|${builtStamp}`), kind, path, project, ...manifest }
    }
    const stamp = await stampOf(located.target, located.info)
    const app = kind === 'page' && await onDisk(located.target) ? await ctx.get('appProjects')?.projectAt(located.target.displayPath) : undefined
    if (app !== undefined) {
      // A project's page shows its build or its dev server, so the build and the edits beside the page are part of its version.
      const page = await stat(located.target.displayPath)
      const built = app.built
      const editedAt = Math.max(page.mtimeMs, edited ?? 0)
      const project = { app, editedAt, changedAt: Math.max(editedAt, built?.mtimeMs ?? 0) }
      const builtStamp = (built === undefined ? '' : `${String(Math.floor(built.mtimeMs / 1000))}:${String(built.size)}`) + (app.phone === undefined ? '' : '|phone2')
      return { id: fileId(kind, sessionId, path, `${stamp}|${String(edited ?? '')}|${builtStamp}`), kind, path, project, ...located }
    }
    return { id: fileId(kind, sessionId, path, stamp), kind, path, ...located }
  }

  /**
   * Where each device keeps the id of the picture it last stored for a file, in the account's shared folder:
   * `<key>.<device>.txt`, so no two devices write one file and file sync never finds two versions of it.
   */
  const pointersOf = (owner: string, sessionId: string, path: string): { directory: string; key: string } => {
    const key = previewKey(['artifact', sessionId, path]).slice(0, 40)
    return { directory: join(folderOf(owner), 'by-file', key.slice(0, 2)), key }
  }
  /** The ids the account's devices stored for a file, the newest first, with the file each is kept in. */
  const pointersTo = async (owner: string, sessionId: string, path: string): Promise<Array<{ file: string; id: string; at: number }>> => {
    const { directory, key } = pointersOf(owner, sessionId, path)
    // A `<key>.txt` names no device: every device wrote the same one before each had its own.
    const names = (await readdir(directory).catch(() => [] as string[])).filter(name => name.startsWith(`${key}.`) && name.endsWith('.txt'))
    const found = await Promise.all(names.map(async (name) => {
      const file = join(directory, name)
      try {
        const id = (await readFile(file, 'utf8')).trim()
        return THUMB_ID.test(id) ? [{ file, id, at: (await stat(file)).mtimeMs }] : []
      } catch {
        // Removed since the folder was listed, as by a device that erased the conversation.
        return []
      }
    }))
    return found.flat().sort((left, right) => right.at - left.at)
  }
  /** Pointers this run already wrote, by file. */
  const pointed = new Map<string, string>()
  /**
   * Record the picture stored for a file. With `supersede`, the picture this device recorded before is removed unless
   * another device still names it, since nothing lists a version of the file that is gone.
   */
  const point = async (owner: string, sessionId: string, path: string, id: string, supersede = false): Promise<void> => {
    const { directory, key } = pointersOf(owner, sessionId, path)
    const file = join(directory, `${key}.${deviceName}.txt`)
    if (pointed.get(file) === id) return
    pointed.set(file, id)
    try {
      const pointers = await pointersTo(owner, sessionId, path)
      const previous = pointers.find(pointer => pointer.file === file)?.id
      if (previous === id) return
      await mkdir(directory, { recursive: true })
      const temporary = `${file}.${String(process.pid)}.tmp`
      await writeFile(temporary, `${id}\n`)
      await rename(temporary, file)
      const named = pointers.some(pointer => pointer.file !== file && pointer.id === previous)
      if (supersede && previous !== undefined && !named) await storeOf(owner).remove(previous)
    } catch (error) {
      pointed.delete(file)
      logger.debug('picture pointer not written: %s', error instanceof Error ? error.message : String(error))
    }
  }
  const knownId = async (owner: string, sessionId: string, path: string): Promise<string | undefined> =>
    (await pointersTo(owner, sessionId, path))[0]?.id
  /** The picture another device last stored for a file, when it is not the one this device just failed to draw. */
  const knownPicture = async (
    owner: string, sessionId: string, path: string, not?: string,
  ): Promise<{ id: string; image: Uint8Array } | undefined> => {
    for (const { id } of await pointersTo(owner, sessionId, path)) {
      const image = id === not ? undefined : await storeOf(owner).picture(id)
      if (image !== undefined) return { id, image }
    }
    return undefined
  }

  /** Scale a picture to the card, keeping its top, where a page or slide begins. */
  const scaled = async (bytes: Uint8Array): Promise<Uint8Array> => {
    const { default: sharp } = await import('sharp')
    if ((await sharp(bytes).metadata()).format === 'svg') return await drawingCard(bytes, config)
    return new Uint8Array(await sharp(bytes).rotate().resize(config.width, config.height, { fit: 'cover', position: 'top' })
      .webp({ quality: config.quality }).toBuffer())
  }

  /**
   * Whether a screenshot is of a page that drew nothing, or nothing yet: the page showed nothing inside the shot and
   * the picture is one flat colour. A sparse page, such as one button on a white page, is not blank.
   */
  const blank = async (shot: Screenshot): Promise<boolean> => {
    if (shot.shows) return false
    const { default: sharp } = await import('sharp')
    const { channels } = await sharp(shot.image).stats()
    return channels.slice(0, 3).every(channel => channel.stdev < config.blankStdev)
  }

  const tool: ToolRun = { runner: config.toolRunner ?? [], directory: config.toolDirectory ?? tmpdir(), timeoutMs: config.timeoutMs }

  /** A PDF's first page: by the deployment's `pdftocairo` when it names one, else by pdf.js in a worker thread. */
  let pdfTool = config.pdfToolPath
  const pdfPicture = async (data: Uint8Array, signal: AbortSignal): Promise<Uint8Array> => {
    if (pdfTool !== undefined) {
      try {
        // Twice the card's width, as a page is laid out, then scaled and cut to the card from its top.
        return await scaled(await pdfFirstPage(pdfTool, data, config.width * 2, tool, signal))
      } catch (error) {
        signal.throwIfAborted()
        // A machine without the program is not asked again during this run.
        if ((error as { code?: unknown } | null)?.code === 'ENOENT') pdfTool = undefined
        logger.debug('pdftocairo drew nothing, pdf.js draws instead: %s', error instanceof Error ? error.message : String(error))
      }
    }
    // pdf.js takes the bytes for its worker, so it gets a copy the caller's bytes outlive.
    return await drawPdf(data.slice(), picture, pdfLimits, signal)
  }

  /**
   * An Office or iWork file with no PDF beside it: the thumbnail it carries, else its first page through LibreOffice.
   * @throws NoRendererError for a file with no thumbnail where the deployment names no LibreOffice.
   */
  const officePicture = async (path: string, data: Uint8Array, signal: AbortSignal): Promise<CachedPreview> => {
    const thumbnail = embeddedThumbnail(data)
    if (thumbnail !== undefined) return await scaled(thumbnail)
    if (config.officePath === undefined) throw new NoRendererError('office')
    return await pdfPicture(await officeToPdf(config.officePath, data, extensionOf(path), tool, signal), signal)
  }

  /**
   * A video's picture: one representative frame from its start.
   * @throws NoRendererError where the deployment names no ffmpeg.
   */
  const videoPicture = async (path: string, data: Uint8Array, signal: AbortSignal): Promise<CachedPreview> => {
    if (config.ffmpegPath === undefined) throw new NoRendererError('video')
    return await scaled(await videoFrame(config.ffmpegPath, data, extensionOf(path), config.width * 2, tool, signal))
  }

  /**
   * A video's poster: the same representative frame, whole and in the video's own shape.
   * @throws NoRendererError where the deployment names no ffmpeg.
   */
  const videoPoster = async (path: string, data: Uint8Array, signal: AbortSignal): Promise<CachedPreview> => {
    if (config.ffmpegPath === undefined) throw new NoRendererError('video')
    const frame = await videoFrame(config.ffmpegPath, data, extensionOf(path), config.posterWidth, tool, signal)
    const { default: sharp } = await import('sharp')
    return new Uint8Array(await sharp(frame).webp({ quality: config.quality }).toBuffer())
  }

  const read = (target: FsTarget, signal: AbortSignal): Promise<Uint8Array> =>
    ctx.fs.readBytes(target, signal, config.maxSourceBytes)

  /** Whether a path exists on this machine's own disk. */
  const existsOnDisk = (path: string): Promise<boolean> => access(path).then(() => true, () => false)

  /** Whether a target is a file on this machine's own disk, which the browser can open by path. */
  const onDisk = async (target: FsTarget): Promise<boolean> =>
    isAbsolute(target.displayPath) && await existsOnDisk(target.displayPath)

  /** A text file's first `chars` characters, read as a stream so the rest is never decoded. */
  const openingText = async (target: FsTarget, chars: number, signal: AbortSignal): Promise<string> => {
    let text = ''
    for await (const chunk of await ctx.fs.streamText(target, signal)) {
      text += chunk
      if (text.length >= chars) break
    }
    return text.slice(0, chars)
  }


  /**
   * Whether the caller may read a stored copy: the Session must belong to the caller and its log must cite the copy.
   * @returns true when the caller is authorized to read the copy.
   */
  const authorizeCopy = async (sessionId: SessionId, attachmentId: string, signal: AbortSignal): Promise<boolean> => {
    const persistence = ctx.get('sessionPersistence')
    const attachments = ctx.get('attachments')
    if (persistence === undefined || attachments === undefined) return false
    const inspection = await persistence.inspect(sessionId, signal)
    const identity = ctx.get('identityUsers')
    // A member who joined a chat that hides its earlier history reads no copy only its earlier events cite.
    return identity?.mayReach(inspection.meta) !== false
      && citesCopy(readableEvents(inspection.events, identity?.historyStart(inspection.meta)), attachmentId)
  }

  /**
   * Read an authorized stored copy's bytes from the attachment store.
   * @returns the bytes, or undefined when too large or held neither here nor by a device of the account.
   */
  const readStoredCopy = async (attachmentId: string, signal: AbortSignal): Promise<Uint8Array | undefined> => {
    const attachments = ctx.get('attachments')
    if (attachments === undefined) return undefined
    const id = brandString<AttachmentId>(attachmentId)
    const held = await attachments.objectBytes(id)
    if (held !== undefined && held > config.maxSourceBytes) return undefined
    // A copy another device of the account stored is fetched as the store fetches any object a read lacks.
    const bytes = await attachments.readObject(id, signal).catch((error: unknown) => {
      if (error instanceof AttachmentError && error.code === 'ATTACHMENT_NOT_FOUND') return undefined
      throw error
    })
    return bytes === undefined || bytes.byteLength > config.maxSourceBytes ? undefined : bytes
  }

  const logTexts = logTextReader(ctx)

  /** Draw a whole file's picture from its bytes, for a stored copy; `none` when it has none. */
  const drawBytes = async (kind: PreviewKind, path: string, bytes: Uint8Array, signal: AbortSignal): Promise<CachedPreview> => {
    switch (kind) {
      case 'image':
        return await scaled(bytes)
      case 'pdf':
        return await pdfPicture(bytes, signal)
      case 'office':
        return await officePicture(path, bytes, signal)
      case 'text': {
        const text = new TextDecoder().decode(bytes).slice(0, config.documentChars)
        const shot = await browser.screenshot({ kind: 'html', html: documentPage(text, !/\.txt$/iu.test(path)), still: true }, picture, config.timeoutMs, signal)
        return await blank(shot) ? 'none' : shot.image
      }
      case 'video':
        return await videoPicture(path, bytes, signal)
      case 'page':
        // A page's copy lacks the folder it loads its parts from, and no request draws one.
        return 'none'
      default: {
        const unknown: never = kind
        throw new Error(`artifact-previews: no renderer for ${String(unknown)}`)
      }
    }
  }

  /** Draw one file's picture; `none` when the file has none. */
  const draw = async (kind: PreviewKind, path: string, target: FsTarget, signal: AbortSignal): Promise<CachedPreview> => {
    switch (kind) {
      case 'image':
        return await scaled(await read(target, signal))
      case 'pdf':
        return await pdfPicture(await read(target, signal), signal)
      case 'office':
        return await officePicture(path, await read(target, signal), signal)
      case 'video':
        return await videoPicture(path, await read(target, signal), signal)
      case 'page': {
        // A page on this machine's own disk opens from its file, so its stylesheets, scripts and images load, and
        // only its opening is read here, so a page larger than `maxSourceBytes` is still drawn.
        const local = await onDisk(target)
        const html = local ? await openingText(target, config.maxSourceBytes, signal) : new TextDecoder().decode(await read(target, signal))
        // An app's source page draws nothing without its server; its build beside it, when there is one, is the app.
        let file = local ? target.displayPath : undefined
        if (needsAppServer(html)) {
          file = local ? await builtPage(dirname(target.displayPath), config.builtPages) : undefined
          if (file === undefined) return 'none'
        }
        const shot = await browser.screenshot(file !== undefined ? { kind: 'file', path: file } : { kind: 'html', html }, picture, config.timeoutMs, signal)
        return await blank(shot) ? 'none' : shot.image
      }
      case 'text': {
        const text = await openingText(target, config.documentChars, signal)
        const shot = await browser.screenshot({ kind: 'html', html: documentPage(text, !/\.txt$/iu.test(path)), still: true }, picture, config.timeoutMs, signal)
        return await blank(shot) ? 'none' : shot.image
      }
      default: {
        const unknown: never = kind
        throw new Error(`artifact-previews: no renderer for ${String(unknown)}`)
      }
    }
  }

  /** Pictures whose drawing threw during this run; asked again after a restart, since the cause may have passed. */
  const failed = new Set<string>()
  /** The stored picture of an id, drawn once; a failed drawing and a missing browser are not recorded against the file. */
  const pictureOf = async (owner: string, id: string, drawn: () => Promise<CachedPreview>): Promise<CachedPreview> => {
    if (failed.has(id)) return 'none'
    try {
      return await storeOf(owner).get(id, () => queue.run(drawn))
    } catch (error) {
      if (error instanceof BrowserUnavailableError) throw error
      failed.add(id)
      // A Host that names no program for the kind says nothing about the file: no marker, and nothing to warn of.
      if (error instanceof NoRendererError) return 'none'
      logger.warn('no preview for %s: %s', id, error instanceof Error ? error.message : String(error))
      return 'none'
    }
  }
  /**
   * An app project's page: its build when the build is newer than the page and its Session's edits, else the page as
   * the project's dev server answers it, else its older build. A project with neither has no picture.
   */
  const drawProject = async (project: NonNullable<Subject['project']>, signal: AbortSignal): Promise<CachedPreview> => {
    const built = project.app.built
    let source: ScreenshotSource | undefined = built !== undefined && built.mtimeMs >= project.editedAt ? { kind: 'file', path: built.page } : undefined
    let loan: DevServerLoan | undefined
    if (source === undefined) {
      loan = await ctx.get('appProjects')?.lend(project.app)
      if (loan !== undefined) source = { kind: 'url', url: `${loan.origin}/` }
      else if (built !== undefined) source = { kind: 'file', path: built.page }
    }
    if (source === undefined) return 'none'
    try {
      const shot = await browser.screenshot(source, picture, config.timeoutMs, signal, project.app.phone)
      return await blank(shot) ? 'none' : shot.framed ?? shot.image
    } finally {
      loan?.release()
    }
  }
  const drawSubject = (owner: string, subject: Subject): Promise<CachedPreview> =>
    pictureOf(owner, subject.id, () => {
      const signal = AbortSignal.timeout(config.timeoutMs * 2)
      if (subject.project !== undefined) return drawProject(subject.project, signal)
      return draw(subject.kind, subject.path, subject.target, signal)
    })

  let disposed = false
  ctx.effect(() => () => { disposed = true }, 'artifact-previews: background drawings')
  /** Whether the plugin stopped; read through a call, since a check before an await does not hold after it. */
  const stopped = (): boolean => disposed
  /** Ids already drawn or queued in the background during this run. */
  const ahead = new Set<string>()
  /** The background drawings, one at a time, so a reader's own requests always find a free slot. */
  let behind: Promise<void> = Promise.resolve()
  const drawAhead = (owner: string, sessionId: SessionId, path: string, subject: Subject): void => {
    if (ahead.has(subject.id)) return
    ahead.add(subject.id)
    behind = behind.then(async () => {
      if (stopped()) return
      const bounded = !(subject.kind === 'page' && await onDisk(subject.target))
      if (bounded && subject.info.size !== undefined && subject.info.size > config.maxSourceBytes) return
      const image = await drawSubject(owner, subject)
      if (image !== 'none') await point(owner, sessionId, path, subject.id, subject.project !== undefined)
    }).catch((error: unknown) => {
      logger.debug('picture not drawn ahead: %s', error instanceof Error ? error.message : String(error))
    })
  }
  /** Each app project page's drawing that waits for the project to go quiet, by account, Session and path; the newest version only. */
  const waiting = new Map<string, { readonly id: string; readonly timer: ReturnType<typeof setTimeout> }>()
  ctx.effect(() => () => {
    for (const { timer } of waiting.values()) clearTimeout(timer)
    waiting.clear()
  }, 'artifact-previews: quiet-period drawings')
  const drawQuiet = (owner: string, sessionId: SessionId, path: string, subject: Subject & { project: NonNullable<Subject['project']> }): void => {
    if (ahead.has(subject.id)) return
    const key = `${owner}\0${sessionId}\0${path}`
    const known = waiting.get(key)
    if (known?.id === subject.id) return
    if (known !== undefined) clearTimeout(known.timer)
    const timer = setTimeout(() => {
      waiting.delete(key)
      drawAhead(owner, sessionId, path, subject)
    }, Math.max(0, subject.project.changedAt + config.projectQuietMs - Date.now()))
    timer.unref()
    waiting.set(key, { id: subject.id, timer })
  }

  /** What this run last wrote to each account's record, so an unchanged list is not written again. */
  const published = new Map<string, string>()

  /** Rewrite this device's record of an account's files without one Session's files. */
  const unpublishSession = async (owner: string, sessionId: SessionId): Promise<void> => {
    const file = join(folderOf(owner), 'present', deviceRecord)
    let record: { format?: unknown; device?: unknown; files?: unknown }
    try {
      record = JSON.parse(await readFile(file, 'utf8')) as typeof record
    } catch {
      // No record of this account on this device, or one cut short: the next publish writes it whole.
      return
    }
    if (record.format !== PRESENT_FORMAT || !Array.isArray(record.files)) return
    const files = (record.files as unknown[]).filter(entry =>
      typeof entry !== 'object' || entry === null || (entry as Record<string, unknown>).sessionId !== sessionId)
    if (files.length === record.files.length) return
    const body = JSON.stringify(files)
    const temporary = `${file}.${String(process.pid)}.tmp`
    await writeFile(temporary, `{"format":${String(PRESENT_FORMAT)},"device":${JSON.stringify(record.device)},"files":${body}}\n`)
    await rename(temporary, file)
    published.set(owner, body)
  }

  // An erased Session's pictures go with it: the picture each previewable file its log names last pointed to, the
  // pointers, its files in this device's record, and its rebuilt file texts. File sync takes the shared ones off the
  // account's other devices.
  // A moved Session's log names the same files under its new id, so its pictures stay.
  ctx.on('session-persistence/erased', (header, events, _origin, replacedBy) => {
    if (replacedBy !== undefined) return
    const sessionId = header.id
    const primary = header.owner !== undefined && OWNER_NAME.test(header.owner) ? header.owner : 'local'
    const projectBucket = header.project !== undefined && OWNER_NAME.test(`project-${header.project}`)
      ? [`project-${header.project}`]
      : []
    const members = header.project === undefined
      ? []
      : (ctx.get('identityUsers')?.projectMembers(header.project) ?? []).filter(member => OWNER_NAME.test(member))
    const owners = [...new Set([...projectBucket, primary, ...members])]
    logTexts.forget(sessionId)
    void (async () => {
      const paths = previewablePaths(events)
      const posters = new Set(JSON.stringify(events).match(/sha256:[0-9a-f]{64}/gu))
      for (const owner of owners) {
        await unpublishSession(owner, sessionId)
        const store = storeOf(owner)
        for (const path of paths) {
          for (const { file, id } of await pointersTo(owner, sessionId, path)) {
            await store.remove(id)
            await rm(file, { force: true })
            pointed.delete(file)
          }
        }
        // A poster has no pointer: its id follows from the stored video's, which the log names.
        for (const copy of posters) await store.remove(posterId(copy))
      }
    })().catch((error: unknown) => {
      logger.warn('removing the pictures of erased session %s failed: %s', sessionId, error instanceof Error ? error.message : String(error))
    })
  })

  /** Parsed peer present-file records cached by file path and stat stamp (`mtimeMs:size`). */
  const presentCache = new Map<string, {
    readonly stamp: string
    readonly recorded: boolean
    readonly entries: ReadonlyArray<readonly [string, PresentFile]>
  }>()
  const readPresentRecord = async (filePath: string): Promise<{
    readonly recorded: boolean
    readonly entries: ReadonlyArray<readonly [string, PresentFile]>
  } | undefined> => {
    const info = await stat(filePath).catch(() => undefined)
    if (info === undefined || !info.isFile()) {
      presentCache.delete(filePath)
      return undefined
    }
    const stamp = `${String(info.mtimeMs)}:${String(info.size)}`
    const cached = presentCache.get(filePath)
    if (cached?.stamp === stamp) return cached
    let record: unknown
    try {
      record = JSON.parse(await readFile(filePath, 'utf8'))
    } catch {
      // A record another device is still writing, or one cut short, is read again on the next scan.
      return undefined
    }
    const parsed = record as { format?: unknown; files?: unknown }
    if (parsed.format !== PRESENT_FORMAT || !Array.isArray(parsed.files)) {
      const empty = { stamp, recorded: false, entries: [] as const }
      presentCache.set(filePath, empty)
      return empty
    }
    const entries: Array<readonly [string, PresentFile]> = []
    for (const entry of parsed.files as unknown[]) {
      if (typeof entry !== 'object' || entry === null) continue
      const file = entry as Record<string, unknown>
      if (typeof file.sessionId !== 'string' || typeof file.path !== 'string') continue
      const thumb = typeof file.thumb === 'string' && THUMB_ID.test(file.thumb) ? file.thumb : undefined
      entries.push([`${file.sessionId}\0${file.path}`, { ...file, sessionId: file.sessionId, path: file.path, thumb }])
    }
    const value = { stamp, recorded: parsed.files.length > 0, entries }
    presentCache.set(filePath, value)
    return value
  }

  ctx.provide('artifactThumbs', {
    idOf: async (sessionId, path, locate, edited) => {
      const subject = await subjectOf(sessionId, path, locate, edited)
      if (subject === undefined) return undefined
      const owner = await scopeForSession(sessionId)
      // A project's background drawing waits for its edits to settle; a card that asks first draws it at once.
      if (subject.project === undefined) drawAhead(owner, sessionId, path, subject)
      else drawQuiet(owner, sessionId, path, { ...subject, project: subject.project })
      return subject.id
    },
    picture: async (sessionId, path, locate) => {
      const subject = await subjectOf(sessionId, path, locate)
      // A file not on this device has the picture another device drew of it, as its card shows.
      if (subject === undefined) return (await knownPicture(await scopeForSession(sessionId), sessionId, path))?.image
      const bounded = !(subject.kind === 'page' && await onDisk(subject.target))
      if (bounded && subject.info.size !== undefined && subject.info.size > config.maxSourceBytes) return undefined
      const owner = await scopeForSession(sessionId)
      let image: CachedPreview
      try {
        image = await drawSubject(owner, subject)
      } catch (error) {
        // Only a missing browser reaches here; drawSubject answers every other failure as no picture.
        logger.debug('no picture of %s: %s', path, error instanceof Error ? error.message : String(error))
        return undefined
      }
      if (image === 'none') return undefined
      await point(owner, sessionId, path, subject.id, subject.project !== undefined)
      return image
    },
    pictureOfCopy: async (sessionId, path, attachmentId) => {
      const kind = previewKind(path)
      if (kind === undefined || !COPY_KINDS.has(kind)) return undefined
      const signal = AbortSignal.timeout(config.timeoutMs * 2)
      let image: CachedPreview
      try {
        if (!await authorizeCopy(sessionId, attachmentId, signal)) return undefined
        const owner = await scopeForSession(sessionId)
        image = await pictureOf(owner, copyId(kind, attachmentId), async () => {
          const bytes = await readStoredCopy(attachmentId, signal)
          return bytes === undefined ? 'none' : await drawBytes(kind, path, bytes, signal)
        })
      } catch (error) {
        // An absent Session or a copy this Host cannot read has no picture, as the route answers it.
        logger.debug('no picture of copy %s: %s', attachmentId, error instanceof Error ? error.message : String(error))
        return undefined
      }
      return image === 'none' ? undefined : image
    },
    idOfCopy: (path, attachmentId) => {
      const kind = previewKind(path)
      return kind === undefined || !COPY_KINDS.has(kind) ? undefined : copyId(kind, attachmentId)
    },
    known: async (sessionId, path) => {
      const owner = await scopeForSession(sessionId)
      const id = await knownId(owner, sessionId, path)
      return id !== undefined && await storeOf(owner).has(id) ? id : undefined
    },
    publishPresent: async (files) => {
      const byBucket = new Map<string, PresentFile[]>()
      const fallback = ownerOf()
      byBucket.set(fallback, [])
      const buckets = new Map<string, Promise<string>>()
      for (const file of files) {
        const known = buckets.get(file.sessionId) ?? scopeForSession(brandString<SessionId>(file.sessionId))
        buckets.set(file.sessionId, known)
        const bucket = await known
        const list = byBucket.get(bucket) ?? []
        list.push(file)
        byBucket.set(bucket, list)
      }
      for (const [bucket, bucketFiles] of byBucket) {
        void share(bucket)
        // One order for one set of files: scans list them in the order of the account they ran as, and a record
        // rewritten in another order would send every other device scanning again, which rewrites theirs in turn.
        const inOrder = [...bucketFiles].sort((left, right) => (
          compareCodeUnits(left.sessionId, right.sessionId) || compareCodeUnits(left.path, right.path)
        ))
        const body = JSON.stringify(inOrder)
        if (published.get(bucket) === body) continue
        const file = join(folderOf(bucket), 'present', deviceRecord)
        try {
          await mkdir(dirname(file), { recursive: true })
          const temporary = `${file}.${String(process.pid)}.tmp`
          await writeFile(temporary, `{"format":${String(PRESENT_FORMAT)},"device":${JSON.stringify(hostname())},"files":${body}}\n`)
          await rename(temporary, file)
          published.set(bucket, body)
        } catch (error) {
          logger.warn('present files not recorded: %s', error instanceof Error ? error.message : String(error))
        }
      }
    },
    presentElsewhere: async () => {
      const acting = ownerOf()
      const buckets = new Set<string>([acting])
      const users = ctx.get('identityUsers')
      const userId = users?.actingUser()?.id
      const sharedRoot = join(config.cacheDir, 'shared')
      for (const entry of await readdir(sharedRoot).catch(() => [] as string[])) {
        if (!entry.startsWith('project-')) continue
        const projectId = entry.slice('project-'.length)
        if (userId === undefined || users?.projectRole(projectId, userId) !== undefined) buckets.add(entry)
      }
      const files = new Map<string, PresentFile>()
      let recorded = false
      const PRESENT_CONCURRENCY = 8
      for (const bucket of buckets) {
        const directory = join(folderOf(bucket), 'present')
        const names = await readdir(directory).catch(() => [] as string[])
        const paths = names
          .filter(name => name !== deviceRecord && name.endsWith('.json'))
          .map(name => join(directory, name))
        const active = new Set(paths)
        const prefix = `${directory}${sep}`
        for (const cachedPath of presentCache.keys()) {
          if (cachedPath.startsWith(prefix) && !active.has(cachedPath)) presentCache.delete(cachedPath)
        }
        const results = new Array<Awaited<ReturnType<typeof readPresentRecord>>>(paths.length)
        let next = 0
        await Promise.all(Array.from({ length: Math.min(PRESENT_CONCURRENCY, paths.length) }, async () => {
          while (next < paths.length) {
            const index = next
            next += 1
            results[index] = await readPresentRecord(paths[index] as string)
          }
        }))
        for (const parsed of results) {
          if (parsed === undefined) continue
          // A device that holds none of the account's files says nothing about where they are; another device that has
          // not recorded its files yet may hold them.
          if (parsed.recorded) recorded = true
          for (const [key, item] of parsed.entries) {
            const known = files.get(key)
            if (known === undefined || (known.thumb === undefined && item.thumb !== undefined)) {
              files.set(key, item)
            }
          }
        }
      }
      return recorded ? files : undefined
    },
  } satisfies ArtifactThumbs)

  /** A picture's response; one whose address names the picture's own id never changes and is kept by the browser. */
  const pictured = (request: Request, image: Uint8Array, id: string, asked: string | null): Response =>
    new Response(request.method === 'HEAD' ? null : image.slice(), {
      status: 200,
      headers: {
        ...HEADERS, ...asked === id ? { 'Cache-Control': KEPT } : {}, ETag: `"${id}"`, 'Content-Type': 'image/webp', 'Content-Length': String(image.byteLength),
      },
    })

  ctx.effect(() => ctx.connection.fetch.register({
    path: ROUTE,
    methods: ['GET', 'HEAD'],
    fetch: async (request) => {
      const url = new URL(request.url)
      if (url.searchParams.get('revision') === '1') return plain(200, revision)
      // A proxy in front of the Host asks whose request this is, to keep one copy of each picture per account and
      // answer every device of that account from it. Nobody signed in has no account to name.
      if (url.searchParams.get('account') === '1') {
        const signedIn = ctx.get('identityUsers')?.actingUser()?.id
        return signedIn === undefined || !OWNER_NAME.test(signedIn)
          ? plain(401, 'no account')
          : new Response(null, { status: 204, headers: { ...HEADERS, 'X-Aeven-Account': signedIn } })
      }
      const sessionId = url.searchParams.get('sessionId')
      const path = url.searchParams.get('path')
      if (sessionId === null || sessionId === '' || path === null || path === '' || path.includes('\0')) {
        return plain(400, 'sessionId and path are required')
      }
      const kind = previewKind(path)
      if (kind === undefined) return noPicture()
      const id = brandString<SessionId>(sessionId)
      const owner = await scopeForSession(id)
      // A picture already stored under the id the list gave is answered before the Session or the file is looked at.
      const asked = url.searchParams.get('id')
      if (asked !== null && THUMB_ID.test(asked)) {
        const stored = await storeOf(owner).picture(asked)
        if (stored !== undefined) return pictured(request, stored, asked, asked)
      }
      /** The picture another device stored for this file, for one that is absent here or draws nothing here. */
      const elsewhere = async (not?: string): Promise<Response> => {
        const known = await knownPicture(owner, id, path, not)
        return known === undefined ? noPicture(not === undefined ? undefined : `"${not}"`) : pictured(request, known.image, known.id, null)
      }
      // A file not on this device is drawn from the stored copy its Session's log cites; a copy never changes.
      const copy = url.searchParams.get('copy')
      if (copy !== null && copy !== '') {
        // A player's poster: the stored video's frame, uncropped. Its address names the copy's content, so the
        // browser keeps it for good.
        if (kind === 'video' && url.searchParams.get('whole') === '1') {
          const key = posterId(copy)
          try {
            const known = await storeOf(owner).picture(key)
            if (known !== undefined) return pictured(request, known, key, key)
            if (!await authorizeCopy(id, copy, request.signal)) return noPicture()
            const bytes = await readStoredCopy(copy, request.signal)
            if (bytes === undefined) return noPicture()
            const image = await pictureOf(owner, key, () => videoPoster(path, bytes, AbortSignal.timeout(config.timeoutMs * 2)))
            return image === 'none' ? noPicture() : pictured(request, image, key, key)
          } catch (error) {
            logger.debug('poster unavailable: %s', error instanceof Error ? error.message : String(error))
            return noPicture()
          }
        }
        if (!COPY_KINDS.has(kind)) return await elsewhere()
        const key = copyId(kind, copy)
        if (request.headers.get('if-none-match') === `"${key}"`) return new Response(null, { status: 304, headers: { ...HEADERS, ETag: `"${key}"` } })
        let image: CachedPreview
        try {
          if (!await authorizeCopy(id, copy, request.signal)) return await elsewhere()
          const cached = await storeOf(owner).picture(key)
          if (cached !== undefined) {
            await point(owner, id, path, key)
            return pictured(request, cached, key, asked)
          }
          const bytes = await readStoredCopy(copy, request.signal)
          if (bytes === undefined) return await elsewhere()
          image = await pictureOf(owner, key, () => drawBytes(kind, path, bytes, AbortSignal.timeout(config.timeoutMs * 2)))
        } catch (error) {
          // An absent Session or a copy this Host cannot read has no picture, as an absent file has none.
          logger.debug('preview unavailable: %s', error instanceof Error ? error.message : String(error))
          return noPicture()
        }
        if (image === 'none') return await elsewhere(key)
        await point(owner, id, path, key)
        return pictured(request, image, key, asked)
      }
      const editedParam = Number(url.searchParams.get('edited') ?? '')
      const edited = Number.isSafeInteger(editedParam) && editedParam > 0 ? editedParam : undefined
      let subject: Subject | undefined
      try {
        // A picture never waits for a sync to bring the file: a file not here has no picture of its own now.
        subject = await subjectOf(id, path, located => ctx.workspaceFiles.locateFile(id, located, request.signal, false), edited)
      } catch {
        // An absent or foreign Session and a refused path, such as another device's, all read as absent.
        subject = undefined
      }
      if (subject === undefined) {
        // A Markdown or text file not on this device is drawn from the text its Session's log records.
        if (kind === 'text') {
          const text = await logTexts.read(id, path, request.signal).catch(() => undefined)
          if (text !== undefined) {
            const key = previewKey(['log', RENDER_VERSION.text, config.width, config.height, config.quality, id, path, previewKey([text])]).slice(0, 40)
            if (request.headers.get('if-none-match') === `"${key}"`) return new Response(null, { status: 304, headers: { ...HEADERS, ETag: `"${key}"` } })
            const image = await pictureOf(owner, key, async () => {
              const shot = await browser.screenshot(
                { kind: 'html', html: documentPage(text.slice(0, config.documentChars), !/\.txt$/iu.test(path)), still: true },
                picture, config.timeoutMs, AbortSignal.timeout(config.timeoutMs * 2),
              )
              return await blank(shot) ? 'none' : shot.image
            }).catch(() => 'none' as const)
            if (image !== 'none') {
              // The list then names this picture's id, so the browser keeps the card and asks nothing on later visits.
              await point(owner, id, path, key)
              return pictured(request, image, key, asked)
            }
          }
        }
        return await elsewhere()
      }
      // A page on this disk is opened by path and only its opening is read, so its size does not bar a picture.
      const bounded = !(subject.kind === 'page' && await onDisk(subject.target))
      if (bounded && subject.info.size !== undefined && subject.info.size > config.maxSourceBytes) return await elsewhere()
      if (request.headers.get('if-none-match') === `"${subject.id}"`) {
        return new Response(null, { status: 304, headers: { ...HEADERS, ETag: `"${subject.id}"` } })
      }
      let image: CachedPreview
      try {
        // The drawing outlives the request that started it: a reader who scrolls away must not cancel the one
        // drawing every later view of this version reads.
        image = await drawSubject(owner, subject)
      } catch (error) {
        logger.debug('preview unavailable: %s', error instanceof Error ? error.message : String(error))
        return noPicture()
      }
      if (image === 'none') return await elsewhere(subject.id)
      await point(owner, id, path, subject.id, subject.project !== undefined)
      return pictured(request, image, subject.id, asked)
    },
  }), 'artifact-previews: /api/artifact-preview')
}

/**
 * Every path with a picture kind that a Session's log names anywhere in its events, with the PDF beside each Office
 * or iWork file, which stands in for its picture.
 * @param events - the Session's log.
 * @returns the paths, once each.
 */
export function previewablePaths(events: readonly SessionEvent[]): Set<string> {
  const paths = new Set<string>()
  const visit = (value: unknown): void => {
    if (typeof value === 'string') {
      if (value.length > 4096 || value.includes('\n') || !/[\\/]/u.test(value)) return
      const kind = previewKind(value)
      if (kind === undefined) return
      paths.add(value)
      if (kind === 'office') paths.add(siblingPdf(value))
      return
    }
    if (Array.isArray(value)) {
      for (const item of value) visit(item)
      return
    }
    if (value !== null && typeof value === 'object') for (const child of Object.values(value)) visit(child)
  }
  for (const event of events) visit(event)
  return paths
}
