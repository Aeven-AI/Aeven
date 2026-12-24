/** Cold Session history pagination and live-event source. */

import type { Context } from '@deepseek-ai/cordis'
import { Deque } from '@aeven/deque'
import {
  isAppendSurfaceEvent,
  SessionLogOffset,
  SessionSeq,
} from '@aeven/session'
import { isChunkRow, packChunkRuns, type ChunkRow } from '@aeven/session/chunk-rows'
import type {
  SessionEvent,
  SessionHeader,
  SessionId,
  SessionLogOffset as SessionLogOffsetType,
  SessionSeqCursor,
} from '@aeven/session'
import { SessionQueryError, type SessionObservation } from '@aeven/session-query'
import type {} from '@aeven/subagent'
import type {} from '@aeven/session-persistence'
import { RemoteError } from '@aeven/typert-protocol'
import type { User } from '@aeven/identity-user'
import { callerMayAccessSession, callerReadableFrom } from './agent.ts'
import type {
  SessionAddress,
  SessionChunkRun,
  SessionEventEntry,
  SessionFollowRequest,
  SessionFollowFrame,
  SessionHistoryRecord,
  SessionOpening,
  SessionPage,
  SessionPageRequest,
  SessionProjectionBaseline,
  SessionProjectionValues,
  SessionWireHeader,
  SessionWireEvent,
} from './types.ts'

const DEFAULT_MAX_MESSAGES = 50
const MESSAGE_TYPES = new Set(['user/message', 'assistant/message'])

/** Implements cold-safe history operations delegated by the Session Controller. */
export class SessionHistoryController {
  private readonly closeFollowers = new Set<() => void>()
  private readonly eventFollowers = new Map<SessionId, Set<(event: SessionEvent) => void>>()

  /**
   * @param ctx - Host context carrying Session query and projection services.
   * @param promote - starts ordinary Session activation after snapshot delivery.
   */
  constructor(
    private readonly ctx: Context,
    private readonly promote: (observation: SessionObservation) => void,
  ) {
    ctx.on('session/event', (session, event) => {
      const listeners = this.eventFollowers.get(session.id)
      if (listeners === undefined) return
      for (const listener of listeners) listener(event)
    }, { global: true })
    ctx.effect(() => () => {
      for (const close of this.closeFollowers) close()
      this.closeFollowers.clear()
      this.eventFollowers.clear()
    }, 'session-controller.history')
  }

  /**
   * Read one message-aligned history page without activating an Agent.
   * @param request - durable address and backwards-page cursor.
   * @param signal - caller cancellation for persistence reads.
   * @returns a contiguous event page.
   */
  async page(request: SessionPageRequest, signal: AbortSignal): Promise<SessionPage> {
    validatePageRequest(request)
    const throughSeq: SessionSeqCursor = request.throughSeq === -1
      ? -1
      : SessionSeq(request.throughSeq)
    const beforeSeq = request.beforeSeq === undefined
      ? undefined
      : SessionLogOffset(request.beforeSeq)
    using source = await this.sourceFor(request.address, signal, false)
    signal.throwIfAborted()
    const sourceLog = source.events
    const sourceCursor: SessionSeqCursor = sourceLog.at(-1)?.seq ?? -1
    if (throughSeq > sourceCursor) {
      throw new RemoteError(
        'gateway/bad-request',
        `session page through seq ${String(throughSeq)} is past cursor ${String(sourceCursor)}`,
        {},
      )
    }
    /* v8 ignore next -- Session and persistence validation guarantee a dense zero-based event prefix. */
    if (throughSeq >= 0 && sourceLog[throughSeq]?.seq !== throughSeq) {
      throw new RemoteError('gateway/internal', `session log does not contain through seq ${String(throughSeq)}`, {})
    }
    // A member who joined a chat that hides its earlier history reads nothing logged before they joined.
    const from = SessionLogOffset(callerReadableFrom(this.ctx, source.header, sourceLog))
    const page = request.afterSeq === undefined
      ? paginate(
        sourceLog,
        beforeSeq,
        request.maxMessages ?? DEFAULT_MAX_MESSAGES,
        throughSeq,
        from,
      )
      : paginateForward(
        sourceLog,
        SessionLogOffset(request.afterSeq),
        request.maxMessages ?? DEFAULT_MAX_MESSAGES,
        throughSeq,
        from,
      )
    const records = pageRecords(page.events)
    return {
      records,
      hasMore: page.hasMore,
      ...hiddenThrough(from, throughSeq),
    }
  }

