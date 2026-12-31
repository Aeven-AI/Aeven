/** Provider-neutral vocabulary for long-term memory recall, capture, and inspection. */
import type { Branded } from '@aeven/brand'
import type { SessionId } from '@aeven/session/types'
import type { JsonValue } from '@aeven/util-values'

/** Provider-owned identity of one stored memory item: a trace, policy, world model, skill, or episode. */
export type MemoryItemId = Branded<'MemoryItemId'>

/** Provider-owned identity of one captured task episode. */
export type MemoryEpisodeId = Branded<'MemoryEpisodeId'>

/** Model route whose provider and model run a memory provider's auxiliary LLM calls for one session. */
export interface MemoryLlmRoute {
  readonly provider: string
  readonly model: string
  readonly reasoningEffort?: string
}

/** Session facts a provider partitions and attributes memory by. */
export interface MemoryScope {
  /** Account id of the signed-in user the session belongs to; memory is stored and read per owner. */
  readonly owner: string
  readonly sessionId: SessionId
  /** Working directory of the session, when it has one. */
  readonly cwd?: string
  /** Route for auxiliary LLM calls made on behalf of this session; absent means none is known yet. */
  readonly route?: MemoryLlmRoute
}

/**
 * What a memory is about, which decides where it is recalled. `person` and `project` memories come
 * from conversations; `world` is general knowledge about applications and environments; `experience`
 * is distilled know-how from earlier tasks.
 * - `person`: the user and the people the user tells about, recalled in every session of the owner.
 * - `project`: one workspace, recalled only in sessions of that workspace.
 * - `world` and `experience`: recalled in every session of the owner.
 */
export type MemoryDomain = 'person' | 'project' | 'world' | 'experience'

/** Kind of memory a recall hit refers to. */
export type MemoryHitKind = 'skill' | 'trace' | 'episode' | 'experience' | 'world-model'

/** One ranked recall result. */
export interface MemoryHit {
  readonly kind: MemoryHitKind
  readonly id: MemoryItemId
  readonly domain: MemoryDomain
  /** Provider retrieval tier, 1 (skills) through 3 (world models). */
  readonly tier: number
  readonly score: number
  readonly snippet: string
  /**
   * Epoch milliseconds the memory was recorded, when the provider knows it. Recall uses it to order
   * equally relevant memories and to retire a superseded statement in favour of the one that replaced it.
   * Absent for a memory with no recorded time, which then competes on score alone.
   */
  readonly recordedAt?: number
  /** Maturity of a learned procedure; absent for every other memory. */
  readonly procedureStatus?: ProcedureStatus
  /** How the memory entered the store, when the provider knows it; recall renders it beside the memory. */
  readonly origin?: MemoryOrigin
}

/**
 * How one memory entered the store. `conversation`: captured from a conversation with the user. `import`: saved in
 * bulk from a source the assistant read, such as an archive, a transcript of another assistant, or a document; it
 * states what that source said, which may be someone's assessment rather than a checked fact.
 */
export interface MemoryOrigin {
  readonly kind: 'conversation' | 'import'
  /** Epoch milliseconds the memory was saved; for an undated import this is the only time known. */
  readonly savedAt: number
}

/** Per-tier result limits for one recall. */
export interface MemoryRecallLimits {
  readonly skills: number
  readonly traces: number
  readonly worldModels: number
}

