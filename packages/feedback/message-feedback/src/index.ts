/**
 * Durable, lifecycle-bound feedback for finalized assistant messages.
 * @module @aeven/message-feedback
 */

import type {} from '@aeven/host-account-data'
import type {} from '@aeven/identity-user'
import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { Context, Service } from '@deepseek-ai/cordis'
import s from '@deepseek-ai/schemastery'
import { SessionLogOffset, readableEvents } from '@aeven/session'
import { deriveEventMessage, isAppendSurfaceEvent } from '@aeven/session/surface'
import type { SessionHeader, SessionId } from '@aeven/session/types'
import type { SessionInspection } from '@aeven/session-persistence'
import type { KvTable } from '@aeven/storage-domain'
import { accountNow, laterThan } from '@aeven/sync'
import { TypertRemoteService, Remote } from '@aeven/typert-protocol'
import { messageFeedbackDomainSpec } from './spec.ts'
import { FeedbackSync, type SyncedFeedback } from './sync.ts'
import type { MessageFeedbackRow, MessageFeedbackSessionIdentity } from './spec.ts'
import type {
  MessageFeedbackDeleteRequest,
  MessageFeedbackDeleteResult,
  MessageFeedbackDeleteValue,
  MessageFeedbackFailure,
  MessageFeedbackItem,
  MessageFeedbackListRequest,
  MessageFeedbackListResult,
  MessageFeedbackListValue,
  MessageFeedbackNoteBlank,
  MessageFeedbackNoteTooLarge,
  MessageFeedbackPutRequest,
  MessageFeedbackPutResult,
  MessageFeedbackRejected,
  MessageFeedbackSessionNotFound,
  MessageFeedbackSuccess,
  MessageFeedbackVersion,
  MessageFeedbackVersionConflict,
} from './types.ts'

export type * from './types.ts'
export {
  messageFeedbackDomainSpec,
  messageFeedbackItemSchema,
  messageFeedbackRatingSchema,
  messageFeedbackRowSchema,
  messageFeedbackSessionIdentitySchema,
  messageFeedbackVersionSchema,
} from './spec.ts'
export type { MessageFeedbackRow, MessageFeedbackSessionIdentity } from './spec.ts'

/** Required deployment policy for optional notes. */
export interface Config {
  /** Maximum UTF-8 byte length accepted for one note. */
  readonly maxNoteBytes: number
}

/** One committed change to a message's feedback. */
export interface MessageFeedbackChange {
  readonly sessionId: SessionId
  readonly messageId: MessageFeedbackItem['messageId']
  /** The stored item after the change; absent when the feedback was deleted. */
  readonly item?: MessageFeedbackItem
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    messageFeedback: MessageFeedbackService
  }

  interface Events {
    /**
     * Feedback for one assistant message was stored, replaced, or deleted. Emitted after the write is
     * durable; a matching no-op put and the delete of absent feedback emit nothing.
     * @param change - the session, message, and stored item after the change.
     * @mode emit
     */
    'message-feedback/changed'(change: MessageFeedbackChange): void
  }
}

/** Immutable empty list reused only as an input to caller-owned copying. */
const EMPTY_ITEMS: readonly MessageFeedbackItem[] = Object.freeze([])

/** Validate the one deployment-varying limit at the configuration boundary. */
function resolveMaxNoteBytes(value: number): number {
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new TypeError(
      `message-feedback: maxNoteBytes must be a positive safe integer, got ${String(value)}`,
    )
  }
  return value
}

/** Copy and freeze one item before it crosses the service boundary. */
function snapshotItem(item: MessageFeedbackItem): MessageFeedbackItem {
  return Object.freeze({
    messageId: item.messageId,
    rating: item.rating,
    ...(item.note === undefined ? {} : { note: item.note }),
    version: item.version,
    createdAt: item.createdAt,
    updatedAt: item.updatedAt,
  })
}

/** Copy and freeze a list response. */
function snapshotList(items: readonly MessageFeedbackItem[]): MessageFeedbackListValue {
  return Object.freeze({ items: Object.freeze(items.map(snapshotItem)) })
}

/** Build a frozen success branch. */
function success<T>(value: T): MessageFeedbackSuccess<T> {
  return Object.freeze({ ok: true, value })
}

/** Build a frozen business-failure branch. */
function rejected<E extends MessageFeedbackFailure>(error: E): MessageFeedbackRejected<E> {
  return Object.freeze({ ok: false, error: Object.freeze(error) })
}