  /**
   * Read one address's opening window without following it: the snapshot {@link follow} opens with, and the same
   * activation of a stored Session, so the follow that comes after finds the Session attached instead of reading
   * its log again.
   * @param request - durable address and page budget.
   * @param signal - caller cancellation for persistence reads.
   * @returns the newest page and projection baseline at the Session's current cursor.
   */
  async opening(request: SessionFollowRequest, signal: AbortSignal): Promise<SessionOpening> {
    validateFollowRequest(request)
    const caller = this.ctx.get('identityUsers')?.actingUser()
    using source = await this.sourceFor(request.address, signal, true)
    signal.throwIfAborted()
    const opening = this.openingOf(source, request, caller)
    this.promotePrepared(request.address, source)
    return opening
  }

  /** The opening window of one observed cut, limited to what the caller may read. */
  private openingOf(source: SessionObservation, request: SessionFollowRequest, caller: User | undefined): SessionOpening {
    const events = source.events
    const cursor = source.cursor
    const from = SessionLogOffset(callerReadableFrom(this.ctx, source.header, events, caller))
    const page = paginate(events, undefined, request.maxMessages ?? DEFAULT_MAX_MESSAGES, events.at(-1)?.seq ?? -1, from)
    return {
      header: wireHeader(source.header, source.inheritedEventCount),
      cursor,
      records: pageRecords(page.events),
      hasMore: page.hasMore,
      ...hiddenThrough(from, cursor),
      projections: source.projections === undefined
        ? { asOfSeq: cursor, values: {} }
        : projectionBlock(source.projections),
    }
  }

  /** Start ordinary activation of a stored Session whose opening window was read. */
  private promotePrepared(address: SessionAddress, source: SessionObservation): void {
    if (address.kind !== 'session' || source.source !== 'prepared') return
    const promotion = source.retain()
    try {
      this.promote(promotion)
    } catch (error: unknown) {
      promotion[Symbol.dispose]()
      throw error
    }
  }

