/** Cursor, page, and live-tail coordination over a reconnecting Remote stream. */

import { RemoteError } from '@aeven/typert-protocol'
import { RemoteStreamCarrierError } from './stream-client.ts'
import type {
  RemoteStream,
  RemoteStreamItem,
  RemoteStreamOptions,
} from './remote-stream.ts'

/** Host-side stream protocol violation, marked so consumers surface it as an error state. */
function protocolViolation(message: string): RemoteError<'gateway/internal'> {
  return new RemoteError('gateway/internal', message, {})
}

/** Transport-neutral opening snapshot or journal entry. */
export type RemoteJournalFrame<Entry, Cursor, Page> =
  | { readonly type: 'opened'; readonly cursor: Cursor; readonly page: Page }
  | { readonly type: 'entry'; readonly entry: Entry }

/** One committed journal-window update. */
export type RemoteJournalChange<Page, Entry> =
  | {
    readonly type: 'replace'
    readonly page: Page
    readonly entries: readonly Entry[]
    readonly hasMore: boolean
  }
  | {
    readonly type: 'prepend'
    readonly page: Page
    readonly entries: readonly Entry[]
    readonly hasMore: boolean
  }
  | {
    /**
     * The window was replaced by one anchored away from the live tail, so
     * live entries no longer adjoin it until the consumer reattaches.
     */
    readonly type: 'anchor'
    readonly page: Page
    readonly entries: readonly Entry[]
    readonly hasMore: boolean
    /** Newer entries exist after this window's last entry. */
    readonly hasNewer: boolean
  }
  | {
    /**
     * A detached window grew forward by one page. `hasNewer` false means the
     * page reached the live tail, so the window is attached again.
     */
    readonly type: 'extend'
    readonly page: Page
    readonly entries: readonly Entry[]
    readonly hasNewer: boolean
  }
  | {
    /** The window drawn from an earlier visit is still complete; the page brings its opening metadata up to date. */
    readonly type: 'confirm'
    readonly page: Page
  }
  | { readonly type: 'append'; readonly entry: Entry }

/** The window a journal had in an earlier visit. */
export interface KeptJournal<Page, Cursor> { readonly cursor: Cursor; readonly page: Page }

/** Where a journal's window is kept between visits. */
export interface KeptJournalStore<Page, Entry, Cursor> {
  /** Read the kept window; undefined when there is none. */
  readonly read: () => Promise<KeptJournal<Page, Cursor> | undefined>
  /** Keep the window `make` builds when the page has time for it; undefined forgets the kept one. */
  readonly write: (make: () => KeptJournal<Page, Cursor> | undefined) => void
  /** Build the page that ends with entries which arrived after it. */
  readonly extended: (page: Page, entries: readonly Entry[]) => Page
}

type JournalStreamItem<Page, Entry, Cursor> = RemoteStreamItem<RemoteJournalFrame<Entry, Cursor, Page>>

/** Gateway capability used to create one reconnecting Remote stream. */
export interface RemoteStreamFactory {
  /**
   * Create one independently cancellable logical stream.
   * @param options - domain-owned opener and generation-end classification.
   * @returns a reconnecting single-consumer stream.
   */
  $stream<Item>(options: RemoteStreamOptions<Item>): RemoteStream<Item>
}

/** Domain publication and cursor operations for one addressed journal stream. */
export interface RemoteJournalStreamOptions<Page, Entry, Cursor> {
  /** Diagnostic stream name used in protocol failures. */
  readonly name: string
  /** Cursor representing a journal with no entries. */
  readonly emptyCursor: Cursor
  /** Read the ordered entries carried by a page. */
  readonly entries: (page: Page) => readonly Entry[]
  /** Read whether an older page exists. */
  readonly hasMore: (page: Page) => boolean
  /**
   * Read the last cursor of a journal prefix the page's reader may not read, when it has one: the page's entries
   * start after it, and a page without entries ends there.
   */
  readonly hiddenThrough?: (page: Page) => Cursor | undefined
  /** Read the inclusive first durable cursor covered by one entry. */
  readonly first: (entry: Entry) => Cursor
  /** Read the inclusive final cursor, which must not precede the first. */
  readonly last: (entry: Entry) => Cursor
  /** Compare two cursors. */
  readonly compare: (left: Cursor, right: Cursor) => number
  /** Test whether the right cursor immediately follows the left cursor. */
  readonly follows: (left: Cursor, right: Cursor) => boolean
  /** Apply one complete journal-window change. */
  readonly publish: (change: RemoteJournalChange<Page, Entry>) => void
  /** Publish the window of an earlier visit until the source answers. */
  readonly kept?: KeptJournalStore<Page, Entry, Cursor>
  /** Observe a retryable carrier loss before reconnection. */
  readonly carrierFailed?: (error: RemoteStreamCarrierError) => void
  /** Publish a terminal stream, page, or protocol failure after opening. */
  readonly failed: (error: unknown) => void
}