/** Project the Session fields that distinguish one persisted log lifecycle. */
function identityOf(header: SessionHeader): MessageFeedbackSessionIdentity {
  return Object.freeze({ createdAt: header.createdAt })
}

// The working directory is not part of a Session's identity: each device of a synced account files the same
// Session under its own folder.
/** Whether a stored row belongs to the inspected Session lifecycle. */
function sameIdentity(row: MessageFeedbackRow, header: SessionHeader): boolean {
  return row.session.createdAt === header.createdAt
}

/** Whether two observations name the same persisted Session lifecycle. */
function sameHeaderIdentity(left: SessionHeader, right: SessionHeader): boolean {
  return left.id === right.id && left.createdAt === right.createdAt
}

/** Freeze the replacement row so storage-domain never exposes mutable aliases. */
function rowSnapshot(
  session: MessageFeedbackSessionIdentity,
  items: readonly MessageFeedbackItem[],
): MessageFeedbackRow {
  const copiedItems = items.map(snapshotItem)
  Object.freeze(copiedItems)
  return Object.freeze({
    session,
    items: copiedItems,
  })
}

/** Generate an opaque equality token for one material mutation. */
function nextVersion(): MessageFeedbackVersion {
  return randomUUID() as MessageFeedbackVersion
}

/** Session inspection result that keeps absence inside the business union. */
type KnownSession =
  | MessageFeedbackSuccess<SessionInspection>
  | MessageFeedbackRejected<MessageFeedbackSessionNotFound>

/** Validated note or one explicit request failure. */
type ResolvedNote =
  | MessageFeedbackSuccess<string | undefined>
  | MessageFeedbackRejected<MessageFeedbackNoteBlank | MessageFeedbackNoteTooLarge>

/**
 * Storage-domain sidecar service. It inspects persisted Session history and
 * never creates or resumes an Agent or Session.
 */
export class MessageFeedbackService extends TypertRemoteService {
  static inject = ['storageDomain', 'sessionPersistence', 'sessions']

  /** Loader validation for the required note-size policy. */
  static Config: s<Config> = s.object({
    maxNoteBytes: s.number().step(1).min(1).required(),
  })

  private readonly maxNoteBytes: number
  private table?: KvTable<SessionId, MessageFeedbackRow>
  private readonly operationTails = new Map<SessionId, Promise<void>>()
  private mutationAdmissionOpen = true
  private readonly synced: FeedbackSync
  /** The account of each rated session read so far; undefined for a session without one. */
  private readonly owners = new Map<SessionId, string | undefined>()

  /**
   * @param ctx - Host context carrying persistence and the storage-domain form.
   * @param config - Required note-size policy.
   */
  constructor(ctx: Context, config: Config) {
    super(ctx, 'messageFeedback')
    this.maxNoteBytes = resolveMaxNoteBytes(config.maxNoteBytes)
    this.synced = new FeedbackSync(
      ctx,
      (owner, sessionId, messageId, entry) => { void this.applySynced(owner, sessionId, messageId, entry) },
      (message) => { ctx.logger('message-feedback').warn(message) },
      async (owner, publish) => {
        const table = this.requireTable()
        for (const [id] of table.entries()) {
          if (await this.ownerOf(id) !== owner) continue
          // Read again after the wait: the ratings may have changed meanwhile.
          const row = table.get(id)
          if (row !== undefined) for (const item of row.items) publish(id, row.session.createdAt, item)
        }
      },
    )
  }

