/**
 * The one download of a file whose parts a player asks for before its copy is kept. Every byte the Host sends is
 * stored here, and every answer is read from this store, so a player that jumps around in a film and the copy kept
 * for later share the same bytes. The Host is asked only for bytes nobody has: a jump moves the download to the
 * place the player reads, and what it left out is fetched once no reader waits. The whole body is handed over when
 * its last gap closes, also when the player has gone.
 */

/** The bytes sent to a reader at once. */
const READ_BYTES = 256 * 1024

/** Received bytes are moved out of the worker's memory into a `Blob`, which the browser may keep on disk, in steps of this size. */
const BLOB_BYTES = 1024 * 1024

/** How far ahead of a request's position a reader may wait for it; a new request answers sooner beyond that. */
const NEAR_BYTES = 256 * 1024

/** The shortest stretch already here that a request stops for; a shorter one costs less to receive again. */
const SKIP_BYTES = 1024 * 1024

/** How far a request may run ahead of its reader while another reader waits; beyond that it makes way. */
const AHEAD_BYTES = 4 * 1024 * 1024

/** A stretch of the body, `end` excluded. */
interface Span {
  readonly start: number
  readonly end: number
}

interface Piece extends Span {
  readonly bytes: Uint8Array<ArrayBuffer> | Blob
}

/** One request to the Host and where it is in the body. */
interface Run {
  /** The next byte it receives. */
  at: number
  /** The byte after its last. */
  end: number
  /** Ends the request; what it received stays. */
  readonly abort: AbortController
  /** Its last pieces, still in the worker's memory. */
  recent: Piece[]
}

/** A reader that needs a byte nobody has yet. */
interface Waiter {
  readonly at: number
  readonly arrived: () => void
  readonly failed: (error: unknown) => void
}

/** An answer being read; `at` is the next byte it sends. */
interface Reader {
  at: number
}

/** What the download needs from the cache around it. */
export interface ClipDownloadOptions {
  /** Asks the Host for the bytes from `start` up to `end`, excluded. */
  readonly fetch: (start: number, end: number, signal: AbortSignal) => Promise<Response>
  /** Keeps the whole body; called once. */
  readonly keep: (body: Blob, headers: Headers) => Promise<void>
}

/** The part of a body an answer holds, and the body's length. */
export interface AnswerSpan extends Span {
  readonly size: number
}

/**
 * The part of the body an answer holds.
 * @param answer - the Host's answer.
 * @returns the part, or undefined for an answer that does not say, such as a compressed or a failed one.
 */
export function spanOf(answer: Response): AnswerSpan | undefined {
  if (answer.body === null || answer.headers.has('content-encoding')) return undefined
  if (answer.status === 206) {
    const match = /^bytes (\d+)-(\d+)\/(\d+)$/u.exec(answer.headers.get('content-range') ?? '')
    return match === null ? undefined : { start: Number(match[1]), end: Number(match[2]) + 1, size: Number(match[3]) }
  }
  const size = Number(answer.headers.get('content-length') ?? Number.NaN)
  return answer.status === 200 && Number.isInteger(size) && size > 0 ? { start: 0, end: size, size } : undefined
}

/** The download of one file. */
export class ClipDownload {
  /** The body's length. */
  readonly size: number
  private readonly headers: Headers
  /** What is here, in order and without overlap. */
  private readonly pieces: Piece[] = []
  private readonly runs = new Set<Run>()
  private readonly readers = new Set<Reader>()
  private readonly waiters = new Set<Waiter>()
  private readonly resting: (() => void)[] = []
  /** Where a reader last read, from where the rest is fetched first. */
  private readAt = 0
  private state: 'loading' | 'stopped' | 'whole' = 'loading'
  private keeping = false
  private abandoned = false

  /**
   * @param first - the Host's first answer, whose body this download reads.
   * @param span - the part `first` holds, as {@link spanOf} reads it.
   * @param abort - ends the request `first` answers.
   * @param options - the cache around it.
   */
  constructor(first: Response, span: AnswerSpan, abort: AbortController, private readonly options: ClipDownloadOptions) {
    this.size = span.size
    this.headers = new Headers(first.headers)
    this.headers.delete('content-range')
    this.headers.set('content-length', String(span.size))
    this.readAt = span.start
    const run: Run = { at: span.start, end: span.end, abort, recent: [] }
    this.runs.add(run)
    void this.receive(run, first)
  }

  /**
   * Whether a later request may read from this download. One that stopped after a failed request is taken up again
   * only for an answer that never changes: nothing says that the file is still the same.
   */
  get usable(): boolean {
    return this.state !== 'stopped' || this.immutable
  }

  /** Whether the Host said that the file at this address never changes. */
  get immutable(): boolean {
    return (this.headers.get('cache-control') ?? '').includes('immutable')
  }

  /** The file's entity tag, when the Host sent one. */
  get tag(): string | undefined {
    return tagOf(this.headers)
  }

