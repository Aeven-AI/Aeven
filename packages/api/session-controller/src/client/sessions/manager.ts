// SessionManager: the instance cluster Map<SessionId, Session> (lazy-built, resident) + the frame
// dispatch entry + list state, constructed and held by ClientSessions (one per browser client).
// List data never enters zustand; React connects via subscribe/getListSnapshot.

import type { SubagentAddress, SubagentCatalog } from '@aeven/subagent/client'
import { SessionSeq, type SessionId, type SessionSeqCursor } from '@aeven/session/types'
import type { WorkspaceId } from '@aeven/workspace/types'
import type {
  SessionControlBaseline,
  SessionInputNotice,
  SessionControlFrame,
  SessionOpening,
  SessionQueuedItem,
  SessionSummary,
  SessionJob as JobView,
} from '../../types.ts'
import { mergeOrderedBaseline } from '../ordered-baseline.ts'
import { isRemoteFailure } from '@aeven/api-gateway/client'
import type { RemoteFailure, RemoteResult } from '@aeven/typert-protocol'
import type { SessionListEntry, TitledSessionSummary } from './lineage.ts'
import { flattenLineage } from './lineage.ts'
// Type-only merge edge: the title domain's client-namespace outlet declares
// the 'title' projection key this manager projects into list rows (and any
// useProjection('title') consumer reads). Zero value imports by construction.
import type {} from '@aeven/session-title/client'
import { Notifier } from './notifier.ts'
import { ProjectionValueStore } from './projection-store.ts'
import { PAGE_MESSAGES, Session } from './session.ts'
import type { SessionRemotes } from './remotes.ts'

/**
 * Projection keys a list row is drawn from: the row's title and its active-Schedule indicator. The first list
 * request asks for these alone, so the rows arrive without every value of every Session; the complete hints follow.
 */
/** Name the rows are kept under for the next visit. */
const KEPT_LIST = 'sessions'
const LIST_ROW_PROJECTIONS: readonly string[] = ['title', 'schedule', 'subagentTiming', 'tokenUsage']
/** Of {@link LIST_ROW_PROJECTIONS}, the keys a row draws for a Session that is not a subagent's. */
const ROOT_ROW_PROJECTIONS: readonly string[] = ['title', 'schedule']

function sessionSeqCursor(value: number): SessionSeqCursor {
  return value === -1 ? -1 : SessionSeq(value)
}

/**
 * List arrival lifecycle, orthogonal to the pull-activity `state` axis:
 * `pending` (no successful pull yet — an empty items array means "nothing
 * arrived", not "nothing exists") → `ready` (at least one pull landed).
 * Monotone: `ready` never steps back — later pull failures and reconnect
 * re-pulls ride the `state`/`error` axis, which is where failure is modeled
 * (no `error` phase here; that would duplicate `state`).
 */
export type SessionListPhase = 'pending' | 'ready'

/** Request-local content hit returned to sidebar search consumers. */
export interface SessionSearchResultItem {
  sessionId: SessionId
  /** Exact current-surface event containing the ranked match. */
  seq: SessionSeq
  snippet: string
}

/** Immutable session-list snapshot for useSessionList. */
export interface SessionListSnapshot {
  items: readonly SessionListEntry[]
  /** Selected Session id (validated against items; masked to undefined while its session is off the list). */
  current: SessionId | undefined
  /**
   * The selection restored from the previous page load, while the first list baseline is pending and `current`
   * therefore masks it; undefined once a baseline arrived or when the selection is already `current`.
   */
  restored: SessionId | undefined
  state: 'idle' | 'loading' | 'error'
  /** Arrival lifecycle (see {@link SessionListPhase}); `state` stays the pull-activity axis. */
  phase: SessionListPhase
  error: RemoteFailure | null
  subagentsByParent: Readonly<Record<SessionId, SubagentCatalogSnapshot>>
  /** Background jobs per session; an absent key is an empty set. */
  jobsBySession: Readonly<Record<SessionId, readonly JobView[]>>
  currentAddress: SubagentAddress | undefined
}

/** One parent-addressed durable catalog projected through the sessions snapshot. */
export type SubagentCatalogSnapshot = Omit<SubagentCatalog, 'parentAvailable'> & {
  /** Absent until the first successful catalog read. */
  readonly parentAvailable?: boolean
  state: 'loading' | 'ready' | 'error'
  error: RemoteFailure | null
}

function catalogAvailability(parentAvailable: boolean | undefined): {
  readonly parentAvailable?: boolean
} {
  return parentAvailable === undefined ? {} : { parentAvailable }
}

interface CatalogInflight {
  readonly promise: Promise<void>
  readonly expandableRows: Set<SessionId>
  readonly activityRows: Map<SessionId, 'running' | 'inactive'>
  /** Removal-time invalidation replayed over the response this request predates. */
  parentAvailableOverride: false | undefined
}

type SessionListMutation =
  | { kind: 'upsert'; summary: SessionSummary }
  | { kind: 'remove'; sessionId: SessionId }
  /** `at` is when this client saw the change: a blank Session's first turn counts as its latest activity from then. */
  | { kind: 'status'; sessionId: SessionId; running: boolean; at: number }
  | { kind: 'activity'; sessionId: SessionId; updatedAt: number }
  /**
   * Local first-send flip: the sender clears blank without waiting for a host frame, and `at`, the send time, becomes
   * the row's latest activity until the Host reports the logged message.
   */
  | { kind: 'engaged'; sessionId: SessionId; at: number }

/** Instance cluster + frame entry + the session list. */
export class SessionManager {
  private readonly sessions = new Map<SessionId, Session>()
  /** In-flight Session disposals remain here after instances leave `sessions`, so manager disposal can await quiescence. */
  private readonly sessionDisposals = new Set<Promise<void>>()
  /** Latest transient queues, retained independently of Session object materialization. */
  private readonly queues = new Map<SessionId, readonly SessionQueuedItem[]>()
  /**
   * Sessions that finished running while not selected — the sidebar's green
   * "done" reminder (manager-owned, survives connection generations; cleared
   * on select and session-removed, re-armed by the next completion).
   */
  private readonly completedNotifications = new Set<SessionId>()
  /** Last-observed running bits per session; the true→false edge here arms {@link completedNotifications}. */
  private readonly prevRunning = new Map<SessionId, boolean>()
  /** Per-session projection value stores, retained independently of instance arrival (the
   *  title-snapshot precedent, generalized): push frames land here whether or not the Session
   *  is instantiated (list rows read the 'title' key), and an instantiated Session adopts the
   *  same store so history-baseline seeding and frames converge on one row set. */
  private readonly projectionStores = new Map<SessionId, ProjectionValueStore>()
  private summaries: SessionSummary[] = []
  /** A listed subagent waiting for its parent's catalog before {@link select} selects it; a later selection supersedes it. */
  private pendingSelection: SessionId | undefined
  private listState: 'idle' | 'loading' | 'error' = 'idle'
  /** Arrival phase; the pending → ready edge fires on the first successful pull (see SessionListPhase). */
  private listPhase: SessionListPhase = 'pending'
  private listError: RemoteFailure | null = null
  private listInflight: Promise<void> | null = null
  /** The Host's revision of the complete list these rows were last read at; undefined before the first read. */
  private listRevision: string | undefined
  /** Opening reads started by {@link expectOpen} that no open has taken yet. */
  private readonly earlyOpenings = new Map<SessionId, Promise<RemoteResult<SessionOpening>>>()
  /** The background read of the opened Sessions' complete hints; one at a time. */
  private listHintsInflight: Promise<void> | null = null
  /** Opened Sessions whose complete hints the next background read fetches. */
  private readonly hintsWanted = new Set<SessionId>()
  /** Mutations arriving after a list request starts are replayed over its response. */
  private listMutations: SessionListMutation[] | null = null
  private readonly addresses = new Map<SessionId, SubagentAddress>()
  /** Failures not shown yet, by Session and then identity; each shows when its Session is the one on screen. */
  private readonly unshownFailures = new Map<SessionId, Map<string, SessionInputNotice>>()
  private readonly catalogs = new Map<SessionId, SubagentCatalogSnapshot>()
  private readonly catalogInflight = new Map<SessionId, CatalogInflight>()
  /** Catalog owners whose membership changed while a pull was in flight: one trailing refresh after it settles. */
  private readonly catalogStale = new Set<SessionId>()
  private readonly openCatalogs = new Set<SessionId>()
  private readonly catalogDebounce = new Map<SessionId, ReturnType<typeof setTimeout>>()
  /**
   * Background jobs per session, last-wins from Session Controller's control
   * stream. An empty set is stored as an absent key, so absence and `[]` are
   * one representation.
   */
  private readonly jobsBySession = new Map<SessionId, readonly JobView[]>()