/**
 * Owns snapshot-first opening, ordered live delivery, pagination, and repair.
 *
 * The domain retains its published window during reconnection. A replacement is
 * published only after the opening page reaches the generation's cursor.
 */
export abstract class RemoteJournalStream<Page, Entry, Cursor, PageRequest = void> {
  private readonly stream: RemoteStream<RemoteJournalFrame<Entry, Cursor, Page>>
  private initialRequest!: PageRequest
  private resumeCursor: Cursor | undefined
  private hasResumeCursor = false
  private generation = 0
  private firstCursor: Cursor | undefined
  private lastCursor: Cursor | undefined
  /**
   * Last cursor of a detached window, which trails {@link lastCursor}.
   * `undefined` while the window reaches the live tail, so forward paging is
   * needed exactly when this is set.
   */
  private windowEnd: Cursor | undefined
  /** The published window is one of an earlier visit, which the first generation confirms or replaces. */
  private provisional = false
  /**
   * Cursor of the window a plain request opened while no follow generation had delivered its own. The first
   * generation's opening page is published only when it differs from that window.
   */
  private firstReadCursor: Cursor | undefined
  private started = false
  private opened = false
  private disposed = false
  private done: Promise<void> | undefined
  private closing: Promise<void> | undefined
  private pendingNext: Promise<IteratorResult<JournalStreamItem<Page, Entry, Cursor>>> | undefined

  /**
   * @param remote - Gateway factory for the reconnecting physical-generation stream.
   * @param options - cursor algebra and domain publication sinks.
   */
  protected constructor(
    remote: RemoteStreamFactory,
    private readonly options: RemoteJournalStreamOptions<Page, Entry, Cursor>,
  ) {
    this.stream = remote.$stream<RemoteJournalFrame<Entry, Cursor, Page>>({
      name: options.name,
      open: signal => this.follow(this.initialRequest, signal),
      ended: accepted => accepted
        ? new RemoteStreamCarrierError(`${options.name} ended without a terminal result`)
        : protocolViolation(
          `${this.hasResumeCursor ? 'resumed ' : ''}${options.name} ended before its opening cursor`,
        ),
      ...(options.carrierFailed === undefined
        ? {}
        : { carrierFailed: options.carrierFailed }),
    })
  }

  /**
   * Open one physical journal generation with a complete current snapshot.
   * @param request - opening-window request retained for later repair.
   * @param signal - cancellation lifetime of the physical generation.
   * @returns opening cursor followed by live entries.
   */
  protected abstract follow(
    request: PageRequest,
    signal: AbortSignal,
  ): AsyncIterable<RemoteJournalFrame<Entry, Cursor, Page>>

  /**
   * Read one journal page through the addressed domain source.
   * @param request - domain page request.
   * @param through - inclusive journal cursor that fixes the source read.
   * @param signal - cancellation lifetime shared with the logical stream.
   * @returns the requested page, whose tail equals `through` unless the domain request selects older entries.
   */
  protected abstract readPage(request: PageRequest, through: Cursor, signal: AbortSignal): Promise<Page>

  /**
   * Read the opening window by a plain request, for a domain whose Host serves one. The window is published when it
   * arrives before the first follow generation's opening frame, so opening does not wait for the stream carrier.
   * @param _request - opening-window request.
   * @param _signal - cancellation lifetime shared with the logical stream.
   * @returns the opening cursor and page, or `undefined` when the domain has no such read or it failed.
   */
  protected readOpening(
    _request: PageRequest,
    _signal: AbortSignal,
  ): Promise<{ readonly cursor: Cursor; readonly page: Page } | undefined> {
    return Promise.resolve(undefined)
  }

  /**
   * Derive an unbounded-tail request from the initial page request.
   * @param initial - request used to open the journal window.
   * @returns request suitable for reconnect and gap repair.
   */
  protected abstract repairRequest(initial: PageRequest): PageRequest