  /**
   * Follow events appended after an initial cursor on one durable address.
   * @param request - durable address and last committed sequence already held by the caller.
   * @param signal - stream cancellation owned by the Remote carrier.
   * @returns a complete opening snapshot followed by gap-free event frames.
   */
  async *follow(request: SessionFollowRequest, signal: AbortSignal): AsyncIterable<SessionFollowFrame> {
    validateFollowRequest(request)
    const { address } = request
    const target = addressId(address)
    const caller = this.ctx.get('identityUsers')?.actingUser()
    const buffered = new Deque<SessionEvent>()
    let snapshotCursor: SessionSeqCursor | undefined
    let wake: (() => void) | undefined
    const notify = (): void => {
      const resume = wake
      wake = undefined
      resume?.()
    }
    const follower = { closed: false }
    const close = (): void => {
      follower.closed = true
      notify()
    }
    this.closeFollowers.add(close)
    const onSessionEvent = (event: SessionEvent): void => {
      buffered.pushBack(event)
      notify()
    }
    let sessionListeners = this.eventFollowers.get(target)
    if (sessionListeners === undefined) {
      sessionListeners = new Set()
      this.eventFollowers.set(target, sessionListeners)
    }
    sessionListeners.add(onSessionEvent)
    const disposeEvent = (): void => {
      const current = this.eventFollowers.get(target)
      if (current === undefined) return
      current.delete(onSessionEvent)
      if (current.size === 0) this.eventFollowers.delete(target)
    }
    const disposeStored = this.ctx.on('session-persistence/append', (header, events) => {
      // A live session's own appends arrive as `session/event`; any other append to its log is an import.
      if (header.id !== target || this.ctx.sessions.get(target) !== undefined) return
      for (const event of events) buffered.pushBack(event)
      notify()
    })
    const disposeCreated = this.ctx.on('session/created', (session) => {
      if (session.id !== target) return
      // Constructor seed events have no session/event notification. Normally
      // only the end-seed suffix is new; if persistence advanced after the
      // opening observation, replay everything beyond that snapshot cursor.
      const suffix = session.snapshotEvents(snapshotCursor === undefined
        ? session.firstLiveSeq
        : SessionLogOffset(snapshotCursor + 1))
      for (let index = suffix.length - 1; index >= 0; index -= 1) {
        buffered.pushFront(suffix[index] as SessionEvent)
      }
      notify()
    }, { global: true })
    const onAbort = (): void => { notify() }
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      using source = await this.sourceFor(address, signal, true)
      signal.throwIfAborted()
      const cursor = source.cursor
      snapshotCursor = cursor
      yield { type: 'snapshot', ...this.openingOf(source, request, caller) }
      this.promotePrepared(address, source)
      let nextOffset = SessionLogOffset(cursor + 1)
      while (!follower.closed && !signal.aborted) {
        const item = buffered.popFront()
        if (item === undefined) {
          await new Promise<void>((resolve) => { wake = resolve })
          continue
        }
        const expectedSeq = SessionSeq(nextOffset)
        if (item.seq < expectedSeq) continue
        if (item.seq !== expectedSeq) {
          throw new RemoteError('gateway/internal', `session event stream skipped seq ${String(expectedSeq)}`, {})
        }
        nextOffset = SessionLogOffset(nextOffset + 1)
        // A member taken out of a shared project while following one of its chats reads nothing written after.
        if (!callerMayAccessSession(this.ctx, source.header, caller)) rejectNotFound(address)
        yield entryFor(item)
      }
    } finally {
      this.closeFollowers.delete(close)
      signal.removeEventListener('abort', onAbort)
      disposeCreated()
      disposeStored()
      disposeEvent()
    }
  }

  private async sourceFor(
    address: SessionAddress,
    signal: AbortSignal,
    withProjections: boolean,
  ): Promise<SessionObservation> {
    const sessionId = addressId(address)
    try {
      const owner = this.ctx.get('identityUsers')?.actingUser()?.id
      if (owner !== undefined) await this.ctx.get('sessionHandoff')?.fetch(owner, sessionId, signal)
      const observation = await this.ctx.sessionQuery.observeSession(sessionId, {
        signal,
        projectionMode: withProjections || address.kind === 'subagent' ? 'all' : 'none',
      })
      // No cwd check. A Session whose workspace has no directory records no
      // cwd, which is a fact about where it lives rather than a reason to treat
      // it as missing: rejecting here is what made every chat in the built-in
      // workspace open onto "Failed to load history ... not found" while its
      // title and turn count still rendered from the list. What the address
      // must actually satisfy is checked next.
      try {
        // Another account's Session, or its subagent, reads as absent.
        if (!callerMayAccessSession(this.ctx, observation.header)) rejectNotFound(address)
        validateAddress(
          address,
          observation.header,
          observation.inheritedEventCount,
          observation.projections,
        )
      } catch (error: unknown) {
        observation[Symbol.dispose]()
        throw error
      }
      return observation
    } catch (error: unknown) {
      if (error instanceof SessionQueryError
        && error.code === 'SESSION_QUERY_SESSION_NOT_FOUND') rejectNotFound(address)
      throw error
    }
  }

}

function projectionBlock(
  snapshot: NonNullable<SessionObservation['projections']>,
): SessionProjectionBaseline {
  return {
    asOfSeq: snapshot.asOfSeq,
    // Projection definitions validate whole JSON values before snapshot publication.
    values: snapshot.values as SessionProjectionValues,
  }
}