/** One bounded recall. */
export interface MemoryRecallRequest {
  readonly scope: MemoryScope
  /** Retrieval text: for a turn-start recall, the person's earlier messages followed by `request`. */
  readonly query: string
  /**
   * Turn-start only: the person's current message, which the relevance judgment reads whole and apart from
   * `context`; absent judges against `query`.
   */
  readonly request?: string
  /** Turn-start only: the person's earlier messages in the session, oldest first, already bounded. */
  readonly context?: string
  /**
   * Turn-start only: also offer the person's own memories from the last `hours` as candidates, at most `items`,
   * so a new session can know what the person is going through; they pass the same relevance judgment.
   */
  readonly recent?: {
    readonly hours: number
    readonly items: number
    /** Most memories offered from any one conversation, so one long conversation cannot crowd out the others. */
    readonly perSession: number
    /**
     * Offer them only when the relevance judgment finds the person sharing their life; the provider then judges
     * again with them. A failed second judgment keeps the first one's result.
     */
    readonly sharingOnly: boolean
  }
  /**
   * Turn-start only: the time the person's message names, such as yesterday. The person's own memories recorded from
   * `fromMs` up to `toMs`, at most the newest `items`, lead the hits oldest first, ahead of what retrieval found.
   */
  readonly period?: {
    readonly fromMs: number
    readonly toMs: number
    readonly items: number
  }
  /** `turn-start` recalls context for a new direct-user turn; `tool` serves an explicit model lookup. */
  readonly purpose: 'turn-start' | 'tool'
  /** Restrict results to memory captured from `scope.sessionId`. */
  readonly sessionOnly?: boolean
  /** Per-tier limits; absent uses the provider's configured limits. */
  readonly limits?: MemoryRecallLimits
  /**
   * Turn-start only: procedures the composition ships, set by the memory service from its registrations. A provider
   * offers them beside the owner's learned procedures, except one whose name a non-archived procedure of the owner
   * already uses, and delivers each as a hit with its `id` and `summary`.
   */
  readonly shipped?: readonly ShippedProcedure[]
  /**
   * Foreground budget in milliseconds: the provider resolves with `timedOut` instead of retrieving past it. A relevance
   * judgment that follows retrieval may finish past it by at most the provider's documented minimum judgment window.
   */
  readonly timeoutMs: number
  readonly signal: AbortSignal
}

/** Result of one recall: hits the scope may see, ranked best first. */
export interface MemoryRecall {
  /** Hits visible to the scope: project memories of other workspaces are never returned. */
  readonly hits: readonly MemoryHit[]
  /** True when the foreground budget elapsed before retrieval completed. */
  readonly timedOut: boolean
  /**
   * True when the relevance judgment did not run to completion and the hits are a mechanical fallback, or when
   * recall was skipped because the memory index is being rebuilt.
   */
  readonly degraded?: boolean
  /** Which lane the relevance judgment found the turn to be about: the person themselves, or a task. */
  readonly lead?: 'person' | 'task'
  /** The relevance judgment found the person telling how they feel or what is happening in their life. */
  readonly sharing?: boolean  /**
   * True when the provider is configured to deliver every candidate without a relevance judgment: the hits are what
   * retrieval found, in its order, and the model reading them decides which matter.
   */
  readonly unjudged?: boolean
}

/** One tool invocation observed during a captured turn. */
export interface MemoryToolCall {
  readonly callId: string
  readonly name: string
  /** JSON-normalized arguments, or the raw argument string when it was not valid JSON. */
  readonly input: unknown
  /** Text of the model-facing result; absent while the call has no result or the result has no text. */
  readonly output?: string
  /** Failure code when the call failed; absent on success or while the call has no result. */
  readonly errorCode?: string
  readonly startedAt?: number
  readonly endedAt?: number
}

/** Outcome evidence recorded during a turn; claims remain distinct from observed tool results. */
export interface MemoryOutcomeEvidence {
  /** Failed model requests for which a provider retry was scheduled. */
  readonly retryCodes: readonly string[]
  /** A direct-user correction, kept in the user's own words. */
  readonly correction?: string
  /** Assistant-reported verification and completed successful tool calls from the same turn; not a pass judgment. */
  readonly verification?: { readonly statement: string; readonly toolCallIds: readonly string[] }
  /** Objective of a goal durably marked complete during the turn. */
  readonly completedGoal?: string
}

