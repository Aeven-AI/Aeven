/** Cold-safe Session list and search projection. */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@aeven/agent-presets'
import type {} from '@aeven/document-extract'
import type { ImageAttachmentLimits } from '@aeven/attachment'
import { runInSlices, type Pausable } from '@aeven/concurrency'
import { SessionLogOffset, readableFrom } from '@aeven/session'
import type { Session, SessionEvent, SessionHeader, SessionId, SessionSeq } from '@aeven/session'
import type { ProjectionSnapshot } from '@aeven/session-projection'
import type {} from '@aeven/session-projection-cache'
import type { SessionPersistenceRevision } from '@aeven/session-persistence'
import type { SharedSession } from '@aeven/session-handoff'
import { SessionQueryError, type SessionRecord, type SessionSearchCursor } from '@aeven/session-query'
import { RemoteError } from '@aeven/typert-protocol'
import type { User } from '@aeven/identity-user'
import { callerMayAccessSession } from './agent.ts'
import { remoteRunning } from './control.ts'
import { z } from 'zod'
import {
  SESSION_SEARCH_RESULT_LIMIT,
  SESSION_SEARCH_SNIPPET_MAX_CODE_POINTS,
} from './types.ts'
import type {
  FileIntake, SessionListMetadata, SessionProjectionHints, SessionProjectionValues, SessionSearchItem,
  SessionReach, SessionSearchValue, SessionSummary,
} from './types.ts'

/**
 * Who may see a Session, for an event about a Session this Host may hold no more.
 * @param header - the Session's account and shared project.
 * @returns the reach.
 */
export function reachOf(header: { readonly owner?: string | undefined; readonly project?: string | undefined }): SessionReach {
  return {
    ...header.owner === undefined ? {} : { owner: header.owner },
    ...header.project === undefined ? {} : { project: header.project },
  }
}

/**
 * One cold Session awaiting its list summary, with the exact inherited cut when
 * its source can supply one.
 *
 * The cut is not decoration: a seeded (fork) Session's durable projection-cache
 * row is keyed by it, and a {@link SessionHeader} cannot express it, so without
 * the cut the row is addressed under the unseeded identity and silently
 * discarded — which is how fork children lost their titles in the navigation.
 */
interface ColdListEntry {
  header: SessionHeader
  inheritedEventCount?: SessionLogOffset
}

/** The optional services one listing pass reads for every cold Session, resolved once for the pass. */
interface ColdListServices {
  readonly cache: Context['sessionProjectionCache'] | undefined
  readonly runsElsewhere: RunsElsewhere
}

/** The projection keys one Session's row carries; `undefined` for every cached value. */
type RowKeys = (header: SessionHeader) => readonly string[] | undefined

/** Whether another device of an account runs a turn of a Session this device does not run. */
type RunsElsewhere = (owner: string | undefined, id: SessionId) => boolean

/**
 * Cold sessions whose title one listing will refold from its log. The cap
 * bounds the exceptional path: a home whose cache is wholly unreadable (an
 * older build facing a newer domain version) repairs a slice of its sessions
 * per listing and writes each row back, instead of reading every log at once.
 */
const COLD_TITLE_REFOLD_LIMIT = 20

/** Rows summarized between two points where a listing may pause: few enough that they take about a millisecond. */
const ROWS_PER_STEP = 16

/**
 * Projection keys whose view reads Host configuration and never Session state,
 * so every Session carries the same value. List hints omit them: repeated per
 * row they made up most of a large home's listing. The history snapshot that
 * opens a Session still carries them in its complete baseline.
 */
const SESSION_INDEPENDENT_PROJECTIONS: ReadonlySet<string> = new Set(['imageLimits', 'fileIntake'])

const SEARCH_PROVIDER_CALL_LIMIT = 100
const SESSION_SEARCH_QUERY_MAX_CHARS = 500
const MESSAGE_TYPES = new Set(['user/message', 'assistant/message'])

const sessionListMetadataSchema: z.ZodType<SessionListMetadata> = z.object({
  blank: z.boolean(),
  lastPromptAt: z.number().nullable(),
})

const imageLimitsSchema = z.object({
  maxImageBytes: z.number().int().positive(),
  maxImagesPerMessage: z.number().int().positive(),
  maxMessageImageBytes: z.number().int().positive(),
  maxImagePixels: z.number().int().positive(),
  maxImageDimension: z.number().int().positive(),
  mediaTypes: z.array(z.string()),
}) as unknown as z.ZodType<ImageAttachmentLimits>

