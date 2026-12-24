/** Shared event metadata and semantic-document projection. */

import { runAtOnce, type Pausable } from '@aeven/concurrency'
import { foldSurface } from '@aeven/session'
import type { SessionEvent, SessionId, SessionSeq } from '@aeven/session'
import type { SessionEventRecord, SessionEventSearchDocument, SessionEventSurface } from './types.ts'
import { SessionQueryError } from './config.ts'
import { extractSessionEventText } from './extraction.ts'

/**
 * Project a raw log into lightweight surface-aware event records.
 * @param sessionId - session that owns the log.
 * @param events - complete contiguous raw event log.
 * @returns one record per event in ascending seq order.
 */
export function buildSessionEventRecords(
  sessionId: SessionId,
  events: readonly SessionEvent[],
): SessionEventRecord[] {
  const surfaceBySeq = classifySurface(events)
  return events.map(event => ({
    sessionId,
    seq: event.seq,
    type: event.type,
    time: event.time,
    surface: surfaceBySeq.get(event.seq) ?? 'log-only',
  }))
}

/**
 * Build first-party semantic documents for one complete raw event log.
 *
 * Surfaces are always classified over the complete log; `fromSeq` only limits
 * which events contribute documents, so an append-only consumer can extract
 * text for the new tail alone.
 * @param sessionId - session that owns the log.
 * @param events - complete contiguous raw event log.
 * @param fromSeq - first event seq that contributes a document; defaults to the log start.
 * @returns searchable documents in ascending seq order; structural events are omitted.
 */
export function buildSessionEventSearchDocuments(
  sessionId: SessionId,
  events: readonly SessionEvent[],
  fromSeq = 0,
): SessionEventSearchDocument[] {
  return runAtOnce(projectSessionEventSearchDocuments(sessionId, events, fromSeq))
}

/**
 * {@link buildSessionEventSearchDocuments} as a computation that may pause after each event, for a caller that builds
 * a long log's documents without holding the event loop.
 * @param sessionId - session that owns the log.
 * @param events - complete contiguous raw event log.
 * @param fromSeq - first event seq that contributes a document; defaults to the log start.
 * @returns searchable documents in ascending seq order; structural events are omitted.
 */
export function* projectSessionEventSearchDocuments(
  sessionId: SessionId,
  events: readonly SessionEvent[],
  fromSeq = 0,
): Pausable<SessionEventSearchDocument[]> {
  const surfaceBySeq = classifySurface(events)
  const documents: SessionEventSearchDocument[] = []
  for (const event of fromSeq === 0 ? events : events.slice(fromSeq)) {
    yield
    const text = extractSessionEventText(event)
    if (text.length === 0) continue
    documents.push({
      sessionId,
      seq: event.seq,
      type: event.type,
      time: event.time,
      surface: surfaceBySeq.get(event.seq) ?? 'log-only',
      text,
    })
  }
  return documents
}

function classifySurface(events: readonly SessionEvent[]): Map<SessionSeq, SessionEventSurface> {
  let folded: ReturnType<typeof foldSurface>
  try {
    folded = foldSurface(events)
  } catch (error: unknown) {
    throw new SessionQueryError(
      /* v8 ignore next -- foldSurface throws Error instances */
      `invalid session surface: ${error instanceof Error ? error.message : 'unknown error'}`,
      'SESSION_QUERY_INVALID_SURFACE',
      { cause: error },
    )
  }
  const result = new Map<SessionSeq, SessionEventSurface>()
  for (const seq of folded.nodes) result.set(seq, 'current')
  for (const replacement of folded.replacements) {
    for (const seq of replacement.shadowedSeqs) result.set(seq, 'shadowed')
  }
  return result
}
