/**
 * The browser's own copy of the files, pictures and clips a signed-in reader has seen on Aeven Web, kept by the
 * service worker so a later visit reads them without the network. An answer the Host marks `immutable`, such as a
 * card picture addressed by its id or a stored copy addressed by its content, is served from the copy for good. Any
 * other answer is checked against the Host with its `ETag`, which costs one small request, and replaced when the file
 * changed; when the Host cannot be reached the copy is served as it is. A newer version of a card picture or of a
 * stamped workspace file removes the older one of the same file. Copies beyond the size limit leave least recently
 * used first. A first answer is sent on as it arrives while the same bytes are kept, so a clip plays and a download
 * starts before the whole body is here. The parts a player asks for before that share one download (see
 * `clip-download.ts`), so a clip is not fetched again for each place its player jumps to.
 * Every answer the cache gives is a response of its own, never the Host's response passed through: a video player
 * refuses a clip whose parts come partly from the service worker and partly from the network.
 */
import { ClipDownload, spanOf } from './clip-download.ts'

/** The Host routes whose answers are kept: generated files, their card pictures, stored copies and films. */
export const CACHED_ROUTES: readonly string[] = [
  '/api/artifact-preview',
  '/api/workspace-file',
  '/api/attachment-file',
  '/api/attachment-image',
  '/api/file',
]

/** The address the index of kept copies is stored under, inside the cache it describes. */
export const INDEX_KEY = '/__aeven-file-cache-index'

/**
 * Response header in which the Host repeats a file's `ETag`, as `@aeven/api-workspace-files` sends it: Cloudflare
 * removes the `ETag` of every HTML file on its way here.
 */
const ENTITY_TAG_HEADER = 'x-aeven-entity-tag'

/** The part of the Cache API the file cache uses. */
export interface CacheLike {
  match(key: string): Promise<Response | undefined>
  put(key: string, response: Response): Promise<void>
  delete(key: string): Promise<boolean>
}

/** What the index records for one kept copy. */
interface Entry {
  /** Bytes of the copy's body. */
  size: number
  /** When the copy was last served or stored, in milliseconds since the Unix epoch. */
  used: number
  /** The file the copy is one version of, for an address that names a version. */
  file?: string
}

/** What the cache needs from the service worker around it. */
export interface FileCacheOptions {
  /** The account's cache. */
  readonly cache: CacheLike
  /** Sends a request to the Host. */
  readonly fetch: (request: Request) => Promise<Response>
  /** The current time in milliseconds since the Unix epoch. */
  readonly now: () => number
  /** Most bytes kept for the account; least recently used copies leave first. */
  readonly maxBytes: number
  /** Largest single answer kept; a larger one is always read from the Host. */
  readonly maxEntryBytes: number
}

/**
 * Keeps the worker alive for work that outlives one request's answer, such as storing a copy. It belongs to that
 * request's event and throws once the event is over, so each request brings its own.
 */
export type Background = (work: Promise<unknown>) => void

/**
 * Whether a request is one the cache answers: a same-origin `GET` of a kept route.
 * @param request - the request.
 * @param origin - the page's origin.
 * @returns true when the cache answers it.
 */
export function cacheable(request: Request, origin: string): boolean {
  if (request.method !== 'GET') return false
  const url = new URL(request.url)
  return url.origin === origin && CACHED_ROUTES.includes(url.pathname) && url.searchParams.get('revision') === null
}

/**
 * The file an address is one version of: a card picture's Session and path, whose `id` names the version, or a
 * workspace file's Session, path and download flag, whose stamp `v` names it.
 * @param address - the request's address.
 * @returns the file's key, or undefined for an address that names no version.
 */
export function fileOf(address: string): string | undefined {
  const url = new URL(address)
  const file = `${url.pathname}\0${url.searchParams.get('sessionId') ?? ''}\0${url.searchParams.get('path') ?? ''}`
  if (url.pathname === '/api/artifact-preview' && url.searchParams.get('id') !== null) return file
  if (url.pathname === '/api/workspace-file' && url.searchParams.get('v') !== null) return `${file}\0${url.searchParams.get('download') ?? ''}`
  return undefined
}

/**
 * The byte span a `Range` header asks for.
 * @param header - the request's `Range` header.
 * @param size - the body's length.
 * @returns the inclusive span, `unsatisfiable`, or undefined for the whole body.
 */