const fileIntakeSchema = z.object({
  maxFileBytes: z.number().int().positive(),
  maxFilesPerMessage: z.number().int().positive(),
  maxMessageFileBytes: z.number().int().positive(),
  extensions: z.array(z.string()),
  mediaTypes: z.array(z.string()),
}) as unknown as z.ZodType<FileIntake>

/**
 * Advance the Session-list metadata projection by one committed event.
 * @param state - metadata before the event.
 * @param event - next committed Session event.
 * @returns the original or advanced metadata value.
 */
export function applySessionListMetadata(
  state: SessionListMetadata,
  event: SessionEvent,
): SessionListMetadata {
  // A shared project's chat holds the members' messages to each other before any turn.
  const blank = state.blank && event.type !== 'turn/start' && event.type !== 'group/message'
  const lastPromptAt = (event.type === 'user/message' && event.data.source.kind === 'user') || event.type === 'group/message'
    ? event.time
    : state.lastPromptAt
  return blank === state.blank && lastPromptAt === state.lastPromptAt
    ? state
    : { blank, lastPromptAt }
}

/**
 * Return the longest prefix containing at most `maximum` Unicode code points.
 * @param value - source text.
 * @param maximum - maximum number of Unicode code points.
 * @returns the source text or its longest allowed prefix.
 */
export function truncateUnicodeCodePoints(value: string, maximum: number): string {
  let count = 0
  let end = 0
  for (const codePoint of value) {
    if (count === maximum) return value.slice(0, end)
    count++
    end += codePoint.length
  }
  return value
}

/** Owns list projection registration, cache-only cold summaries, and authorized search. */
export class ApiSessionList {
  /**
   * Where a reader who joined at a time may start reading each stored shared chat that search reached, by
   * `<session id>\0<join time>`, with the log revision it was read at; a changed revision reads the log again.
   */
  private readonly readableStarts = new Map<string, { readonly revision: SessionPersistenceRevision; readonly from: number }>()

  /**
   * @param ctx - Host context carrying Session, query, persistence, and projection services.
   * @param endsElsewhere - whether a turn another device finished still shows as running because its end has not
   * arrived in this Host's copy of the log.
   */
  constructor(private readonly ctx: Context, private readonly endsElsewhere: (sessionId: SessionId) => boolean) {
    // An erased chat is searched no more.
    ctx.on('session-persistence/erased', (header) => {
      for (const key of this.readableStarts.keys()) if (key.startsWith(`${header.id}\0`)) this.readableStarts.delete(key)
    })
    ctx.sessionProjections.register<'sessionListMetadata', SessionListMetadata>({
      key: 'sessionListMetadata',
      stateSchema: sessionListMetadataSchema,
      init: () => ({ blank: true, lastPromptAt: null }),
      apply: applySessionListMetadata,
      wire: { viewSchema: sessionListMetadataSchema, view: state => state },
      stateVersion: 1,
    })
    ctx.inject(['attachments'], (attachmentCtx) => {
      ctx.sessionProjections.register<'imageLimits', null>({
        key: 'imageLimits',
        stateSchema: z.null(),
        init: () => null,
        apply: state => state,
        wire: {
          viewSchema: imageLimitsSchema,
          view: () => attachmentCtx.attachments.imageLimits,
        },
        stateVersion: 1,
      })
    })
    ctx.inject(['attachments', 'documentExtract'], (intakeCtx) => {
      const limits = intakeCtx.attachments.fileLimits
      if (limits === undefined) return
      intakeCtx.sessionProjections.register<'fileIntake', null>({
        key: 'fileIntake',
        stateSchema: z.null(),
        init: () => null,
        apply: state => state,
        wire: {
          viewSchema: fileIntakeSchema,
          view: (): FileIntake => {
            const accepted = intakeCtx.documentExtract.accepted()
            return {
              maxFileBytes: limits.maxFileBytes,
              maxFilesPerMessage: limits.maxFilesPerMessage,
              maxMessageFileBytes: limits.maxMessageFileBytes,
              extensions: accepted.extensions,
              mediaTypes: accepted.mediaTypes,
            }
          },
        },
        stateVersion: 1,
      })
    })
  }

