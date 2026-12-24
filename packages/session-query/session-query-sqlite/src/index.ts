/**
 * Concrete session-query service with SQLite FTS5 over the live-preferred corpus.
 *
 * @module @aeven/session-query-sqlite
 */

import { createHash, randomUUID } from 'node:crypto'
import { Context, Service, type Fiber } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { runInSlices } from '@aeven/concurrency'
import { SessionSeq } from '@aeven/session'
import type {
  Session,
  SessionEvent,
  SessionHeader,
  SessionId,
  SessionLogOffset,
} from '@aeven/session'
import type SessionPersistence from '@aeven/session-persistence'
import type {
  SessionPersistenceRevision,
  SessionPersistenceSnapshot,
} from '@aeven/session-persistence'
import SessionQueryEngine, {
  SESSION_QUERY_DEFAULT_PERSISTED_INSPECT_CONCURRENCY,
  SESSION_QUERY_READ_WINDOW_MAX,
  SessionQueryError,
  SessionSearchCursor,
  assertSessionHeadersCompatible,
  buildSessionEventRecords,
  projectSessionEventSearchDocuments,
} from '@aeven/session-query'
import type {} from '@aeven/settings'
import type {
  Config as SessionQueryConfig,
  SessionEventSearchDocument,
  SessionEventSearchHit,
  SessionEventSearchPage,
  SessionEventSearchRequest,
  SessionResultFilter,
  SessionSearchExecContext,
  SessionSearchHit,
  SessionSearchCursor as SessionSearchCursorValue,
  SessionSearchPage,
  SessionSearchRequest,
} from '@aeven/session-query'
import type { CandidateScope, IndexedLiveRow, IndexedPersistedRow, LiveChange, SearchRow, SessionHeaderRow, WriteResult } from './index-database.ts'
import { IndexWorker } from './index-worker.ts'
import type { JournalMode } from './schema.ts'
import {
  type NormalizedEventRequest,
  type NormalizedSessionRequest,
  assertFts5OuterPredicateCount,
  assertPortableBindingCount,
  buildEventWhere,
  buildSessionWhere,
  normalizeEventRequest,
  normalizeSessionRequest,
  requestFingerprint,
  SQLITE_MAX_PAGE_LIMIT,
} from './query.ts'

export {
  SESSION_QUERY_SQLITE_APPLICATION_ID,
  SESSION_QUERY_SQLITE_SCHEMA_VERSION,
  type JournalMode,
} from './schema.ts'

/** Boot-context slot for a launcher-owned absolute path to this process's derived query index. */
export const SESSION_QUERY_SQLITE_PATH_KEY = 'launcherSessionQueryPath'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Launcher-owned absolute path to this process's disposable derived query index. */
    launcherSessionQueryPath?: string
  }
}

/** Default result page size. */
export const SESSION_QUERY_SQLITE_DEFAULT_LIMIT = 20
/** Maximum accepted result page size. */
export const SESSION_QUERY_SQLITE_MAX_LIMIT = 100
/** Default maximum snippet length in Unicode code points. */
export const SESSION_QUERY_SQLITE_SNIPPET_CHARS = 240
/** Default shortest final query token searched as a prefix. */
export const SESSION_QUERY_SQLITE_PREFIX_MIN_CHARS = 3
/** Default share of indexed persisted documents deleted since the last compaction that starts the next one. */
export const SESSION_QUERY_SQLITE_COMPACT_AFTER_DELETED_SHARE = 0.25

/** Default milliseconds a write waits for another process's lock on a shared index. */
export const SESSION_QUERY_SQLITE_BUSY_TIMEOUT = 5000

// One transient source change gets a retry; repeated churn returns the last attempt rather than monopolizing the queue.
const STABLE_OBSERVATION_ATTEMPTS = 2

/** SQLite module/handle opening phase; `never` disables full-text search entirely. */
export type OpenAt = 'startup' | 'first-search' | 'never'

/** Settings namespace for the user-owned content-search availability policy. */
const SETTINGS_NAMESPACE = 'session-query-sqlite'

/** User-owned settings that can change without replacing the derived index. */
interface SearchSettings {
  /** Whether SQLite opens at activation, on first search, or remains disabled. */
  openAt: OpenAt
}

/** Schema for the user-owned content-search availability policy. */
const SearchSettingsSchema: z<SearchSettings> = z.object({
  openAt: z.union(['startup', 'first-search', 'never'] as const).default('startup'),
})