  /** Cancellation lifetime shared by follow and page calls. */
  get signal(): AbortSignal {
    return this.stream.signal
  }

  /**
   * Establish follow and publish the opening window: the kept one of an earlier visit when that is read first, else
   * the one {@link readOpening} returns when it arrives first, otherwise the snapshot carried by the first follow
   * frame.
   * @param request - initial tail-page request.
   * @returns after the first complete window is published.
   */
  async open(request: PageRequest): Promise<void> {
    if (this.started) throw new Error(`${this.options.name} already opened`)
    this.started = true
    this.initialRequest = request
    const iterator = this.stream[Symbol.asyncIterator]()
    if (this.options.kept !== undefined && await this.openKept(this.options.kept, iterator)) {
      this.opened = true
      this.done = this.consume(iterator)
      return
    }
    try {
      const following = this.nextResult(iterator)
      // A failed plain read leaves opening to the follow generation, which reports the failure when it is one.
      const read = this.readOpening(request, this.stream.signal).catch(() => undefined)
      const arrived = await Promise.race([
        following.then(() => undefined),
        // A read that returns nothing never wins the race.
        read.then(opening => opening ?? following.then(() => undefined)),
      ])
      if (arrived !== undefined && !this.disposed) {
        this.replaceFromOpening(arrived.page, arrived.cursor)
        this.keep(arrived.page, arrived.cursor)
        this.firstReadCursor = arrived.cursor
        this.opened = true
        this.done = this.consume(iterator)
        return
      }
      const first = await this.takeNext(iterator)
      if (first.done) throw protocolViolation(`${this.options.name} ended before its opening cursor`)
      this.replaceGeneration(first.value, false)
      this.opened = true
      this.done = this.consume(iterator)
    } catch (error) {
      await this.stream.dispose()
      throw error
    }
  }

  /** Publish the kept window unless the source answers before it is read. */
  private async openKept(
    store: KeptJournalStore<Page, Entry, Cursor>,
    iterator: AsyncIterator<JournalStreamItem<Page, Entry, Cursor>>,
  ): Promise<boolean> {
    const source = { answered: false }
    const settled = (): undefined => { source.answered = true }
    const kept = await Promise.race([store.read(), this.nextResult(iterator).then(settled, settled)])
    if (kept === undefined || source.answered || this.stream.signal.aborted) return false
    try {
      this.assertPageThrough(kept.page, kept.cursor)
      this.assertPage(this.options.entries(kept.page))
    } catch {
      // Not a journal window, whatever stored it: the source's own opening follows.
      return false
    }
    this.provisional = true
    this.replaceFromOpening(kept.page, kept.cursor)
    return true
  }

  /**
   * Read and prepend one older page after a successful open.
   * @param request - domain page request bound to this stream's address.
   * @returns after the page is applied or rejected as discontinuous.
   */
  async prepend(request: PageRequest): Promise<void> {
    if (!this.opened || this.disposed) throw new Error(`${this.options.name} is not open`)
    const page = await this.readPage(request, this.currentCursor(), this.stream.signal)
    this.stream.signal.throwIfAborted()
    const entries = this.options.entries(page)
    this.assertPage(entries)
    const before = this.firstCursor
    const accepted = before === undefined
      ? [...entries]
      : entries.filter(entry => this.options.compare(this.options.first(entry), before) < 0)
    const tail = accepted.at(-1)
    if (tail !== undefined && before !== undefined
      && !this.options.follows(this.options.last(tail), before)) {
      this.options.publish({ type: 'prepend', page, entries: [], hasMore: false })
      throw protocolViolation(`${this.options.name} history page is discontinuous`)
    }
    const first = accepted[0]
    if (first !== undefined) this.firstCursor = this.options.first(first)
    this.options.publish({
      type: 'prepend',
      page,
      entries: accepted,
      hasMore: this.options.hasMore(page),
    })
  }