  /**
   * Build one current attached-Session summary.
   * @param session - attached Session to summarize.
   * @param keys - projection keys the row's hints carry; omitted for every cached value.
   * @returns current list metadata and available projections.
   */
  summaryFor(session: Session, keys?: readonly string[]): SessionSummary {
    const projections = this.projectionsFor({ header: session.header }, session, keys)
    const metadata = projections?.values.sessionListMetadata
    return {
      sessionId: session.id,
      updatedAt: updatedAt(session.header, metadata),
      running: this.ctx.agents.get(session.id)?.status === 'running',
      blank: metadata?.blank ?? session.seq === 0,
      ...listFields(session.header),
      ...(projections === undefined ? {} : { projections }),
    }
  }

  /**
   * Project one cold log after a replication batch committed.
   * @param id - the imported session.
   * @returns its current list summary without activating an agent.
   */
  async summaryForStored(id: SessionId): Promise<SessionSummary> {
    // Imported events reach the stored log without a live Session, so no write-behind checkpoint sees them. The
    // cold fold writes the cache row back; without it every later listing serves the row from before the import.
    const cache = this.ctx.sessions.get(id) === undefined ? this.ctx.get('sessionProjectionCache') : undefined
    using source = await this.ctx.sessionQuery.observeSession(id, cache === undefined ? {} : { projectionMode: 'none' })
    const snapshot = cache === undefined || source.source === 'live'
      ? source.projections
      : cache.coldSnapshot(source.header, source.inheritedEventCount, source.events)
    const values = snapshot?.values as SessionProjectionValues | undefined
    const metadata = values?.sessionListMetadata
    const owner = source.header.owner
    return withCatalogTitle({
      sessionId: id,
      updatedAt: updatedAt(source.header, metadata),
      running: this.runsElsewhere()(owner, id),
      blank: metadata?.blank ?? false,
      ...listFields(source.header),
      ...snapshot === undefined ? {} : { projections: listHints(snapshot) },
    }, owner === undefined ? undefined : this.ctx.get('sessionHandoff')?.catalog(owner).find(entry => entry.header.id === id))
  }

  /**
   * Summarize received metadata without opening a conversation body.
   * @param owner - account whose catalog to project.
   * @returns summaries including conversations not downloaded here.
   */
  sharedFor(owner: string): SessionSummary[] {
    const runsElsewhere = this.runsElsewhere()
    return (this.ctx.get('sessionHandoff')?.catalog(owner) ?? []).map(entry => sharedSummary(entry, owner, runsElsewhere))
  }

  /**
   * Read every visible attached and persisted Session without activating an Agent.
   * @param signal - optional cancellation for persistence reads.
   * @param keys - projection keys each row's hints carry besides `sessionListMetadata`; omitted for every cached
   * value. Viewing and validating every value of every Session is most of a large home's listing time, so a caller
   * that draws rows asks for the keys its rows read and fetches the complete hints of the Sessions it opens.
   * @param only - the Sessions to list; omitted, every visible one.
   * @param rootKeys - the keys of `keys` that rows of Sessions other than subagents' carry; omitted, all of them.
   * @returns visible Session summaries ordered by activity.
   */
  async list(
    signal?: AbortSignal,
    keys?: readonly string[],
    only?: ReadonlySet<SessionId>,
    rootKeys?: readonly string[],
  ): Promise<SessionSummary[]> {
    signal?.throwIfAborted()
    const caller = this.ctx.get('identityUsers')?.actingUser()
    const records = await this.ctx.sessionQuery.listSessions(signal)
    signal?.throwIfAborted()
    // Resolved once for the pass below: every lookup through the context resolves the service again, which a home of a
    // thousand Sessions pays several thousand times per listing.
    const identity = this.ctx.get('identityUsers')
    const handoff = this.ctx.get('sessionHandoff')
    const runsElsewhere = this.runsElsewhere()
    const listed = only === undefined ? records : records.filter(record => only.has(record.header.id))
    const keysFor: RowKeys = header => rootKeys !== undefined && header.origin !== 'subagent' ? rootKeys : keys
    const { items, cold } = await runInSlices(this.summarizeStored(
      listed,
      // Only the caller's own Sessions and those of its shared projects are visible to them; the rule is
      // `callerMayAccessSession`'s.
      header => identity?.mayReach(header, caller) !== false,
      { cache: this.ctx.get('sessionProjectionCache'), runsElsewhere },
      keysFor,
    ))
    signal?.throwIfAborted()
    const behind = new Set<SessionId>()
    if (caller !== undefined) {
      const catalog = new Map((handoff?.catalog(caller.id) ?? []).map(entry => [entry.header.id, entry]))
      for (const [index, item] of items.entries()) {
        const entry = catalog.get(item.sessionId)
        catalog.delete(item.sessionId)
        if (entry !== undefined && entry.next - 1 > (item.projections?.asOfSeq ?? -1)) behind.add(item.sessionId)
        items[index] = withCatalogTitle(item, entry)
      }
      // What is left of the catalog is not stored here.
      for (const entry of catalog.values()) {
        if (only === undefined || only.has(entry.header.id)) items.push(sharedSummary(entry, caller.id, runsElsewhere))
      }
    }
    await this.recoverMissingTitles(items, cold, behind, keysFor, signal)
    items.sort((left, right) => right.updatedAt - left.updatedAt)
    return items
  }