  private selected: SessionId | undefined

  private listSnapshotCache: SessionListSnapshot
  /** Entry-identity cache (reference stability): list rebuilds reuse the previous entry
   *  object when every field matches — wire refreshes mint all-new summary objects, so identity
   *  must be recovered by value or every SessionListItem memo misses on every refresh. */
  private entryCache = new Map<SessionId, SessionListEntry>()
  private itemsCache: readonly SessionListEntry[] = []
  /** Each listed Session's row index in {@link itemsCache} and its summary, as the last full rebuild placed them. */
  private rowsById = new Map<SessionId, { readonly index: number; readonly summary: SessionSummary }>()
  /** Whether anything besides projection values changed since the last rebuild, which then rebuilds in full. */
  private listInputsChanged = true
  /** Sessions whose projection values changed since the last rebuild. */
  private readonly projectionsChanged = new Set<SessionId>()
  /** Last published catalog record; reused while every catalog keeps its identity. */
  private subagentsRecord: Readonly<Record<SessionId, SubagentCatalogSnapshot>> = {}
  /** Last published jobs record; reused while every job list keeps its identity. */
  private jobsRecord: Readonly<Record<SessionId, readonly JobView[]>> = {}
  private readonly notifier = new Notifier(() => {
    this.listSnapshotCache = this.buildListSnapshot()
  })

  /**
   * @param remote - generated Remote namespaces the Session cluster calls.
   * @param restoredSelection - persisted real-Session selection candidate.
   */
  constructor(
    private readonly remote: SessionRemotes,
    restoredSelection?: SessionId,
    restoredAddress?: SubagentAddress,
  ) {
    this.selected = restoredSelection
    if (restoredAddress !== undefined) this.addresses.set(restoredAddress.childSessionId, restoredAddress)
    this.listSnapshotCache = this.buildListSnapshot()
  }

  // ---- Selection ----

  /**
   * Select a listed Session or a retained catalog-addressed child. A listed subagent whose address this client has
   * not discovered yet, such as one a link opens in a fresh window, is selected once its parent's catalog names it:
   * the Host serves a subagent's history only through that direct-parent address.
   * @param sessionId - listed or catalog-addressed Session id.
   */
  select(sessionId: SessionId): void {
    const address = this.navigationAddress(sessionId)
    const parentSessionId = this.summaries.find(summary => summary.sessionId === sessionId)?.parentSessionId
    const listedChild = this.summaries.some(summary => summary.sessionId === sessionId && summary.origin === 'subagent')
    if (address === undefined && listedChild && parentSessionId !== undefined) {
      this.pendingSelection = sessionId
      void this.refreshSubagents(parentSessionId).then(() => {
        if (this.pendingSelection !== sessionId) return
        this.pendingSelection = undefined
        const found = this.navigationAddress(sessionId)
        if (found === undefined) this.selectAddressed(sessionId, undefined)
        else this.selectSubagent(found)
      })
      return
    }
    this.pendingSelection = undefined
    this.selectAddressed(sessionId, address)
  }

  /**
   * Select one Session with the address navigation found for it, or as an ordinary Session.
   * @param sessionId - the Session to select.
   * @param address - its direct-parent address, when it is a catalog-addressed child.
   */
  private selectAddressed(sessionId: SessionId, address: SubagentAddress | undefined): void {
    for (const expected of this.earlyOpenings.keys()) {
      if (expected !== sessionId || address !== undefined) this.earlyOpenings.delete(expected)
    }
    if (!this.summaries.some(summary => summary.sessionId === sessionId) && address === undefined) {
      throw new Error(`sessions.select: unknown session ${sessionId}`)
    }
    if (address !== undefined) this.addresses.set(sessionId, address)
    this.sessions.get(sessionId)?.configureSubagent(
      address,
      address === undefined
        ? undefined
        : this.catalogs.get(address.parentSessionId)?.parentAvailable,
    )
    this.selected = sessionId
    // Looking at the session consumes its completion reminder (dot clears).
    this.completedNotifications.delete(sessionId)
    void this.refreshSubagents(sessionId)
    this.listChanged('now')
    this.showFailure(sessionId)
  }

  /**
   * Select a healthy child through its durable direct-parent address.
   * @param address - catalog-derived parent and child ids.
   */
  selectSubagent(address: SubagentAddress): void {
    this.pendingSelection = undefined
    const catalog = this.catalogs.get(address.parentSessionId)
    const entry = catalog?.entries.find(candidate => candidate.id === address.childSessionId)
    if (entry === undefined || entry.kind !== 'child' || entry.mode !== address.mode) {
      throw new Error(`sessions.selectSubagent: ${address.childSessionId} is not a healthy catalog child`)
    }
    this.addresses.set(address.childSessionId, address)
    this.sessions.get(address.childSessionId)?.configureSubagent(address, catalog?.parentAvailable)
    this.selected = address.childSessionId
    this.completedNotifications.delete(address.childSessionId)
    void this.refreshSubagents(address.childSessionId)
    this.listChanged('now')
  }

  /** Clear the selection (the layout falls to the no-session view state). */
  clearSelection(): void {
    this.pendingSelection = undefined
    this.selected = undefined
    this.listChanged('now')
  }

  /**
   * Return the durable catalog address retained for one child.
   * @param sessionId - possible addressed child id.
   * @returns The direct-parent address, when navigation discovered one.
   */
  subagentAddress(sessionId: SessionId): SubagentAddress | undefined {
    return this.addresses.get(sessionId)
  }

  /**
   * Resolve an address for breadcrumb navigation without retaining transport authority.
   * @param sessionId - possible child id in an already-loaded catalog.
   * @returns A retained or catalog-derived direct-parent address.
   */
  navigationAddress(sessionId: SessionId): SubagentAddress | undefined {
    const retained = this.addresses.get(sessionId)
    if (retained !== undefined) return retained
    for (const [parentSessionId, catalog] of this.catalogs) {
      const child = catalog.entries.find(entry => entry.kind === 'child' && entry.id === sessionId)
      if (child?.kind === 'child') {
        return { parentSessionId, childSessionId: sessionId, mode: child.mode }
      }
    }
    return undefined
  }

  // ---- Instance management ----

  /**
   * Drop a session instance (scope-prune companion: instance
   * and scope share one lifecycle). The host session log is the durable
   * truth — a later get() lazily rebuilds and open() backfills history.
   * @param sessionId - the session to drop.
   */
  async drop(sessionId: SessionId): Promise<void> {
    const session = this.sessions.get(sessionId)
    this.sessions.delete(sessionId)
    if (session !== undefined) await this.startSessionDisposal(session)
  }

  /**
   * Stop owned timers and every remaining Session instance.
   * @returns when every Session Remote iterator has completed teardown.
   */
  async dispose(): Promise<void> {
    for (const timer of this.catalogDebounce.values()) clearTimeout(timer)
    this.catalogDebounce.clear()
    this.catalogStale.clear()
    this.openCatalogs.clear()
    const sessions = [...this.sessions.values()]
    this.sessions.clear()
    for (const session of sessions) void this.startSessionDisposal(session)
    await this.drainSessionDisposals()
  }