  /**
   * Read one page anchored away from the live tail and replace the window with it.
   *
   * One read regardless of distance: the request carries its own cursor, so
   * reaching an old entry costs what a tail page costs rather than scaling
   * with the entries in between. The window that results is detached whenever
   * the page ends before the stream's cursor — live entries then no longer
   * adjoin it, which the published `hasNewer` reports.
   * @param request - domain page request bound to this stream's address.
   * @returns after the anchored window is published.
   */
  async anchor(request: PageRequest): Promise<void> {
    if (!this.opened || this.disposed) throw new Error(`${this.options.name} is not open`)
    const cursor = this.currentCursor()
    const page = await this.readPage(request, cursor, this.stream.signal)
    this.stream.signal.throwIfAborted()
    const entries = this.options.entries(page)
    this.assertPage(entries)
    const tail = entries.at(-1)
    // No entries means nothing to anchor on: leave the standing window alone
    // rather than replacing it with an empty one.
    if (tail === undefined) return
    const last = this.options.last(tail)
    const hasNewer = this.options.compare(last, cursor) < 0
    const first = entries[0]
    /* v8 ignore next -- a page with a tail entry always has a first entry. */
    if (first !== undefined) this.firstCursor = this.options.first(first)
    // `lastCursor` is the live stream's applied watermark, not this window's
    // end: it orders resume and live-entry acceptance. An anchored window sits
    // behind the tail, so moving it back here would make a resume look like it
    // rewound and would re-admit entries already applied. It stays put, and the
    // detached window's own end travels in `hasNewer` and `windowEnd`.
    this.windowEnd = hasNewer ? last : undefined
    this.options.publish({
      type: 'anchor',
      page,
      entries,
      hasMore: this.options.hasMore(page),
      hasNewer,
    })
  }

  /**
   * Read the page following a detached window's end and append it.
   *
   * Only meaningful while detached: an attached window already ends at the
   * live tail, where the follow stream supplies new entries. Pages that reach
   * the stream cursor reattach the window, and the published `hasNewer` says
   * whether that happened.
   * @param request - domain page request; its `beforeSeq` is supplied by the
   *   caller from the window end this stream reports.
   * @returns after the page is appended, or immediately when attached.
   */
  async appendPage(request: PageRequest): Promise<void> {
    if (!this.opened || this.disposed) throw new Error(`${this.options.name} is not open`)
    if (this.windowEnd === undefined) return
    const cursor = this.currentCursor()
    const page = await this.readPage(request, cursor, this.stream.signal)
    this.stream.signal.throwIfAborted()
    const entries = this.options.entries(page)
    this.assertPage(entries)
    const end = this.windowEnd
    // Keep only what follows the window: the page is addressed by an upper
    // bound, so it also carries entries the window already holds.
    const accepted = entries.filter(entry => this.options.compare(this.options.first(entry), end) > 0)
    const tail = accepted.at(-1)
    if (tail === undefined) return
    const last = this.options.last(tail)
    const hasNewer = this.options.compare(last, cursor) < 0
    this.windowEnd = hasNewer ? last : undefined
    this.options.publish({ type: 'extend', page, entries: accepted, hasNewer })
  }

  /**
   * Read the detached window's last cursor.
   * @returns the detached window's last cursor, or undefined while attached.
   */
  detachedEnd(): Cursor | undefined {
    return this.windowEnd
  }

  /** Replace the active physical generation while retaining the published window. */
  restart(): void {
    this.stream.restart()
  }

  /**
   * Permanently stop follow, page requests, and the background consumer.
   * @returns when no stream work or publication callback can still run.
   */
  dispose(): Promise<void> {
    if (this.closing !== undefined) return this.closing
    this.disposed = true
    const done = this.done
    const closing = (async () => {
      await this.stream.dispose()
      await done
    })()
    this.closing = closing
    return closing
  }

  private async consume(
    iterator: AsyncIterator<JournalStreamItem<Page, Entry, Cursor>>,
  ): Promise<void> {
    try {
      while (true) {
        const next = await this.takeNext(iterator)
        if (next.done) return
        const item = next.value
        if (item.generation !== this.generation || this.firstReadCursor !== undefined) {
          this.replaceGeneration(item, true)
          continue
        }
        if (item.value.type === 'opened') {
          throw protocolViolation(`${this.options.name} emitted more than one opening cursor`)
        }
        await this.acceptEntry(item.value.entry, item, iterator)
      }
    } catch (error) {
      if (this.disposed) return
      this.options.kept?.write(() => undefined)
      this.options.failed(error)
    }
  }