  /**
   * Summarize the stored Sessions a caller may see. A Session that is attached when the pass ends is summarized from
   * its live state, whichever way it was read before a pause.
   * @param records - the stored and attached Sessions.
   * @param visible - whether the caller may see a Session.
   * @param services - the services every cold row reads.
   * @param keysFor - projection keys a Session's row carries; `undefined` for every value.
   * @returns the summaries, and the entries of those built from the cache.
   */
  private *summarizeStored(
    records: readonly SessionRecord[],
    visible: (header: SessionHeader) => boolean,
    services: ColdListServices,
    keysFor: RowKeys,
  ): Pausable<{ items: SessionSummary[]; cold: ColdListEntry[] }> {
    const sessions = this.ctx.sessions
    const rows = new Map<SessionId, { readonly summary: SessionSummary; readonly cold?: ColdListEntry }>()
    for (const [index, { header, inheritedEventCount }] of records.entries()) {
      if (index % ROWS_PER_STEP === ROWS_PER_STEP - 1) yield
      if (!visible(header)) continue
      const live = sessions.get(header.id)
      if (live !== undefined) {
        rows.set(header.id, { summary: this.summaryFor(live, keysFor(live.header)) })
        continue
      }
      // A cold Session with no cwd belongs to a workspace that has no directory,
      // so it lists like any other. Skipping it here is what would make such a
      // Session appear while it is live and then vanish from the sidebar at the
      // next restart.
      const cold = { header, ...inheritedEventCount === undefined ? {} : { inheritedEventCount } }
      rows.set(header.id, { summary: this.summarizeCold(cold, services, keysFor(header)), cold })
    }
    for (const live of sessions.list()) {
      if (rows.get(live.id)?.cold !== undefined) rows.set(live.id, { summary: this.summaryFor(live, keysFor(live.header)) })
    }
    const built = [...rows.values()]
    return { items: built.map(row => row.summary), cold: built.flatMap(row => row.cold ?? []) }
  }