  private startSessionDisposal(session: Session): Promise<void> {
    const disposal = session.dispose()
    this.sessionDisposals.add(disposal)
    void disposal.then(
      () => { this.sessionDisposals.delete(disposal) },
      () => { this.sessionDisposals.delete(disposal) },
    )
    return disposal
  }

  private async drainSessionDisposals(): Promise<void> {
    while (this.sessionDisposals.size > 0) {
      await Promise.allSettled([...this.sessionDisposals])
    }
  }

  /**
   * Lazy build: return the existing instance or construct one (no auto-open —
   * open is triggered by the container's select callback).
   * @param sessionId - the session to get.
   * @returns the resident instance.
   */
  get(sessionId: SessionId): Session {
    let session = this.sessions.get(sessionId)
    if (session === undefined) {
      session = this.createSession(sessionId)
      this.sessions.set(sessionId, session)
      // A Session opened before the list arrived reads its hints with the list's own follow-up read.
      if (this.listPhase === 'ready') {
        this.hintsWanted.add(sessionId)
        void this.refreshListHints()
      }
      // Install the latest control baseline before the running-bit sync: a
      // not-running summary must sweep replayed queue
      // rows the same way a live status flip would (their retirement events dropped
      // while the session was uninstantiated).
      session.replaceControl(this.queues.get(sessionId) ?? [])
      // Sync the running and blank bits from the list snapshot into the new
      // instance (consistency when the list precedes open).
      const summary = this.summaries.find(s => s.sessionId === sessionId)
      if (summary !== undefined) {
        session.handleBlank(summary.blank)
        session.handleRunning(summary.running)
      } else {
        const address = this.addresses.get(sessionId)
        const child = address === undefined ? undefined : this.catalogs.get(address.parentSessionId)?.entries
          .find(entry => entry.kind === 'child' && entry.id === sessionId)
        if (child?.kind === 'child') {
          // A catalogued child exists only after its delegated session has
          // durable history, even though child rows do not carry `blank`.
          session.handleBlank(false)
          session.handleRunning(child.activity === 'running')
        }
      }
    }
    return session
  }

  private createSession(sessionId: SessionId): Session {
    const address = this.addresses.get(sessionId)
    const parentAvailable = address === undefined
      ? undefined
      : this.catalogs.get(address.parentSessionId)?.parentAvailable
    return new Session(sessionId, this.remote, {
      ...(address === undefined ? {} : {
        address,
        ...catalogAvailability(parentAvailable),
      }),
      // The sender's local first-send flip mirrors into the list row so the
      // session surfaces (lists filter on blank) before any host frame lands.
      onEngaged: (engaged) => {
        this.recordMutation({ kind: 'engaged', sessionId: engaged.sessionId, at: Date.now() })
      },
      projections: this.projectionStore(sessionId),
      earlyOpening: () => {
        const early = this.earlyOpenings.get(sessionId)
        this.earlyOpenings.delete(sessionId)
        return early
      },
    })
  }

  /**
   * Start reading the opening window of a Session expected to be selected, before the list that selection needs
   * has arrived. The Session's first open uses the answer; selecting any Session first discards the others'.
   * @param sessionId - an ordinary Session, as a page address names one.
   */
  expectOpen(sessionId: SessionId): void {
    // A Host of an earlier release has no such method.
    const session: { readonly opening?: SessionRemotes['session']['opening'] } = this.remote.session
    if (session.opening === undefined || this.earlyOpenings.has(sessionId) || this.sessions.has(sessionId)) return
    const read = this.remote.session.opening({
      address: { kind: 'session', sessionId },
      maxMessages: PAGE_MESSAGES,
    })
    // The stream that takes this read treats a failure as no answer; one nobody takes is dropped here.
    read.catch(() => undefined)
    this.earlyOpenings.set(sessionId, read)
  }

  /** Resident per-session projection store (create-on-demand; outlives instantiation). */
  private projectionStore(sessionId: SessionId): ProjectionValueStore {
    let store = this.projectionStores.get(sessionId)
    if (store === undefined) {
      store = new ProjectionValueStore()
      // List rows project off store values; any-key changes re-enter the
      // manager's rebuild channel at most once per frame, because running
      // Sessions (subagents included) push projection frames per committed event.
      // Only that Session's row changes, so the rebuild patches the row unless something else changed too.
      store.subscribeAny(() => {
        this.projectionsChanged.add(sessionId)
        this.notifier.markFrameDirty()
      })
      this.projectionStores.set(sessionId, store)
    }
    return store
  }

  /**
   * Stop a running direct child from its parent's catalog, then refresh that catalog so the row reports the stop.
   * @param address - catalog-derived parent and child ids with the child's mode.
   * @returns whether the Host admitted the stop.
   */
  async interruptSubagent(address: SubagentAddress): Promise<boolean> {
    const result = await this.remote.subagents.interruptByParent(
      address.childSessionId,
      address.parentSessionId,
      address.mode,
    )
    void this.refreshSubagents(address.parentSessionId)
    return result.ok
  }

  /**
   * Refresh one direct-child catalog, reusing its in-flight request.
   * @param parentSessionId - catalog owner.
   */
  refreshSubagents(parentSessionId: SessionId): Promise<void> {
    const existing = this.catalogInflight.get(parentSessionId)
    if (existing !== undefined) return existing.promise
    const previous = this.catalogs.get(parentSessionId)
    const expandableRows = new Set<SessionId>()
    const activityRows = new Map<SessionId, 'running' | 'inactive'>()
    this.catalogs.set(parentSessionId, {
      entries: previous?.entries ?? [],
      ...(previous?.parentAvailable === undefined
        ? {}
        : { parentAvailable: previous.parentAvailable }),
      state: 'loading',
      error: null,
    })
    this.listChanged('microtask')
    const operation = (async () => {
      try {
        const result = await this.remote.subagents.list(parentSessionId)
        if (result.ok) {
          const parentAvailable = this.catalogInflight.get(parentSessionId)?.parentAvailableOverride
            ?? result.value.parentAvailable
          this.catalogs.set(parentSessionId, {
            ...result.value,
            entries: this.withCatalogMutations(result.value.entries, expandableRows, activityRows),
            parentAvailable,
            state: 'ready',
            error: null,
          })
          for (const [childId, address] of this.addresses) {
            if (address.parentSessionId !== parentSessionId) continue
            this.sessions.get(childId)?.handleSubagentParentAvailable(parentAvailable)
          }
        } else {
          this.catalogs.set(parentSessionId, {
            entries: this.withCatalogMutations(
              previous?.entries ?? [], expandableRows, activityRows,
            ),
            ...catalogAvailability(
              this.catalogInflight.get(parentSessionId)?.parentAvailableOverride
                ?? previous?.parentAvailable,
            ),
            state: 'error',
            error: result.error,
          })
        }
      } catch (error: unknown) {
        if (!isRemoteFailure(error)) throw error
        this.catalogs.set(parentSessionId, {
          entries: this.withCatalogMutations(
            previous?.entries ?? [], expandableRows, activityRows,
          ),
          ...catalogAvailability(
            this.catalogInflight.get(parentSessionId)?.parentAvailableOverride
              ?? previous?.parentAvailable,
          ),
          state: 'error',
          error,
        })
      } finally {
        this.catalogInflight.delete(parentSessionId)
        // Re-arm the trailing pull before the dirty notify: the response the
        // caller observed predates the stale-marking change, so the follow-up
        // refresh is the only carrier of that change.
        if (this.catalogStale.delete(parentSessionId)) void this.refreshSubagents(parentSessionId)
        this.listChanged('microtask')
      }
    })()
    this.catalogInflight.set(parentSessionId, {
      promise: operation,
      expandableRows,
      activityRows,
      parentAvailableOverride: undefined,
    })
    return operation
  }