  private replaceGeneration(
    initial: JournalStreamItem<Page, Entry, Cursor>,
    resumed: boolean,
  ): void {
    const { provisional } = this
    this.provisional = false
    // The generation after a plain read is the stream's first, and its snapshot may have been read before that
    // plain read was, so it is not held to the resume order. A kept window may end after the source's journal, as
    // when that was restored from a backup: the source is right.
    const firstRead = this.firstReadCursor
    this.firstReadCursor = undefined
    const opening = this.opening(initial, resumed && !provisional && firstRead === undefined)
    if (firstRead !== undefined && this.sameWindow(opening.cursor, firstRead)) {
      this.setResumeCursor(opening.cursor)
      return
    }
    if (provisional && this.windowHolds(opening.page, opening.cursor)) this.options.publish({ type: 'confirm', page: opening.page })
    else this.replaceFromOpening(opening.page, opening.cursor)
    this.keep(opening.page, opening.cursor)
  }

  /** Whether the published window reaches the cursor, starts no later than the page, and hides the same prefix. */
  private windowHolds(page: Page, cursor: Cursor): boolean {
    const { compare, entries, first, hiddenThrough } = this.options
    const start = entries(page)[0]
    return this.windowEnd === undefined && this.firstCursor !== undefined && start !== undefined
      && compare(this.lastCursor as Cursor, cursor) === 0 && compare(this.firstCursor, first(start)) <= 0
      && hiddenThrough?.(page) === this.hidden
  }

  private keptPage: Page | undefined
  /** Entries that arrived after {@link keptPage}. */
  private keptTail: Entry[] = []
  private hidden: Cursor | undefined

  /** Keep the window ending at a cursor for the next visit. */
  private keep(page: Page, cursor: Cursor): void {
    if (this.options.kept === undefined) return
    this.keptPage = page
    this.keptTail = []
    this.options.kept.write(() => ({ cursor, page }))
  }

  private keepAppended(entry: Entry): void {
    const { kept } = this.options
    const page = this.keptPage
    if (kept === undefined || page === undefined) return
    this.keptTail.push(entry)
    const tail = this.keptTail
    kept.write(() => ({ cursor: this.options.last(tail.at(-1) as Entry), page: kept.extended(page, tail) }))
  }

  private opening(
    item: RemoteStreamItem<RemoteJournalFrame<Entry, Cursor, Page>>,
    resumed: boolean,
  ): { readonly cursor: Cursor; readonly page: Page } {
    if (item.value.type !== 'opened') {
      throw protocolViolation(`${resumed ? 'resumed ' : ''}${this.options.name} emitted an entry before its opening cursor`)
    }
    const cursor = item.value.cursor
    if (resumed && this.lastCursor !== undefined
      && this.options.compare(cursor, this.lastCursor) < 0) {
      throw protocolViolation(
        `${this.options.name} resumed at a cursor behind the last applied entry`,
      )
    }
    this.generation = item.generation
    item.accept()
    return { cursor, page: item.value.page }
  }

  /**
   * Whether a generation that opens at `cursor` adds nothing to the window a plain read published: the read ended
   * at the same cursor and the window still reaches it, so the generation's page holds entries already published.
   */
  private sameWindow(cursor: Cursor, firstRead: Cursor): boolean {
    return this.options.compare(cursor, firstRead) === 0 && this.windowEnd === undefined
      && this.lastCursor !== undefined && this.options.compare(this.lastCursor, firstRead) === 0
  }

  /** Publish a generation's opening page without issuing a second Remote call. */
  private replaceFromOpening(page: Page, cursor: Cursor): void {
    this.assertPageThrough(page, cursor)
    const entries = [...this.options.entries(page)]
    this.assertPage(entries)
    const first = entries[0]
    this.firstCursor = first === undefined ? undefined : this.options.first(first)
    this.lastCursor = cursor
    this.hidden = this.options.hiddenThrough?.(page)
    this.setResumeCursor(cursor)
    this.options.publish({
      type: 'replace',
      page,
      entries,
      hasMore: this.options.hasMore(page),
    })
  }