/** Combined session-query configuration backed by SQLite full-text search. */
export interface Config extends SessionQueryConfig {
  /**
   * Dedicated derived-index path; `:memory:` is supported for ephemeral
   * indexes. Missing directories and database files are created owner-only on
   * POSIX filesystems; existing modes are preserved.
   */
  path: string
  /**
   * Open the SQLite module and handle at service activation or the first
   * search, or `never` to disable full-text search: the inherited exact
   * reads, filters, and traces stay available, while `searchSessions` and
   * `searchEvents` fail with `SESSION_QUERY_SEARCH_DISABLED` and SQLite is
   * never imported or opened. Defaults to `startup`.
   */
  openAt?: OpenAt
  /**
   * Milliseconds after activation at which the service opens the index and
   * reconciles it in the background, so the first search finds it current.
   * Omitted: the first search opens and reconciles the index. Ignored while
   * `openAt` is `never`.
   */
  warmAfter?: number
  /** SQLite journal mode. Defaults to `wal`. */
  journalMode?: JournalMode
  /**
   * Milliseconds a statement waits for another process's write lock before
   * failing. Processes sharing one index file serialize their writes through
   * this wait. Defaults to 5000.
   */
  busyTimeout?: number
  /** Page size when a request omits `limit`. At most `Number.MAX_SAFE_INTEGER - 1`; defaults to 20. */
  defaultLimit?: number
  /** Largest accepted page size. At most `Number.MAX_SAFE_INTEGER - 1`; defaults to 100. */
  maxLimit?: number
  /** Maximum snippet length in Unicode code points. Defaults to 240. */
  snippetChars?: number
  /**
   * Shortest final query token, in characters, that also matches as a prefix, so `rele` finds `release` while the
   * user types. Shorter tokens match whole tokens only, since a short prefix expands to most of the vocabulary.
   * `0` disables prefix matching. Defaults to 3.
   */
  prefixMinChars?: number
  /** Maximum concurrent persisted-log inspections in one inherited batch read. Defaults to 4. */
  persistedInspectConcurrency?: number
  /**
   * Share of indexed persisted documents deleted since the last compaction, rewrites of a growing session included,
   * at which the index merges its full-text segments in the background. FTS5 keeps a deleted document's entries until
   * its segments merge, so without compaction an index that rewrites sessions grows to several times its content.
   * Each step merges a bounded amount and searches run between steps. `0` disables compaction. Defaults to 0.25.
   */
  compactAfterDeletedShare?: number
}

interface ResolvedConfig {
  path: string
  openAt: OpenAt
  warmAfter?: number
  journalMode: JournalMode
  busyTimeout: number
  defaultLimit: number
  maxLimit: number
  snippetChars: number
  prefixMinChars: number
  readWindowMax: number
  persistedInspectConcurrency: number
  compactAfterDeletedShare: number
}

interface ObservedSession {
  header: SessionHeader
  inheritedEventCount: SessionLogOffset
  documents: SessionEventSearchDocument[]
}

interface ObservedLiveSession extends ObservedSession {
  /** Identity stamp of the header and inherited cut. */
  fingerprint: string
  /** Log length this observation covers. */
  seq: SessionLogOffset
  /** First seq of `documents` when they extend the indexed row; absent for a full replacement. */
  appendFrom?: number
  /** Surface of every seq, present for an append that added events. */
  surfaces?: ReadonlyMap<SessionSeq, string>
}

interface ObservedPersistedSession {
  header: SessionHeader
  revision: SessionPersistenceRevision
}

interface PersistenceBinding {
  readonly identity: symbol
  readonly service?: SessionPersistence
}

interface Observation {
  persistenceBinding: PersistenceBinding
  persisted: Map<SessionId, ObservedPersistedSession>
  live: Map<SessionId, ObservedLiveSession>
}

interface CursorPayload {
  version: 1
  instance: string
  scope: 'sessions' | 'events'
  fingerprint: string
  generation: string
  offset: number
}

/** Concrete SQLite owner of the combined `ctx.sessionQuery` service. */
export class SqliteSessionQueryEngine extends SessionQueryEngine {
  static override inject = ['sessions']

  static Config: z<Config> = z.object({
    path: z.string().required(),
    openAt: z.union(['startup', 'first-search', 'never'] as const).default('startup'),
    warmAfter: z.number().step(1).min(0),
    journalMode: z.union(['wal', 'delete', 'truncate', 'persist'] as const).default('wal'),
    busyTimeout: z.number().step(1).min(0).default(SESSION_QUERY_SQLITE_BUSY_TIMEOUT),
    defaultLimit: z.number().step(1).min(1).max(SQLITE_MAX_PAGE_LIMIT).default(SESSION_QUERY_SQLITE_DEFAULT_LIMIT),
    maxLimit: z.number().step(1).min(1).max(SQLITE_MAX_PAGE_LIMIT).default(SESSION_QUERY_SQLITE_MAX_LIMIT),
    snippetChars: z.number().step(1).min(1).default(SESSION_QUERY_SQLITE_SNIPPET_CHARS),
    prefixMinChars: z.number().step(1).min(0).default(SESSION_QUERY_SQLITE_PREFIX_MIN_CHARS),
    readWindowMax: z.number().step(1).min(0).default(SESSION_QUERY_READ_WINDOW_MAX),
    persistedInspectConcurrency: z.number()
      .step(1)
      .min(1)
      .max(Number.MAX_SAFE_INTEGER)
      .default(SESSION_QUERY_DEFAULT_PERSISTED_INSPECT_CONCURRENCY),
    compactAfterDeletedShare: z.number().min(0).default(SESSION_QUERY_SQLITE_COMPACT_AFTER_DELETED_SHARE),
  })

  /** Validated and defaulted backend configuration. */
  readonly config: ResolvedConfig

  private readonly _instance = randomUUID()
  /** Whether a background compaction is running. */
  private _compacting = false
  private _ready: Promise<void> | undefined
  private _index: IndexWorker | undefined
  private _persistenceBinding: PersistenceBinding = { identity: Symbol() }
  private _lastPersistenceIdentity: symbol | undefined
  private _persistenceEpoch = 0
  /** Revision of each stored session last reported as corrupt, so one refresh after another warns once per revision. */
  private readonly _reportedCorrupt = new Map<SessionId, string>()
  /** Corpus generation this process has reached; an index opened again after its worker stopped continues above it. */
  private _globalGeneration = -1
  private _localGeneration = 0
  private _tail: Promise<void> = Promise.resolve()
  private _closed = false
  private _closePromise: Promise<void> | undefined
  private _warmAbort: AbortController | undefined
  private readonly _optionalPersistenceFiber: Fiber