/** One completed turn, assembled from the session log, for a provider to learn from. */
export interface MemoryTurn {
  readonly scope: MemoryScope
  readonly turn: number
  /** Direct-user text that entered the turn. */
  readonly userText: string
  readonly assistantText: string
  readonly reasoningText?: string
  readonly toolCalls: readonly MemoryToolCall[]
  readonly startedAt: number
  readonly endedAt: number
  /** `TurnEndReason.kind` of the logged `turn/end`. */
  readonly endReason: string
  /** Outcome evidence derived from committed session events. */
  readonly outcome?: MemoryOutcomeEvidence
}

/** Kind of memory item {@link MemoryProvider.detail} can read. */
export type MemoryDetailKind = 'trace' | 'policy' | 'world-model'

/** Bounded details of one memory item. */
export interface MemoryDetail {
  readonly kind: MemoryDetailKind
  readonly id: MemoryItemId
  readonly title: string
  readonly body: string
  /** Kind-specific facts, such as an episode id, a policy trigger, or a world-model version. */
  readonly facts: Readonly<Record<string, JsonValue>>
}

/** One trace in an episode timeline. */
export interface MemoryTimelineEntry {
  readonly id: MemoryItemId
  readonly time: number
  readonly userText: string
  readonly agentText: string
  readonly value?: number
  readonly tools: readonly { readonly name: string; readonly errorCode?: string }[]
}

/** One learned world or environment model. */
export interface MemoryEnvironment {
  readonly id: MemoryItemId
  readonly title: string
  readonly body: string
  readonly status: string
  readonly version: number
}

/** Lifecycle status of a crystallized skill. */
export type MemorySkillStatus = 'candidate' | 'active' | 'archived'

/** One crystallized skill. */
export interface MemorySkill {
  readonly id: MemoryItemId
  readonly name: string
  readonly status: MemorySkillStatus
  readonly guide: string
  readonly eta?: number
  readonly support?: number
  readonly gain?: number
}

/**
 * Maturity of a learned procedure. A `candidate` is stored but not recalled automatically; evidence from later
 * work promotes it to `active`; an `archived` one is kept for restoring but neither recalled nor merged into.
 */
export type ProcedureStatus = 'candidate' | 'active' | 'archived'

/** One stored memory of the scope's owner, as listed for inspection. */
export interface MemoryRecord {
  readonly id: MemoryItemId
  readonly domain: MemoryDomain
  readonly time: number
  /** Short fact the provider distilled from the exchange; empty until distillation finishes. */
  readonly summary: string
  readonly userText: string
  readonly agentText: string
  readonly sessionId: SessionId
  readonly episodeId: MemoryEpisodeId
  /** Whether the memory was captured from a conversation or saved by an import. */
  readonly origin: MemoryOrigin
  /** Status a learned procedure carries; undefined for other memories and for procedures stored without one. */
  readonly procedureStatus?: ProcedureStatus
  /** The procedure that replaced this archived revision of a learned procedure; undefined otherwise. */
  readonly replacedBy?: MemoryItemId
}

/** Page request for {@link MemoryProvider.list}. */
export interface MemoryListRequest {
  readonly owner: string
  /** Text filter; absent lists everything. */
  readonly query?: string
  /** Domains to list; absent lists every domain. */
  readonly domains?: readonly MemoryDomain[]
  /**
   * Session whose workspace limits project memory: project memory of any other workspace, and all project memory
   * when the session has no workspace, is left out, as recall leaves it out. The workspace is the one capture files
   * the session's memory under. Absent lists the project memory of every workspace.
   */
  readonly scope?: MemoryScope
  /**
   * List one record per conversation turn, the turn's trace that holds the person's message, instead of every trace;
   * `limit`, `offset`, and `total` then count turns. A turn whose traces hold no message is left out of the page.
   */
  readonly turns?: boolean
  /** Epoch milliseconds; only memories recorded at or after it are listed and counted. Not combined with `turns`. */
  readonly since?: number
  readonly limit: number
  readonly offset: number
  readonly signal: AbortSignal
}