  private async acceptEntry(
    entry: Entry,
    item: JournalStreamItem<Page, Entry, Cursor>,
    iterator: AsyncIterator<JournalStreamItem<Page, Entry, Cursor>>,
  ): Promise<void> {
    const { first, last: cursor } = this.entryRange(entry)
    const last = this.lastCursor as Cursor
    if (this.options.compare(cursor, last) <= 0) return
    if (this.options.compare(first, last) <= 0) {
      throw protocolViolation(`${this.options.name} emitted a partially overlapping entry`)
    }
    if (!this.options.follows(last, first)) {
      const request = this.repairPageRequest()
      const superseded = await this.replaceThrough(
        request,
        cursor,
        item.generation,
        item.signal,
        iterator,
        [entry],
      )
      if (superseded !== undefined) {
        this.replaceGeneration(superseded, true)
      }
      return
    }
    if (this.firstCursor === undefined) this.firstCursor = first
    this.lastCursor = cursor
    this.setResumeCursor(cursor)
    this.options.publish({ type: 'append', entry })
    this.keepAppended(entry)
  }

  private async replaceThrough(
    request: PageRequest,
    requiredCursor: Cursor,
    generation: number,
    signal: AbortSignal,
    iterator: AsyncIterator<JournalStreamItem<Page, Entry, Cursor>>,
    queued: Entry[],
  ): Promise<JournalStreamItem<Page, Entry, Cursor> | undefined> {
    let read = await this.readPageWhileFollowing(
      request,
      requiredCursor,
      generation,
      signal,
      iterator,
      queued,
    )
    if (read.type === 'superseded') return read.item
    let page = read.page
    this.assertPageThrough(page, requiredCursor)
    let entries = this.mergeReplacement(page, queued)
    let target = this.maxCursor(requiredCursor, queued)
    if (entries === undefined || this.options.compare(this.tailCursor(entries, page), target) < 0) {
      read = await this.readPageWhileFollowing(
        this.repairPageRequest(),
        target,
        generation,
        signal,
        iterator,
        queued,
      )
      if (read.type === 'superseded') return read.item
      page = read.page
      this.assertPageThrough(page, target)
      entries = this.mergeReplacement(page, queued)
      target = this.maxCursor(requiredCursor, queued)
    }
    if (entries === undefined || this.options.compare(this.tailCursor(entries, page), target) < 0) {
      throw protocolViolation(`${this.options.name} page did not reach its opening cursor`)
    }
    const first = entries[0]
    this.firstCursor = first === undefined ? undefined : this.options.first(first)
    this.lastCursor = this.tailCursor(entries, page)
    this.hidden = this.options.hiddenThrough?.(page)
    this.setResumeCursor(this.lastCursor)
    this.keep(this.options.kept?.extended(page, entries.slice(this.options.entries(page).length)) ?? page, this.lastCursor)
    this.options.publish({
      type: 'replace',
      page,
      entries,
      hasMore: this.options.hasMore(page),
    })
    return undefined
  }

  private async readPageWhileFollowing(
    request: PageRequest,
    through: Cursor,
    generation: number,
    signal: AbortSignal,
    iterator: AsyncIterator<JournalStreamItem<Page, Entry, Cursor>>,
    queued: Entry[],
  ): Promise<
    | { readonly type: 'page'; readonly page: Page }
    | { readonly type: 'superseded'; readonly item: JournalStreamItem<Page, Entry, Cursor> }
  > {
    const page = this.readPage(request, through, signal).then(
      value => ({ type: 'page' as const, value }),
      (error: unknown) => ({ type: 'page-error' as const, error }),
    )
    while (true) {
      const pending = this.nextResult(iterator)
      const next = pending.then(
        value => ({ type: 'next' as const, value }),
        (error: unknown) => ({ type: 'next-error' as const, error }),
      )
      const result = await Promise.race([page, next])
      if (result.type === 'page') {
        signal.throwIfAborted()
        return { type: 'page', page: result.value }
      }
      if (result.type === 'page-error') {
        if (!signal.aborted || this.stream.signal.aborted) throw result.error
        return this.awaitReplacementGeneration(generation, iterator, pending)
      }
      this.releaseNext()
      if (result.type === 'next-error') throw result.error
      if (result.value.done) {
        signal.throwIfAborted()
        throw protocolViolation(`${this.options.name} ended while reading its replacement page`)
      }
      const item = result.value.value
      if (item.generation !== generation) return { type: 'superseded', item }
      if (item.value.type === 'opened') {
        throw protocolViolation(`${this.options.name} emitted more than one opening cursor`)
      }
      queued.push(item.value.entry)
    }
  }