export function byteRange(header: string | null, size: number): { start: number; end: number } | 'unsatisfiable' | undefined {
  if (header === null) return undefined
  const match = /^bytes=(\d*)-(\d*)$/u.exec(header.trim())
  if (match === null) return undefined
  const [, from = '', to = ''] = match
  if (from === '' && to === '') return undefined
  const start = from === '' ? Math.max(0, size - Number(to)) : Number(from)
  const end = from === '' || to === '' ? size - 1 : Math.min(Number(to), size - 1)
  return start >= size || start > end ? 'unsatisfiable' : { start, end }
}

/** One account's kept copies. */
export class FileCache {
  private index: Map<string, Entry> | undefined
  /** Addresses whose whole body is being fetched for a later visit. */
  private readonly filling = new Set<string>()
  /** The downloads players read from, by address; undefined for an answer whose parts cannot be shared. */
  private readonly clips = new Map<string, Promise<ClipDownload | undefined>>()

  /** @param options - the account's cache and the worker's services. */
  constructor(private readonly options: FileCacheOptions) {}

  /**
   * Answer one request of a kept route.
   * @param request - the request, which {@link cacheable} accepted.
   * @param background - holds the request's event open for the copy being kept.
   * @returns the kept copy or the Host's answer.
   */
  async respond(request: Request, background: Background): Promise<Response> {
    const { cache } = this.options
    const key = request.url
    const range = request.headers.get('range')
    // Looked up before the copy: a download leaves this list only once its copy is kept.
    const sharing = this.clips.get(key)
    const clip = await sharing
    if (clip !== undefined) {
      if (clip.usable && await this.current(key, clip, range)) return partOf(clip, range, background)
      clip.abandon()
      if (this.clips.get(key) === sharing) this.clips.delete(key)
    }
    const kept = await cache.match(key)
    if (kept === undefined) return await this.first(request, key, range, background)
    if ((kept.headers.get('cache-control') ?? '').includes('immutable')) {
      await this.touch(key)
      return await ranged(kept, range)
    }
    const etag = kept.headers.get(ENTITY_TAG_HEADER) ?? kept.headers.get('etag')
    let fresh: Response
    try {
      fresh = await this.options.fetch(new Request(key, { headers: etag === null ? {} : { 'If-None-Match': etag }, credentials: 'same-origin' }))
    } catch {
      // The Host cannot be reached: the copy this browser holds is the best answer there is.
      return await ranged(kept, range)
    }
    if (fresh.status === 304) {
      await this.touch(key)
      return await ranged(kept, range)
    }
    if (fresh.status !== 200) {
      // The file is gone or no longer the reader's; the copy goes with it.
      await this.remove(key)
      return own(fresh)
    }
    return await ranged(await this.keep(key, fresh), range)
  }

  /**
   * Fetch addresses that are not kept yet, a few at a time, so a later view finds them here.
   * @param addresses - addresses of kept routes.
   * @param atOnce - how many are fetched together.
   */
  async warm(addresses: readonly string[], atOnce: number): Promise<void> {
    const queue = [...addresses]
    const next = async (): Promise<void> => {
      for (let address = queue.shift(); address !== undefined; address = queue.shift()) {
        if (this.clips.has(address) || await this.options.cache.match(address) !== undefined) continue
        await this.fill(address)
      }
    }
    await Promise.all(Array.from({ length: Math.max(1, atOnce) }, next))
  }

  /**
   * Whether a request may be answered from a download that is still going on. A player that starts a file which may
   * change asks the Host first, as for a kept copy; one that reads on stays with the version it began with.
   */
  private async current(key: string, clip: ClipDownload, range: string | null): Promise<boolean> {
    if (clip.immutable || clip.tag === undefined || (range !== null && !range.startsWith('bytes=0-'))) return true
    try {
      const answer = await this.options.fetch(new Request(key, { headers: { 'If-None-Match': clip.tag }, credentials: 'same-origin' }))
      if (answer.status === 304) return true
      void answer.body?.cancel().catch(() => undefined)
      return false
    } catch {
      // The Host cannot be reached: the bytes that are here are the best answer there is.
      return true
    }
  }