/** One page of the owner's memories. */
export interface MemoryPage {
  readonly records: readonly MemoryRecord[]
  /** Number of memories matching the query across all pages. */
  readonly total: number
}

/**
 * One learned procedure: a memory whose text is `Learned procedure <name>: <description>`, a blank line, and the
 * Markdown procedure, and whose summary is `Learned procedure <name>: <condensed procedure>`.
 */
export interface LearnedProcedure {
  readonly id: MemoryItemId
  /** Kebab-case name of the kind of task the procedure does. */
  readonly name: string
  /** One line: what the procedure does and when to use it. */
  readonly description: string
  /** The condensed procedure memory recall delivers, without the leading prefix and name. */
  readonly summary: string
  /** The full Markdown procedure. */
  readonly content: string
  readonly domain: MemoryDomain
  readonly time: number
  /** Session whose work the procedure was learned from or saved in. */
  readonly sessionId: SessionId
  /** Maturity; a procedure stored without a status is a `candidate`. */
  readonly status: ProcedureStatus
  /** The procedure that replaced this one, when this one is an archived earlier revision. */
  readonly replacedBy?: MemoryItemId
}

/**
 * A procedure a composition ships for every owner: read-only, recalled like a learned procedure, and superseded for
 * an owner by a learned procedure with the same name.
 */
export interface ShippedProcedure {
  /** `shipped:<name>`; {@link MemoryProvider.detail} and the owner's write operations never receive it. */
  readonly id: MemoryItemId
  /** Kebab-case name of the kind of task the procedure does. */
  readonly name: string
  /** One line: what the procedure does and when to use it. */
  readonly description: string
  /** The condensed procedure recall delivers. */
  readonly summary: string
  /** The full Markdown procedure. */
  readonly content: string
  readonly domain: MemoryDomain
}

/** Request for the owner's learned procedures. */
export interface LearnedProceduresRequest {
  readonly owner: string
  /** Session whose workspace limits project procedures; see {@link MemoryListRequest.scope}. */
  readonly scope?: MemoryScope
  readonly signal: AbortSignal
}

/**
 * A yearly date the owner's memory records about the person or someone in their life: a birth, a wedding, a death,
 * or an anniversary. Recall renders today's and upcoming ones, and the time since `year`, on every new day.
 */
export interface MemoryDate {
  /** Month, 1 through 12. */
  readonly month: number
  /** Day of the month, 1 through 31. */
  readonly day: number
  /** Year of the original event, when the memory states one. */
  readonly year?: number
  /** True when the date is a birth or a birthday, so the time since `year` is that person's age. */
  readonly birth: boolean
  /** The memory text that states the date. */
  readonly text: string
  readonly id: MemoryItemId
}

/**
 * Lasting knowledge about the owner drawn from all of their person memories regardless of age, so that what a
 * close friend would always know reaches every conversation, not only what the turn's words retrieve.
 */
export interface MemoryProfile {
  /** Distilled profile of the person and the people in their life; absent until the first distillation finishes. */
  readonly text?: string
  /** Epoch milliseconds `text` was last updated. */
  readonly updatedAt?: number
  /** Every yearly date the memories record, one entry per distinct date. */
  readonly dates: readonly MemoryDate[]
}

/** Direction of a human judgment about one turn. */
export type MemoryFeedbackPolarity = 'positive' | 'negative'

/**
 * A long-term memory implementation registered on `ctx.memory`.
 *
 * Read operations are foreground work bounded by the caller's signal. `capture`
 * and `closeSession` are ordered per session: a close runs after every capture
 * already accepted for that session.
 */