  constructor(ctx: Context, config: Config) {
    const entry = resolveConfig(config)
    super(ctx, entry)
    let settingsSource: () => SearchSettings = () => ({ openAt: entry.openAt })
    this.config = {
      ...entry,
      get openAt() {
        return settingsSource().openAt
      },
    }
    ctx.inject(['settings'], (settingsCtx) => {
      settingsCtx.settings.installSection(ctx, SETTINGS_NAMESPACE, SearchSettingsSchema, {
        openAt: entry.openAt,
      }, {
        setSource: (source) => {
          settingsSource = source
        },
        // Search methods read the policy through the getter above; no index
        // registration changes when the setting changes.
        onChange: () => {},
      })
    })
    this._optionalPersistenceFiber = ctx.inject(['sessionPersistence'], (childCtx: Context) => {
      const service = childCtx.sessionPersistence
      const binding = { identity: Symbol(), service }
      this._persistenceBinding = binding
      childCtx.effect(() => () => {
        /* v8 ignore next -- a stale optional-service disposer cannot clear a replacement */
        if (this._persistenceBinding !== binding) return
        this._persistenceBinding = { identity: Symbol() }
      }, 'sessionQuerySqlite.persistenceBinding')
    })
    ctx.effect(() => {
      return () => this._optionalPersistenceFiber.dispose()
    }, 'sessionQuerySqlite.optionalPersistence')
    ctx.effect(() => async () => this.close(), 'sessionQuerySqlite.close')
    const warmAfter = entry.warmAfter
    if (warmAfter !== undefined) {
      ctx.effect(() => {
        const timer = setTimeout(() => { void this._warm() }, warmAfter)
        return () => { clearTimeout(timer) }
      }, 'sessionQuerySqlite.warm')
    }
  }

  /** Open eagerly only when activation owns the configured readiness boundary. */
  protected async [Service.init](): Promise<void> {
    if (this.config.openAt === 'startup') await this._ensureReady(undefined)
  }

  override async searchSessions(
    request: SessionSearchRequest,
    exec?: SessionSearchExecContext,
  ): Promise<SessionSearchPage<SessionSearchHit>> {
    this._assertSearchEnabled()
    const normalized = normalizeSessionRequest(request, this.config)
    const signal = exec?.signal
    return this._serialized(signal, async () => {
      await this._ensureReady(signal)
      const persistenceBinding = await this._reconcile(signal)
      assertNotAborted(signal)
      // Another process sharing this index file advances only the stored generation.
      const generation = `${String(await this._requireIndex().generation())}:${String(this._globalGeneration)}`
      const fingerprint = requestFingerprint(normalized)
      const offset = normalized.cursor === undefined
        ? 0
        : decodeCursor(normalized.cursor, this._instance, 'sessions', fingerprint, generation)
      const rows = await this._querySessions(normalized, offset, persistenceBinding)
      return page(rows, normalized.limit, row => this._sessionHit(row), cursorOffset => encodeCursor({
        version: 1,
        instance: this._instance,
        scope: 'sessions',
        fingerprint,
        generation,
        offset: cursorOffset,
      }), offset)
    })
  }

  override async searchEvents(
    request: SessionEventSearchRequest,
    exec?: SessionSearchExecContext,
  ): Promise<SessionEventSearchPage> {
    this._assertSearchEnabled()
    const normalized = normalizeEventRequest(request, this.config)
    const signal = exec?.signal
    return this._serialized(signal, async () => {
      await this._ensureReady(signal)
      const persistenceBinding = await this._reconcile(signal)
      assertNotAborted(signal)
      const target = await this._targetObservation(normalized.sessionId, persistenceBinding)
      const fingerprint = requestFingerprint(normalized)
      const offset = normalized.cursor === undefined
        ? 0
        : decodeCursor(normalized.cursor, this._instance, 'events', fingerprint, target.generation)
      const rows = await this._queryEvents(normalized, offset, persistenceBinding)
      return {
        session: target.header,
        ...page(rows, normalized.limit, row => this._eventHit(row), cursorOffset => encodeCursor({
          version: 1,
          instance: this._instance,
          scope: 'events',
          fingerprint,
          generation: target.generation,
          offset: cursorOffset,
        }), offset),
      }
    })
  }

  /**
   * Open and reconcile the index as one queued operation with no caller, so a
   * search that arrives meanwhile waits for it instead of repeating it. Every
   * inspected persisted log commits on its own, so a cancelled or failed pass
   * keeps its progress and the next search continues from there.
   */
  private async _warm(): Promise<void> {
    if (this.config.openAt === 'never' || this._isClosed()) return
    const controller = new AbortController()
    this._warmAbort = controller
    try {
      await this._serialized(controller.signal, async () => {
        await this._ensureReady(controller.signal)
        await this._reconcile(controller.signal)
      })
    } catch (error: unknown) {
      if (!controller.signal.aborted && !this._isClosed()) {
        this.ctx.logger.warn(`session-query-sqlite: background index refresh failed; the next search retries: ${errorMessage(error)}`)
      }
    } finally {
      if (this._warmAbort === controller) this._warmAbort = undefined
    }
  }

  /** Close the database after every accepted operation reaches quiescence. */
  close(): Promise<void> {
    this._closePromise ??= this._close()
    return this._closePromise
  }

