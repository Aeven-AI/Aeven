/**
 * Keeps one kind of an account's records the same on all of its devices, for a Consumer that stores them locally
 * under a key. Each record is one entry of the account's synced document, the entry written last wins, and a removed
 * record leaves a tombstone, so a device that was away does not bring it back.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Item, Map as YMap, Transaction, YMapEvent } from 'yjs'
import type { SyncDocument } from './index.ts'
import { caughtUp, opensDocuments } from './status.ts'
import { WaitingKeys } from './waiting.ts'

/** One record as the document holds it; without a value it was removed. */
interface RecordEntry<T> {
  value?: T
  /** When it was written or removed, in milliseconds since the Unix epoch. */
  changedAt: number
}

/** Name of the map inside each records document. */
const MAP = 'records'

/** What a Consumer of {@link AccountRecords} supplies. */
export interface AccountRecordsOptions<T> {
  /** Logical name of the account's document, unique among the account's documents. */
  readonly document: string
  /** What open pages are told changed, as `sync/changed` names it. */
  readonly kind: string
  /**
   * The records an account has on this device.
   * @param owner - the account.
   * @returns each record by its key.
   */
  readonly local: (owner: string) => ReadonlyMap<string, T>
  /**
   * Store what another device wrote; called only for a record that differs from the local one.
   * @param owner - the account.
   * @param key - the record's key.
   * @param value - the record, or undefined for one that was removed.
   */
  readonly apply: (owner: string, key: string, value: T | undefined) => void | Promise<void>
}

/**
 * A time for a write that replaces one made at `previous`: now, or just after `previous` when the clock of the device
 * that wrote it is ahead of this one's, so a write made after seeing another always counts as the later one.
 * @param previous - when the replaced state was written, in milliseconds since the Unix epoch; absent for a first write.
 * @param at - when the change was made, for one published after the fact; now when absent.
 * @returns milliseconds since the Unix epoch.
 */
export function laterThan(previous: number | undefined, at: number = Date.now()): number {
  return Math.max(at, (previous ?? 0) + 1)
}

/**
 * Put back the later of two entries written at the same time on two devices. A Yjs map keeps one of them by writer id,
 * whichever was written later; a device that holds both writes the hidden one again when it carries the later time, and
 * the rewrite, made after both, reaches every device. An entry whose writer had seen the other replaces it whatever
 * their times. Call it in the map's observer, before storing the changed entries, and {@link keepLaterEntries} once
 * when the document opens.
 * @param event - another device's change.
 * @param timeOf - when an entry was written, in milliseconds since the Unix epoch, or undefined when it does not say.
 */
export function keepLaterWrites<T>(event: YMapEvent<T>, timeOf: (entry: T) => number | undefined): void {
  restoreLater(event.target, event.keysChanged as Set<string>, timeOf)
}

/**
 * Apply the rule of {@link keepLaterWrites} to every key of a map just opened: updates stored while the document was
 * closed change it before any observer is attached. Call it before reading the map or writing to it.
 * @param map - the map.
 * @param timeOf - when an entry was written, in milliseconds since the Unix epoch, or undefined when it does not say.
 */
export function keepLaterEntries<T>(map: YMap<T>, timeOf: (entry: T) => number | undefined): void {
  restoreLater(map, map.keys(), timeOf)
}

function restoreLater<T>(map: YMap<T>, keys: Iterable<string>, timeOf: (entry: T) => number | undefined): void {
  const restored = new Map<string, T>()
  for (const key of keys) {
    const later = laterHidden(map, key, timeOf)
    if (later !== undefined) restored.set(key, later)
  }
  if (restored.size === 0) return
  const write = (): void => { for (const [key, entry] of restored) map.set(key, entry) }
  if (map.doc === null) write()
  else map.doc.transact(write, KEPT_LATER)
}

