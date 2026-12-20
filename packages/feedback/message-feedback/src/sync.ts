/**
 * Keeps each account's message feedback the same on all of its devices through the account's synced `feedback`
 * document, while `ctx.sync` serves the account. Each rated message is one map entry; removing a rating leaves
 * a tombstone, and the entry changed last wins.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Map as YMap, Transaction, YMapEvent } from 'yjs'
import { keepLaterEntries, keepLaterWrites, opensDocuments, type SyncDocument } from '@aeven/sync'
import type { SessionId } from '@aeven/session/types'
import type { MessageFeedbackItem } from './types.ts'

const DOCUMENT = 'feedback'

/** One message's feedback as the document holds it. */
export interface SyncedFeedback {
  /** The Session's creation time, which identifies its lifecycle. */
  sessionCreatedAt: number
  /** The item, or absent once the rating was removed. */
  item?: MessageFeedbackItem
  /** When the item was written or removed, in milliseconds since the Unix epoch. */
  changedAt: number
}

/** Applies another device's feedback change locally. */
export type FeedbackApply = (owner: string, sessionId: SessionId, messageId: string, entry: SyncedFeedback) => void

/** Map key of one message's feedback. */
function keyOf(sessionId: string, messageId: string): string {
  return `${sessionId}\n${messageId}`
}

/** Mirror between the feedback table and each account's synced document. */
export class FeedbackSync {
  private readonly open = new Map<string, Promise<SyncDocument | undefined>>()

  /**
   * @param ctx - the service context; `sync` is read optionally.
   * @param apply - writes another device's change into the local table.
   * @param warn - receives failures to open the document.
   */
  constructor(
    private readonly ctx: Context,
    private readonly apply: FeedbackApply,
    private readonly warn: (message: string) => void,
  ) {}

  /**
   * Open the account's document once this device syncs it and apply what other devices wrote.
   * @param owner - the account.
   * @returns the open document, or undefined while sync does not serve the account.
   */
  /* jscpd:ignore-start -- parallel to the other account-document attachers; this capability owns its map name and element type. */
  attach(owner: string): Promise<SyncDocument | undefined> {
    const existing = this.open.get(owner)
    if (existing !== undefined) return existing
    const sync = this.ctx.get('sync')
    if (sync === undefined || !opensDocuments(sync.status(owner))) return Promise.resolve(undefined)
    const opening = sync.openDocument(owner, DOCUMENT).then((handle) => {
      const map = handle.doc.getMap<SyncedFeedback>('messages')
      keepLaterEntries(map, entry => entry.changedAt)
      this.take(owner, map, map.keys())
      map.observe((event: YMapEvent<SyncedFeedback>, transaction: Transaction) => {
        if (transaction.local) return
        keepLaterWrites(event, entry => entry.changedAt)
        this.take(owner, map, event.keysChanged)
      })
      return handle
    }, (error: unknown) => {
      this.open.delete(owner)
      this.warn(`message feedback: opening the synced document failed: ${String(error)}`)
      return undefined
    })
    this.open.set(owner, opening)
    return opening
  }
  /* jscpd:ignore-end */

  private take(owner: string, map: YMap<SyncedFeedback>, keys: Iterable<string>): void {
    for (const key of keys) {
      const entry = map.get(key)
      const split = key.indexOf('\n')
      if (entry === undefined || split <= 0) continue
      this.apply(owner, key.slice(0, split) as SessionId, key.slice(split + 1), entry)
    }
  }

  /**
   * Publish one message's feedback after a local change.
   * @param owner - the account the Session belongs to.
   * @param sessionId - the Session.
   * @param messageId - the rated message.
   * @param entry - the committed item or its removal.
   */
  async publish(owner: string, sessionId: SessionId, messageId: string, entry: SyncedFeedback): Promise<void> {
    const handle = await this.attach(owner)
    handle?.doc.getMap<SyncedFeedback>('messages').set(keyOf(sessionId, messageId), entry)
  }

  /**
   * Remove every message entry of one Session from the account's document, so no device applies its ratings again.
   * @param owner - the account the Session belonged to.
   * @param sessionId - the erased Session.
   */
  async forget(owner: string, sessionId: SessionId): Promise<void> {
    const handle = await this.attach(owner)
    if (handle === undefined) return
    const map = handle.doc.getMap<SyncedFeedback>('messages')
    const prefix = keyOf(sessionId, '')
    const keys = [...map.keys()].filter(key => key.startsWith(prefix))
    if (keys.length === 0) return
    handle.doc.transact(() => {
      for (const key of keys) map.delete(key)
    })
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
