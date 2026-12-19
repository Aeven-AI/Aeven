/**
 * Keeps one kind of an account's records the same on all of its devices, for a Consumer that stores them locally
 * under a key. Each record is one entry of the account's synced document, the entry written last wins, and a removed
 * record leaves a tombstone, so a device that was away does not bring it back.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Map as YMap, Transaction, YMapEvent } from 'yjs'
import type { SyncDocument } from './index.ts'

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
    const waiting = this.waiting.get(owner) ?? new Set<string>()
    waiting.add(key)
    this.waiting.set(owner, waiting)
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
    const state = sync?.status(owner).state
    if (sync === undefined || state === undefined || state === 'disabled' || state === 'starting') return Promise.resolve(undefined)
    const opening = sync.openDocument(owner, this.options.document).then(async (handle) => {
      const map = this.mapOf(handle)
      this.flush(owner, handle)
      map.observe((event: YMapEvent<RecordEntry<T>>, transaction: Transaction) => {
        if (!transaction.local) void this.take(owner, map, [...event.keysChanged])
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

  private mapOf(handle: SyncDocument): YMap<RecordEntry<T>> {
    return handle.doc.getMap<RecordEntry<T>>(MAP)
  }

  /** Write the waiting keys' local state into the document, where it differs. */
  private flush(owner: string, handle: SyncDocument): void {
    const keys = this.waiting.get(owner)
    if (keys === undefined) return
    this.waiting.delete(owner)
    const map = this.mapOf(handle)
    const local = this.options.local(owner)
    handle.doc.transact(() => {
      for (const key of keys) {
        const value = local.get(key)
        const entry = map.get(key)
        if (entry === undefined ? value === undefined : same(entry.value, value)) continue
        map.set(key, { ...value === undefined ? {} : { value }, changedAt: Date.now() })
      }
    })
  }

  /** Store the document's state of these records where it differs from the local one. */
  private take(owner: string, map: YMap<RecordEntry<T>>, keys: readonly string[]): Promise<void> {
    const work = (this.applying.get(owner) ?? Promise.resolve()).then(async () => {
      let stored = false
      for (const key of keys) {
        const entry = map.get(key)
        // A local write not published yet is newer than what the document held.
        if (entry === undefined || this.waiting.get(owner)?.has(key) === true) continue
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