  /**
   * Mark whether a catalog menu is consuming live membership updates.
   * @param parentSessionId - catalog owner.
   * @param open - current menu state.
   */
  setSubagentCatalogOpen(parentSessionId: SessionId, open: boolean): void {
    if (open) {
      this.openCatalogs.add(parentSessionId)
      void this.refreshSubagents(parentSessionId)
    } else {
      this.openCatalogs.delete(parentSessionId)
      const timer = this.catalogDebounce.get(parentSessionId)
      if (timer !== undefined) {
        clearTimeout(timer)
        this.catalogDebounce.delete(parentSessionId)
      }
    }
  }

  // ---- List API ----

  /**
   * Full refresh via session.list (single-flight: an in-flight call is reused).
   * @param unlessCurrent - ask the Host to answer without rows when its list equals the one it last sent this
   * client. The read after a reconnect asks this: on a page load it follows the first read at once.
   * @returns once the read is applied or has failed.
   */
  refreshList(unlessCurrent = false): Promise<void> {
    if (this.listInflight !== null) return this.listInflight
    if (this.listPhase === 'pending') void this.recallList()
    this.listState = 'loading'
    this.listError = null
    const established = this.summaries
    const mutations: SessionListMutation[] = []
    this.listMutations = mutations
    this.listChanged('microtask')
    this.listInflight = (async () => {
      try {
        const held = unlessCurrent ? this.listRevision : undefined
        const result = await this.remote.session.list({
          projections: LIST_ROW_PROJECTIONS,
          rootProjections: ROOT_ROW_PROJECTIONS,
          ...held === undefined ? {} : { unlessRevision: held },
        })
        if (result.ok && result.value.unchanged === true) {
          // The Host's rows equal the ones this client last read; events since then are already applied here.
          this.listState = 'idle'
        } else if (result.ok) {
          this.listRevision = result.value.revision
          const baseline: SessionSummary[] = this.listPhase === 'pending'
            ? [...result.value.items]
            : withLatestActivity(
              mergeOrderedBaseline(established, result.value.items, summary => summary.sessionId),
              established,
            )
          // Seed first observations from the pull-time baseline BEFORE replaying
          // in-flight mutations, then reconcile the reminders after EVERY
          // replayed mutation: an edge that happens entirely between mutations
          // (baseline idle → running → idle) must still arm, which a single
          // sync on the folded result would collapse away.
          for (const s of baseline) {
            if (!this.prevRunning.has(s.sessionId)) this.prevRunning.set(s.sessionId, s.running)
          }
          let summaries = baseline
          if (mutations.length > 0) {
            // Observe the baseline itself once, so a replayed upsert, which reconciles only its own row, does not
            // hide a running edge the pull carried from the status frame that follows it.
            this.summaries = baseline
            this.syncCompletedNotifications()
          }
          for (const mutation of mutations) {
            summaries = applyMutation(summaries, mutation)
            this.summaries = summaries
            this.reconcileAfter(mutation)
          }
          this.summaries = summaries
          this.listState = 'idle'
          this.listPhase = 'ready'
          // Covers the empty-mutations pull (a plain baseline carries no edge).
          this.syncCompletedNotifications()
          // Push running/blank bits down to instantiated Sessions (the list is the authoritative summary source).
          for (const s of this.summaries) {
            const session = this.sessions.get(s.sessionId)
            if (session === undefined) continue
            session.handleBlank(s.blank)
            session.handleRunning(s.running)
          }
          // Seed each row's projection baseline into the per-session value
          // store (cold titles surface without opening the session). Per-key
          // apply, not seed(): the list block is a partial baseline — the
          // cold cache serves only version-matching keys — so an absent key
          // must not clear; higher-seq-wins still keeps a stale list block
          // from overwriting a newer push frame or tail baseline.
          this.seedListHints(result.value.items)
          for (const id of this.sessions.keys()) this.hintsWanted.add(id)
          void this.refreshListHints()
        } else {
          this.listState = 'error'
          this.listError = result.error
        }
      } catch (error) {
        if (!isRemoteFailure(error)) throw error
        this.listState = 'error'
        this.listError = error
      } finally {
        this.listMutations = null
        this.listInflight = null
        this.listChanged('microtask')
      }
    })()
    return this.listInflight
  }

  /** Show the rows of the last visit until the Host's arrive. Which of them run is known only then. */
  private async recallList(): Promise<void> {
    const kept = await this.remote.$kept?.read(KEPT_LIST) as readonly SessionSummary[] | undefined
    if (kept === undefined || this.listPhase !== 'pending') return
    let summaries = kept.map(summary => ({ ...summary, running: false }))
    for (const mutation of this.listMutations ?? []) summaries = applyMutation(summaries, mutation)
    this.summaries = summaries
    this.listPhase = 'ready'
    for (const summary of summaries) this.sessions.get(summary.sessionId)?.handleBlank(summary.blank)
    this.seedListHints(kept)
    this.listChanged('microtask')
  }

  /** Keep the rows, with the values they draw now, for the next visit. */
  private keepList(): void {
    if (this.listPhase !== 'ready') return
    this.remote.$kept?.write(KEPT_LIST, () => this.summaries.map((summary) => {
      const values = this.projectionStores.get(summary.sessionId)?.values() as Record<string, unknown> | undefined
      if (summary.projections === undefined || values === undefined) return summary
      const drawn = Object.fromEntries(LIST_ROW_PROJECTIONS.filter(key => values[key] !== undefined).map(key => [key, values[key]]))
      return { ...summary, projections: { ...summary.projections, values: { ...summary.projections.values, ...drawn } } }
    }))
  }

  /**
   * Seed each row's cached projection values into its per-session value store.
   * @param items - list rows carrying partial hints.
   */
  private seedListHints(items: readonly SessionSummary[]): void {
    for (const s of items) {
      const block = s.projections
      if (block === undefined) continue
      const store = this.projectionStore(s.sessionId)
      const values = block.values as Record<string, unknown>
      for (const key of Object.keys(values)) store.apply(key, values[key], sessionSeqCursor(block.asOfSeq))
    }
  }

  /**
   * Read the complete cached hints of the Sessions this client opened, so an opened Session has its values in its
   * store before its history baseline arrives; the rows carry only the keys they draw. Rows, order, and running state
   * stay as {@link refreshList} set them; a failure leaves the hints the rows carried, and the history baseline of an
   * opened Session supplies the rest. Sessions opened while a read runs are read next.
   */
  private refreshListHints(): Promise<void> {
    this.listHintsInflight ??= (async () => {
      try {
        while (this.hintsWanted.size > 0) {
          const sessions = [...this.hintsWanted]
          this.hintsWanted.clear()
          const result = await this.remote.session.list({ sessions })
          if (!result.ok) return
          this.seedListHints(result.value.items)
          this.listChanged('microtask')
        }
      } catch (error) {
        if (!isRemoteFailure(error)) throw error
      } finally {
        this.listHintsInflight = null
      }
    })()
    return this.listHintsInflight
  }

  /**
   * Search visible session message content without adding transient query
   * state to the list snapshot.
   * @param query - non-blank literal phrase.
   * @param signal - cancellation for superseded UI queries.
   * @returns the Host result or a folded transport error.
   */
  async search(
    query: string,
    signal: AbortSignal,
  ): Promise<RemoteResult<{ items: SessionSearchResultItem[]; hasMore: boolean }>> {
    const result = await this.remote.session.search({ query }, signal)
    if (!result.ok) return result
    return {
      ok: true,
      value: {
        items: [...result.value.items],
        hasMore: result.value.hasMore,
      },
    }
  }