  /**
   * Refold the rows whose cache row produced no title, from their durable
   * logs, and replace them in `items`.
   *
   * The cache is a fold shortcut, not the authority: a row that is absent,
   * identity-mismatched, or stamped with a version this build does not accept
   * reads as missing, and serving that as a title-less row shows a session the
   * user already named as one that has no name. The durable `session/title`
   * events still exist in the log, so the value is recoverable and the list
   * recovers it rather than displaying a name the session does not have.
   *
   * This is the exceptional path. A hit costs nothing extra, the work is
   * bounded by {@link COLD_TITLE_REFOLD_LIMIT} sessions per listing, and each
   * refold seeds from the cached watermark and writes the row back, so a
   * recovered session is a cache hit next time. A refold failure leaves the
   * cache-only summary in place.
   * @param items - summaries built so far; repaired rows are replaced in place.
   * @param cold - the cold entries `items` was built from.
   * @param behind - sessions whose account history is longer than their cache row: a blank row among them may predate
   * turns another device ran and this device imported.
   * @param keysFor - projection keys a repaired Session's row carries; `undefined` for every value.
   * @param signal - cancellation for the persistence reads.
   */
  private async recoverMissingTitles(
    items: SessionSummary[],
    cold: readonly ColdListEntry[],
    behind: ReadonlySet<SessionId>,
    keysFor: RowKeys,
    signal?: AbortSignal,
  ): Promise<void> {
    const cache = this.ctx.get('sessionProjectionCache')
    const persistence = this.ctx.get('sessionPersistence')
    if (cache === undefined || persistence === undefined) return
    const byId = new Map(cold.map(entry => [entry.header.id, entry]))
    const missing = items.filter(item =>
      byId.has(item.sessionId)
      && (item.blank ? behind.has(item.sessionId) : item.projections?.values.title === undefined))
    for (const item of missing.slice(0, COLD_TITLE_REFOLD_LIMIT)) {
      signal?.throwIfAborted()
      const entry = byId.get(item.sessionId)
      /* v8 ignore next -- every `missing` row was selected through `byId`. */
      if (entry === undefined) continue
      const inherited = entry.inheritedEventCount ?? SessionLogOffset(0)
      let snapshot: ProjectionSnapshot
      try {
        const suffix = await persistence.readFrom(item.sessionId, SessionLogOffset(0), signal)
        snapshot = cache.coldSnapshot(entry.header, inherited, suffix.events)
      } catch (error: unknown) {
        signal?.throwIfAborted()
        this.ctx.logger.warn(
          `api-session.list: title refold for "${item.sessionId}" failed; serving the cached row: ${String(error)}`,
        )
        continue
      }
      const index = items.indexOf(item)
      const metadata = (snapshot.values as SessionProjectionValues).sessionListMetadata
      items[index] = {
        ...item,
        blank: metadata?.blank ?? item.blank,
        updatedAt: Math.max(item.updatedAt, updatedAt(entry.header, metadata)),
        projections: listHints(snapshot, keysFor(entry.header)),
      }
    }
  }

  /**
   * Look up which Sessions other devices run a turn of. Each account's are read once, at the first question about it,
   * so the answers are as of then.
   * @returns whether a Session's writing device publishes a running turn.
   */
  private runsElsewhere(): RunsElsewhere {
    const handoff = this.ctx.get('sessionHandoff')
    const running = new Map<string, ReadonlySet<SessionId>>()
    return (owner, id) => {
      if (handoff === undefined || owner === undefined) return false
      let ids = running.get(owner)
      if (ids === undefined) {
        ids = new Set([...handoff.runElsewhere(owner)].filter(session => remoteRunning(handoff.liveOf(owner, session))))
        running.set(owner, ids)
      }
      return ids.has(id) || this.endsElsewhere(id)
    }
  }

  private summarizeCold(entry: ColdListEntry, services: ColdListServices, keys?: readonly string[]): SessionSummary {
    const { header } = entry
    // Cache-first: a title is served from the durable projection cache, so a
    // hit keeps listing latency independent of log size. Only a miss reaches
    // `recoverMissingTitles`, which refolds that session from its log.
    const projections = this.projectionsFor(entry, undefined, keys, services.cache)
    const metadata = projections?.values.sessionListMetadata
    return {
      sessionId: header.id,
      updatedAt: updatedAt(header, metadata),
      running: services.runsElsewhere(header.owner, header.id),
      // A cache miss stays visible; the renderer keeps the localized New
      // Session label on a title-less row rather than ever showing the Session id.
      blank: metadata?.blank ?? false,
      ...listFields(header),
      ...(projections === undefined ? {} : { projections }),
    }
  }