  /** Open and own the one message-feedback sidecar domain. */
  protected async [Service.init](): Promise<void> {
    const domain = await this.ctx.storageDomain.open(messageFeedbackDomainSpec)
    this.ctx.effect(() => async () => {
      this.mutationAdmissionOpen = false
      await Promise.all(this.operationTails.values())
      await domain.close()
    }, 'message-feedback.domainClose')
    this.table = domain.table('sessions')
    // Each account's feedback follows it to every device its sync vault holds, once that vault is served here.
    this.ctx.on('sync/status', (owner) => { void this.synced.attach(owner) })
    this.ctx.on('sync/reset', (owner) => { void this.synced.reset(owner) })
    this.ctx.effect(() => () => this.synced.dispose(), 'message-feedback.sync')
    // An erased Session's ratings go with it, here and from the account's synced document; a moved one's stay.
    this.ctx.on('session-persistence/erased', (header, _events, _origin, replacedBy) => {
      if (replacedBy !== undefined) return
      void this.enqueue(header.id, async () => {
        await this.requireTable().delete(header.id)
        if (header.owner !== undefined) await this.synced.forget(header.owner, header.id)
      }).catch((error: unknown) => {
        this.ctx.logger('message-feedback').warn(`removing the ratings of erased session ${header.id} failed: ${String(error)}`)
      })
    })
    // The ratings an account gave its sessions' messages are part of its data export, and go when a purged account
    // is erased.
    this.ctx.inject(['accountData'], (scoped) => {
      const owned = async (owner: string): Promise<SessionId[]> => (await this.ctx.sessionPersistence.listSnapshots())
        .flatMap(snapshot => snapshot.header.owner === owner ? [snapshot.header.id] : [])
      scoped.effect(() => scoped.accountData.register({
        name: 'message feedback',
        export: async (owner, out) => {
          const table = this.requireTable()
          const rated = (await owned(owner)).flatMap((id) => {
            const row = table.get(id)
            return row === undefined || row.items.length === 0 ? [] : [{ chat: id, ratings: row.items }]
          })
          if (rated.length > 0) void out.content('chats/feedback.json', () => JSON.stringify(rated, null, 2))
        },
        erase: async (owner) => {
          const table = this.requireTable()
          for (const id of await owned(owner)) await table.delete(id)
        },
      }), 'message-feedback: account data')
    })
  }

  /**
   * The account a rated session belongs to, kept once read, since every account served here looks through all rated
   * sessions and a session's account never changes.
   */
  private async ownerOf(id: SessionId): Promise<string | undefined> {
    if (!this.owners.has(id)) {
      const header = this.ctx.sessions.get(id)?.header ?? (await this.ctx.sessionPersistence.snapshot(id))?.header
      // A session whose log is not here yet is looked up again the next time.
      if (header === undefined) return undefined
      this.owners.set(id, header.owner)
    }
    return this.owners.get(id)
  }

  /**
   * Apply another device's feedback change when it is newer than what this device holds.
   * @param owner - the account whose device changed it.
   * @param sessionId - the Session.
   * @param messageId - the rated message.
   * @param entry - the synced item or its removal.
   * @returns when the change is stored or found older.
   */
  private applySynced(owner: string, sessionId: SessionId, messageId: string, entry: SyncedFeedback): Promise<void> {
    return this.enqueue(sessionId, async () => {
      const table = this.requireTable()
      const stored = table.get(sessionId)
      const current = stored?.session.createdAt === entry.sessionCreatedAt ? stored : undefined
      const items = current?.items ?? EMPTY_ITEMS
      const existing = items.find(item => item.messageId === messageId)
      if (entry.item === undefined) {
        if (existing === undefined || existing.updatedAt > entry.changedAt) return
      } else if (existing !== undefined && existing.updatedAt >= entry.changedAt) {
        return
      }
      const rest = items.filter(item => item.messageId !== messageId)
      const nextItems = entry.item === undefined ? rest : [...rest, entry.item]
      await table.put(sessionId, rowSnapshot({ createdAt: entry.sessionCreatedAt }, nextItems))
      this.announce({ sessionId, messageId: messageId as MessageFeedbackItem['messageId'], ...entry.item === undefined ? {} : { item: snapshotItem(entry.item) } })
      this.ctx.emit('sync/changed', owner, 'feedback')
    }).catch((error: unknown) => {
      this.ctx.logger('message-feedback').warn(`applying synced feedback failed: ${String(error)}`)
    })
  }

  /**
   * Read feedback belonging to the current persisted Session lifecycle.
   * A stale row from a reused Session id is invisible.
   * @param request - Session identity to inspect and list.
   * @returns current immutable items or `session-not-found`.
   */
  @Remote('list')
  async list(request: MessageFeedbackListRequest): Promise<MessageFeedbackListResult> {
    const known = await this.inspectSession(request.sessionId)
    if (!known.ok) return known
    const row = this.requireTable().get(request.sessionId)
    const items = row !== undefined && sameIdentity(row, known.value.meta) ? row.items : EMPTY_ITEMS
    return success(snapshotList(items))
  }