  /** The file has a newer version: the answers being read go on, but the rest is not fetched and nothing is kept. */
  abandon(): void {
    this.abandoned = true
  }

  /**
   * Go on downloading, also after a failed request.
   * @returns a promise that resolves once nothing is being received or kept.
   */
  async work(): Promise<void> {
    if (this.state === 'stopped') this.state = 'loading'
    this.plan()
    if (this.runs.size > 0 || this.keeping) await new Promise<void>((resolve) => { this.resting.push(resolve) })
  }

  /**
   * Answer a request from this download as its bytes arrive.
   * @param span - the part asked for, or undefined for the whole body.
   * @returns the response to send.
   */
  respond(span: Span | undefined): Response {
    if (span === undefined) return new Response(this.read(0, this.size), { status: 200, headers: this.headers })
    const headers = new Headers(this.headers)
    headers.set('Content-Range', `bytes ${String(span.start)}-${String(span.end - 1)}/${String(this.size)}`)
    headers.set('Content-Length', String(span.end - span.start))
    return new Response(this.read(span.start, span.end), { status: 206, headers })
  }

  /** The bytes from `start` up to `end`, as they arrive; nothing is asked of the Host before the reader pulls. */
  private read(start: number, end: number): ReadableStream<Uint8Array<ArrayBuffer>> {
    const reader: Reader = { at: start }
    let waiter: Waiter | undefined
    let gone = false
    this.readers.add(reader)
    return new ReadableStream<Uint8Array<ArrayBuffer>>({
      pull: async (controller) => {
        let piece = this.pieceAt(reader.at)
        while (piece === undefined) {
          try {
            await new Promise<void>((arrived, failed) => {
              waiter = { at: reader.at, arrived, failed }
              this.waiters.add(waiter)
              this.plan()
            })
          } catch (error) {
            this.readers.delete(reader)
            throw error
          }
          piece = this.pieceAt(reader.at)
        }
        const from = reader.at - piece.start
        const to = Math.min(piece.end, end, reader.at + READ_BYTES) - piece.start
        const bytes = piece.bytes instanceof Blob
          ? new Uint8Array(await piece.bytes.slice(from, to).arrayBuffer())
          : piece.bytes.slice(from, to)
        if (gone) return
        reader.at += bytes.byteLength
        this.readAt = reader.at
        controller.enqueue(bytes)
        if (reader.at < end) return
        this.readers.delete(reader)
        controller.close()
      },
      cancel: () => {
        gone = true
        this.readers.delete(reader)
        if (waiter === undefined || !this.waiters.delete(waiter)) return
        // The pull that waits ends without a byte.
        waiter.failed(new DOMException('The reader left.', 'AbortError'))
      },
    }, { highWaterMark: 0 })
  }

  /** Start the requests the readers need, or the one that fetches what is still missing, or hand the whole body over. */
  private plan(): void {
    for (const waiter of this.waiters) {
      if ([...this.runs].some(run => reaches(run, waiter.at))) continue
      // The reader gets the connection: a request no reader needs soon makes way, and its rest is fetched later.
      for (const run of [...this.runs]) {
        if (!this.needed(run)) this.stop(run)
      }
      this.state = 'loading'
      this.request(waiter.at)
    }
    if (this.runs.size > 0) return
    if (this.state !== 'loading' || this.abandoned) {
      if (!this.keeping) this.rest()
      return
    }
    const missing = this.missingFrom(this.readAt) ?? this.missingFrom(0)
    if (missing !== undefined) {
      this.request(missing)
      return
    }
    this.state = 'whole'
    this.keeping = true
    const type = this.headers.get('content-type')
    const body = new Blob(this.pieces.map(piece => piece.bytes), type === null ? {} : { type })
    void this.options.keep(body, this.headers)
      // A copy that cannot be kept, such as on a full disk, costs the reader nothing: every byte is here.
      .catch(() => undefined)
      .finally(() => {
        this.keeping = false
        this.rest()
      })
  }

  /** Ask the Host for the bytes from `start` up to the next long stretch that is here. */
  private request(start: number): void {
    let end = this.size
    for (let at = start; at < this.size;) {
      const next = this.pieces.find(piece => piece.start >= at)
      if (next === undefined) break
      const covered = this.coveredTo(next.start)
      if (covered - next.start >= SKIP_BYTES || covered === this.size) {
        end = next.start
        break
      }
      at = covered
    }
    const run: Run = { at: start, end, abort: new AbortController(), recent: [] }
    this.runs.add(run)
    void this.options.fetch(start, end, run.abort.signal).then(async (answer) => {
      const span = spanOf(answer)
      if (answer.status !== 206 || span?.start !== start || span.size !== this.size || changed(this.headers, answer.headers)) {
        void answer.body?.cancel().catch(() => undefined)
        throw new Error('The file changed while it was downloaded.')
      }
      if (!this.runs.has(run)) {
        void answer.body?.cancel().catch(() => undefined)
        return
      }
      run.end = Math.min(end, span.end)
      await this.receive(run, answer)
    }).catch((error: unknown) => { this.fail(run, error) })
  }