function validatePageRequest(request: SessionPageRequest): void {
  if (!Number.isSafeInteger(request.throughSeq)
    || request.throughSeq < -1
    || Object.is(request.throughSeq, -0)) {
    throw new RemoteError('gateway/bad-request', 'throughSeq must be an integer greater than or equal to -1', {})
  }
  if (request.beforeSeq !== undefined
    && (!Number.isSafeInteger(request.beforeSeq)
      || request.beforeSeq < 0
      || Object.is(request.beforeSeq, -0))) {
    throw new RemoteError('gateway/bad-request', 'beforeSeq must be a non-negative safe integer', {})
  }
  if (request.afterSeq !== undefined
    && (!Number.isSafeInteger(request.afterSeq)
      || request.afterSeq < 0
      || Object.is(request.afterSeq, -0))) {
    throw new RemoteError('gateway/bad-request', 'afterSeq must be a non-negative safe integer', {})
  }
  if (request.afterSeq !== undefined && request.beforeSeq !== undefined) {
    throw new RemoteError('gateway/bad-request', 'afterSeq and beforeSeq select opposite read directions', {})
  }
  if (request.maxMessages !== undefined
    && (!Number.isSafeInteger(request.maxMessages) || request.maxMessages <= 0)) {
    throw new RemoteError('gateway/bad-request', 'maxMessages must be a positive safe integer', {})
  }
}

function validateFollowRequest(request: SessionFollowRequest): void {
  if (request.maxMessages !== undefined
    && (!Number.isSafeInteger(request.maxMessages) || request.maxMessages <= 0)) {
    throw new RemoteError('gateway/bad-request', 'maxMessages must be a positive safe integer', {})
  }
}

function addressId(address: SessionAddress): SessionId {
  return address.kind === 'session' ? address.sessionId : address.childSessionId
}

function validateAddress(
  address: SessionAddress,
  header: SessionHeader,
  inheritedEventCount: SessionLogOffsetType,
  projections: SessionObservation['projections'],
): void {
  if (address.kind === 'session') {
    if (header.origin === 'subagent') {
      throw new RemoteError('session/agent-busy', 'subagent Sessions require their durable parent address', {
        reason: 'use subagent delivery for this child session',
      })
    }
    return
  }
  if (header.origin !== 'subagent' || header.parentSession !== address.parentSessionId) {
    throw new RemoteError('subagent/unauthorized', 'subagent does not belong to the supplied parent', {
      childSessionId: address.childSessionId,
    })
  }
  const identity = projections?.values.subagent
  if (identity === null) {
    throw new RemoteError('subagent/catalog-diagnostic', 'subagent descriptor is corrupt', {
      parentSessionId: address.parentSessionId,
      childSessionId: address.childSessionId,
      reason: 'corrupt',
    })
  }
  if (identity === undefined || identity.seq < inheritedEventCount) {
    throw new RemoteError('subagent/catalog-diagnostic', 'subagent descriptor is unavailable', {
      parentSessionId: address.parentSessionId,
      childSessionId: address.childSessionId,
      reason: 'unsupported',
    })
  }
  if (identity.mode !== address.mode) {
    throw new RemoteError('subagent/unauthorized', 'subagent mode does not match the supplied address', {
      childSessionId: address.childSessionId,
    })
  }
}

/**
 * The hidden prefix a page reports, which lets a reader who may read nothing up to the page's cursor still see the
 * page end there.
 * @param from - the first seq the caller may read.
 * @param throughSeq - inclusive cursor the read is fixed against.
 * @returns the page's `hiddenThrough` field, or no field when the caller reads the whole log.
 */
function hiddenThrough(from: SessionLogOffsetType, throughSeq: SessionSeqCursor): { readonly hiddenThrough?: number } {
  return from === 0 ? {} : { hiddenThrough: Math.min(from - 1, throughSeq) }
}

function rejectNotFound(address: SessionAddress): never {
  if (address.kind === 'session') {
    throw new RemoteError('session/not-found', `session "${address.sessionId}" not found`, { sessionId: address.sessionId })
  }
  throw new RemoteError('subagent/not-found', 'subagent is unavailable', {
    parentSessionId: address.parentSessionId,
    childSessionId: address.childSessionId,
  })
}

/**
 * Read one message-aligned page forward from an exclusive lower bound.
 *
 * The mirror of {@link paginate}: that one fixes the page's end and walks back,
 * which cannot serve a caller holding an old window and asking for what follows
 * it. This fixes the page's start and walks forward instead.
 * @param events - the whole log.
 * @param afterSeq - exclusive lower bound; the page begins at the next event.
 * @param maxMessages - message budget, counted the same way as backward pages.
 * @param throughSeq - inclusive cursor the read is fixed against.
 * @param from - the first seq the caller may read.
 * @returns the page, and whether newer events remain after it.
 */