/** The latest entry under a key that a write unaware of it hides, when it is later than the visible one. */
function laterHidden<T>(map: YMap<T>, key: string, timeOf: (entry: T) => number | undefined): T | undefined {
  const visible = map._map.get(key)
  const shown = map.get(key)
  if (visible === undefined || shown === undefined || shown === null) return undefined
  let time = timeOf(shown)
  if (time === undefined) return undefined
  let latest: T | undefined
  // Every device holds a key's writes in the same order, so equal times pick the same entry everywhere.
  for (let item = visible.left; item !== null; item = item.left) {
    if (item.id.client === visible.id.client || replacedKnowingly(item)) continue
    const entry = item.content.getContent().at(-1) as T | null | undefined
    if (entry === undefined || entry === null) continue
    const at = timeOf(entry)
    if (at === undefined || at <= time) continue
    time = at
    latest = entry
  }
  return latest
}

/** Whether a later write under the same key was made by a device that saw this one: Yjs places it right after it. */
function replacedKnowingly(item: Item): boolean {
  const origin = item.right?.origin
  return origin != null && origin.client === item.lastId.client && origin.clock === item.lastId.clock
}

/** Origin of the transaction that writes a later entry again. */
const KEPT_LATER = Symbol('sync-kept-later')

/**
 * Mirror between one kind of locally stored records and each account's synced document. Construct it once in the
 * Consumer's constructor or `apply`: it follows `sync/status` and `sync/reset`, and closes its documents when the
 * Consumer's context is disposed.
 *
 * When an account's document first opens, records written here while sync did not serve the account are published with
 * the time they were written, and the document's records are stored here. Local records the document does not name have
 * no such time, so they are published only once the account's history arrived ({@link caughtUp}): another device's newer
 * record or removal then stands, and devices that held different records end with all of them.
 */
export class AccountRecords<T> {
  private readonly open = new Map<string, Promise<SyncDocument | undefined>>()
  /** The open document of each account, for the time of the entry a write replaces. */
  private readonly opened = new Map<string, SyncDocument>()
  /** Keys written here and not published yet. */
  private readonly waiting: WaitingKeys
  /** Accounts whose local records the open document did not name were published. */
  private readonly seeded = new Set<string>()
  /** The applying of each account's remote changes, one after another. */
  private readonly applying = new Map<string, Promise<void>>()

  /**
   * @param ctx - the Consumer's context; `sync` is read optionally.
   * @param options - the document and the local store.
   */
  constructor(private readonly ctx: Context, private readonly options: AccountRecordsOptions<T>) {
    this.waiting = new WaitingKeys(ctx, options.document)
    ctx.on('sync/status', (owner) => {
      void this.attach(owner).then((handle) => { if (handle !== undefined) this.seed(owner, handle) })
    })
    ctx.on('sync/reset', (owner) => { void this.reset(owner) })
    ctx.effect(() => async () => {
      const opened = [...this.open.values()]
      this.open.clear()
      this.opened.clear()
      for (const opening of opened) (await opening)?.close()
      await Promise.all(this.applying.values())
    }, `sync: ${options.document} records`)
  }

  /**
   * Publish a record after a local write or removal, and tell the account's open pages.
   * @param owner - the account.
   * @param key - the record's key; its state is read from the local store.
   */
  changed(owner: string, key: string): void {
    this.ctx.emit('sync/changed', owner, this.options.kind)
    const opened = this.opened.get(owner)
    // The person saw the entry the document holds, so this write counts as later whatever its writer's clock said.
    this.waiting.add(owner, key, laterThan(opened === undefined ? undefined : this.mapOf(opened).get(key)?.changedAt))
    void this.attach(owner).then((handle) => {
      if (handle !== undefined) this.flush(owner, handle)
    })
  }

  /**
   * Open the account's document once this device syncs it, and settle both sides.
   * @param owner - the account.
   * @returns the open document, or undefined while sync does not serve the account.
   */
  attach(owner: string): Promise<SyncDocument | undefined> {
    const existing = this.open.get(owner)
    if (existing !== undefined) return existing
    const sync = this.ctx.get('sync')
    if (sync === undefined || !opensDocuments(sync.status(owner))) return Promise.resolve(undefined)
    const opening = sync.openDocument(owner, this.options.document).then(async (handle) => {
      const map = this.mapOf(handle)
      // Before the waiting keys are written, so those count from the latest entry.
      keepLaterEntries(map, entry => entry.changedAt)
      this.flush(owner, handle)
      this.opened.set(owner, handle)
      map.observe((event: YMapEvent<RecordEntry<T>>, transaction: Transaction) => {
        if (transaction.local) return
        keepLaterWrites(event, entry => entry.changedAt)
        void this.take(owner, map, [...event.keysChanged])
      })
      await this.take(owner, map, [...map.keys()])
      this.seed(owner, handle)
      return handle
    }).catch((error: unknown) => {
      this.open.delete(owner)
      this.opened.delete(owner)
      this.warn(`opening ${this.options.document} failed`, error)
      return undefined
    })
    this.open.set(owner, opening)
    return opening
  }

