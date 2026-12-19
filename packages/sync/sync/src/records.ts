/**
 * Keeps one kind of an account's records the same on all of its devices, for a Consumer that stores them locally
 * under a key. Each record is one entry of the account's synced document, the entry written last wins, and a removed
 * record leaves a tombstone, so a device that was away does not bring it back.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Map as YMap, Transaction, YMapEvent } from 'yjs'
import type { SyncDocument } from './index.ts'
import { opensDocuments } from './status.ts'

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
 * @returns milliseconds since the Unix epoch.
 */
export function laterThan(previous: number | undefined): number {
  return Math.max(Date.now(), (previous ?? 0) + 1)
}

/**
 * Put back the later of two entries written at the same time on two devices. A Yjs map keeps one of them by writer id,
 * whichever was written later; the device whose entry lost writes it again when it carries the later time, and the
 * rewrite, made after both, reaches every device. Call it in the map's observer, before storing the changed entries.
 * @param event - another device's change.
 * @param timeOf - when an entry was written, in milliseconds since the Unix epoch, or undefined when it does not say.
 */
export function keepLaterWrites<T>(event: YMapEvent<T>, timeOf: (entry: T) => number | undefined): void {
  const restored = new Map<string, T>()
  for (const [key, change] of event.changes.keys) {
    if (change.action !== 'update') continue
    const before = change.oldValue as T | undefined
    const after = event.target.get(key)
    if (before === undefined || before === null || after === undefined || after === null) continue
    const [earlier, later] = [timeOf(after), timeOf(before)]
    if (earlier !== undefined && later !== undefined && later > earlier) restored.set(key, before)
  }
  if (restored.size === 0) return
  const write = (): void => { for (const [key, entry] of restored) event.target.set(key, entry) }
  if (event.target.doc === null) write()
  else event.target.doc.transact(write, KEPT_LATER)
}

/** Origin of the transaction that writes a later entry again. */
const KEPT_LATER = Symbol('sync-kept-later')

/** Device-local value that names a document's records written while the document could not open. */
const waitingKey = (document: string): string => `${document}/waiting`

/**
 * Mirror between one kind of locally stored records and each account's synced document. Construct it once in the
 * Consumer's constructor or `apply`: it follows `sync/status` and `sync/reset`, and closes its documents when the
 * Consumer's context is disposed.
 *
 * When an account's document first opens, records written here while sync did not serve the account are published,
 * the document's records are stored here, and then local records the document does not name are published, so devices
 * that held different records end with all of them.
 */
export class AccountRecords<T> {
  private readonly open = new Map<string, Promise<SyncDocument | undefined>>()
  /** Keys written while sync did not serve the account, whose local state wins over the document's on opening. */
  private readonly waiting = new Map<string, Set<string>>()
  /** The applying of each account's remote changes, one after another. */
  private readonly applying = new Map<string, Promise<void>>()

  /**
   * @param ctx - the Consumer's context; `sync` is read optionally.
   * @param options - the document and the local store.
   */
  constructor(private readonly ctx: Context, private readonly options: AccountRecordsOptions<T>) {
    ctx.on('sync/status', (owner) => { void this.attach(owner) })
    ctx.on('sync/reset', (owner) => { void this.reset(owner) })
    ctx.effect(() => async () => {
      const opened = [...this.open.values()]
      this.open.clear()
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
    const waiting = this.waitingOf(owner)
    if (!waiting.has(key)) {
      waiting.add(key)
      this.keepWaiting(owner)
    }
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
      this.flush(owner, handle)
      map.observe((event: YMapEvent<RecordEntry<T>>, transaction: Transaction) => {
        if (transaction.local) return
        keepLaterWrites(event, entry => entry.changedAt)
        void this.take(owner, map, [...event.keysChanged])
      })
      await this.take(owner, map, [...map.keys()])
      for (const [key, value] of this.options.local(owner)) {
        if (!map.has(key)) map.set(key, { value, changedAt: Date.now() })
      }
      return handle
    }).catch((error: unknown) => {
      this.open.delete(owner)
      this.warn(`opening ${this.options.document} failed`, error)
      return undefined
    })
    this.open.set(owner, opening)
    return opening
  }

  /** The account's waiting keys, with those an earlier run of this Host left. */
  private waitingOf(owner: string): Set<string> {
    let waiting = this.waiting.get(owner)
    if (waiting === undefined) {
      waiting = new Set()
      try {
        const stored: unknown = JSON.parse(this.ctx.get('sync')?.localValue(owner, waitingKey(this.options.document)) ?? '[]')
        if (Array.isArray(stored)) for (const key of stored) if (typeof key === 'string') waiting.add(key)
      } catch {
        // Sync holds nothing for the account yet, so no earlier run left a key.
      }
      this.waiting.set(owner, waiting)
    }
    return waiting
  }

  /** Remember the waiting keys across a restart, since the document may not open before one. */
  private keepWaiting(owner: string): void {
    try {
      this.ctx.get('sync')?.setLocalValue(owner, waitingKey(this.options.document), JSON.stringify([...this.waitingOf(owner)]))
    } catch {
      // Sync holds nothing for the account yet; the keys stay in memory until it does.
    }
  }

  private mapOf(handle: SyncDocument): YMap<RecordEntry<T>> {
    return handle.doc.getMap<RecordEntry<T>>(MAP)
  }

  /** Write the waiting keys' local state into the document, where it differs. */
  private flush(owner: string, handle: SyncDocument): void {
    const keys = [...this.waitingOf(owner)]
    if (keys.length === 0) return
    const map = this.mapOf(handle)
    const local = this.options.local(owner)
    handle.doc.transact(() => {
      for (const key of keys) {
        const value = local.get(key)
        const entry = map.get(key)
        if (entry === undefined ? value === undefined : same(entry.value, value)) continue
        map.set(key, { ...value === undefined ? {} : { value }, changedAt: laterThan(entry?.changedAt) })
      }
    })
    this.waitingOf(owner).clear()
    this.keepWaiting(owner)
  }

  /** Store the document's state of these records where it differs from the local one. */
  private take(owner: string, map: YMap<RecordEntry<T>>, keys: readonly string[]): Promise<void> {
    const work = (this.applying.get(owner) ?? Promise.resolve()).then(async () => {
      let stored = false
      for (const key of keys) {
        const entry = map.get(key)
        // A local write not published yet is newer than what the document held.
        if (entry === undefined || this.waitingOf(owner).has(key)) continue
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