  /**
   * Search current visible message content without activating any matching Session.
   * @param query - literal message-content query.
   * @param signal - cancellation for list and search reads.
   * @returns authorized bounded Session search results.
   */
  async search(query: string, signal: AbortSignal): Promise<SessionSearchValue> {
    const normalizedQuery = normalizeSearchQuery(query)
    signal.throwIfAborted()
    const provider = this.ctx.get('sessionQuery')
    if (provider === undefined) {
      throw new RemoteError(
        'gateway/internal',
        'session search is unavailable: this deployment does not mount @aeven/session-query',
        {},
      )
    }
    const caller = this.ctx.get('identityUsers')?.actingUser()
    try {
      const visible = (await provider.listSessions(signal)).filter(record => callerMayAccessSession(this.ctx, record.header, caller))
      signal.throwIfAborted()
      const visibleIds = new Set(visible.map(record => record.header.id))
      if (visibleIds.size === 0) return { items: [], hasMore: false }
      // Where access is limited to the owner, the provider ranks only the caller's sessions and the chats of the shared
      // projects the caller sees, so another account's matches cannot crowd the caller's out of a page; the
      // authorization below still checks every hit.
      const ownerScoped = caller !== undefined && this.ctx.get('identityUsers')?.mayAccess(undefined, caller) === false
      const projects = ownerScoped
        ? [...new Set(visible.flatMap(record => record.header.project === undefined ? [] : [record.header.project]))]
        : []
      const authorized: SessionSearchItem[] = []
      const acceptedIds = new Set<SessionId>()
      const seenCursors = new Set<SessionSearchCursor>()
      let cursor: SessionSearchCursor | undefined
      let providerCalls = 0
      // One extra hit answers `hasMore` without a second provider search.
      let pageLimit = SESSION_SEARCH_RESULT_LIMIT + 1
      while (authorized.length <= SESSION_SEARCH_RESULT_LIMIT) {
        signal.throwIfAborted()
        if (providerCalls >= SEARCH_PROVIDER_CALL_LIMIT) {
          throw new Error(`session search provider exceeded the ${SEARCH_PROVIDER_CALL_LIMIT}-call work budget`)
        }
        providerCalls++
        const requestedCursor = cursor
        const requestedLimit = pageLimit
        let page
        try {
          page = await provider.searchSessions({
            query: normalizedQuery,
            eventFilters: [
              { kind: 'type', values: ['user/message', 'assistant/message'] },
              { kind: 'surface', values: ['current'] },
            ],
            ...(ownerScoped
              ? {
                sessionFilters: [projects.length === 0
                  ? { kind: 'owner' as const, values: [caller.id] }
                  : { kind: 'owner-or-project' as const, owners: [caller.id], projects }],
              }
              : {}),
            limit: requestedLimit,
            ...(requestedCursor === undefined ? {} : { cursor: requestedCursor }),
          }, { signal })
          signal.throwIfAborted()
        } catch (error: unknown) {
          signal.throwIfAborted()
          if (requestedCursor === undefined
            && error instanceof SessionQueryError
            && error.code === 'SESSION_QUERY_INVALID_LIMIT'
            && requestedLimit > 1) {
            pageLimit = Math.max(1, Math.floor(requestedLimit / 2))
            continue
          }
          if (requestedCursor !== undefined
            && error instanceof SessionQueryError
            && error.code === 'SESSION_QUERY_STALE_CURSOR') {
            authorized.length = 0
            acceptedIds.clear()
            seenCursors.clear()
            cursor = undefined
            continue
          }
          throw error
        }
        if (page.items.length > requestedLimit) {
          throw new Error(`session search provider returned ${String(page.items.length)} items; maximum is ${String(requestedLimit)}`)
        }
        for (const hit of page.items) {
          if (authorized.length > SESSION_SEARCH_RESULT_LIMIT) continue
          if (!visibleIds.has(hit.header.id)
            || hit.bestMatch.sessionId !== hit.header.id
            || hit.bestMatch.surface !== 'current'
            || !MESSAGE_TYPES.has(hit.bestMatch.type)
            || acceptedIds.has(hit.header.id)) continue
          acceptedIds.add(hit.header.id)
          const match = await this.readableMatch(hit.header, hit.bestMatch, normalizedQuery, caller, signal)
          if (match === undefined) continue
          authorized.push({
            sessionId: hit.header.id,
            seq: match.seq,
            snippet: truncateUnicodeCodePoints(match.snippet, SESSION_SEARCH_SNIPPET_MAX_CODE_POINTS),
          })
        }
        if (page.nextCursor !== undefined) {
          if (seenCursors.has(page.nextCursor)) {
            throw new Error('session search provider repeated a continuation cursor')
          }
          seenCursors.add(page.nextCursor)
        }
        if (authorized.length > SESSION_SEARCH_RESULT_LIMIT || page.nextCursor === undefined) break
        cursor = page.nextCursor
      }
      return {
        items: authorized.slice(0, SESSION_SEARCH_RESULT_LIMIT),
        hasMore: authorized.length > SESSION_SEARCH_RESULT_LIMIT,
      }
    } catch (error: unknown) {
      signal.throwIfAborted()
      if (error instanceof SessionQueryError && error.code === 'SESSION_QUERY_ABORTED') {
        throw new RemoteError('gateway/cancelled', 'session search was aborted', {})
      }
      if (error instanceof SessionQueryError && error.code === 'SESSION_QUERY_SEARCH_DISABLED') {
        throw new RemoteError('session/search-disabled', 'session content search is disabled', {})
      }
      throw new RemoteError('gateway/internal', `session search failed: ${String(error)}`, {})
    }
  }