  /**
   * Refuse full-text calls under `openAt: 'never'` before any request
   * normalization or SQLite work, so a disabled deployment never imports
   * node:sqlite, opens the index, or observes sources.
   */
  private _assertSearchEnabled(): void {
    if (this.config.openAt !== 'never') return
    throw new SessionQueryError(
      'session search is disabled: this deployment configures the session-query index with openAt "never"',
      'SESSION_QUERY_SEARCH_DISABLED',
    )
  }

  private async _close(): Promise<void> {
    this._closed = true
    // A background refresh stops at its next step instead of finishing the corpus.
    this._warmAbort?.abort()
    await this._tail
    if (this._ready !== undefined) {
      try {
        await this._ready
      } catch {
        // Opening already closed a partially-created handle; disposal only waits.
      }
    }
    const index = this._index
    this._index = undefined
    await index?.close()
  }

  private async _open(): Promise<void> {
    const { path, journalMode, busyTimeout, prefixMinChars, snippetChars } = this.config
    const { index, generation } = await IndexWorker.open(
      { path, journalMode, busyTimeout, prefixMinChars, snippetChars },
      () => {
        // The next search opens the index again; until it is open, a failed open keeps its own error.
        if (this._index === undefined) return
        this._index = undefined
        this._ready = undefined
      },
    )
    this._index = index
    this._globalGeneration = Math.max(generation, this._globalGeneration + 1)
    this._localGeneration = Math.max(generation, this._localGeneration)
  }

  private async _ensureReady(signal: AbortSignal | undefined): Promise<void> {
    this._ready ??= this._open()
    try {
      await waitWithAbort(this._ready, signal)
    } catch (error: unknown) {
      if (isAbort(error)) throw error
      throw new SessionQueryError(
        `session-search SQLite index failed to open: ${errorMessage(error)}`,
        'SESSION_QUERY_INDEX_FAILED',
        { cause: error },
      )
    }
  }

  private async _serialized<T>(signal: AbortSignal | undefined, operation: () => Promise<T>): Promise<T> {
    if (this._isClosed()) throw indexClosed()
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const prior = this._tail
    this._tail = prior.then(() => gate)
    try {
      await waitWithAbort(prior, signal)
    } catch (error: unknown) {
      release()
      throw error
    }
    if (this._isClosed()) {
      release()
      throw indexClosed()
    }
    try {
      assertNotAborted(signal)
      return await operation()
    } finally {
      release()
    }
  }

  private async _reconcile(signal: AbortSignal | undefined): Promise<PersistenceBinding> {
    assertNotAborted(signal)
    const index = this._requireIndex()
    const { persisted: persistedRows, live: liveRows } = await index.rows()
    assertNotAborted(signal)
    const persistedById = new Map(persistedRows.map(row => [row.id as SessionId, row]))
    const liveById = new Map(liveRows.map(row => [row.id as SessionId, row]))
    const observation = await this._observeStable(persistedById, liveById, signal)
    assertNotAborted(signal)
    const persistentDeletes = observation.persistenceBinding.service === undefined
      ? []
      : persistedRows.filter(row => !observation.persisted.has(row.id as SessionId))
    const liveChanges: LiveChange[] = [...observation.live.values()]
      .map(entry => ({ ...entry, persisted: observation.persisted.has(entry.header.id) }))
      .filter((entry) => {
        const indexed = liveById.get(entry.header.id)
        return indexed?.fingerprint !== entry.fingerprint
          || indexed.indexed_seq !== entry.seq
          || indexed.persisted !== (entry.persisted ? 1 : 0)
      })
    const liveDeletes = liveRows.filter(row => !observation.live.has(row.id as SessionId))
    const pointerChanged = this._lastPersistenceIdentity !== undefined
      && this._lastPersistenceIdentity !== observation.persistenceBinding.identity
    const hasWrites = persistentDeletes.length > 0
      || liveChanges.length > 0
      || liveDeletes.length > 0

    let nextLocalGeneration = this._localGeneration
    if (hasWrites) {
      const written = await this._write(() => index.apply({
        persistedDeletes: persistentDeletes.map(row => row.id),
        liveDeletes: liveDeletes.map(row => row.id),
        live: liveChanges,
        localGeneration: this._localGeneration,
      }))
      nextLocalGeneration = written.generation
      if (persistentDeletes.length > 0) this._scheduleCompaction(written.deletedShare)
    }

    if (hasWrites || pointerChanged) this._globalGeneration += 1
    if (pointerChanged) this._persistenceEpoch += 1
    this._localGeneration = nextLocalGeneration
    this._lastPersistenceIdentity = observation.persistenceBinding.identity
    return observation.persistenceBinding
  }

  /** Run one index write, reporting a failure as a reconciliation failure; the worker rolled the write back. */
  private async _write(write: () => Promise<WriteResult>): Promise<WriteResult> {
    try {
      return await write()
    } catch (error: unknown) {
      if (error instanceof SessionQueryError) throw error
      throw new SessionQueryError(
        `session-search reconciliation failed: ${errorMessage(error)}`,
        'SESSION_QUERY_INDEX_FAILED',
        { cause: error },
      )
    }
  }

  /**
   * Index one inspected persisted revision in its own transaction, so an
   * aborted search keeps every session it already read.
   */
  private async _commitPersistedSession(
    entry: ObservedSession,
    revision: SessionPersistenceRevision,
  ): Promise<IndexedPersistedRow> {
    const { generation, deletedShare } = await this._write(() => this._requireIndex().commit(entry, revision))
    this._globalGeneration += 1
    this._scheduleCompaction(deletedShare)
    return { id: entry.header.id, revision, generation }
  }

