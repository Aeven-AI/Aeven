/**
 * The browser's own copy of the Inspiration page's example pictures: the files Aeven Web ships under
 * {@link GALLERY_PREFIXES} beside its shell. A kept copy is answered at once, without the network. Their addresses
 * carry no content hash, so a copy kept longer than the refresh interval is also fetched again behind that answer,
 * and a picture a later release replaced shows from the following view on. The copies hold no account data and are
 * shared by every account of the browser profile. Only whole `200` answers are kept: a body cut off on the way fails
 * to read and is never stored. Requests with a `Range` header, which a video player sends for a clip, are left to the
 * browser, because a player refuses a clip whose parts come partly from the worker and partly from the network. Once
 * more than the configured number are kept, the oldest stored leave first.
 */

import type { CodeCacheStore } from './code-cache.ts'

/** The folders of `public/` the Inspiration page reads its example pictures from. */
export const GALLERY_PREFIXES: readonly string[] = ['/imagine-prompts/', '/slide-templates/', '/cv-templates/']

/** Header on a kept copy recording when it was stored, in milliseconds since the Unix epoch. */
export const KEPT_AT_HEADER = 'x-aeven-kept-at'

/** What the gallery cache needs from the service worker around it. */
export interface GalleryCacheOptions {
  /** The shared gallery cache. */
  readonly cache: CodeCacheStore
  /** Sends a request to the Host. */
  readonly fetch: (request: Request) => Promise<Response>
  /** The current time in milliseconds since the Unix epoch. */
  readonly now: () => number
  /** Age after which a view of a kept copy also fetches the picture again. */
  readonly refreshAfterMs: number
  /** Most copies kept; the oldest stored leave first. */
  readonly maxEntries: number
  /** Keeps the worker alive for work that outlives the answer, such as storing a copy. */
  readonly background: (work: Promise<unknown>) => void
}

/**
 * Whether a request is one the gallery cache answers: a same-origin `GET` without a `Range` header of a file under
 * one of the {@link GALLERY_PREFIXES}.
 * @param request - the request.
 * @param origin - the page's origin.
 * @returns true when the gallery cache answers it.
 */
export function galleryCacheable(request: Request, origin: string): boolean {
  if (request.method !== 'GET' || request.headers.has('range')) return false
  const url = new URL(request.url)
  return url.origin === origin && GALLERY_PREFIXES.some(prefix => url.pathname.startsWith(prefix))
}

/** The shared copy of the Inspiration page's example pictures. */
export class GalleryCache {
  /** @param options - the gallery cache and the worker's services. */
  constructor(private readonly options: GalleryCacheOptions) {}

  /**
   * Answer one request for an example picture.
   * @param request - the request, which {@link galleryCacheable} accepted.
   * @returns the kept copy or the Host's answer.
   */
  async respond(request: Request): Promise<Response> {
    const { cache } = this.options
    const kept = await cache.match(request.url)
    if (kept !== undefined) {
      const keptAt = Number(kept.headers.get(KEPT_AT_HEADER))
      if (!(this.options.now() - keptAt < this.options.refreshAfterMs)) this.options.background(this.refresh(request.url))
      return kept
    }
    const fresh = await this.options.fetch(request)
    if (fresh.status === 200) this.options.background(this.keep(request.url, fresh.clone()))
    return fresh
  }

  /** Fetch a kept picture again and replace the copy; a picture the Host no longer has takes its copy with it. */
  private async refresh(url: string): Promise<void> {
    let fresh: Response
    try {
      fresh = await this.options.fetch(new Request(url, { credentials: 'same-origin' }))
    } catch {
      // The Host cannot be reached: the kept copy stays, and the next view tries again.
      return
    }
    if (fresh.status === 200) await this.keep(url, fresh)
    else if (fresh.status === 404) await this.options.cache.delete(url).catch(() => false)
  }

  /** Store a whole answer stamped with the time it was kept, then make room. */
  private async keep(url: string, fresh: Response): Promise<void> {
    try {
      const body = await fresh.blob()
      const headers = new Headers(fresh.headers)
      headers.set(KEPT_AT_HEADER, String(this.options.now()))
      await this.options.cache.put(url, new Response(body, { status: 200, headers }))
      await this.trim()
    } catch {
      // A body cut off on the way, or a copy that cannot be stored such as on a full disk, keeps nothing; the next
      // view asks the Host again.
    }
  }

  /** Remove the oldest stored copies beyond the limit; the Cache API lists keys in the order they were stored. */
  private async trim(): Promise<void> {
    const keys = await this.options.cache.keys()
    for (const key of keys.slice(0, Math.max(0, keys.length - this.options.maxEntries))) await this.options.cache.delete(key)
  }
}