  /**
   * The best match of a search hit that the caller may read. In a shared project's chat that hides its earlier history
   * from members who joined later, a match logged before such a caller joined is replaced by the best match from their
   * join on, which the provider is asked for in that Session alone. Where the caller's readable part starts is read from
   * the log once per log revision.
   * @param header - the hit's Session.
   * @param best - the provider's best match in it.
   * @param query - the normalized query.
   * @param caller - the caller captured at admission.
   * @param signal - cancellation for the reads.
   * @returns the readable match, or undefined when the Session has none.
   */
  private async readableMatch(
    header: SessionHeader,
    best: { readonly seq: SessionSeq; readonly snippet: string },
    query: string,
    caller: User | undefined,
    signal: AbortSignal,
  ): Promise<{ readonly seq: SessionSeq; readonly snippet: string } | undefined> {
    const joinedAt = this.ctx.get('identityUsers')?.historyStart(header, caller)
    if (joinedAt === undefined) return best
    const provider = this.ctx.sessionQuery
    const from = await this.readableStart(header.id, joinedAt, signal)
    if (best.seq >= from) return best
    const page = await provider.searchSessions({
      query,
      sessionFilters: [{ kind: 'id', values: [header.id] }],
      eventFilters: [
        { kind: 'type', values: ['user/message', 'assistant/message'] },
        { kind: 'surface', values: ['current'] },
        { kind: 'seq', from },
      ],
      limit: 1,
    }, { signal })
    const match = page.items[0]?.bestMatch
    return match === undefined || match.sessionId !== header.id || match.surface !== 'current'
      || !MESSAGE_TYPES.has(match.type) || match.seq < from ? undefined : match
  }

  /**
   * The first event a reader who joined at `joinedAt` may read of a shared chat: from the live Session's events, else
   * from the stored log, read again only when its revision changed.
   * @param sessionId - the chat.
   * @param joinedAt - when the reader joined the chat's project.
   * @param signal - cancellation for the reads.
   * @returns the seq of the first readable event.
   */
  private async readableStart(sessionId: SessionId, joinedAt: number, signal: AbortSignal): Promise<number> {
    const live = this.ctx.sessions.get(sessionId)
    if (live !== undefined) return readableFrom(live.snapshotEvents(), joinedAt)
    const key = `${sessionId}\0${String(joinedAt)}`
    const kept = this.readableStarts.get(key)
    if (kept !== undefined) {
      const stored = await this.ctx.get('sessionPersistence')?.snapshot(sessionId, signal)
      if (stored?.revision === kept.revision) return kept.from
    }
    using observation = await this.ctx.sessionQuery.observeSession(sessionId, { signal, projectionMode: 'none' })
    const from = readableFrom(observation.events, joinedAt)
    if (observation.revision === undefined) this.readableStarts.delete(key)
    else this.readableStarts.set(key, { revision: observation.revision, from })
    return from
  }

  private projectionsFor(
    entry: ColdListEntry,
    session?: Session,
    keys?: readonly string[],
    cache: ColdListServices['cache'] = this.ctx.get('sessionProjectionCache'),
  ): SessionProjectionHints | undefined {
    const { header } = entry
    // Every row derives `blank` and `updatedAt` from the metadata value, whichever keys the caller draws.
    const viewed = keys === undefined ? undefined : [...keys, 'sessionListMetadata'] as ProjectionKeys
    try {
      // A seeded (fork) Session's cache row is keyed by its inherited cut, which
      // a header cannot express. The listing therefore carries the cut from the
      // record; looking the row up without it made every fork child's title
      // unreachable even though the cache held one.
      const block = session === undefined
        ? cache?.cachedSnapshot(
          header,
          entry.inheritedEventCount ?? SessionLogOffset(0),
          viewed,
        )
        : this.ctx.sessionProjections.cachedSnapshot(session, viewed)
      // Listing hints contain the cached Session-dependent wire values but remain
      // partial: missing cells and cache rows are never materialized here.
      const hints = block === undefined ? undefined : listHints(block, keys)
      return hints !== undefined && Object.keys(hints.values).length > 0 ? hints : undefined
    } catch (error) {
      this.ctx.logger.warn(
        `api-session.list: projection column for "${header.id}" failed; serving the row without it: ${String(error)}`,
      )
      return undefined
    }
  }
}