  /**
   * Contract session.create; on success merge into summaries immediately (no
   * wait for the next refresh). A created session is blank by definition
   * (entity birth precedes the first message).
   * @param opts - target workspace or working directory, plus an optional caller-owned id and, in a workspace, whether a
   * shared project's Session stays private.
   * @returns the create result.
  */
  async create(
    opts: {
      workspaceId?: WorkspaceId
      cwd?: string
      sessionId?: SessionId
      private?: boolean
    } = {},
  ): Promise<RemoteResult<{ sessionId: SessionId }>> {
    const shared = opts.sessionId === undefined ? {} : { sessionId: opts.sessionId }
    const payload = opts.workspaceId !== undefined
      ? { workspaceId: opts.workspaceId, ...shared, ...(opts.private === true ? { private: true } : {}) }
      : { ...(opts.cwd === undefined ? {} : { cwd: opts.cwd }), ...shared }
    const result = await this.remote.session.create(payload)
    if (result.ok) {
      this.recordMutation({ kind: 'upsert', summary: {
        sessionId: result.value.sessionId, createdAt: Date.now(), updatedAt: Date.now(), running: false, blank: true,
        ...(opts.cwd !== undefined ? { cwd: opts.cwd } : {}),
      } })
    } else {
      const publishedSessionId = workspaceAttachSessionId(result.error)
      // Publication precedes attachment. The error's id is a real Session,
      // so expose it immediately as Ungrouped while the caller keeps the
      // prompt buffer and decides whether to retry attachment.
      if (publishedSessionId !== undefined) {
        this.recordMutation({ kind: 'upsert', summary: {
          sessionId: publishedSessionId,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          running: false,
          blank: true,
        } })
      }
    }
    return result
  }

  /**
   * Contract session.fork; on success merge the child into summaries
   * immediately (same synchronous-addressability guarantee as create). The
   * child carries the source's history, so it is never blank; lineage rides
   * parentSessionId so the list nests it under its source. A child published
   * before Workspace attachment fails is also reconciled into the list.
   * @param opts - source session and the optional seq anchoring the cut.
   * @returns the fork result (the child session id).
   */
  async fork(
    opts: { sessionId: SessionId; atSeq?: SessionSeq },
  ): Promise<RemoteResult<{ sessionId: SessionId }>> {
    const source = this.summaries.find(s => s.sessionId === opts.sessionId)
    const result = await this.remote.session.fork({
      sessionId: opts.sessionId,
      ...opts.atSeq === undefined ? {} : { atSeq: opts.atSeq },
    })
    const childId = result.ok
      ? result.value.sessionId
      : workspaceAttachSessionId(result.error)
    if (childId !== undefined) {
      this.recordMutation({ kind: 'upsert', summary: {
        sessionId: childId, createdAt: Date.now(), updatedAt: Date.now(), running: false, blank: false,
        parentSessionId: opts.sessionId,
        ...(source?.cwd !== undefined ? { cwd: source.cwd } : {}),
      } })
    }
    return result
  }

  /**
   * Contract session.move; on success swap the source summary for the
   * replacing Session so the list addresses it before the Host echoes land.
   * @param opts - source Session, target Workspace, and whether the replacement is the shared project's chat.
   * @returns the move result (the replacing Session id).
   */
  async move(
    opts: { sessionId: SessionId; workspaceId: WorkspaceId; shared?: true },
  ): Promise<RemoteResult<{ sessionId: SessionId }>> {
    const source = this.summaries.find(s => s.sessionId === opts.sessionId)
    const result = await this.remote.session.move({
      sessionId: opts.sessionId, workspaceId: opts.workspaceId, ...opts.shared === true ? { shared: true } : {},
    })
    if (result.ok) {
      const { cwd: _cwd, ...rest } = source
        ?? { sessionId: opts.sessionId, createdAt: Date.now(), updatedAt: Date.now(), running: false, blank: false }
      const shared = opts.shared === true ? { shared: true as const } : {}
      const summary = { ...rest, sessionId: result.value.sessionId, running: false, ...shared }
      this.recordMutation({ kind: 'upsert', summary })
      this.handleSessionRemoved(opts.sessionId)
    }
    return result
  }

  /**
   * Contract session.delete; on success drop the Session from the list at once rather than waiting for the Host's
   * removal echo.
   * @param sessionId - Session to delete.
   * @returns the delete result.
   */
  async delete(sessionId: SessionId): Promise<RemoteResult<{ deleted: true }>> {
    const result = await this.remote.session.delete({ sessionId })
    if (result.ok) this.handleSessionRemoved(sessionId)
    return result
  }

  /**
   * Contract session.trash; the Session stays in the list, and the Workspace state stream reports it in the Trash.
   * @param sessionId - Session to move to the Trash.
   * @returns the Trash result.
   */
  trash(sessionId: SessionId): Promise<RemoteResult<{ trashed: true }>> {
    return this.remote.session.trash({ sessionId })
  }

  /**
   * Contract session.restore; the Workspace state stream reports the Session listed again.
   * @param sessionId - Session to take out of the Trash.
   * @returns the restore result.
   */
  restore(sessionId: SessionId): Promise<RemoteResult<{ restored: true }>> {
    return this.remote.session.restore({ sessionId })
  }

  /**
   * Insert-or-enrich a locally synthesized summary: a new id prepends; an
   * existing entry only gains fields it lacks (the session-added frame and the
   * create() echo race — whichever lands second must fill the placeholder's
   * missing cwd/parentSessionId, never overwrite list-refresh data).
   */
  private mergeSummary(summary: SessionSummary): void {
    // Published per frame: a Host announces its whole catalog in one burst of events, each its own task, and a
    // publication per task rebuilds and renders the list once per Session.
    this.recordMutation({ kind: 'upsert', summary }, 'frame')
  }

  /**
   * Apply immediately and retain for replay when a list response is in flight.
   * @param mutation - the change to the list rows.
   * @param publish - when subscribers hear of it: in a microtask, or with the next frame.
   */
  private recordMutation(mutation: SessionListMutation, publish: 'microtask' | 'frame' = 'microtask'): void {
    this.listMutations?.push(mutation)
    const next = applyMutation(this.summaries, mutation)
    // A Host announces every Session of an account's catalog after it starts, most of which the list already holds
    // in full. Publishing an unchanged list rebuilt and rendered it once per announcement, which kept a page of a
    // thousand Sessions busy for seconds.
    if (next === this.summaries) return
    this.summaries = next
    this.reconcileAfter(mutation)
    this.listChanged(publish === 'frame' ? 'frame' : 'microtask')
  }

  /**
   * Reconcile completion reminders after one applied mutation, eagerly: a snapshot-build-time pass would miss
   * consecutive status frames.
   *
   * A mutation changes at most the one row it names, and every earlier change was reconciled when it applied, so only
   * that row is observed again. Scanning the whole list once per frame is quadratic in the size of a catalog.
   * @param mutation - the mutation `this.summaries` already reflects.
   */
  private reconcileAfter(mutation: SessionListMutation): void {
    const id = mutation.kind === 'upsert' ? mutation.summary.sessionId : mutation.sessionId
    const summary = this.summaries.find(candidate => candidate.sessionId === id)
    if (summary !== undefined) {
      this.observeRunning(summary)
      return
    }
    this.prevRunning.delete(id)
    this.completedNotifications.delete(id)
  }

  // ---- Subscription API (for useSessionList) ----

  /**
   * uSES subscription entry for useSessionList.
   * @param listener - change callback.
   * @returns the unsubscribe function.
   */
  subscribe(listener: () => void): () => void {
    return this.notifier.subscribe(listener)
  }

  /**
   * Cached list snapshot (rebuilt lazily when dirty with no listeners).
   * @returns the cached reference (stable until the next flush).
   */
  getListSnapshot(): SessionListSnapshot {
    this.notifier.ensureFresh()
    return this.listSnapshotCache
  }