  /** Warn once per revision that a stored session's log failed validation and stays out of search. */
  private _reportCorrupt(id: SessionId, revision: string, error: unknown): void {
    if (this._reportedCorrupt.get(id) === revision) return
    this._reportedCorrupt.set(id, revision)
    this.ctx.logger.warn(`session-query-sqlite: stored session "${id}" is left out of search until its log validates: ${errorMessage(error)}`)
  }

  private async _observeStable(
    indexed: Map<SessionId, IndexedPersistedRow>,
    liveIndexed: ReadonlyMap<SessionId, IndexedLiveRow>,
    signal: AbortSignal | undefined,
  ): Promise<Observation> {
    for (let attempt = 0; attempt < STABLE_OBSERVATION_ATTEMPTS; attempt += 1) {
      assertNotAborted(signal)
      const persistenceBinding = this._persistenceBinding
      const persistence = persistenceBinding.service
      const initiallyLive = new Set(this.ctx.sessions.list().map(session => session.id))
      let persisted = new Map<SessionId, ObservedPersistedSession>()
      // Stored sessions whose log failed validation: left out of the index so one corrupt log cannot stop every
      // other session from being searchable.
      const corrupt = new Set<SessionId>()
      // Whether sessions changed while this attempt observed them. Rows are keyed by revision, so an attempt that saw
      // churn is still correct as of its first listing; the next reconcile picks up what changed after it.
      let churned = false
      let inspected = false
      if (persistence !== undefined) {
        try {
          const canReuseIndexed = this._lastPersistenceIdentity === undefined
            || this._lastPersistenceIdentity === persistenceBinding.identity
          const before = await persistence.listSnapshots(signal)
          assertNotAborted(signal)
          persisted = materializePersistenceSnapshots(before)
          for (const entry of persisted.values()) {
            if (canReuseIndexed && indexed.get(entry.header.id)?.revision === entry.revision) continue
            // Skip work already shadowed by a live owner. `inspect()` is
            // non-mutating, so an owner attaching after this check cannot cause
            // crash-repair side effects; the live-membership retry below makes
            // the returned observation live-preferred.
            if (initiallyLive.has(entry.header.id) || this.ctx.sessions.get(entry.header.id) !== undefined) continue
            assertNotAborted(signal)
            inspected = true
            let loaded
            try {
              loaded = await persistence.inspect(entry.header.id, signal)
            } catch (error: unknown) {
              if (!await isCorruptLog(error)) throw error
              this._reportCorrupt(entry.header.id, String(entry.revision), error)
              corrupt.add(entry.header.id)
              continue
            }
            assertNotAborted(signal)
            assertSessionHeadersCompatible(entry.header, loaded.meta)
            // Rows are keyed by revision, so a revision committed here stays
            // correct even if this observation later retries or aborts.
            indexed.set(entry.header.id, await this._commitPersistedSession(
              await observeSession(loaded.meta, loaded.inheritedEventCount, loaded.events),
              entry.revision,
            ))
          }
          assertNotAborted(signal)
          // Reading logs takes long enough for others to change; without a read, the listing above is the current state.
          if (inspected) {
            const after = materializePersistenceSnapshots(await persistence.listSnapshots(signal))
            assertNotAborted(signal)
            churned = !samePersistenceSnapshots(persisted, after)
          }
          if (this._persistenceBinding !== persistenceBinding) continue
          for (const id of corrupt) persisted.delete(id)
        } catch (error: unknown) {
          if (isAbort(error) || signal?.aborted) {
            throw new SessionQueryError('session-search aborted', 'SESSION_QUERY_ABORTED', {
              cause: error,
            })
          }
          if (this._persistenceBinding !== persistenceBinding) continue
          if (error instanceof SessionQueryError) throw error
          throw new SessionQueryError(
            `session-search persistence observation failed: ${errorMessage(error)}`,
            'SESSION_QUERY_PERSISTENCE_FAILED',
            { cause: error },
          )
        }
      }
      const live = new Map<SessionId, ObservedLiveSession>()
      for (const session of this.ctx.sessions.list()) {
        const observed = await observeLive(session, liveIndexed.get(session.id))
        const durable = persisted.get(session.id)
        if (durable !== undefined) assertSessionHeadersCompatible(observed.header, durable.header)
        live.set(session.id, observed)
      }
      churned ||= !sameSessionIds(initiallyLive, live)
      // A Host serving many accounts writes sessions continuously, so churn on the last attempt returns this
      // observation instead of failing the search.
      if (churned && attempt + 1 < STABLE_OBSERVATION_ATTEMPTS) continue
      return { persistenceBinding, persisted, live }
    }
    throw new SessionQueryError(
      'session-search persistence binding did not settle after one retry',
      'SESSION_QUERY_PERSISTENCE_FAILED',
    )
  }

  private _querySessions(
    request: NormalizedSessionRequest,
    offset: number,
    persistenceBinding: PersistenceBinding,
  ): Promise<SearchRow[]> {
    const sessionWhere = buildSessionWhere(request.sessionFilters)
    const eventWhere = buildEventWhere(request.eventFilters)
    assertFts5OuterPredicateCount(sessionWhere.predicateCount + eventWhere.predicateCount)
    const whereParams = [...sessionWhere.params, ...eventWhere.params]
    const where = [sessionWhere.sql, eventWhere.sql].filter(Boolean).join(' AND ')
    // The visibility flag twice, the limit, and the offset.
    assertPortableBindingCount(4 + whereParams.length)
    return this._requireIndex().search({
      query: request.query,
      persistenceVisible: persistenceBinding.service !== undefined,
      where,
      whereParams,
      scope: ownerScope(request.sessionFilters),
      partitionBySession: true,
      limit: request.limit,
      offset,
    })
  }

