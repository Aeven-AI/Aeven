/**
 * The browser's own copy of Aeven Web's code: the shell's content-hashed files under `/assets/` and the plugin bundles
 * the Host serves at `/plugins/??…&rev=…`, whose `rev` is a hash of their bytes. An address of either kind never
 * changes its bytes, so a kept copy is served without asking the Host, and a load after the browser's HTTP cache was
 * cleared or while the network is down still finds the code here. The copies hold no account data and are shared by
 * every account of the browser profile. Only answers the Host marks `immutable` are kept; once more than the configured
 * number are kept, the oldest stored leave first.
 */

/** The part of the Cache API the code cache uses. */
export interface CodeCacheStore {
  match(key: string): Promise<Response | undefined>
  put(key: string, response: Response): Promise<void>
  keys(): Promise<readonly Request[]>
  delete(key: Request | string): Promise<boolean>
}

/** What the code cache needs from the service worker around it. */
export interface CodeCacheOptions {
  /** The shared code cache. */
  readonly cache: CodeCacheStore
  /** Sends a request to the Host. */
  readonly fetch: (request: Request) => Promise<Response>
  /** Most answers kept; the oldest stored leave first. */
  readonly maxEntries: number
  /** Keeps the worker alive for work that outlives the answer, such as storing a copy. */
  readonly background: (work: Promise<unknown>) => void
}

/**
 * Whether a request is one the code cache answers: a same-origin `GET` without a `Range` header of a hashed shell file
 * or of a plugin bundle addressed by its `rev`. Source maps are left to the browser.
 * @param request - the request.
 * @param origin - the page's origin.
 * @returns true when the code cache answers it.
 */
export function codeCacheable(request: Request, origin: string): boolean {
  if (request.method !== 'GET' || request.headers.has('range')) return false
  const url = new URL(request.url)
  if (url.origin !== origin) return false
  if (url.pathname.startsWith('/assets/')) return !url.pathname.endsWith('.map')
  return url.pathname === '/plugins/' && url.search.startsWith('??') && /&rev=[0-9a-f]+$/u.test(url.search)
    && !url.search.includes('.map')
}

/** The shared copy of Aeven Web's code. */
export class CodeCache {
  /** @param options - the code cache and the worker's services. */
  constructor(private readonly options: CodeCacheOptions) {}

  /**
   * Answer one request for code.
   * @param request - the request, which {@link codeCacheable} accepted.
   * @returns the kept copy or the Host's answer.
   */
  async respond(request: Request): Promise<Response> {
    const { cache } = this.options
    const kept = await cache.match(request.url)
    if (kept !== undefined) return kept
    const fresh = await this.options.fetch(request)
    if (fresh.status !== 200 || !(fresh.headers.get('cache-control') ?? '').includes('immutable')) return fresh
    this.options.background(cache.put(request.url, fresh.clone()).then(() => this.trim()).catch(() => {
      // A copy that cannot be stored, such as on a full disk, is read from the Host next time; the reader has the answer.
    }))
    return fresh
  }

  /** Remove the oldest stored copies beyond the limit; the Cache API lists keys in the order they were stored. */
  private async trim(): Promise<void> {
    const keys = await this.options.cache.keys()
    for (const key of keys.slice(0, Math.max(0, keys.length - this.options.maxEntries))) await this.options.cache.delete(key)
  }
}