  // ---- Live control and Host-event sinks ----

  /**
   * Apply a complete control baseline or one later replacement frame.
   * @param frame - baseline or live control replacement from Session Controller.
   */
  handleControlFrame(frame: SessionControlFrame): void {
    if (frame.type === 'baseline') {
      this.replaceControlBaseline(frame.value)
      return
    }
    if (frame.type === 'projection') {
      // The store's any-key channel schedules the list rebuild.
      this.projectionStore(frame.sessionId).apply(frame.key, frame.value, SessionSeq(frame.seq))
      return
    }
    if (frame.type === 'jobs') {
      if (frame.jobs.length === 0) this.jobsBySession.delete(frame.sessionId)
      else this.jobsBySession.set(frame.sessionId, frame.jobs)
      this.listChanged('microtask')
      return
    }
    this.queues.set(frame.sessionId, frame.items)
    this.sessions.get(frame.sessionId)?.handleControlFrame(frame)
  }

  private replaceControlBaseline(baseline: SessionControlBaseline): void {
    for (const notice of baseline.failures ?? []) this.handleInputFailed(notice)
    this.queues.clear()
    for (const [sessionId, items] of Object.entries(baseline.queues)) {
      this.queues.set(sessionId as SessionId, items)
    }

    this.jobsBySession.clear()
    for (const [sessionId, jobs] of Object.entries(baseline.jobs)) {
      if (jobs.length > 0) this.jobsBySession.set(sessionId as SessionId, jobs)
    }

    for (const [sessionId, block] of Object.entries(baseline.projections)) {
      const store = this.projectionStore(sessionId as SessionId)
      const asOfSeq = sessionSeqCursor(block.asOfSeq)
      store.truncate(asOfSeq)
      store.seed({ ...block, asOfSeq })
    }
    for (const [sessionId, session] of this.sessions) {
      session.replaceControl(this.queues.get(sessionId) ?? [])
    }
    this.listChanged('microtask')
  }

  /**
   * Apply one Session-list addition forwarded through `ctx.remote.$on`.
   * @param summary - current Host summary for the added Session.
   */
  handleSessionAdded(summary: SessionSummary): void {
    this.mergeSummary(summary)
    this.sessions.get(summary.sessionId)?.handleRestored()
    this.sessions.get(summary.sessionId)?.handleBlank(summary.blank)
    const projections = summary.projections
    if (projections !== undefined) {
      const store = this.projectionStore(summary.sessionId)
      for (const [key, value] of Object.entries(projections.values)) {
        store.apply(key, value, sessionSeqCursor(projections.asOfSeq))
      }
    }
    if (summary.origin === 'subagent' && summary.parentSessionId !== undefined) {
      this.markCatalogParentExpandable(summary.parentSessionId)
    }
    if (summary.parentSessionId !== undefined
      && (this.selected === summary.parentSessionId || this.openCatalogs.has(summary.parentSessionId))) {
      this.scheduleCatalogRefresh(summary.parentSessionId)
    }
  }

  /**
   * `api-session/reach` relay: which Sessions this account may see changed, as when it left or joined a shared project.
   * Reads the list again; a Session it no longer lists is removed, one it lists again takes input again, and each
   * listed Session reads again what the caller may do with it.
   * @returns once the list is read.
   */
  async handleReachChanged(): Promise<void> {
    // A read already in flight may have been answered before the change.
    await this.listInflight
    const before = new Set(this.summaries.map(summary => summary.sessionId))
    await this.refreshList()
    if (this.listState !== 'idle') return
    const after = new Set(this.summaries.map(summary => summary.sessionId))
    // The read already dropped the rows it no longer lists and reconciled the list once; only their state remains.
    const removed = new Set([...before].filter(sessionId => !after.has(sessionId)))
    for (const sessionId of removed) this.releaseSession(sessionId, this.addresses.has(sessionId))
    if (removed.size > 0) this.orphanChildren(removed)
    for (const sessionId of after) {
      const session = this.sessions.get(sessionId)
      if (!before.has(sessionId)) session?.handleRestored()
      session?.handleReachChanged()
    }
  }

  /**
   * Apply one Session removal forwarded through `ctx.remote.$on`.
   * @param sessionId - removed Session identity.
   */
  handleSessionRemoved(sessionId: SessionId): void {
    const summary = this.summaries.find(candidate => candidate.sessionId === sessionId)
    const durableSubagent = summary?.origin === 'subagent' || this.addresses.has(sessionId)
    this.recordMutation(durableSubagent
      ? { kind: 'status', sessionId, running: false, at: Date.now() }
      : { kind: 'remove', sessionId })
    this.releaseSession(sessionId, durableSubagent)
    this.orphanChildren(new Set([sessionId]))
  }

  /**
   * Release what this client holds for a Session that left the list, apart from its list row.
   * @param sessionId - the Session.
   * @param durableSubagent - whether it is a subagent whose log stays, which only stops running.
   */
  private releaseSession(sessionId: SessionId, durableSubagent: boolean): void {
    this.updateCatalogActivity(sessionId, false)
    if (durableSubagent) this.sessions.get(sessionId)?.handleRunning(false)
    else this.sessions.get(sessionId)?.handleRemoved()
    this.queues.delete(sessionId)
    this.jobsBySession.delete(sessionId)
    if (!durableSubagent) this.projectionStores.delete(sessionId)
    const inflightCatalog = this.catalogInflight.get(sessionId)
    if (inflightCatalog !== undefined) {
      inflightCatalog.parentAvailableOverride = false
      this.catalogStale.add(sessionId)
    }
    const ownedCatalog = this.catalogs.get(sessionId)
    if (ownedCatalog !== undefined && ownedCatalog.parentAvailable) {
      this.catalogs.set(sessionId, { ...ownedCatalog, parentAvailable: false })
    }
  }

  /**
   * Tell the subagents of removed Sessions that their parent is gone, in one pass over the known subagents.
   * @param parents - the removed Sessions.
   */
  private orphanChildren(parents: ReadonlySet<SessionId>): void {
    for (const [childId, address] of this.addresses) {
      if (parents.has(address.parentSessionId)) {
        this.sessions.get(childId)?.handleSubagentParentAvailable(false)
      }
    }
  }

  /**
   * Apply one live Agent running-state change.
   * @param sessionId - Session whose Agent state changed.
   * @param running - current Agent running state.
   */
  handleSessionStatus(sessionId: SessionId, running: boolean): void {
    this.recordMutation({ kind: 'status', sessionId, running, at: Date.now() })
    this.sessions.get(sessionId)?.handleRunning(running)
    this.updateCatalogActivity(sessionId, running)
  }

  /**
   * Advance Session-list activity from one user-authored durable message.
   * @param sessionId - Session whose activity changed.
   * @param updatedAt - durable message timestamp.
   */
  handleSessionActivity(sessionId: SessionId, updatedAt: number): void {
    this.recordMutation({ kind: 'activity', sessionId, updatedAt })
  }

  /**
   * Surface one live Agent failure on an already-materialized Session.
   * @param sessionId - Session whose Agent failed.
   * @param message - caller-visible failure description.
   */
  handleSessionError(sessionId: SessionId, message: string): void {
    this.sessions.get(sessionId)?.handleAgentError(message)
  }

  /**
   * `api-session/input-failed` relay, and the failures a connecting baseline lists.
   * @param notice - what was not applied and why.
   */
  handleInputFailed(notice: SessionInputNotice): void {
    const unshown = this.unshownFailures.get(notice.sessionId) ?? new Map<string, SessionInputNotice>()
    this.unshownFailures.set(notice.sessionId, unshown.set(notice.id, notice))
    this.showFailure(notice.sessionId)
  }

