/**
 * The reads a visit begins with, sent when the page is requested instead of when its document arrives. The page hands
 * the worker one account's requests ready to send (`@aeven/client-ui-auth-aeven`'s `early-worker.ts`); at a page
 * request the worker sends them, and when that page's inline script sends the same request it gets the answer already
 * under way. Only requests are kept, never answers; an answer goes to the page that was requested, once, and only
 * while it is younger than the configured age.
 */

/** One read as the page handed it over: the request path and its body around the JSON text of its id. */
export interface KeptRead {
  readonly url: string
  readonly before: string
  readonly after: string
  /** The page path the read belongs to, when it depends on the address. */
  readonly path?: string
}

/** One account's reads, the headers they are sent with, and the time until which their bearer is sent. */
export interface KeptEarlyReads {
  readonly account: string
  readonly usableUntil: number
  readonly headers: Readonly<Record<string, string>>
  readonly reads: readonly KeptRead[]
}

/** What the early reads need from the service worker around them. */
export interface EarlyReadsOptions {
  /** The page's origin. */
  readonly origin: string
  /** Sends a request to the Host. */
  readonly fetch: (url: string, init: { method: 'POST'; headers: Record<string, string>; body: string }) => Promise<Response>
  readonly now: () => number
  /** A new request id. */
  readonly randomId: () => string
  /** The oldest an answer may be, counted from its page request, when the page takes it. */
  readonly freshMs: number
}

/** A request under way: what the page must send to take it, the id it was sent under, and its answer. */
interface Sent {
  readonly read: KeptRead
  /** JSON text of the id. */
  readonly id: string
  readonly response: Promise<Response>
}

/** The requests sent for one requested page. */
interface Visit {
  readonly at: number
  /** The headers the requests went out with, and the requests not yet taken. */
  readonly run: Promise<{ readonly headers: Readonly<Record<string, string>>; readonly sent: Sent[] }>
}

/**
 * Read a page's message as the reads to keep.
 * @param message - the message, untrusted.
 * @returns the reads, or null when the message is not well formed.
 */
export function readKept(message: unknown): KeptEarlyReads | null {
  if (message === null || typeof message !== 'object') return null
  const { account, usableUntil, headers, reads } = message as Record<string, unknown>
  if (typeof account !== 'string' || account === '' || typeof usableUntil !== 'number') return null
  if (headers === null || typeof headers !== 'object' || !Array.isArray(reads)) return null
  if (!Object.values(headers).every(value => typeof value === 'string')) return null
  const kept: KeptRead[] = []
  for (const read of reads as unknown[]) {
    if (read === null || typeof read !== 'object') return null
    const { url, before, after, path } = read as Record<string, unknown>
    if (typeof url !== 'string' || !url.startsWith('/api/') || typeof before !== 'string' || typeof after !== 'string') return null
    if (path !== undefined && typeof path !== 'string') return null
    kept.push({ url, before, after, ...path === undefined ? {} : { path } })
  }
  return { account, usableUntil, headers: headers as Record<string, string>, reads: kept }
}

/**
 * Whether a request asks for a page of Aeven Web: a same-origin navigation outside the API, the shell's files and the
 * plugin bundles, to a path that names no file.
 * @param request - the request.
 * @param origin - the page's origin.
 * @returns true when the early reads are sent for it.
 */
export function pageRequest(request: Request, origin: string): boolean {
  if (request.mode !== 'navigate' || request.method !== 'GET') return false
  const url = new URL(request.url)
  if (url.origin !== origin) return false
  if (['/api/', '/assets/', '/plugins/'].some(prefix => url.pathname.startsWith(prefix))) return false
  return !url.pathname.slice(url.pathname.lastIndexOf('/')).includes('.')
}

/** The early reads of the pages being requested. */
export class EarlyReads {
  private readonly visits = new Map<string, Visit>()

  /** @param options - the worker's services. */
  constructor(private readonly options: EarlyReadsOptions) {}

  /**
   * Send the kept reads for a page being requested.
   * @param kept - the kept reads, once read.
   * @param client - the id of the window the page loads into; a browser that names none gets no early reads.
   * @param pathname - the requested page path.
   * @returns a promise settled once every request sent has an answer or failed.
   */
  begin(kept: Promise<KeptEarlyReads | null>, client: string, pathname: string): Promise<void> {
    const { now, freshMs } = this.options
    const at = now()
    for (const [id, visit] of this.visits) if (at - visit.at > freshMs) this.visits.delete(id)
    if (client === '') return Promise.resolve()
    const run = kept.then((reads) => {
      if (reads === null || reads.usableUntil <= now()) return { headers: {}, sent: [] }
      const sent = reads.reads.filter(read => read.path === undefined || read.path === pathname).map((read) => {
        const id = JSON.stringify(this.options.randomId())
        const response = this.options.fetch(`${this.options.origin}${read.url}`, {
          method: 'POST',
          headers: { ...reads.headers },
          body: `${read.before}${id}${read.after}`,
        })
        // An answer nobody takes may fail unobserved; a page that takes a failed one sends the request itself.
        response.catch(() => undefined)
        return { read, id, response }
      })
      return { headers: reads.headers, sent }
    })
    this.visits.set(client, { at, run })
    return run.then(async ({ sent }) => { await Promise.allSettled(sent.map(async item => await item.response)) })
  }

  /**
   * Whether a window may still have early requests to take.
   * @param client - the id of the window a request comes from.
   * @returns true while requests sent for its page are kept.
   */
  pending(client: string): boolean {
    return this.visits.has(client)
  }

  /**
   * Answer a window's request with the one sent for its page, when it is the same request.
   * @param request - the window's request.
   * @param client - the id of the window.
   * @returns the answer under the window's request id, or undefined when no such request was sent, it is older than
   *   the configured age, or it failed; the caller then sends the window's request to the Host.
   */
  async answer(request: Request, client: string): Promise<Response | undefined> {
    const visit = this.visits.get(client)
    if (visit === undefined) return undefined
    const { headers, sent } = await visit.run
    if (this.options.now() - visit.at > this.options.freshMs) {
      this.visits.delete(client)
      return undefined
    }
    if (request.method !== 'POST') return undefined
    if (!Object.entries(headers).every(([name, value]) => request.headers.get(name) === value)) return undefined
    const path = new URL(request.url).pathname
    const body = await request.clone().text()
    const index = sent.findIndex(({ read }) => read.url === path && body.length > read.before.length + read.after.length
      && body.startsWith(read.before) && body.endsWith(read.after))
    const taken = index === -1 ? undefined : sent.splice(index, 1)[0]
    if (sent.length === 0) this.visits.delete(client)
    if (taken === undefined) return undefined
    const answer = await taken.response.catch(() => undefined)
    if (answer?.ok !== true) return undefined
    const id = body.slice(taken.read.before.length, body.length - taken.read.after.length)
    return new Response((await answer.text()).replace(taken.id, () => id), {
      status: answer.status,
      headers: { 'content-type': answer.headers.get('content-type') ?? 'application/json' },
    })
  }
}