function paginateForward(
  events: readonly SessionEvent[],
  afterSeq: SessionLogOffsetType,
  maxMessages: number,
  throughSeq: SessionSeqCursor,
  from: SessionLogOffsetType,
): { readonly events: SessionEvent[]; readonly hasMore: boolean } {
  const limit = SessionLogOffset(Math.min(throughSeq + 1, events.length))
  const start = SessionLogOffset(Math.min(Math.max(afterSeq + 1, from), limit))
  let count = 0
  let cut = limit
  for (let index = start; index < limit; index++) {
    const event = events[index] as SessionEvent
    if (!MESSAGE_TYPES.has(event.type) || !isAppendSurfaceEvent(event)) continue
    count++
    if (count >= maxMessages) {
      // End the page after this message's own group, so a page never splits a
      // message from the events it was assembled from.
      cut = SessionLogOffset(index + 1)
      break
    }
  }
  return { events: events.slice(start, cut), hasMore: cut < limit }
}

/**
 * Read one message-aligned page backward from an exclusive upper bound.
 * @param events - the whole log.
 * @param beforeSeq - exclusive upper bound, or undefined for the newest page.
 * @param maxMessages - message budget.
 * @param throughSeq - inclusive cursor the read is fixed against.
 * @param from - the first seq the caller may read; the page never reaches below it.
 * @returns the page, and whether older events the caller may read remain before it.
 */
function paginate(
  events: readonly SessionEvent[],
  beforeSeq: SessionLogOffsetType | undefined,
  maxMessages: number,
  throughSeq: SessionSeqCursor,
  from: SessionLogOffsetType,
): { readonly events: SessionEvent[]; readonly hasMore: boolean } {
  const end = SessionLogOffset(Math.max(from, Math.min(throughSeq + 1, beforeSeq ?? throughSeq + 1)))
  let count = 0
  let cut = from
  for (let index = end - 1; index >= from; index--) {
    const event = events[index] as SessionEvent
    if (!MESSAGE_TYPES.has(event.type) || !isAppendSurfaceEvent(event)) continue
    count++
    const sources = event.sourceEventSeqs
    let groupStart = event.seq
    if (sources !== undefined) {
      for (const source of sources) {
        if (source < groupStart) groupStart = source
      }
    }
    if (count >= maxMessages) {
      cut = SessionLogOffset(Math.max(groupStart, from))
      break
    }
  }
  return { events: events.slice(cut, end), hasMore: cut > from }
}

/** Translate logical Session metadata to the unchanged v0 browser wire. */
function wireHeader(
  header: SessionHeader,
  inheritedEventCount: SessionLogOffsetType,
): SessionWireHeader {
  const { isSeeded, ...wire } = header
  return {
    ...wire,
    ...isSeeded ? { seedLength: inheritedEventCount } : {},
  }
}

function entryFor(event: SessionEvent): SessionEventEntry {
  return {
    type: 'event',
    // Session.append validates and freezes event data as JSON before publication.
    event: event as unknown as SessionWireEvent,
  }
}

function chunkEntryFor(row: ChunkRow): SessionChunkRun {
  switch (row.type) {
    case 'text-chunks':
      return {
        type: 'chunks',
        event: { type: 'chunkrow/text-chunks', seq: row.seq0, time: row.time0, data: row.data },
      }
    case 'reasoning-chunks':
      return {
        type: 'chunks',
        event: { type: 'chunkrow/reasoning-chunks', seq: row.seq0, time: row.time0, data: row.data },
      }
    case 'tool-call-chunks':
      return {
        type: 'chunks',
        event: { type: 'chunkrow/tool-call-chunks', seq: row.seq0, time: row.time0, data: row.data },
      }
  }
}

/** Encode one bounded logical page without changing its pagination cut. */
function pageRecords(events: readonly SessionEvent[]): SessionHistoryRecord[] {
  return packChunkRuns(events).map(record => isChunkRow(record)
    ? chunkEntryFor(record)
    : entryFor(record))
}