  /**
   * Create or replace feedback for one derived append-origin assistant
   * message. Every request must match the addressed item's current version;
   * a matching no-op returns the stored item without changing its revision.
   * @param request - target, desired value, and observed item version.
   * @returns the committed item or an explicit business failure.
   */
  @Remote('put')
  put(request: MessageFeedbackPutRequest): Promise<MessageFeedbackPutResult> {
    const note = this.resolveNote(request.note)
    if (!note.ok) return Promise.resolve(note)
    return this.enqueue(request.sessionId, async () => {
      const known = await this.inspectSession(request.sessionId)
      if (!known.ok) return known
      if (!this.hasFeedbackTarget(known.value, request.messageId)) {
        return rejected({
          code: 'target-not-found',
          sessionId: request.sessionId,
          messageId: request.messageId,
        })
      }

      const durable = await this.ensureTargetDurable(known.value)
      if (!sameHeaderIdentity(durable.meta, known.value.meta)
        || !this.hasFeedbackTarget(durable, request.messageId)) {
        return rejected({
          code: 'target-not-found',
          sessionId: request.sessionId,
          messageId: request.messageId,
        })
      }

      const table = this.requireTable()
      const stored = table.get(request.sessionId)
      const current = stored !== undefined && sameIdentity(stored, durable.meta) ? stored : undefined
      const items = current?.items ?? EMPTY_ITEMS
      const index = items.findIndex(item => item.messageId === request.messageId)
      const existing = items[index]
      if (request.ifVersion !== (existing?.version ?? null)) {
        return rejected(this.versionConflict(existing ?? null))
      }
      if (existing !== undefined
        && existing.rating === request.rating
        && existing.note === note.value) {
        return success(snapshotItem(existing))
      }

      const now = accountNow()
      const item = snapshotItem({
        messageId: request.messageId,
        rating: request.rating,
        ...(note.value === undefined ? {} : { note: note.value }),
        version: nextVersion(),
        createdAt: existing?.createdAt ?? now,
        updatedAt: laterThan(existing?.updatedAt, now),
      })
      const nextItems = [...items]
      if (index === -1) nextItems.push(item)
      else nextItems[index] = item
      await table.put(
        request.sessionId,
        rowSnapshot(identityOf(durable.meta), nextItems),
      )
      this.announce({ sessionId: request.sessionId, messageId: request.messageId, item: snapshotItem(item) })
      this.publish(durable.meta, request.messageId, {
        sessionCreatedAt: durable.meta.createdAt,
        item: snapshotItem(item),
        changedAt: item.updatedAt,
      })
      return success(snapshotItem(item))
    })
  }

  /**
   * Delete one feedback item. Absence is successful regardless of the
   * supplied version; an existing item requires an exact version match.
   * @param request - Session, message, and observed item version.
   * @returns the stable absent postcondition, or an explicit failure.
   */
  @Remote('delete')
  delete(request: MessageFeedbackDeleteRequest): Promise<MessageFeedbackDeleteResult> {
    return this.enqueue(request.sessionId, async () => {
      const known = await this.inspectSession(request.sessionId)
      if (!known.ok) return known

      const table = this.requireTable()
      const stored = table.get(request.sessionId)
      const current = stored !== undefined && sameIdentity(stored, known.value.meta) ? stored : undefined
      const items = current?.items ?? EMPTY_ITEMS
      const existing = items.find(item => item.messageId === request.messageId)
      if (existing === undefined) {
        return success<MessageFeedbackDeleteValue>(Object.freeze({ absent: true }))
      }
      if (request.ifVersion !== existing.version) {
        return rejected(this.versionConflict(existing))
      }

      await table.put(
        request.sessionId,
        rowSnapshot(identityOf(known.value.meta), items.filter(item => item !== existing)),
      )
      this.announce({ sessionId: request.sessionId, messageId: request.messageId })
      this.publish(known.value.meta, request.messageId, {
        sessionCreatedAt: known.value.meta.createdAt,
        changedAt: laterThan(existing.updatedAt),
      })
      return success<MessageFeedbackDeleteValue>(Object.freeze({ absent: true }))
    })
  }

  /** Publish a committed change to the account the Session belongs to. */
  private publish(header: SessionHeader, messageId: string, entry: SyncedFeedback): void {
    if (header.owner === undefined) return
    void this.synced.publish(header.owner, header.id, messageId, entry)
    this.ctx.emit('sync/changed', header.owner, 'feedback')
  }

