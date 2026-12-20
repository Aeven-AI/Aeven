/**
 * Keeps each account's learned capabilities the same on all of its devices through the account's synced
 * `capabilities` document, while `ctx.sync` serves the account. Opening the document publishes every local
 * capability it does not name yet or holds an earlier write of, and the removals made while it could not open.
 * Each capability is one entry holding its files keyed by path, so a procedure and its scripts reach the other devices
 * together; a removed capability leaves a tombstone, and the entry written last wins. A device's execution log stays on
 * that device.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Map as YMap, Transaction, YMapEvent } from 'yjs'
import { keepLaterEntries, keepLaterWrites, laterThan, opensDocuments, WaitingKeys, type SyncDocument } from '@aeven/sync'

const DOCUMENT = 'capabilities'

/** One capability as the document holds it. */
export interface SyncedCapability {
  /** Every file of the capability keyed by its path inside the capability's directory, or absent once removed. */
  files?: Record<string, string>
  /** Revision the files belong to. It does not decide between two devices' writes; {@link changedAt} does. */
  revision?: number
  /** When the capability was written, in milliseconds since the Unix epoch. */
  changedAt: number
  /** Set once the capability was removed. */
  removed?: boolean
}

/** Applies another device's capability or its removal on this device. */
export type CapabilityApply = (owner: string, name: string, entry: SyncedCapability) => void

/**
 * Publishes the account's capabilities on this device that the document lacks.
 * @param owner - the account.
 * @param lacks - whether the document names no write of a capability as late as the given time.
 */
export type CapabilitySeed = (owner: string, lacks: (name: string, changedAt: number) => boolean) => Promise<void>

/** Mirror between the capability directories and each account's synced document. */
export class CapabilitySync {
  private readonly open = new Map<string, Promise<SyncDocument | undefined>>()
  /** Capabilities removed while the document could not open. */
  private readonly waiting: WaitingKeys

  /**
   * @param ctx - the service context; `sync` is read optionally.
   * @param apply - stores another device's capability or removal.
   * @param warn - receives failures to open or seed the document.
   * @param seed - publishes local capabilities the document does not hold yet.
   */
  constructor(
    private readonly ctx: Context,
    private readonly apply: CapabilityApply,
    private readonly warn: (message: string) => void,
    private readonly seed: CapabilitySeed,
  ) {
    this.waiting = new WaitingKeys(ctx, DOCUMENT)
  }

  /**
   * Open the account's document once this device syncs it and apply what other devices wrote.
   * @param owner - the account.
   * @returns the open document, or undefined while sync does not serve the account.
   */
  /* jscpd:ignore-start -- parallel to the other account-document attachers; this capability owns its map name, element type, and take(). */
  attach(owner: string): Promise<SyncDocument | undefined> {
    const existing = this.open.get(owner)
    if (existing !== undefined) return existing
    const sync = this.ctx.get('sync')
    if (sync === undefined || !opensDocuments(sync.status(owner))) return Promise.resolve(undefined)
    const opening = sync.openDocument(owner, DOCUMENT).then((handle) => {
      const map = handle.doc.getMap<SyncedCapability>('capabilities')
      keepLaterEntries(map, entry => entry.changedAt)
      handle.doc.transact(() => this.waiting.publish(owner, name => map.get(name)?.changedAt, (name, changedAt) => {
        map.set(name, { changedAt, removed: true })
      }))
      this.take(owner, map, map.keys())
      // Capabilities written before this device synced, or while the account's documents started over.
      void this.seed(owner, (name, changedAt) => (map.get(name)?.changedAt ?? -Infinity) < changedAt).catch((error: unknown) => {
        this.warn(`capabilities: publishing this device's capabilities failed: ${String(error)}`)
      })
      map.observe((event: YMapEvent<SyncedCapability>, transaction: Transaction) => {
        if (transaction.local) return
        keepLaterWrites(event, entry => entry.changedAt)
        this.take(owner, map, event.keysChanged)
      })
      return handle
    }, (error: unknown) => {
      this.open.delete(owner)
      this.warn(`capabilities: opening the synced document failed: ${String(error)}`)
      return undefined
    })
    this.open.set(owner, opening)
    return opening
  }
  /* jscpd:ignore-end */

  private take(owner: string, map: YMap<SyncedCapability>, keys: Iterable<string>): void {
    for (const key of keys) {
      const entry = map.get(key)
      if (entry !== undefined) this.apply(owner, key, entry)
    }
  }

  /**
   * Publish one capability after a local write.
   * @param owner - the account the capability belongs to.
   * @param name - the capability.
   * @param entry - its files and revision.
   */
  async publish(owner: string, name: string, entry: SyncedCapability): Promise<void> {
    const handle = await this.attach(owner)
    handle?.doc.getMap<SyncedCapability>('capabilities').set(name, entry)
  }

  /**
   * Publish the removal of one capability.
   * @param owner - the account the capability belonged to.
   * @param name - the removed capability.
   * @param changedAt - when the removal was stored, in milliseconds since the Unix epoch.
   */
  async forget(owner: string, name: string, changedAt: number): Promise<void> {
    const handle = await this.attach(owner)
    if (handle === undefined) this.waiting.add(owner, name, changedAt)
    const map = handle?.doc.getMap<SyncedCapability>('capabilities')
    map?.set(name, { changedAt: laterThan(map.get(name)?.changedAt, changedAt), removed: true })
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