  private _queryEvents(
    request: NormalizedEventRequest,
    offset: number,
    persistenceBinding: PersistenceBinding,
  ): Promise<SearchRow[]> {
    const eventWhere = buildEventWhere(request.filters)
    assertFts5OuterPredicateCount(1 + eventWhere.predicateCount)
    const whereParams = [request.sessionId, ...eventWhere.params]
    const where = ['session_id = ?', eventWhere.sql].filter(Boolean).join(' AND ')
    // The visibility flag twice, the limit, and the offset.
    assertPortableBindingCount(4 + whereParams.length)
    return this._requireIndex().search({
      query: request.query,
      persistenceVisible: persistenceBinding.service !== undefined,
      where,
      whereParams,
      scope: { kind: 'session', sessionId: request.sessionId },
      partitionBySession: false,
      limit: request.limit,
      offset,
    })
  }

  private async _targetObservation(
    sessionId: SessionId,
    persistenceBinding: PersistenceBinding,
  ): Promise<{ header: SessionHeader; generation: string }> {
    const row = await this._requireIndex().target(sessionId, persistenceBinding.service !== undefined)
    if (row === undefined) {
      throw new SessionQueryError(
        `session "${sessionId}" not found`,
        'SESSION_QUERY_SESSION_NOT_FOUND',
      )
    }
    return {
      header: rowHeader(row),
      generation: row.source === 'live'
        ? `live:${row.generation}`
        : `persisted:${this._persistenceEpoch}:${row.generation}`,
    }
  }

  private _sessionHit(row: SearchRow): SessionSearchHit {
    return {
      header: rowHeader(row),
      live: row.live === 1,
      persisted: row.persisted === 1,
      bestMatch: this._eventHit(row),
    }
  }

  private _eventHit(row: SearchRow): SessionEventSearchHit {
    return {
      sessionId: row.session_id as SessionId,
      seq: SessionSeq(row.seq),
      type: row.type as SessionEventSearchHit['type'],
      time: row.time,
      surface: row.surface as SessionEventSearchHit['surface'],
      snippet: row.snippet,
    }
  }

  /**
   * Start a background compaction once deletions since the last one reach the configured share of the index.
   * @param deletedShare - the share the last write left.
   */
  private _scheduleCompaction(deletedShare: number): void {
    const share = this.config.compactAfterDeletedShare
    if (share === 0 || this._compacting || this._isClosed()) return
    if (deletedShare === 0 || deletedShare < share) return
    this._compacting = true
    void this._compact().finally(() => { this._compacting = false })
  }

  /**
   * Merge the persisted full-text segments in bounded steps until FTS5 reports nothing left to merge, then reset the
   * deletion count. Each step is its own serialized operation, so searches run in between. Closing the index ends the
   * run; a failed step ends it with the count kept, so the next index write that deletes documents starts it again.
   */
  private async _compact(): Promise<void> {
    try {
      for (;;) {
        const done = await this._serialized(undefined, async () => {
          await this._ensureReady(undefined)
          return this._requireIndex().mergeStep()
        })
        if (done) return
      }
    } catch (error: unknown) {
      if (this._isClosed()) return
      this.ctx.logger.warn(`session-query-sqlite: index compaction stopped; the next deleting write retries: ${errorMessage(error)}`)
    }
  }

  private _requireIndex(): IndexWorker {
    // Undefined only between the worker stopping and the next operation opening the index again.
    if (this._index === undefined) throw indexClosed()
    return this._index
  }

  private _isClosed(): boolean {
    return this._closed
  }
}

/**
 * The first owner or owner-or-project filter of a session search, as a candidate scope. Filters are ANDed, so any one
 * such filter admits a superset of the result.
 *
 * @param filters - the request's logical-session filters.
 * @returns the scope, or `undefined` when the search names no owner.
 */
function ownerScope(filters: readonly SessionResultFilter[]): CandidateScope | undefined {
  for (const filter of filters) {
    if (filter.kind === 'owner') return { kind: 'owners', owners: filter.values, projects: [] }
    if (filter.kind === 'owner-or-project') return { kind: 'owners', owners: filter.owners, projects: filter.projects }
  }
  return undefined
}

/**
 * Observe one live log against its indexed row.
 *
 * Events are frozen and the log only grows, so a row with the same identity
 * stamp needs only the events after its `indexed_seq`; surfaces are still
 * reclassified over the whole log because a later event can shadow earlier ones.
 * @param session - live session being observed.
 * @param indexed - this session's indexed row, if any.
 * @returns the documents to add and, for an append, the current surface of every seq.
 */
async function observeLive(session: Session, indexed: IndexedLiveRow | undefined): Promise<ObservedLiveSession> {
  const fingerprint = liveStamp(session)
  const seq = session.seq
  const base = {
    header: structuredClone(session.header),
    inheritedEventCount: session.inheritedEventCount,
    fingerprint,
    seq,
  }
  const appendFrom = indexed?.fingerprint === fingerprint && indexed.indexed_seq <= seq
    ? indexed.indexed_seq
    : undefined
  if (appendFrom === seq) return { ...base, documents: [], appendFrom }
  const events = session.snapshotEvents()
  if (appendFrom === undefined) {
    return { ...base, documents: await runInSlices(projectSessionEventSearchDocuments(session.id, events)) }
  }
  return {
    ...base,
    documents: await runInSlices(projectSessionEventSearchDocuments(session.id, events, appendFrom)),
    appendFrom,
    surfaces: new Map(buildSessionEventRecords(session.id, events).map(record => [record.seq, record.surface])),
  }
}