/** The view filter the cache and the live projection registry accept. */
type ProjectionKeys = Parameters<Context['sessionProjections']['cachedSnapshot']>[1]

/**
 * Narrow one projection snapshot to the values a Session-list row carries.
 * @param snapshot - cached or folded projection values at one cursor.
 * @param keys - the keys the caller asked for; omitted for every value.
 * @returns the snapshot without {@link SESSION_INDEPENDENT_PROJECTIONS}, limited to `keys` and `sessionListMetadata`
 * when `keys` is given.
 */
function listHints(
  snapshot: { readonly asOfSeq: number; readonly values: object },
  keys?: readonly string[],
): SessionProjectionHints {
  const values: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(snapshot.values)) {
    if (SESSION_INDEPENDENT_PROJECTIONS.has(key)) continue
    if (keys === undefined || key === 'sessionListMetadata' || keys.includes(key)) values[key] = value
  }
  return { asOfSeq: snapshot.asOfSeq, values: values as SessionProjectionValues }
}

function normalizeSearchQuery(query: string): string {
  const normalized = query.trim()
  if (normalized.length === 0) {
    throw new RemoteError('gateway/bad-request', 'session search query must not be empty', {})
  }
  if (normalized.length > SESSION_SEARCH_QUERY_MAX_CHARS) {
    throw new RemoteError(
      'gateway/bad-request',
      `session search query must contain at most ${SESSION_SEARCH_QUERY_MAX_CHARS} UTF-16 code units`,
      {},
    )
  }
  if (normalized.includes('\0')) {
    throw new RemoteError('gateway/bad-request', 'session search query must not contain NUL', {})
  }
  return normalized
}

function updatedAt(header: SessionHeader, metadata: SessionListMetadata | undefined): number {
  return Math.max(header.createdAt, metadata?.lastPromptAt ?? 0)
}

function listFields(header: SessionHeader): {
  readonly createdAt: number
  readonly parentSessionId?: SessionId
  readonly origin?: 'subagent'
  readonly replica?: true
  readonly shared?: true
  readonly cwd?: string
} {
  return {
    createdAt: header.createdAt,
    ...(header.replica ? { replica: true as const } : {}),
    ...(header.project === undefined ? {} : { shared: true as const }),
    ...(header.parentSession === undefined ? {} : { parentSessionId: header.parentSession }),
    ...(header.origin === undefined ? {} : { origin: header.origin }),
    ...(header.cwd === undefined ? {} : { cwd: header.cwd }),
  }
}

/** Summarize a conversation of the account's catalog that this device has not stored. */
function sharedSummary(entry: SharedSession, owner: string, runsElsewhere: RunsElsewhere): SessionSummary {
  return {
    sessionId: entry.header.id, ...listFields(entry.header),
    updatedAt: entry.updatedAt, running: runsElsewhere(owner, entry.header.id), blank: false,
    ...entry.title === undefined ? {} : { projections: { asOfSeq: entry.next - 1, values: { title: entry.title } } },
  }
}

/**
 * Give a summary whose stored log names no title yet the title the account's catalog holds: a conversation another
 * device published may be stored here before the event that named it arrives, and the catalog's activity time when
 * it is later than the one this device's list cache holds.
 * @param stored - the summary from the stored log.
 * @param entry - the conversation's catalog entry, when the account shares it.
 * @returns the summary, titled and timed from the catalog where the catalog is ahead.
 */
function withCatalogTitle(stored: SessionSummary, entry: SharedSession | undefined): SessionSummary {
  // The account index records each conversation's last prompt for every device alike, while this device's list
  // cache can lag behind imported events; the later of the two keeps every device's order the same.
  const summary = entry !== undefined && !stored.blank && entry.updatedAt > stored.updatedAt
    ? { ...stored, updatedAt: entry.updatedAt }
    : stored
  if (entry?.title === undefined || summary.blank || summary.projections?.values.title !== undefined) return summary
  const projections: SessionProjectionHints = summary.projections === undefined
    ? { asOfSeq: entry.next - 1, values: { title: entry.title } }
    : { ...summary.projections, values: { ...summary.projections.values, title: entry.title } as SessionProjectionValues }
  return { ...summary, projections }
}