  /** Store a request's bytes until it ends, or until it comes to a long stretch that is here. */
  private async receive(run: Run, answer: Response): Promise<void> {
    const reader = (answer.body as ReadableStream<Uint8Array<ArrayBuffer>>).getReader()
    run.abort.signal.addEventListener('abort', () => { void reader.cancel().catch(() => undefined) })
    try {
      while (run.at < run.end) {
        const { done, value } = await reader.read()
        if (!this.runs.has(run)) return
        if (done) throw new TypeError('The Host ended its answer early.')
        this.store(run, value)
        if (this.coveredTo(run.at) - run.at >= SKIP_BYTES) break
        if (this.waiters.size > 0 && !this.needed(run)) break
      }
    } catch (error) {
      this.fail(run, error)
      return
    }
    this.stop(run)
    this.plan()
  }

  /** Put received bytes in their place, leaving out those that are here, and wake the readers that wait for them. */
  private store(run: Run, value: Uint8Array<ArrayBuffer>): void {
    const first = run.at
    const end = Math.min(run.end, first + value.byteLength)
    while (run.at < end) {
      const covered = this.coveredTo(run.at)
      if (covered > run.at) {
        run.at = Math.min(covered, end)
        continue
      }
      const index = this.pieces.findIndex(piece => piece.start > run.at)
      const next = Math.min(end, this.pieces[index]?.start ?? end)
      const piece: Piece = { start: run.at, end: next, bytes: value.subarray(run.at - first, next - first) }
      this.pieces.splice(index === -1 ? this.pieces.length : index, 0, piece)
      if (run.recent.at(-1)?.end !== piece.start) this.settle(run)
      run.recent.push(piece)
      run.at = next
      if (piece.end - (run.recent[0]?.start ?? piece.start) >= BLOB_BYTES) this.settle(run)
    }
    for (const waiter of this.waiters) {
      if (this.pieceAt(waiter.at) === undefined) continue
      this.waiters.delete(waiter)
      waiter.arrived()
    }
  }

  /** Move a request's last pieces out of the worker's memory as one. */
  private settle(run: Run): void {
    const [first] = run.recent
    const last = run.recent.at(-1)
    if (first !== undefined && last !== undefined && run.recent.length > 1) {
      const bytes = new Blob(run.recent.map(piece => piece.bytes))
      this.pieces.splice(this.pieces.indexOf(first), run.recent.length, { start: first.start, end: last.end, bytes })
    }
    run.recent = []
  }

  private stop(run: Run): void {
    this.runs.delete(run)
    this.settle(run)
    run.abort.abort()
  }

  /** A request failed: its readers learn of it, and nothing more is fetched until somebody asks again. */
  private fail(run: Run, error: unknown): void {
    if (!this.runs.has(run)) return
    const waiting = [...this.waiters].filter(waiter => reaches(run, waiter.at))
    this.stop(run)
    this.state = 'stopped'
    for (const waiter of waiting) {
      this.waiters.delete(waiter)
      waiter.failed(error)
    }
    this.plan()
  }

  /** Whether a reader waits for this request, or soon will. */
  private needed(run: Run): boolean {
    for (const waiter of this.waiters) if (reaches(run, waiter.at)) return true
    for (const { at } of this.readers) {
      if (at <= run.at && run.at - at <= AHEAD_BYTES && this.coveredTo(at) >= run.at) return true
    }
    return false
  }

  private rest(): void {
    for (const resolve of this.resting.splice(0)) resolve()
  }

  private pieceAt(at: number): Piece | undefined {
    return this.pieces.find(piece => piece.start <= at && at < piece.end)
  }

  /** The byte after the stretch that is here from `at` on; `at` itself when that byte is missing. */
  private coveredTo(at: number): number {
    let end = at
    for (const piece of this.pieces) {
      if (piece.start > end) break
      if (piece.end > end) end = piece.end
    }
    return end
  }

  /** The first missing byte at or after `at`. */
  private missingFrom(at: number): number | undefined {
    const end = this.coveredTo(at)
    return end < this.size ? end : undefined
  }
}

/** Whether a request receives a byte soon enough for a reader to wait for it. */
function reaches(run: Run, at: number): boolean {
  return run.at <= at && at < run.end && at - run.at <= NEAR_BYTES
}

/**
 * An answer's entity tag. The Host repeats the `ETag` in a header of its own because Cloudflare removes some, and a
 * proxy may mark it as weak.
 */
function tagOf(headers: Headers): string | undefined {
  return (headers.get('x-aeven-entity-tag') ?? headers.get('etag'))?.replace(/^W\//u, '')
}

/** Whether two answers name different versions of the file; one without a tag says nothing. */
function changed(before: Headers, now: Headers): boolean {
  const [one, other] = [tagOf(before), tagOf(now)]
  return one !== undefined && other !== undefined && one !== other
}