/**
 * Identity of one live log apart from its length.
 *
 * The header and inherited cut fix every event already in the log; only
 * appends follow, so the indexed row with this stamp stays valid up to its
 * `indexed_seq`.
 * @param session - live session being observed.
 * @returns a stamp stored as the live row's fingerprint.
 */
function liveStamp(session: Session): string {
  return createHash('sha256')
    .update(JSON.stringify(session.header))
    .update('\0')
    .update(String(session.inheritedEventCount))
    .digest('base64url')
}

/**
 * Build the persisted index body for one inspected log. Inspection returns
 * immutable events, and only the derived document text is retained.
 */
async function observeSession(
  header: SessionHeader,
  inheritedEventCount: SessionLogOffset,
  events: readonly SessionEvent[],
): Promise<ObservedSession> {
  return {
    header: structuredClone(header),
    inheritedEventCount,
    documents: await runInSlices(projectSessionEventSearchDocuments(header.id, events)),
  }
}

function materializePersistenceSnapshots(
  snapshots: readonly SessionPersistenceSnapshot[],
): Map<SessionId, ObservedPersistedSession> {
  if (!isRuntimeArray(snapshots)) throw new Error('persistence snapshots must be an array')
  const result = new Map<SessionId, ObservedPersistedSession>()
  for (const snapshot of snapshots) {
    if (typeof snapshot.revision !== 'string') {
      throw new Error('persistence snapshot revision must be a string')
    }
    const header = structuredClone(snapshot.header)
    if (result.has(header.id)) {
      throw new Error(`persistence listed duplicate session "${header.id}"`)
    }
    result.set(header.id, { header, revision: snapshot.revision })
  }
  return result
}

function samePersistenceSnapshots(
  before: ReadonlyMap<SessionId, ObservedPersistedSession>,
  after: ReadonlyMap<SessionId, ObservedPersistedSession>,
): boolean {
  if (before.size !== after.size) return false
  for (const [id, first] of before) {
    const second = after.get(id)
    if (
      second === undefined
      || first.revision !== second.revision
      || !sameHeader(first.header, second.header)
    ) return false
  }
  return true
}

function sameSessionIds(
  before: ReadonlySet<SessionId>,
  after: ReadonlyMap<SessionId, ObservedSession>,
): boolean {
  if (before.size !== after.size) return false
  for (const id of before) {
    if (!after.has(id)) return false
  }
  return true
}

function sameHeader(a: SessionHeader, b: SessionHeader): boolean {
  return a.version === b.version
    && a.id === b.id
    && a.createdAt === b.createdAt
    && a.cwd === b.cwd
    && a.parentSession === b.parentSession
    && a.isSeeded === b.isSeeded
    && (a.delegationDepth ?? 0) === (b.delegationDepth ?? 0)
    && a.agentPreset === b.agentPreset
    && a.owner === b.owner
    && a.project === b.project
}

function rowHeader(row: SessionHeaderRow): SessionHeader {
  return {
    version: row.version,
    id: row.session_id as SessionId,
    createdAt: row.created_at,
    ...row.cwd === null ? {} : { cwd: row.cwd },
    ...row.parent_session === null ? {} : { parentSession: row.parent_session as SessionId },
    isSeeded: row.seed_length !== null,
    ...row.delegation_depth === null ? {} : { delegationDepth: row.delegation_depth },
    ...row.agent_preset === null ? {} : { agentPreset: row.agent_preset },
    ...row.owner === null ? {} : { owner: row.owner },
    ...row.project === null ? {} : { project: row.project },
  }
}

function page<Row, Item>(
  rows: readonly Row[],
  limit: number,
  convert: (row: Row) => Item,
  nextCursor: (offset: number) => SessionSearchCursorValue,
  offset: number,
): SessionSearchPage<Item> {
  const hasMore = rows.length > limit
  return {
    items: rows.slice(0, limit).map(convert),
    ...hasMore ? { nextCursor: nextCursor(offset + limit) } : {},
  }
}