  /** Publish the local records the document does not name, once per opening and not before the history arrived. */
  private seed(owner: string, handle: SyncDocument): void {
    if (this.seeded.has(owner) || this.opened.get(owner) !== handle || !caughtUp(this.ctx.get('sync')?.status(owner))) return
    this.seeded.add(owner)
    const map = this.mapOf(handle)
    handle.doc.transact(() => {
      for (const [key, value] of this.options.local(owner)) {
        if (!map.has(key)) map.set(key, { value, changedAt: Date.now() })
      }
    })
  }

  private mapOf(handle: SyncDocument): YMap<RecordEntry<T>> {
    return handle.doc.getMap<RecordEntry<T>>(MAP)
  }

  /** Write the waiting keys' local state into the document, except where another device wrote a key after it changed here. */
  private flush(owner: string, handle: SyncDocument): void {
    const waiting = [...this.waiting.of(owner)]
    if (waiting.length === 0) return
    const map = this.mapOf(handle)
    const local = this.options.local(owner)
    // Before the history arrived, a removal of a record the document lacks leaves its tombstone for the entry to come.
    const complete = caughtUp(this.ctx.get('sync')?.status(owner))
    const overtaken: string[] = []
    handle.doc.transact(() => {
      for (const [key, at] of waiting) {
        const value = local.get(key)
        const entry = map.get(key)
        if (entry === undefined ? value === undefined && complete : same(entry.value, value)) continue
        if (entry !== undefined && at !== undefined && entry.changedAt > at) overtaken.push(key)
        else map.set(key, { ...value === undefined ? {} : { value }, changedAt: laterThan(entry?.changedAt, at) })
      }
    })
    this.waiting.clear(owner)
    if (overtaken.length > 0) void this.take(owner, map, overtaken)
  }

  /** Store the document's state of these records where it differs from the local one. */
  private take(owner: string, map: YMap<RecordEntry<T>>, keys: readonly string[]): Promise<void> {
    const work = (this.applying.get(owner) ?? Promise.resolve()).then(async () => {
      let stored = false
      for (const key of keys) {
        const entry = map.get(key)
        // A local write not published yet is newer than what the document held.
        if (entry === undefined || this.waiting.of(owner).has(key)) continue
        if (same(this.options.local(owner).get(key), entry.value)) continue
        try {
          await this.options.apply(owner, key, entry.value)
          stored = true
        } catch (error) {
          this.warn(`storing another device's ${this.options.document} record failed`, error)
        }
      }
      if (stored) this.ctx.emit('sync/changed', owner, this.options.kind)
    })
    this.applying.set(owner, work)
    return work
  }

  /** Close the account's document because its documents started over; the next attach publishes every record again. */
  private async reset(owner: string): Promise<void> {
    const opening = this.open.get(owner)
    this.open.delete(owner)
    this.opened.delete(owner)
    this.seeded.delete(owner)
    ;(await opening)?.close()
    void this.attach(owner)
  }

  private warn(message: string, error: unknown): void {
    this.ctx.logger('sync').warn(`${message}: ${error instanceof Error ? error.message : String(error)}`)
  }
}

/** Whether two records hold the same JSON, whatever the order of their fields. */
function same(left: unknown, right: unknown): boolean {
  return canonical(left) === canonical(right)
}

function canonical(value: unknown): string | undefined {
  return JSON.stringify(value, (_key, field: unknown) => typeof field === 'object' && field !== null && !Array.isArray(field)
    ? Object.fromEntries(Object.entries(field).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
    : field)
}