  /** Answer a request nothing is kept for, and keep the Host's answer when it is whole. */
  private async first(request: Request, key: string, range: string | null, background: Background): Promise<Response> {
    if (range === null) {
      const fresh = await this.options.fetch(request)
      return fresh.status === 200 ? this.through(key, fresh, false, background) : own(fresh)
    }
    if (!/^bytes=(?:\d+-\d*|-\d+)$/u.test(range.trim())) return own(await this.options.fetch(request))
    // Parts asked for together share one download: nothing is awaited between finding none here and adding this one.
    for (let sharing = this.clips.get(key); sharing !== undefined; sharing = this.clips.get(key)) {
      const clip = await sharing
      if (clip?.usable === true) return partOf(clip, range, background)
      if (this.clips.get(key) === sharing) this.clips.delete(key)
    }
    const opening = this.open(request, key, range.trim(), background)
    const shared = opening.then(opened => opened instanceof ClipDownload ? opened : undefined, () => undefined)
    this.clips.set(key, shared)
    let opened: ClipDownload | Response | undefined
    try {
      opened = await opening
    } finally {
      if (!(opened instanceof ClipDownload) && this.clips.get(key) === shared) this.clips.delete(key)
    }
    return opened instanceof ClipDownload ? partOf(opened, range, background) : opened
  }

  /**
   * Ask the Host for the part a player begins with, and share the download when the answer tells its place in the body.
   * @returns the download, or the response to send when its parts cannot be shared.
   */
  private async open(request: Request, key: string, range: string, background: Background): Promise<ClipDownload | Response> {
    const abort = new AbortController()
    // From the first byte on, the whole body is asked for, which every route of the Host answers.
    const fromStart = range.startsWith('bytes=0-')
    const fresh = await this.options.fetch(bodyRequest(key, abort.signal, fromStart ? undefined : range))
    const span = spanOf(fresh)
    if (span !== undefined && span.size <= this.options.maxEntryBytes && (fromStart || fresh.status === 206)) {
      const download = new ClipDownload(fresh, span, abort, {
        fetch: (start, end, signal) => this.options.fetch(bodyRequest(key, signal, `bytes=${String(start)}-${String(end - 1)}`)),
        keep: async (body, headers) => {
          try {
            await this.keep(key, new Response(body, { status: 200, headers }))
          } finally {
            if (await this.clips.get(key) === download) this.clips.delete(key)
          }
        },
      })
      return download
    }
    if (fresh.status === 200 && (!fromStart || range === 'bytes=0-')) return this.through(key, fresh, fromStart, background)
    if (fresh.status !== 200) return own(fresh)
    // The player asked for the first bytes only, and this answer cannot be cut: the Host answers the request itself.
    abort.abort()
    if (span === undefined) background(this.fill(key))
    return own(await this.options.fetch(request))
  }

  /**
   * Send a whole answer on as it arrives while the same bytes are kept, so the reader never waits for the last byte.
   * @param key - the address the answer is kept under.
   * @param fresh - the Host's whole answer.
   * @param part - whether the reader asked for the body from its first byte on, which is answered as that part.
   * @param background - holds the request's event open for the copy being kept.
   * @returns the response to send.
   */
  private through(key: string, fresh: Response, part: boolean, background: Background): Response {
    // A compressed answer declares the length of its compressed bytes, which says nothing about the body read here.
    const declared = fresh.headers.has('content-encoding') ? Number.NaN : Number(fresh.headers.get('content-length') ?? Number.NaN)
    const size = Number.isInteger(declared) && declared > 0 ? declared : undefined
    const headers = new Headers(fresh.headers)
    if (part && size !== undefined) headers.set('Content-Range', `bytes 0-${String(size - 1)}/${String(size)}`)
    const status = part && size !== undefined ? 206 : 200
    if (fresh.body === null || (size !== undefined && size > this.options.maxEntryBytes)) {
      return new Response(fresh.body, { status, headers })
    }
    // Each reader has its own branch: a player that stops reading, or leaves, does not stop the copy.
    const [sent, kept] = fresh.body.tee()
    background(
      this.keep(key, new Response(kept, { status: 200, headers: fresh.headers }))
        // A copy that cannot be kept, such as on a full disk, costs the reader nothing: the answer is already on its way.
        .then(() => undefined, () => undefined),
    )
    return new Response(sent, { status, headers })
  }

  /** Fetch one whole body into the cache, once at a time per address. */
  private async fill(key: string): Promise<void> {
    if (this.filling.has(key)) return
    this.filling.add(key)
    try {
      const fresh = await this.options.fetch(bodyRequest(key))
      if (fresh.status === 200) await this.keep(key, fresh)
    } catch {
      // A failed fetch keeps nothing; the next view asks the Host again.
    } finally {
      this.filling.delete(key)
    }
  }

