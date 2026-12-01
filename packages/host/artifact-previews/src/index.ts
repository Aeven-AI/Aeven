/**
 * Card pictures for the files Aeven made, served at `/api/artifact-preview?sessionId=…&path=…` for the Artifacts
 * page. Each file version is drawn once and kept on disk: the key is the file's identity, its filesystem freshness
 * token and size, the renderer's revision, and the picture settings, so a later request reads the cache. `revision=1`
 * answers the revision of the renderers and picture settings. A picture whose address carries that revision as `r`
 * and the file's current version as `ver` never changes, so the browser keeps it for good and a reloaded page asks for
 * nothing; a renderer change gives every picture a new address. Any other answer is revalidated by its key as ETag.
 * Drawing waits for a free slot in a small queue.
 *
 * A web page is screenshotted in a shared headless browser, and so is a Markdown or text file, set first as a white
 * document page; a PDF's first page is drawn by pdf.js in a worker thread; a picture is scaled down; an Office or
 * iWork file shows the thumbnail it carries, else the PDF of the same name beside it. The file resolves through the
 * workspace file service under the same ownership and read rules as `/api/workspace-file`. With `copy=<attachmentId>`
 * a file not on this device is drawn from that stored copy instead, when the caller's Session log cites it among a
 * result's produced files; a web page's copy gets no picture, because it lacks the folder it loads its parts from.
 * @module @aeven/host-artifact-previews
 */
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, isAbsolute, join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {} from '@aeven/client-connection'
import type {} from '@aeven/api-workspace-files'
import type { FileAttachmentRef } from '@aeven/attachment'
import type {} from '@aeven/identity-user'
import type {} from '@aeven/session-persistence'
import type { FsInfo, FsTarget } from '@aeven/fs'
import { brandString } from '@aeven/brand'
import type { SessionEvent, SessionId } from '@aeven/session'
import { BrowserUnavailableError, PreviewBrowser } from './browser.ts'
import { DrawingQueue, PreviewCache, previewKey, type CachedPreview } from './cache.ts'
import { needsAppServer, previewKind, siblingPdf, type PreviewKind } from './kinds.ts'
import { embeddedThumbnail } from './office.ts'
import { documentPage } from './text.ts'
import { drawPdf } from './pdf.ts'

export { needsAppServer, previewKind, siblingPdf, type PreviewKind } from './kinds.ts'
export { embeddedThumbnail } from './office.ts'
export { PreviewCache, DrawingQueue, previewKey } from './cache.ts'

/** Cordis plugin name. */
export const name = 'artifact-previews'

/** The route answers HTTP and resolves files through the workspace file service. */
export const inject = ['connection', 'workspaceFiles', 'fs']

/**
 * Whether a Session log names a stored copy among a tool result's produced files.
 * @param events - the Session log.
 * @param attachmentId - the copy's id.
 * @returns true when some result's `meta.producedFiles` cites it.
 */
function citesCopy(events: readonly SessionEvent[], attachmentId: string): boolean {
  return events.some((event) => {
    if (event.type !== 'tool/result') return false
    const produced = (event.data.meta as { producedFiles?: unknown } | undefined)?.producedFiles
    return Array.isArray(produced) && produced.some(file => (file as { attachmentId?: unknown } | null)?.attachmentId === attachmentId)
  })
}

/** Kinds a stored copy is drawn for: whole files. A page's copy lacks the folder it loads its parts from. */
const COPY_KINDS: ReadonlySet<PreviewKind> = new Set(['image', 'pdf', 'office', 'text'])

/** Bumped when a renderer changes what it draws, so every cached picture of that kind is drawn again. */
const RENDER_VERSION: Readonly<Record<PreviewKind, number>> = { image: 1, pdf: 1, office: 1, page: 4, text: 1 }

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
  /** Characters of a Markdown or text file set on its document page; the page shows only its top. */
  documentChars: number
  /** Heap ceiling of the PDF worker, in megabytes. */
  maxWorkerHeapMb: number
  /** Characters of a text file's opening the route answers; the card shows fewer. */
  openingChars: number
  /**
   * A page screenshot whose colour channels all vary less than this, as a standard deviation over 0 to 255, is
   * blank, such as a page that drew nothing, and gets no picture.
   */
  blankStdev: number
}