  /** Notify observers of one committed change; an observer failure never fails the write. */
  private announce(change: MessageFeedbackChange): void {
    try {
      this.ctx.emit('message-feedback/changed', change)
    } catch (error: unknown) {
      // The write already committed; observers such as long-term memory are best-effort.
      this.ctx.logger('message-feedback').warn(`message-feedback/changed listener threw: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /**
   * Resolve a live owner directly; otherwise use the storage catalog as the
   * existence authority before inspecting the log. Inspection failures for a
   * catalogued Session remain infrastructure failures rather than being
   * guessed into the business `session-not-found` branch.
   */
  private async inspectSession(sessionId: SessionId): Promise<KnownSession> {
    if (this.ctx.sessions.get(sessionId) === undefined) {
      const stored = await this.ctx.sessionPersistence.snapshot(sessionId)
      if (stored === undefined && this.ctx.sessions.get(sessionId) === undefined) {
        return rejected({ code: 'session-not-found', sessionId })
      }
    }
    const inspection = await this.ctx.sessionPersistence.inspect(sessionId)
    // Another account's Session reads as absent.
    const identity = this.ctx.get('identityUsers')
    if (identity?.mayReach(inspection.meta) === false) {
      return rejected({ code: 'session-not-found', sessionId })
    }
    // A member who joined a chat that hides its earlier history reads and rates nothing logged before they joined.
    return success({ ...inspection, events: readableEvents(inspection.events, identity?.historyStart(inspection.meta)) })
  }

  /** Require the exact finalized append-origin assistant message projection. */
  private hasFeedbackTarget(inspection: SessionInspection, messageId: MessageFeedbackItem['messageId']): boolean {
    return inspection.events.some((event) => {
      if (event.type !== 'assistant/message' || !isAppendSurfaceEvent(event)) return false
      const message = deriveEventMessage(event)
      return message?.role === 'assistant' && message.id === messageId
    })
  }

  /**
   * Put the target log prefix behind a durability barrier before its sidecar.
   * A live owner flushes through the SessionStore's canonical checkpoint; a
   * cold owner is re-read from the physical durable prefix.
   */
  private async ensureTargetDurable(inspection: SessionInspection): Promise<SessionInspection> {
    const live = this.ctx.sessions.get(inspection.meta.id)
    if (live !== undefined && sameHeaderIdentity(live.header, inspection.meta)) {
      if (!(await this.ctx.sessions.flush(live))) {
        throw new Error(
          `message-feedback: no durability listener participated for live session '${inspection.meta.id}'`,
        )
      }
      return await this.ctx.sessionPersistence.readFrom(
        inspection.meta.id,
        SessionLogOffset(0),
      )
    }
    return await this.ctx.sessionPersistence.readFrom(
      inspection.meta.id,
      SessionLogOffset(0),
    )
  }

  /** Validate optional-note semantics and the configured complete UTF-8 byte bound. */
  private resolveNote(note: string | undefined): ResolvedNote {
    if (note === undefined) return success(undefined)
    if (note.trim().length === 0) return rejected({ code: 'note-blank' })
    const actualBytes = Buffer.byteLength(note, 'utf8')
    if (actualBytes > this.maxNoteBytes) {
      return rejected({ code: 'note-too-large', maxBytes: this.maxNoteBytes, actualBytes })
    }
    return success(note)
  }

  /** Return the authoritative item needed to reconcile one failed comparison. */
  private versionConflict(current: MessageFeedbackItem | null): MessageFeedbackVersionConflict {
    return {
      code: 'version-conflict',
      current: current === null ? null : snapshotItem(current),
    }
  }

  /** Queue a complete read/compare/write mutation behind this Session's prior mutation. */
  private enqueue<T>(sessionId: SessionId, operation: () => Promise<T>): Promise<T> {
    if (!this.mutationAdmissionOpen) {
      return Promise.reject(new Error('message-feedback: service is disposing'))
    }
    const previous = this.operationTails.get(sessionId) ?? Promise.resolve()
    const result = previous.then(operation)
    const tail = result.then(() => undefined, () => undefined)
    this.operationTails.set(sessionId, tail)
    return result.finally(() => {
      if (this.operationTails.get(sessionId) === tail) this.operationTails.delete(sessionId)
    })
  }

  /** Resolve the initialized durable table or fail a broken service lifecycle. */
  private requireTable(): KvTable<SessionId, MessageFeedbackRow> {
    if (this.table === undefined) {
      throw new Error('message-feedback: durable domain is not initialized')
    }
    return this.table
  }
}

export default MessageFeedbackService