  private async awaitReplacementGeneration(
    generation: number,
    iterator: AsyncIterator<JournalStreamItem<Page, Entry, Cursor>>,
    initial: Promise<IteratorResult<JournalStreamItem<Page, Entry, Cursor>>>,
  ): Promise<{ readonly type: 'superseded'; readonly item: JournalStreamItem<Page, Entry, Cursor> }> {
    let pending = initial
    while (true) {
      let next: IteratorResult<JournalStreamItem<Page, Entry, Cursor>>
      try {
        next = await pending
      } finally {
        this.releaseNext()
      }
      if (next.done) {
        this.stream.signal.throwIfAborted()
        throw protocolViolation(`${this.options.name} ended while replacing an aborted page generation`)
      }
      const item = next.value
      if (item.generation !== generation) return { type: 'superseded', item }
      if (item.value.type === 'opened') {
        throw protocolViolation(`${this.options.name} emitted more than one opening cursor`)
      }
      pending = this.nextResult(iterator)
    }
  }

  private mergeReplacement(page: Page, queued: readonly Entry[]): Entry[] | undefined {
    const entries = [...this.options.entries(page)]
    this.assertPage(entries)
    for (const entry of queued) this.entryRange(entry)
    const sorted = [...queued].sort((left, right) => (
      this.options.compare(this.options.first(left), this.options.first(right))
    ))
    let tail = this.tailCursor(entries, page)
    for (const entry of sorted) {
      const first = this.options.first(entry)
      const last = this.options.last(entry)
      if (this.options.compare(last, tail) <= 0) continue
      if (this.options.compare(first, tail) <= 0) {
        throw protocolViolation(`${this.options.name} replacement contains a partially overlapping entry`)
      }
      if (!this.options.follows(tail, first)) return undefined
      entries.push(entry)
      tail = last
    }
    return entries
  }

  private maxCursor(cursor: Cursor, entries: readonly Entry[]): Cursor {
    let result = cursor
    for (const entry of entries) {
      const candidate = this.options.last(entry)
      if (this.options.compare(candidate, result) > 0) result = candidate
    }
    return result
  }

  private nextResult(
    iterator: AsyncIterator<JournalStreamItem<Page, Entry, Cursor>>,
  ): Promise<IteratorResult<JournalStreamItem<Page, Entry, Cursor>>> {
    this.pendingNext ??= iterator.next()
    return this.pendingNext
  }

  private async takeNext(
    iterator: AsyncIterator<JournalStreamItem<Page, Entry, Cursor>>,
  ): Promise<IteratorResult<JournalStreamItem<Page, Entry, Cursor>>> {
    const pending = this.nextResult(iterator)
    try {
      return await pending
    } finally {
      this.releaseNext()
    }
  }

  private releaseNext(): void {
    this.pendingNext = undefined
  }

  private repairPageRequest(): PageRequest {
    return this.repairRequest(this.initialRequest)
  }

  private setResumeCursor(cursor: Cursor): void {
    this.resumeCursor = cursor
    this.hasResumeCursor = true
  }

  private currentCursor(): Cursor {
    return this.resumeCursor as Cursor
  }

  /** The cursor a run of entries ends at; without entries, the end of the page's hidden prefix or the empty cursor. */
  private tailCursor(entries: readonly Entry[], page: Page): Cursor {
    const tail = entries.at(-1)
    if (tail !== undefined) return this.options.last(tail)
    return this.options.hiddenThrough?.(page) ?? this.options.emptyCursor
  }

  private assertPage(entries: readonly Entry[]): void {
    const iterator = entries[Symbol.iterator]()
    const first = iterator.next()
    if (first.done) return
    let previousRange = this.entryRange(first.value)
    for (const entry of iterator) {
      const range = this.entryRange(entry)
      if (!this.options.follows(previousRange.last, range.first)) {
        throw protocolViolation(`${this.options.name} page contains discontinuous entries`)
      }
      previousRange = range
    }
  }

  private entryRange(entry: Entry): { readonly first: Cursor; readonly last: Cursor } {
    const first = this.options.first(entry)
    const last = this.options.last(entry)
    if (this.options.compare(first, last) > 0) {
      throw protocolViolation(`${this.options.name} entry has an inverted cursor range`)
    }
    return { first, last }
  }

  private assertPageThrough(page: Page, through: Cursor): void {
    const tail = this.tailCursor(this.options.entries(page), page)
    if (this.options.compare(tail, through) !== 0) {
      throw protocolViolation(`${this.options.name} page did not end at its requested cursor`)
    }
  }
}