  /** Show the oldest waiting failure of the Session on screen, and have the Host forget it. */
  private showFailure(sessionId: SessionId): void {
    if (this.selected !== sessionId) return
    const unshown = this.unshownFailures.get(sessionId)
    const next = unshown?.values().next().value
    if (unshown === undefined || next === undefined) return
    unshown.delete(next.id)
    this.get(sessionId).handleInputFailed(next)
    void this.remote.session.dismissInput({ id: next.id })
  }

  /**
   * Repair one re-established Host-event generation with queryable baselines.
   * Opened Session follow streams resume independently through API Gateway.
   */
  handleConnected(): void {
    void this.refreshList(true)
    const selectedAddress = this.selected === undefined ? undefined : this.addresses.get(this.selected)
    if (selectedAddress !== undefined) void this.refreshSubagents(selectedAddress.parentSessionId)
    if (this.selected !== undefined) void this.refreshSubagents(this.selected)
    for (const parentSessionId of this.openCatalogs) void this.refreshSubagents(parentSessionId)
  }

  /** Debounce membership refetches while one parent catalog is selected or open. */
  private scheduleCatalogRefresh(parentSessionId: SessionId): void {
    if (this.catalogDebounce.has(parentSessionId)) return
    const timer = setTimeout(() => {
      this.catalogDebounce.delete(parentSessionId)
      // The in-flight response predates the membership frame that scheduled
      // this callback. Queue one post-settlement pull instead of treating an
      // ordinary overlapping read as evidence that catalog membership changed.
      if (this.catalogInflight.has(parentSessionId)) {
        this.catalogStale.add(parentSessionId)
        return
      }
      void this.refreshSubagents(parentSessionId)
    }, 50)
    this.catalogDebounce.set(parentSessionId, timer)
  }

  /** Apply one Agent-driver transition to loaded and in-flight catalogs. */
  private updateCatalogActivity(childSessionId: SessionId, running: boolean): void {
    const activity = running ? 'running' as const : 'inactive' as const
    for (const inflight of this.catalogInflight.values()) {
      inflight.activityRows.set(childSessionId, activity)
    }
    let changed = false
    for (const [parentSessionId, catalog] of this.catalogs) {
      if (!catalog.entries.some(entry =>
        entry.kind === 'child' && entry.id === childSessionId && entry.activity !== activity)) continue
      const entries = catalog.entries.map((entry) => {
        if (entry.kind !== 'child' || entry.id !== childSessionId) return entry
        return { ...entry, activity }
      })
      changed = true
      this.catalogs.set(parentSessionId, { ...catalog, entries })
    }
    if (changed) this.listChanged('microtask')
  }

  /** Preserve and project a positive expandability hint after one direct subagent publishes. */
  private markCatalogParentExpandable(parentSessionId: SessionId): void {
    this.applyCatalogParentExpandable(parentSessionId)
    for (const inflight of this.catalogInflight.values()) inflight.expandableRows.add(parentSessionId)
  }

  /** Apply one positive expandability hint to every loaded catalog containing that unique row id. */
  private applyCatalogParentExpandable(parentSessionId: SessionId): void {
    let changed = false
    for (const [catalogParentId, catalog] of this.catalogs) {
      if (!catalog.entries.some(entry =>
        entry.kind === 'child' && entry.id === parentSessionId && !entry.hasChildren)) continue
      const entries = catalog.entries.map((entry) => {
        if (entry.kind !== 'child' || entry.id !== parentSessionId || entry.hasChildren) return entry
        return { ...entry, hasChildren: true }
      })
      changed = true
      this.catalogs.set(catalogParentId, { ...catalog, entries })
    }
    if (changed) this.listChanged('microtask')
  }

  /** Fold request-local row mutations into one catalog result before publication. */
  private withCatalogMutations(
    entries: SubagentCatalog['entries'],
    expandableRows: ReadonlySet<SessionId>,
    activityRows: ReadonlyMap<SessionId, 'running' | 'inactive'>,
  ): SubagentCatalog['entries'] {
    return entries.map((entry) => {
      if (entry.kind !== 'child') return entry
      const activity = activityRows.get(entry.id)
      if (!expandableRows.has(entry.id) && activity === undefined) return entry
      return {
        ...entry,
        ...expandableRows.has(entry.id) ? { hasChildren: true } : {},
        ...activity === undefined ? {} : { activity },
      }
    })
  }

  /**
   * Reconcile completion reminders against the latest summaries, eagerly after
   * every mutation and pull (a snapshot-build-time pass would collapse
   * consecutive status frames into one observation). A running→idle edge of a
   * non-selected session arms its reminder; running disarms it; removal drops
   * it. First observation only records the running bit — sessions already
   * idle at load get no reminder.
   */
  private syncCompletedNotifications(): void {
    const seen = new Set<SessionId>()
    for (const s of this.summaries) {
      seen.add(s.sessionId)
      this.observeRunning(s)
    }
    for (const id of this.prevRunning.keys()) {
      if (!seen.has(id)) this.prevRunning.delete(id)
    }
    for (const id of this.completedNotifications) {
      if (!seen.has(id)) this.completedNotifications.delete(id)
    }
  }

  /**
   * Observe one listed row's running bit for {@link syncCompletedNotifications}.
   * @param summary - the row as `this.summaries` holds it now.
   */
  private observeRunning(summary: SessionSummary): void {
    const id = summary.sessionId
    const prev = this.prevRunning.get(id)
    this.prevRunning.set(id, summary.running)
    if (prev === undefined) return
    if (prev && !summary.running) {
      if (id !== this.selected) this.completedNotifications.add(id)
    } else if (summary.running) {
      this.completedNotifications.delete(id)
    }
  }

  /**
   * Publish a change to the list's inputs other than projection values.
   * @param when - `now` publishes synchronously, `frame` at most once per frame, `microtask` in a microtask.
   */
  private listChanged(when: 'now' | 'frame' | 'microtask'): void {
    this.listInputsChanged = true
    this.keepList()
    if (when === 'now') this.notifier.notifyNow()
    else if (when === 'frame') this.notifier.markFrameDirty()
    else this.notifier.markDirty()
  }

  /**
   * A listed summary with the title and projection values its Session's store holds now.
   * @param summary - the Host summary.
   * @returns the summary the list's rows are built from.
   */
  private titled(summary: SessionSummary): TitledSessionSummary {
    // List rows read the generic 'title' projection key (host-computed unit value; there is no dedicated title frame).
    const projectionStore = this.projectionStores.get(summary.sessionId)
    const title = projectionStore?.get('title')
    const projectionValues = projectionStore?.values()
    return {
      ...summary,
      ...(typeof title === 'string' && title !== '' ? { title } : {}),
      ...(projectionValues === undefined ? {} : { projectionValues }),
    }
  }

  /**
   * Reuse the previous entry when every field it shows is unchanged, so its row's memo holds.
   * @param entry - the freshly built entry.
   * @returns the previous entry, or `entry` now cached.
   */
  private stableEntry(entry: SessionListEntry): SessionListEntry {
    const prev = this.entryCache.get(entry.sessionId)
    if (
      prev !== undefined && prev.updatedAt === entry.updatedAt && prev.running === entry.running
      && prev.blank === entry.blank && prev.createdAt === entry.createdAt
      && prev.shared === entry.shared && prev.replica === entry.replica
      && prev.parentSessionId === entry.parentSessionId && prev.cwd === entry.cwd
      && prev.origin === entry.origin && prev.title === entry.title && prev.depth === entry.depth
      && prev.projectionValues === entry.projectionValues
      && prev.completed === entry.completed
    ) return prev
    this.entryCache.set(entry.sessionId, entry)
    return entry
  }