function encodeCursor(payload: CursorPayload): SessionSearchCursorValue {
  return SessionSearchCursor(Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url'))
}

function decodeCursor(
  cursor: SessionSearchCursorValue,
  instance: string,
  scope: CursorPayload['scope'],
  fingerprint: string,
  generation: string,
): number {
  let decoded: Partial<CursorPayload>
  try {
    decoded = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as Partial<CursorPayload>
  } catch (error: unknown) {
    throw invalidCursor(error)
  }
  if (
    decoded.version !== 1
    || decoded.instance !== instance
    || decoded.scope !== scope
    || decoded.fingerprint !== fingerprint
    || !Number.isSafeInteger(decoded.offset)
    || decoded.offset === undefined
    || decoded.offset < 0
  ) {
    throw invalidCursor(new Error('cursor does not belong to this normalized request'))
  }
  if (decoded.generation !== generation) {
    throw new SessionQueryError(
      'session-search cursor is stale because its relevant corpus changed',
      'SESSION_QUERY_STALE_CURSOR',
    )
  }
  return decoded.offset
}

function invalidCursor(cause: unknown): SessionQueryError {
  return new SessionQueryError(
    'session-search cursor is invalid',
    'SESSION_QUERY_INVALID_CURSOR',
    { cause },
  )
}

function resolveConfig(config: Config): ResolvedConfig {
  const resolved: ResolvedConfig = {
    path: config.path,
    openAt: config.openAt ?? 'startup',
    ...config.warmAfter === undefined ? {} : { warmAfter: config.warmAfter },
    journalMode: config.journalMode ?? 'wal',
    busyTimeout: config.busyTimeout ?? SESSION_QUERY_SQLITE_BUSY_TIMEOUT,
    defaultLimit: config.defaultLimit ?? SESSION_QUERY_SQLITE_DEFAULT_LIMIT,
    maxLimit: config.maxLimit ?? SESSION_QUERY_SQLITE_MAX_LIMIT,
    snippetChars: config.snippetChars ?? SESSION_QUERY_SQLITE_SNIPPET_CHARS,
    prefixMinChars: config.prefixMinChars ?? SESSION_QUERY_SQLITE_PREFIX_MIN_CHARS,
    readWindowMax: config.readWindowMax ?? SESSION_QUERY_READ_WINDOW_MAX,
    persistedInspectConcurrency: config.persistedInspectConcurrency
      ?? SESSION_QUERY_DEFAULT_PERSISTED_INSPECT_CONCURRENCY,
    compactAfterDeletedShare: config.compactAfterDeletedShare ?? SESSION_QUERY_SQLITE_COMPACT_AFTER_DELETED_SHARE,
  }
  if (typeof resolved.path !== 'string' || resolved.path.trim().length === 0) {
    throw invalidConfig('path must not be blank')
  }
  const openPhases: readonly string[] = ['startup', 'first-search', 'never']
  if (!openPhases.includes(resolved.openAt)) throw invalidConfig('openAt is not supported')
  assertPageLimit('defaultLimit', resolved.defaultLimit)
  assertPageLimit('maxLimit', resolved.maxLimit)
  assertPositiveInteger('snippetChars', resolved.snippetChars)
  if (resolved.warmAfter !== undefined && (!Number.isSafeInteger(resolved.warmAfter) || resolved.warmAfter < 0)) {
    throw invalidConfig('warmAfter must be a non-negative integer')
  }
  if (!Number.isSafeInteger(resolved.busyTimeout) || resolved.busyTimeout < 0) {
    throw invalidConfig('busyTimeout must be a non-negative integer')
  }
  if (!Number.isInteger(resolved.prefixMinChars) || resolved.prefixMinChars < 0) {
    throw invalidConfig('prefixMinChars must be a non-negative integer')
  }
  if (!Number.isInteger(resolved.readWindowMax) || resolved.readWindowMax < 0) {
    throw invalidConfig('readWindowMax must be a non-negative integer')
  }
  if (
    !Number.isSafeInteger(resolved.persistedInspectConcurrency)
    || resolved.persistedInspectConcurrency < 1
  ) {
    throw invalidConfig('persistedInspectConcurrency must be a positive safe integer')
  }
  if (!Number.isFinite(resolved.compactAfterDeletedShare) || resolved.compactAfterDeletedShare < 0) {
    throw invalidConfig('compactAfterDeletedShare must be a non-negative number')
  }
  if (resolved.defaultLimit > resolved.maxLimit) {
    throw invalidConfig('defaultLimit must be less than or equal to maxLimit')
  }
  const journalModes: readonly string[] = ['wal', 'delete', 'truncate', 'persist']
  if (!journalModes.includes(resolved.journalMode)) throw invalidConfig('journalMode is not supported')
  return resolved
}

function assertPositiveInteger(name: string, value: number): void {
  if (!Number.isInteger(value) || value < 1) throw invalidConfig(`${name} must be a positive integer`)
}

function assertPageLimit(name: string, value: number): void {
  if (!Number.isSafeInteger(value) || value < 1 || value > SQLITE_MAX_PAGE_LIMIT) {
    throw invalidConfig(`${name} must be an integer between 1 and ${SQLITE_MAX_PAGE_LIMIT}`)
  }
}

function invalidConfig(detail: string): SessionQueryError {
  return new SessionQueryError(
    `session-search SQLite config: ${detail}`,
    'SESSION_QUERY_INVALID_CONFIG',
  )
}

function indexClosed(): SessionQueryError {
  return new SessionQueryError('session-search SQLite index is closed', 'SESSION_QUERY_INDEX_FAILED')
}

function assertNotAborted(signal: AbortSignal | undefined): void {
  if (signal?.aborted) {
    throw new SessionQueryError('session-search aborted', 'SESSION_QUERY_ABORTED')
  }
}

function waitWithAbort<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (signal === undefined) return promise
  if (signal.aborted) return Promise.reject(new SessionQueryError('session-search aborted', 'SESSION_QUERY_ABORTED'))
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(new SessionQueryError('session-search aborted', 'SESSION_QUERY_ABORTED'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        reject(asError(error))
      },
    )
  })
}

function isAbort(error: unknown): boolean {
  return error instanceof SessionQueryError && error.code === 'SESSION_QUERY_ABORTED'
}

function asError(error: unknown): Error {
  return error instanceof Error
    ? error
    : new Error('session-search dependency rejected with a non-Error value', { cause: error })
}

/**
 * Whether a persistence read failed because the stored log does not validate. The persistence package is an
 * optional peer, so its error class loads only once a read has failed.
 */
async function isCorruptLog(error: unknown): Promise<boolean> {
  const { SessionPersistenceCorruptionError } = await import('@aeven/session-persistence')
  return error instanceof SessionPersistenceCorruptionError
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'unknown error'
}

function isRuntimeArray(value: unknown): boolean {
  return Array.isArray(value)
}

export default SqliteSessionQueryEngine