export interface MemoryProvider {
  /** Stable provider identity, shown in diagnostics. */
  readonly id: string
  /**
   * Retrieve memory relevant to a query within the request's foreground budget.
   * @param request - query, scope, and foreground budget.
   * @returns ranked hits visible to the scope; a budget overrun resolves with `timedOut: true`.
   */
  recall(request: MemoryRecallRequest): Promise<MemoryRecall>
  /**
   * Read the owner's profile and recorded dates from all of their person memories. The stored profile is returned
   * at once; when person memories were recorded after it, the provider brings it up to date in the background on
   * the scope's route, so a later read returns the newer profile.
   * @param request - scope whose owner is profiled, and cancellation.
   * @returns the profile; its `text` is absent until the first distillation finishes.
   */
  profile(request: { readonly scope: MemoryScope; readonly signal: AbortSignal }): Promise<MemoryProfile>
  /**
   * Accept one completed turn for background learning; failures are the provider's to log.
   * @param turn - turn assembled from committed session events.
   */
  capture(turn: MemoryTurn): void
  /**
   * Set a learned procedure's maturity.
   * @param request - account id, the procedure's memory id, the new status, and for an `archived` revision the
   *   procedure that replaced it.
   * @returns true when a procedure of the owner was updated.
   */
  setProcedureStatus(request: {
    readonly owner: string
    readonly id: MemoryItemId
    readonly status: ProcedureStatus
    readonly replacedBy?: MemoryItemId
    readonly signal: AbortSignal
  }): Promise<boolean>
  /**
   * Domain one captured turn was filed under, read after that session's queued captures finish.
   * @param request - the session and its turn number.
   * @returns the turn's domain, or undefined when the turn was not captured, was not classified, or its session
   * was already released.
   */
  turnDomain(request: { readonly sessionId: SessionId; readonly turn: number }): Promise<MemoryDomain | undefined>
  /**
   * Release per-session provider state after the session's accepted captures finish.
   * @param sessionId - session that is no longer live.
   * @returns after the provider released the session.
   */
  closeSession(sessionId: SessionId): Promise<void>
  /**
   * Read one memory item.
   * @param request - scope, item kind, and id.
   * @returns the item, or undefined when the scope holds no such item.
   */
  detail(request: {
    readonly scope: MemoryScope
    readonly kind: MemoryDetailKind
    readonly id: MemoryItemId
    readonly signal: AbortSignal
  }): Promise<MemoryDetail | undefined>
  /**
   * Read the ordered traces of one episode.
   * @param request - scope, episode id, and maximum entry count.
   * @returns entries in capture order, at most `limit`.
   */
  timeline(request: {
    readonly scope: MemoryScope
    readonly episodeId: MemoryEpisodeId
    readonly limit: number
    readonly signal: AbortSignal
  }): Promise<readonly MemoryTimelineEntry[]>
  /**
   * List learned environment models.
   * @param request - scope, optional keyword filter, and maximum count.
   * @returns at most `limit` models.
   */
  environments(request: {
    readonly scope: MemoryScope
    readonly query?: string
    readonly limit: number
    readonly signal: AbortSignal
  }): Promise<readonly MemoryEnvironment[]>
  /**
   * List crystallized skills.
   * @param request - scope, optional status filter, and maximum count.
   * @returns at most `limit` skills.
   */
  skills(request: {
    readonly scope: MemoryScope
    readonly status?: MemorySkillStatus
    readonly limit: number
    readonly signal: AbortSignal
  }): Promise<readonly MemorySkill[]>
  /**
   * Load one skill and record that the session selected it for its current task.
   * @param request - scope, skill id, and the tool call that selected it.
   * @returns the skill, or undefined when the scope holds no such skill.
   */
  useSkill(request: {
    readonly scope: MemoryScope
    readonly id: MemoryItemId
    readonly callId: string
    readonly signal: AbortSignal
  }): Promise<MemorySkill | undefined>
  /**
   * List an owner's memories, newest first. Needs no session: the memory manager lists outside one.
   * With `domains`, the page, its offset, and `total` all count only memories in one of those domains.
   * @param request - account id, optional text query, optional domain filter, and page bounds.
   * @returns one page and the total match count.
   */
  list(request: MemoryListRequest): Promise<MemoryPage>
  /**
   * Store one memory: a fact the user explicitly asked to be remembered. A learned procedure is stored through
   * {@link MemoryProvider.rememberProcedure}.
   * @param request - scope, the text, and its domain: the user, the scope's project, an application or tool
   *   (`world`), or know-how from earlier tasks (`experience`).
   * @returns the stored memory's id, after it is durable.
   */
  remember(request: {
    readonly scope: MemoryScope
    readonly text: string
    readonly domain: MemoryDomain
    readonly signal: AbortSignal
  }): Promise<MemoryItemId>
  /**
   * Store one learned procedure whole, with its summary and status, in one write: either all of it is durable or
   * nothing is. The text is never shortened, and the summary, not the text, is what recall matches and shows.
   * @param request - scope, the procedure text (`Learned procedure <name>: <description>`, a blank line, and the
   *   Markdown procedure), its condensed summary, its domain, its status, and cancellation.
   * @returns the stored procedure's id, after it is durable.
   */
  rememberProcedure(request: {
    readonly scope: MemoryScope
    readonly text: string
    readonly summary: string
    readonly domain: MemoryDomain
    readonly status: ProcedureStatus
    readonly signal: AbortSignal
  }): Promise<MemoryItemId>
  /**
   * Import already-distilled facts verbatim, without per-fact language-model processing. A fact the owner's memory
   * already holds with the same text, or one repeated in the batch, is skipped, so importing a file again is safe.
   * Imported facts are marked as imported: a fact without `recordedAt` has no known age, so recall does not read
   * it as something that happened today.
   * @param request - owning scope, ordered facts with their original time when known, their domain, and cancellation.
   * @returns ids of the facts written, in input order, and how many were skipped, after every written fact is
   * durable; rejects without writing any fact on failure.
   */
  rememberMany(request: {
    readonly scope: MemoryScope
    readonly facts: readonly { readonly text: string; readonly recordedAt?: number }[]
    readonly domain: MemoryDomain
    readonly signal: AbortSignal
  }): Promise<{ readonly ids: readonly MemoryItemId[]; readonly skipped: number }>
  /**
   * Replace the summary of one of an owner's memories.
   * @param request - account id, memory id, and the corrected summary.
   * @returns the updated memory, or undefined when the owner has no such memory.
   */
  edit(request: {
    readonly owner: string
    readonly id: MemoryItemId
    readonly summary: string
    readonly signal: AbortSignal
  }): Promise<MemoryRecord | undefined>
  /**
   * Delete one of an owner's memories.
   * @param request - account id and memory id.
   * @returns true when a memory of this owner was deleted.
   */
  forget(request: { readonly owner: string; readonly id: MemoryItemId; readonly signal: AbortSignal }): Promise<boolean>
  /**
   * Delete everything the provider learned in one session of an owner: every memory recorded there, its episodes,
   * and the feedback and bookkeeping kept for them, after the session's pending captures finished, so nothing it
   * said is recalled again. Derived summaries that folded such memories in, such as the person profile, are rebuilt
   * from the memories that remain. Knowledge generalized across several sessions stays. Idempotent.
   * @param request - account id and the deleted session.
   * @returns how many memories were deleted.
   */
  forgetSession(request: { readonly owner: string; readonly sessionId: SessionId }): Promise<number>
  /**
   * Record a human judgment about one captured turn of the scope's session.
   * @param request - scope, turn number, polarity, and optional note.
   * @returns true when the turn's memory was found and the judgment recorded.
   */
  feedback(request: {
    readonly scope: MemoryScope
    readonly turn: number
    readonly polarity: MemoryFeedbackPolarity
    readonly note?: string
  }): Promise<boolean>
}