  /**
   * Keep an answer, drop the older versions of its file, and make room.
   * @returns a response with the same body for the caller to send.
   */
  private async keep(key: string, fresh: Response): Promise<Response> {
    const declared = Number(fresh.headers.get('content-length') ?? Number.NaN)
    if (Number.isFinite(declared) && declared > this.options.maxEntryBytes) return fresh
    const body = await fresh.blob()
    const answer = (): Response => new Response(body, { status: 200, headers: fresh.headers })
    if (body.size > this.options.maxEntryBytes) return answer()
    const index = await this.entries()
    const file = fileOf(key)
    await this.options.cache.put(key, answer())
    index.set(key, { size: body.size, used: this.options.now(), ...file === undefined ? {} : { file } })
    if (file !== undefined) {
      for (const [other, entry] of index) {
        if (other !== key && entry.file === file) await this.remove(other)
      }
    }
    let total = 0
    for (const entry of index.values()) total += entry.size
    for (const [other, entry] of [...index].sort((a, b) => a[1].used - b[1].used)) {
      if (total <= this.options.maxBytes) break
      if (other === key) continue
      await this.remove(other)
      total -= entry.size
    }
    await this.save()
    return answer()
  }

  private async touch(key: string): Promise<void> {
    const entry = (await this.entries()).get(key)
    if (entry !== undefined) entry.used = this.options.now()
  }

  private async remove(key: string): Promise<void> {
    await this.options.cache.delete(key);
    (await this.entries()).delete(key)
  }

  /** The index, read once per worker start; a missing or unreadable one starts empty. */
  private async entries(): Promise<Map<string, Entry>> {
    if (this.index !== undefined) return this.index
    let stored: [string, Entry][] = []
    try {
      const kept = await this.options.cache.match(INDEX_KEY)
      if (kept !== undefined) stored = await kept.json() as [string, Entry][]
    } catch {
      // An index this build cannot read forgets what was kept; the copies are fetched and indexed again.
    }
    this.index ??= new Map(stored)
    return this.index
  }

  private async save(): Promise<void> {
    await this.options.cache.put(INDEX_KEY, new Response(JSON.stringify([...await this.entries()])))
  }
}

/**
 * The Host's answer as a response of the cache's own, with the same status, headers and body. A video player checks
 * that every part of one clip comes from the same source, and a response the service worker made and one it passed
 * through from the network count as two.
 * @param fresh - the Host's answer.
 * @returns a response the cache made.
 */
function own(fresh: Response): Response {
  return new Response(fresh.body, { status: fresh.status, statusText: fresh.statusText, headers: fresh.headers })
}

/**
 * The cache's own request for a body. It stays out of the browser's HTTP cache: there it would hold the address's
 * entry until the last byte, and a player's request for a part of the same address would wait behind it.
 * @param key - the address.
 * @param signal - ends the request.
 * @param range - the part to ask for; absent for the whole body.
 * @returns the request.
 */
function bodyRequest(key: string, signal?: AbortSignal, range?: string): Request {
  return new Request(key, {
    credentials: 'same-origin', cache: 'no-store',
    ...signal === undefined ? {} : { signal }, ...range === undefined ? {} : { headers: { Range: range } },
  })
}

/**
 * Answer a request from a clip's download, which the request's event holds open until the copy is kept.
 * @param clip - the download.
 * @param range - the request's `Range` header.
 * @param background - holds the request's event open.
 * @returns the response to send.
 */
function partOf(clip: ClipDownload, range: string | null, background: Background): Response {
  background(clip.work())
  const span = byteRange(range, clip.size)
  if (span === 'unsatisfiable') {
    return new Response(null, { status: 416, headers: { 'Content-Range': `bytes */${String(clip.size)}`, 'Content-Length': '0' } })
  }
  return clip.respond(span === undefined ? undefined : { start: span.start, end: span.end + 1 })
}

/**
 * A kept copy as the answer to a request: whole, or the part a `Range` header asks for.
 * @param kept - the copy.
 * @param range - the request's `Range` header.
 * @returns the response to send.
 */
async function ranged(kept: Response, range: string | null): Promise<Response> {
  if (range === null) return kept
  const body = await kept.blob()
  const span = byteRange(range, body.size)
  if (span === undefined) return new Response(body, { status: 200, headers: kept.headers })
  const headers = new Headers(kept.headers)
  if (span === 'unsatisfiable') {
    headers.set('Content-Range', `bytes */${String(body.size)}`)
    headers.set('Content-Length', '0')
    return new Response(null, { status: 416, headers })
  }
  headers.set('Content-Range', `bytes ${String(span.start)}-${String(span.end)}/${String(body.size)}`)
  headers.set('Content-Length', String(span.end - span.start + 1))
  return new Response(body.slice(span.start, span.end + 1, kept.headers.get('content-type') ?? undefined), { status: 206, headers })
}