export const Config: z<Config> = z.object({
  cacheDir: z.string().required(),
  browserPath: z.string(),
  browserCacheDir: z.string(),
  width: z.natural().min(64).default(480),
  height: z.natural().min(64).default(600),
  quality: z.natural().min(1).max(100).default(80),
  concurrency: z.natural().min(1).default(2),
  timeoutMs: z.natural().min(1000).default(15_000),
  browserIdleMs: z.natural().min(1000).default(60_000),
  networkIdleMs: z.natural().default(3000),
  settleMs: z.natural().default(800),
  maxSourceBytes: z.natural().min(1).default(64 * 1024 * 1024),
  builtPages: z.array(z.string()).default(['dist/index.html', 'build/index.html']),
  documentChars: z.natural().min(1).default(12_000),
  maxWorkerHeapMb: z.natural().min(64).default(512),
  openingChars: z.natural().min(1).default(4000),
  blankStdev: z.number().min(0).max(255).default(3),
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
  const cache = new PreviewCache(config.cacheDir)
  const queue = new DrawingQueue(config.concurrency)
  const pdfLimits = { timeoutMs: config.timeoutMs, maxHeapMb: config.maxWorkerHeapMb }
  const browser = new PreviewBrowser(
    { browserPath: config.browserPath, browserCacheDir: config.browserCacheDir },
    config.browserIdleMs,
    { networkIdleMs: config.networkIdleMs, settleMs: config.settleMs },
  )
  ctx.effect(() => () => { void browser.close() }, 'artifact-previews: browser')
  const picture = { width: config.width, height: config.height, quality: config.quality }
  const logger = ctx.logger(name)
  // Everything a picture depends on besides its file: a change here gives every picture a new address.
  const revision = previewKey([JSON.stringify(RENDER_VERSION), config.width, config.height, config.quality]).slice(0, 16)

  /** Scale a picture to the card, keeping its top, where a page or slide begins. */
  const scaled = async (bytes: Uint8Array): Promise<Uint8Array> => {
    const { default: sharp } = await import('sharp')
    return new Uint8Array(await sharp(bytes).rotate().resize(config.width, config.height, { fit: 'cover', position: 'top' })
      .webp({ quality: config.quality }).toBuffer())
  }

  /** Whether a screenshot shows one flat colour: a page that drew nothing, or nothing yet. */
  const blank = async (image: Uint8Array): Promise<boolean> => {
    const { default: sharp } = await import('sharp')
    const { channels } = await sharp(image).stats()
    return channels.slice(0, 3).every(channel => channel.stdev < config.blankStdev)
  }

  const read = (target: FsTarget, signal: AbortSignal): Promise<Uint8Array> =>
    ctx.fs.readBytes(target, signal, config.maxSourceBytes)

  /** Whether a target is a file on this machine's own disk, which the browser can open by path. */
  const onDisk = (target: FsTarget): boolean => isAbsolute(target.displayPath) && existsSync(target.displayPath)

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
   * The bytes of a stored copy the caller may read: the Session must belong to the caller and its log must cite the copy.
   * @returns the bytes, or undefined when the copy is not the caller's, not cited, too large, or not held here.
   */
  const storedCopy = async (sessionId: SessionId, attachmentId: string, signal: AbortSignal): Promise<Uint8Array | undefined> => {
    const persistence = ctx.get('sessionPersistence')
    const attachments = ctx.get('attachments')
    if (persistence === undefined || attachments === undefined) return undefined
    const inspection = await persistence.inspect(sessionId, signal)
    if (ctx.get('identityUsers')?.mayAccess(inspection.meta.owner) === false || !citesCopy(inspection.events, attachmentId)) return undefined
    const path = attachments.fileHostPath({ attachmentId } as FileAttachmentRef)
    if (path === undefined || !existsSync(path)) return undefined
    const bytes = new Uint8Array(await readFile(path, { signal }))
    return bytes.byteLength > config.maxSourceBytes ? undefined : bytes
  }

  /** Draw a whole file's picture from its bytes, for a stored copy; `none` when it has none. */
  const drawBytes = async (kind: PreviewKind, path: string, bytes: Uint8Array, signal: AbortSignal): Promise<CachedPreview> => {
    switch (kind) {
      case 'image':
        return await scaled(bytes)
      case 'pdf':
        return await drawPdf(bytes, picture, pdfLimits, signal)
      case 'office': {
        const thumbnail = embeddedThumbnail(bytes)
        return thumbnail === undefined ? 'none' : await scaled(thumbnail)
      }
      case 'text': {
        const text = new TextDecoder().decode(bytes).slice(0, config.documentChars)
        const shot = await browser.screenshot({ kind: 'html', html: documentPage(text, !/\.txt$/iu.test(path)) }, picture, config.timeoutMs, signal)
        return await blank(shot) ? 'none' : shot
      }
      case 'page':
        return 'none'
      default: {
        const unknown: never = kind
        throw new Error(`artifact-previews: no renderer for ${String(unknown)}`)
      }
    }
  }

  /** Draw one file's picture; `none` when the file has none. */
  const draw = async (
    kind: PreviewKind, sessionId: SessionId, path: string, target: FsTarget, signal: AbortSignal,
  ): Promise<CachedPreview> => {
    switch (kind) {
      case 'image':
        return await scaled(await read(target, signal))
      case 'pdf':
        return await drawPdf(await read(target, signal), picture, pdfLimits, signal)
      case 'office': {
        const thumbnail = embeddedThumbnail(await read(target, signal))
        if (thumbnail !== undefined) return await scaled(thumbnail)
        const pdf = await ctx.workspaceFiles.locateFile(sessionId, siblingPdf(path), signal, false)
        if (pdf === undefined || pdf.info.type !== 'file') return 'none'
        return await drawPdf(await read(pdf.target, signal), picture, pdfLimits, signal)
      }
      case 'page': {
        // A page on this machine's own disk opens from its file, so its stylesheets, scripts and images load, and
        // only its opening is read here, so a page larger than `maxSourceBytes` is still drawn.
        const local = onDisk(target)
        const html = local ? await openingText(target, config.maxSourceBytes, signal) : new TextDecoder().decode(await read(target, signal))
        // An app's source page draws nothing without its server; its build beside it, when there is one, is the app.
        let file = local ? target.displayPath : undefined
        if (needsAppServer(html)) {
          const folder = dirname(target.displayPath)
          file = local ? config.builtPages.map(page => join(folder, page)).find(page => existsSync(page)) : undefined
          if (file === undefined) return 'none'
        }
        const shot = await browser.screenshot(file !== undefined ? { kind: 'file', path: file } : { kind: 'html', html }, picture, config.timeoutMs, signal)
        return await blank(shot) ? 'none' : shot
      }
      case 'text': {
        const text = await openingText(target, config.documentChars, signal)
        const shot = await browser.screenshot({ kind: 'html', html: documentPage(text, !/\.txt$/iu.test(path)) }, picture, config.timeoutMs, signal)
        return await blank(shot) ? 'none' : shot
      }
      default: {
        const unknown: never = kind
        throw new Error(`artifact-previews: no renderer for ${String(unknown)}`)
      }
    }
  }

  /** The cached picture of a version, drawn once; a missing browser is not recorded against the file. */
  const pictureOf = (key: string, drawn: () => Promise<CachedPreview>): Promise<CachedPreview> => cache.get(key, async () => {
    try {
      return await queue.run(drawn)
    } catch (error) {
      if (error instanceof BrowserUnavailableError) throw error
      logger.debug('no preview: %s', error instanceof Error ? error.message : String(error))
      return 'none'
    }
  })

  ctx.effect(() => ctx.connection.fetch.register({
    path: ROUTE,
    methods: ['GET', 'HEAD'],
    fetch: async (request) => {
      const url = new URL(request.url)
      if (url.searchParams.get('revision') === '1') return plain(200, revision)
      // An address naming the current revision, and for a file its current version, is kept by the browser for good.
      const current = url.searchParams.get('r') === revision
      const sessionId = url.searchParams.get('sessionId')
      const path = url.searchParams.get('path')
      if (sessionId === null || sessionId === '' || path === null || path === '' || path.includes('\0')) {
        return plain(400, 'sessionId and path are required')
      }
      const kind = previewKind(path)
      if (kind === undefined) return noPicture()
      const id = brandString<SessionId>(sessionId)
      // A file not on this device is drawn from the stored copy its Session's log cites; a copy never changes.
      const copy = url.searchParams.get('copy')
      if (copy !== null && copy !== '') {
        if (!COPY_KINDS.has(kind)) return noPicture()
        const key = previewKey([RENDER_VERSION[kind], kind, 'copy', copy, config.width, config.height, config.quality])
        const etag = `"${key}"`
        if (request.headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers: { ...HEADERS, ETag: etag } })
        let image: CachedPreview
        try {
          const bytes = await storedCopy(id, copy, request.signal)
          if (bytes === undefined) return noPicture()
          image = await pictureOf(key, () => drawBytes(kind, path, bytes, AbortSignal.timeout(config.timeoutMs * 2)))
        } catch (error) {
          // An absent Session or a copy this Host cannot read has no picture, as an absent file has none.
          logger.debug('preview unavailable: %s', error instanceof Error ? error.message : String(error))
          return noPicture()
        }
        if (image === 'none') return noPicture(etag)
        return new Response(request.method === 'HEAD' ? null : image.slice(), {
          status: 200,
          headers: {
            ...HEADERS, ...current ? { 'Cache-Control': KEPT } : {}, ETag: etag, 'Content-Type': 'image/webp', 'Content-Length': String(image.byteLength),
          },
        })
      }
      let located: { target: FsTarget; info: FsInfo } | undefined
      try {
        // A picture never waits for a sync to bring the file: a file not here has no picture now.
        located = await ctx.workspaceFiles.locateFile(id, path, request.signal, false)
      } catch {
        // An absent or foreign Session and a refused path all read as absent, as on /api/workspace-file.
        return noPicture()
      }
      if (located === undefined || located.info.type !== 'file') return noPicture()
      const { target, info } = located
      // A page on this disk is opened by path and only its opening is read, so its size does not bar a picture.
      const bounded = !(kind === 'page' && onDisk(target))
      if (kind === undefined || (bounded && info.size !== undefined && info.size > config.maxSourceBytes)) return noPicture()
      const key = previewKey([
        RENDER_VERSION[kind], kind, target.displayPath, String(info.version), info.size ?? -1, config.width, config.height, config.quality,
      ])
      const etag = `"${key}"`
      if (request.headers.get('if-none-match') === etag) return new Response(null, { status: 304, headers: { ...HEADERS, ETag: etag } })
      let image: CachedPreview
      try {
        // The drawing outlives the request that started it: a reader who scrolls away must not cancel the one
        // drawing every later view of this version reads, nor record its cancellation as "no picture".
        image = await pictureOf(key, () => draw(kind, id, path, target, AbortSignal.timeout(config.timeoutMs * 2)))
      } catch (error) {
        logger.debug('preview unavailable: %s', error instanceof Error ? error.message : String(error))
        return noPicture()
      }
      if (image === 'none') return noPicture(etag)
      const kept = current && url.searchParams.get('ver') === versionToken(info)
      return new Response(request.method === 'HEAD' ? null : image.slice(), {
        status: 200,
        headers: {
          ...HEADERS, ...kept ? { 'Cache-Control': KEPT } : {}, ETag: etag, 'Content-Type': 'image/webp', 'Content-Length': String(image.byteLength),
        },
      })
    },
  }), 'artifact-previews: /api/artifact-preview')
}