  /**
   * Replace the rows of Sessions whose projection values changed, keeping every other row, the order, and lineage.
   * @param previous - the snapshot the last rebuild published.
   * @param changed - the Sessions whose projection values changed.
   * @returns `previous` when no row changed, else a snapshot with the changed rows replaced.
   */
  private patchListSnapshot(previous: SessionListSnapshot, changed: readonly SessionId[]): SessionListSnapshot {
    let items: SessionListEntry[] | undefined
    for (const id of changed) {
      const row = this.rowsById.get(id)
      const current = row === undefined ? undefined : this.itemsCache[row.index]
      if (row === undefined || current === undefined) continue
      const entry = this.stableEntry({ ...this.titled(row.summary), completed: current.completed, depth: current.depth })
      if (entry === current) continue
      items ??= [...this.itemsCache]
      items[row.index] = entry
    }
    if (items === undefined) return previous
    this.itemsCache = items
    return { ...previous, items }
  }

  private buildListSnapshot(): SessionListSnapshot {
    const changed = [...this.projectionsChanged]
    this.projectionsChanged.clear()
    // Projection values never move a row or change its lineage, so a change of only those replaces the changed rows.
    if (!this.listInputsChanged) return this.patchListSnapshot(this.listSnapshotCache, changed)
    this.listInputsChanged = false
    const merged = this.summaries.map(summary => this.titled(summary))
    const fresh = flattenLineage(merged, this.completedNotifications)
    const items = fresh.map(entry => this.stableEntry(entry))
    const summaries = new Map(this.summaries.map(summary => [summary.sessionId, summary]))
    this.rowsById = new Map(items.flatMap((entry, index) => {
      const summary = summaries.get(entry.sessionId)
      return summary === undefined ? [] : [[entry.sessionId, { index, summary }] as const]
    }))
    const listed = new Set(items.map(entry => entry.sessionId))
    for (const id of this.entryCache.keys()) {
      if (!listed.has(id)) this.entryCache.delete(id)
    }
    const sameOrder = items.length === this.itemsCache.length && items.every((e, i) => e === this.itemsCache[i])
    if (!sameOrder) this.itemsCache = items
    this.subagentsRecord = sameRecord(this.subagentsRecord, this.catalogs)
    this.jobsRecord = sameRecord(this.jobsRecord, this.jobsBySession)
    const selected = this.selected
    const current = selected !== undefined
      && (items.some(item => item.sessionId === selected) || this.addresses.has(selected))
      ? selected
      : undefined
    return {
      items: this.itemsCache,
      current,
      restored: current === undefined && this.listPhase === 'pending' ? selected : undefined,
      state: this.listState,
      phase: this.listPhase,
      error: this.listError,
      subagentsByParent: this.subagentsRecord,
      jobsBySession: this.jobsRecord,
      currentAddress: current === undefined ? undefined : this.addresses.get(current),
    }
  }
}

/**
 * Reuse a published record while it still mirrors the map entry for entry.
 * @param previous - record published by the last rebuild.
 * @param source - current map.
 * @returns `previous` when every key maps to the same value, else a fresh record.
 */
function sameRecord<V>(
  previous: Readonly<Record<SessionId, V>>,
  source: ReadonlyMap<SessionId, V>,
): Readonly<Record<SessionId, V>> {
  const keys = Object.keys(previous)
  if (keys.length === source.size && keys.every(key => source.get(key as SessionId) === previous[key as SessionId])) {
    return previous
  }
  return Object.fromEntries(source)
}

/**
 * Keep each row's later last activity across a list refresh. The Host records a first turn's prompt only once the
 * turn's pre-step chain has run, so a refresh in that window would put a just-sent chat back at its creation time.
 * @param baseline - rows the Host listed, in display order.
 * @param established - rows this client held before the refresh.
 * @returns the baseline, with any later activity the client already held.
 */
function withLatestActivity(baseline: readonly SessionSummary[], established: readonly SessionSummary[]): SessionSummary[] {
  const held = new Map(established.map(summary => [summary.sessionId, summary.updatedAt]))
  return baseline.map((summary) => {
    const updatedAt = held.get(summary.sessionId)
    return updatedAt !== undefined && updatedAt > summary.updatedAt ? { ...summary, updatedAt } : summary
  })
}

/** Apply one list mutation without deriving display order. */
function applyMutation(summaries: SessionSummary[], mutation: SessionListMutation): SessionSummary[] {
  switch (mutation.kind) {
    case 'upsert': {
      const existing = summaries.find(summary => summary.sessionId === mutation.summary.sessionId)
      if (existing === undefined) return [mutation.summary, ...summaries]
      const filled: SessionSummary = {
        ...existing,
        // Blank only lowers: a stale true (session-added racing the local
        // first send) never re-hides an already-surfaced session.
        blank: existing.blank && mutation.summary.blank,
        // Last activity only advances: a catalog summary carries another device's newer prompt, while a summary
        // built before this client's first-send stamp must not move the row back.
        updatedAt: Math.max(existing.updatedAt, mutation.summary.updatedAt),
        ...(mutation.summary.replica ? { replica: true as const } : {}),
        ...(mutation.summary.shared ? { shared: true as const } : {}),
        ...(existing.cwd === undefined && mutation.summary.cwd !== undefined ? { cwd: mutation.summary.cwd } : {}),
        ...(existing.parentSessionId === undefined && mutation.summary.parentSessionId !== undefined
          ? { parentSessionId: mutation.summary.parentSessionId } : {}),
        ...(existing.origin === undefined && mutation.summary.origin !== undefined
          ? { origin: mutation.summary.origin } : {}),
      }
      if (filled.cwd === existing.cwd && filled.parentSessionId === existing.parentSessionId
        && filled.origin === existing.origin && filled.blank === existing.blank && filled.replica === existing.replica
        && filled.shared === existing.shared
        && filled.updatedAt === existing.updatedAt
      ) return summaries
      return summaries.map(summary => summary.sessionId === mutation.summary.sessionId ? filled : summary)
    }
    case 'remove': {
      const index = summaries.findIndex(summary => summary.sessionId === mutation.sessionId)
      return index === -1 ? summaries : summaries.toSpliced(index, 1)
    }
    case 'status':
      // running:true doubles as the cross-client blank flip (a blank session
      // never runs, so the first running frame proves a message landed). A
      // first input another device runs reaches this Host only when that
      // device's events import, so the flip also stamps the row's activity.
      return replaceRow(summaries, mutation.sessionId, summary =>
        summary.running !== mutation.running || (mutation.running && summary.blank)
          ? {
            ...summary,
            running: mutation.running,
            blank: summary.blank && !mutation.running,
            ...mutation.running && summary.blank ? { updatedAt: Math.max(summary.updatedAt, mutation.at) } : {},
          }
          : summary)
    case 'activity':
      return replaceRow(summaries, mutation.sessionId, summary => mutation.updatedAt > summary.updatedAt
        ? { ...summary, updatedAt: mutation.updatedAt }
        : summary)
    case 'engaged':
      return replaceRow(summaries, mutation.sessionId, summary => summary.blank
        ? { ...summary, blank: false, updatedAt: Math.max(summary.updatedAt, mutation.at) }
        : summary)
  }
}

/**
 * Replace one row by its update.
 * @param summaries - the list.
 * @param sessionId - the row to update.
 * @param update - the row's next value; returning the row itself leaves it unchanged.
 * @returns `summaries` itself when the row is absent or unchanged, else a copy with the row replaced.
 */
function replaceRow(
  summaries: SessionSummary[],
  sessionId: SessionId,
  update: (summary: SessionSummary) => SessionSummary,
): SessionSummary[] {
  const index = summaries.findIndex(summary => summary.sessionId === sessionId)
  const current = summaries[index]
  if (current === undefined) return summaries
  const next = update(current)
  return next === current ? summaries : summaries.with(index, next)
}

/** Temporary source-plane bridge while the Host contract and client project build independently. */
function workspaceAttachSessionId(error: RemoteFailure): SessionId | undefined {
  return error.code === 'session/workspace-attach-failed' ? error.details.sessionId : undefined
}
