/**
 * Keeps each account's preferences the same on all of its devices through the account's synced
 * `personalization` document, while `ctx.sync` serves the account. The document holds one map whose fields
 * merge independently, so a voice chosen on one device and notes written on another both survive. Beside each field,
 * `<field>At` holds when it was written, so of two writes made while the devices were apart the later one stays.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Map as YMap, YMapEvent, Transaction } from 'yjs'
import { accountNow, caughtUp, fieldTime, keepLaterFields, opensDocuments, WaitingKeys, writeField, type SyncDocument } from '@aeven/sync'
import type { Personalization } from './types.ts'
import { DEFAULT_PERSONALIZATION, type PersonalizationStore } from './store.ts'

const DOCUMENT = 'personalization'
const FIELDS = ['voice', 'notes', 'masterPrompt'] as const
type Field = typeof FIELDS[number]

/** The document key that holds when a field was written. */
const timeKey = (field: string): string => `${field}At`

const isField = (key: string): key is Field => (FIELDS as readonly string[]).includes(key)

/** Mirror between per-account preference files and synced documents. */
export class PersonalizationSync {
  private readonly open = new Map<string, Promise<SyncDocument | undefined>>()
  /** Fields changed here that the account's document does not hold yet; the document's older values are not taken for them. */
  private readonly waiting: WaitingKeys

  /**
   * @param ctx - the controller context; `sync` is read optionally.
   * @param store - the preference files.
   * @param warn - receives failures to open or apply a document.
   */
  constructor(
    private readonly ctx: Context,
    private readonly store: PersonalizationStore,
    private readonly warn: (message: string) => void,
  ) {
    this.waiting = new WaitingKeys(ctx, DOCUMENT)
  }

  /**
   * Open the account's document once this device syncs it and take the document's preferences when
   * another device already wrote them. A field the document lacks is published only by a caught-up device whose person
   * changed it, so a device that opens the document before another device's write arrives cannot overwrite that write.
   * A document opened before that asks again on each call, which the Consumer makes on every `sync/status`.
   * @param owner - the account.
   * @returns the open document, or undefined while sync does not serve the account.
   */
  /* jscpd:ignore-start -- parallel to the other account-document attachers; its empty-document seeding rules are this capability's own. */
  attach(owner: string): Promise<SyncDocument | undefined> {
    const existing = this.open.get(owner)
    if (existing !== undefined) {
      existing.then((handle) => { if (handle !== undefined) this.seed(owner, handle.doc.getMap<unknown>('preferences')) }).catch((error: unknown) => {
        this.warn(`personalization: publishing earlier preferences failed: ${error instanceof Error ? error.message : String(error)}`)
      })
      return existing
    }
    const sync = this.ctx.get('sync')
    if (sync === undefined || !opensDocuments(sync.status(owner))) return Promise.resolve(undefined)
    // Reading or storing the account's preferences file can fail too, so the whole open settles in one handler: every
    // caller drops this promise or awaits it, and a rejection left over would exit a Host that exits on one.
    const opening = sync.openDocument(owner, DOCUMENT).then((handle) => {
      try {
        const map = handle.doc.getMap<unknown>('preferences')
        this.flush(owner, map)
        this.take(owner, map)
        this.seed(owner, map)
        map.observe((event: YMapEvent<unknown>, transaction: Transaction) => {
          if (transaction.local) return
          try {
            keepLaterFields(event, timeKey)
            this.take(owner, map)
          } catch (error) {
            this.warn(`personalization: storing preferences another device changed failed: ${error instanceof Error ? error.message : String(error)}`)
          }
        })
        return handle
      } catch (error) {
        handle.close()
        throw error
      }
    }).catch((error: unknown) => {
      this.open.delete(owner)
      this.warn(`personalization: opening the synced document failed: ${error instanceof Error ? error.message : String(error)}`)
      return undefined
    })
    this.open.set(owner, opening)
    return opening
  }
  /* jscpd:ignore-end */

  /**
   * Publish the preferences a local change stored.
   * @param owner - the account.
   * @param fields - the fields the person changed; the others are left as the document has them, since this device may
   * not have received them yet.
   */
  async publish(owner: string, fields: readonly Field[]): Promise<void> {
    for (const field of fields) this.waiting.add(owner, field, accountNow())
    const handle = await this.attach(owner)
    if (handle === undefined) return
    const map = handle.doc.getMap<unknown>('preferences')
    this.flush(owner, map)
    this.take(owner, map)
  }

  /** Store what other devices wrote, field by field, and have the account's open pages read it. */
  private take(owner: string, map: YMap<unknown>): void {
    const waiting = this.waiting.of(owner)
    const next: Record<Field, string> = { ...this.store.read(owner) }
    for (const field of FIELDS) {
      const value = map.get(field)
      if (typeof value === 'string' && !waiting.has(field)) next[field] = value
    }
    if (this.store.apply(owner, next as Personalization)) this.ctx.emit('sync/changed', owner, 'personalization')
  }

  /** Publish the fields changed here before sync served the account, once the document can be known to lack them. */
  private seed(owner: string, map: YMap<unknown>): void {
    if (FIELDS.every(field => map.has(field)) || !caughtUp(this.ctx.get('sync')?.status(owner))) return
    const current = this.store.read(owner)
    const fields = FIELDS.filter(field => !map.has(field) && current[field] !== DEFAULT_PERSONALIZATION[field])
    if (fields.length === 0) return
    map.doc?.transact(() => {
      for (const field of fields) writeField(map, field, current[field], timeKey)
    })
  }

  /** Write the waiting fields into the document, except those another device changed later. */
  private flush(owner: string, map: YMap<unknown>): void {
    const preferences = this.store.read(owner)
    map.doc?.transact(() => this.waiting.publish(owner, field => fieldTime(map, timeKey(field)), (field, at) => {
      if (isField(field) && map.get(field) !== preferences[field]) writeField(map, field, preferences[field], timeKey, at)
    }))
  }

  /* jscpd:ignore-start -- identical in every account-document mirror; each owns its own open map and document. */
  /**
   * Close the account's document because its documents started over under a new key; the next attach opens it anew.
   * @param owner - the account.
   * @returns when the document is closed.
   */
  async reset(owner: string): Promise<void> {
    const opening = this.open.get(owner)
    this.open.delete(owner)
    ;(await opening)?.close()
  }

  /** Close every open document. */
  async dispose(): Promise<void> {
    for (const opening of this.open.values()) (await opening)?.close()
    this.open.clear()
  }
  /* jscpd:ignore-end */
}
