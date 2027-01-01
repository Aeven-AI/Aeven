# Sessions

English | [中文](session.zh.md)

The in-memory, event-sourced model of [avn-session](../../packages/core/session). A `Session` is an **append-only log** of typed `SessionEvent`s — the single source of truth for an agent's whole interaction history. The LLM message history is *derived* from the log, never stored separately; replay is re-derivation from the same events. How the log is made **durable** (the persistence seam, backends, crash recovery) is the sibling concern on [persistence.md](persistence.md).

Source: [`packages/core/session/src/types.ts`](../../packages/core/session/src/types.ts)

## `SessionEventMap` — the event vocabulary

The append-only event types. Merge-extensible: a plugin declares extra event types via declaration merging — e.g. the [compaction seam](compaction.md) adds `compaction/start` / `compaction/summary` / `compaction/end`, and `@aeven/hook-protocol` adds log-only `hook/invoked` / `hook/result` records for a hook bridge. Like `compaction/*`, these are NOT `SurfaceEventType`s (no `surfaceOp`). The generated [persistence log event catalog](../persistence-catalog.md) enumerates every member — core and merged — with its payload, surface badge, and declaration site.

```ts type-equiv
/** A user-role specialization of the one shared message representation. */
interface UserMessage extends Message {
  readonly role: 'user'
}
```

```ts type-equiv
/**
 * The merge-extensible, append-only source of truth for an agent interaction.
 * Message history is derived from this log. Every event is lossless JSON and
 * sequence numbers stay contiguous, including raw chunks, so persistence can
 * store the canonical log verbatim.
 */
interface SessionEventMap {
  /**
   * Whether members who join a shared project's chat later read its history from before they joined, as the
   * project's owner or an admin set it. Log-only; a chat without one shows that history.
   */
  'group/history': GroupHistorySetting
  /**
   * Opens turn `turn` before the loop claims queued input or runs pre-step.
   * Rejection, empty input, cancellation, or failure may close it with no
   * step; otherwise the following identified `user/message` event or batch
   * records the messages entering the step.
   */
  'turn/start': { turn: number }
  /**
   * Closes turn `turn` with the {@link TurnEndReason} that ended it. A turn
   * with no entered step has no `step/start` or `step/end`. The loop does not await a
   * flush at turn boundaries: `avn-session-checkpoint-policy` owns the
   * per-request durability checkpoint, and consumers that read storage after
   * `whenIdle()` flush themselves. Success commits the turn; rejection is
   * reported live and does not prevent later work.
   */
  'turn/end': { turn: number; reason: TurnEndReason }
  /** Opens step `step` of turn `turn` — one model call plus the tool executions it requested. */
  'step/start': { turn: number; step: number }
  /** Closes step `step` of turn `turn`. */
  'step/end': { turn: number; step: number }
  /**
   * A user-role message on the model-visible surface: a direct human prompt
   * (the queued message claimed for this turn), a synthetic `agent.inject()`
   * context (file-change notices, subdir AGENTS.md, skill content, cron
   * notifications, …), or an entered goal continuation round. All three
   * project their `content` verbatim; `source` tells them apart.
   */
  'user/message': UserMessage
  /** Raw stream chunk — token-level replay fidelity. */
  'assistant/chunk': { turn: number; step: number; chunk: StreamChunk }
  /**
   * Assembled assistant message for one step (derived history uses this).
   * Carries the step's `usage` when the adapter reported token accounting, so
   * the model output and its accounting travel together (there is no separate
   * usage record). `usage` is absent when the adapter reported none. A turn
   * cancelled mid-stream finalizes its delivered text/reasoning prefix as this
   * event with `interrupted: true`; undispatched tool calls are absent. The
   * marker distinguishes that prefix without re-deriving interruption from turn
   * boundaries. An aborted turn with no such event streamed no visible content.
   */
  'assistant/message': { turn: number; step: number; message: AssistantMessage; usage?: TokenUsage; interrupted?: true }
  /**
   * The model requested one tool invocation: `name` with the raw `arguments`
   * JSON string exactly as the model produced it (unparsed). `callId` pairs the
   * call with its `tool/result`.
   */
  'tool/call': { turn: number; step: number; callId: ToolCallId; name: string; arguments: string }
  /**
   * A completed tool call's model-facing result, optional internal failure
   * identity, and optional tool-private `meta` presentation payload. `meta` is
   * opaque to the core (the producing tool owns its shape and reads it back in
   * `presentResult`) but MUST be JSON-serializable: `Session.append`
   * runtime-validates all event data with `isJsonValue`, so a non-serializable
   * `meta` is rejected at the source, and the durable log reproduces the
   * identical card on replay. Absent
   * unless the tool attaches one (e.g. `avn-tool-fs` carries its result-time
   * contextual diff here).
   */
  'tool/result': {
    turn: number
    step: number
    message: ToolResultMessage
    error?: { name: string; code: string }
    meta?: JsonValue
  }
  /**
   * Full header for the next request, appended inside its step before dispatch.
   * It is log-only; the latest snapshot reconstructs the request header.
   */
  'request/header': {
    header: EpochHeader
    reason: RequestHeaderReason
    /** A changed header also begins a distinct model-message series. */
    startsSeries?: true
  }
  /**
   * Route metadata for the next request, logged only when the route or capacity
   * changes. It does not participate in request reconstruction or header equality.
   */
  'request/context': RequestContext
  /**
   * Marks the end of a constructor seed. Events before it have smaller seq
   * values and came from the seed (resume, fork, or replay); this lifecycle
   * produced none of them. This log-only event is the durable projection of
   * {@link Session.firstLiveSeq}. Its payload is empty — position and `time`
   * carry the meaning.
   *
   * Locate the LAST one in stored history. A seed already ending in one is not
   * re-marked, so reopening an untouched session does not grow its log per
   * pickup and the event need not be at the current `firstLiveSeq`.
   *
   * `Session`'s constructor is the only legitimate writer. The invariant
   * companion deliberately constrains nothing here, so a plugin appending one
   * would silently classify every live bracket before it as seed history.
   *
   * An owner of a standalone open/close bracket (`compaction/start` …
   * `compaction/end`) reads it because seed history and live work are otherwise
   * byte-identical: an unmatched opening marker before this event belongs to
   * an ended lifecycle, whatever ended it. NOT a liveness signal about other
   * writers — a concurrently live session holds its own boundary elsewhere,
   * so tolerating concurrent writers needs a signal beyond the log.
   */
  'session/end-seed': Record<string, never>
  /**
   * Discards every event from `seq` up to this one: the model-visible surface
   * returns to its state before `seq`, so no discarded message reaches a later
   * request, and transcripts hide the discarded range. `seq` names an earlier
   * `turn/start` (the whole turn goes) or a `user/message` (the turn keeps the
   * events before it, and transcripts keep the discarded `step/end` and
   * `turn/end` that close it). The event is appended between turns. Discarded
   * events stay in the log; an edited user message is the next turn's input.
   */
  'session/rewind': { seq: SessionSeq }
  /**
   * The client app that asked for the work that follows without writing a message: a command, a goal change or a retry.
   * `null` is every client that names no app. Log-only, and appended only where it differs from what the log already
   * says, so a Session no named app ever wrote to has none. See `Session.turnClientApp`.
   */
  'client/app': { app: ClientApp | null }
}
```

`UserMessage` is the identified, frozen user-role value shared by ordinary prompts, injected context, steering, and live inbox events. Event wrappers add only event-local position or outcome facts; the loop adds only driver-owned routing state while an item remains pending.

<a id="the-request-header-event-requestheader"></a>

### The request header event: `request/header`

The request envelope — the `EpochHeader` (call config + markers for adapter-supplied defaults + rendered system prompt + assembled tool schemas) — is logged session state, so every conversation request is a pure function of the log (the reconstructability Agent Note). A full `request/header` snapshot with reason `'initial'` or `'resume'` records each loop-instance boundary; a changed request appends a snapshot with reason `'change'`; and an unchanged envelope beginning an explicitly declared message series or following a surface replacement appends a snapshot with reason `'series'`. A changed snapshot carries `startsSeries: true` when that request also begins a series. Ordinary append-only later Turns, further Steps, and retries in the same model-message series inherit the latest snapshot. `foldRequestHeader(events)` reconstructs the header by selecting the latest snapshot. The event is not a `SurfaceEventType`: it produces no LLM message.

```ts type-equiv
/**
 * Logged request state outside derived history: call config, system prompt, and
 * tools. The latest full `request/header` snapshot reconstructs it; canonical
 * empty optional fields are absent.
 */
interface EpochHeader {
  /** The conversation's call configuration (provider, model, reasoning effort, and sampling scalars). */
  config: LlmCallConfig
  /** Effective config fields materialized from the exact adapter rather than proposed by a caller. */
  adapterDefaults?: LlmCallConfigAdapterDefaults
  /** Rendered system prompt text; absent for a system-less request. */
  system?: string
  /** Assembled tool schemas; absent for a tool-less request. */
  tools?: ToolSchema[]
}
```

Canonical form represents an empty system prompt or tool list as an absent field, matching how requests are built. Legacy v0 logs containing the legacy `request/header-delta` event or its full-snapshot `fallback` reason are rejected at seed, append, and persistence-load boundaries rather than replayed incompletely.

### The route capacity event: `request/context`

The context metadata of the route a request resolved to is separate logged state, appended beside `request/header` inside the same step and only when the provider, model, or capacity differs from the previous record. It stays outside `EpochHeader` because that type is the reconstruction contract compared field-wise by `headerEquals`: capacity describes a route, not a request input, so folding it in would let a capacity change register as a request-envelope `change` and would pull adapter metadata into the loop's reconstruction invariant. Like `request/header`, it is not a `SurfaceEventType` and produces no LLM message. `session.requestContext()` folds the latest record incrementally. A route whose adapter advertises no capacity is recorded with `contextWindow` absent, so the new record clears an older route's capacity.

```ts type-equiv
/** Registration-bound metadata for one resolved model route. */
interface RequestContext {
  /** Registered provider route the metadata belongs to. */
  provider: string
  /** Provider-owned model id the metadata belongs to. */
  model: string
  /** Maximum combined request and response context in tokens, when advertised. */
  contextWindow?: number
}
```

## `SessionEvent<T>` — one log entry

A proper discriminated union over `type` (not independent `type`/`data` unions), so `switch (event.type)` narrows `event.data` without casts. `seq` is the monotonic position in the log (`seq = log.length`); `time` is epoch ms.

```ts type-equiv
/** Sequence number of one existing event in a Session log. */
type SessionSeq = BrandedNumber<'SessionSeq'>
```

```ts type-equiv
/** A Session log gap, prefix length, or read offset, which may equal the event count. */
type SessionLogOffset = BrandedNumber<'SessionLogOffset'>
```

```ts type-equiv
/** Inclusive Session event watermark, or `-1` before any event exists. */
type SessionSeqCursor = SessionSeq | -1
```

```ts type-equiv
/** One existing Session event position, or explicit absence. */
type OptionalSessionSeq = SessionSeq | null
```

`SessionSeq(value)` and `SessionLogOffset(value)` admit only non-negative safe integers and reject negative zero. They add compile-time brands without changing the serialized number; arithmetic returns an ordinary `number` that callers must admit again through the constructor for its intended role.

```ts type-equiv
/**
 * One immutable entry in the session log.
 *
 * A proper discriminated union over `type` (not independent `type`/`data`
 * unions), so `switch (event.type)` narrows `event.data` without casts.
 *
 * The {@link sourceEventSeqs} and {@link surfaceOp} fields are conditional:
 * they only exist on {@link SurfaceEventType} variants (`user/message`,
 * `assistant/message`, `tool/result`).
 * Non-surface events (boundary markers, chunks, usage, errors) never carry
 * surface metadata — the compiler enforces this at `Session.append()`
 * call sites.
 */
type SessionEvent<T extends SessionEventType = SessionEventType> = {
  [K in SessionEventType]: {
    type: K
    /** Monotonic sequence number within the session. */
    seq: SessionSeq
    /** Unix epoch milliseconds. */
    time: number
    data: SessionEventMap[K]
    /**
     * Marks an event a reader may safely skip when it does not recognize
     * `type`. Absent means required: a reader meeting an unrecognized type
     * without this marker MUST refuse to reconstruct the session instead of
     * silently dropping the event, because an unrecognized required event may
     * change how the rest of the log is interpreted. A writer sets `true` only
     * on purely informational records whose loss cannot affect reconstruction;
     * defaulting to required means a forgotten marker over-refuses (an
     * inconvenience) rather than silently resuming a gutted session.
     */
    ignorable?: true
  } & (K extends SurfaceEventType ? {
    /**
     * Seq numbers of earlier events that this event cites as sources
     * (e.g. the `assistant/chunk` seqs that built an `assistant/message`,
     * or the surface nodes shadowed by a compaction replace node). An
     * `assistant/message` may carry a present empty array for a known empty
     * provider stream; when the field is absent, the event does not record which
     * earlier events produced the message.
     */
    sourceEventSeqs?: SessionSeq[]
    /** How this event entered the surface; absent for non-surface events. */
    surfaceOp?: SurfaceOp
  } : object)
}[T]
```

`SessionEventType = keyof SessionEventMap`. Because `SessionEventMap` is merge-extensible, switches over `SessionEvent` must NOT use `assertNever` — a plugin-added variant is a valid unknown value; handle the known cases and fall through `default`.

For `assistant/message`, a present `sourceEventSeqs: []` is a complete known-empty provider stream, while a legacy or foreign event with no field does not record which earlier events produced the message. The loop writes the field for every successful model call; every other surface event requires a non-empty list when the field is present.

## Surface types

The three message-producing types (`SurfaceEventType` — `user/message`, `assistant/message`, `tool/result`) carry surface metadata declaring how they join the ordered derived surface. See the [session surface Agent Note](../../.agents/notes/implemented/architecture/2026-06-18-session-surface.md).

### `SurfaceEventType` — the message-producing subset of event types

```ts type-equiv
/**
 * The subset of {@link SessionEventType} values whose events produce LLM
 * messages and are eligible to appear on the ordered surface. Only these
 * event types may carry {@link SurfaceOp} and {@link SessionEvent.sourceEventSeqs}.
 */
type SurfaceEventType =
  | 'user/message'
  | 'assistant/message'
  | 'tool/result'
```

### `SurfaceOp` — how an event entered the surface

```ts type-equiv
/**
 * How a session event entered the ordered surface. Only valid on
 * {@link SurfaceEventType} events.
 *
 * - `'append'`: added to the tail — normal path for user/assistant/tool
 *   messages.
 * - `{ op: 'replace', start, end }`: replaces surface nodes from `start`
 *   (inclusive) through `end` (inclusive) with this node. Both must exist as
 *   surface nodes in the current surface. `start === end` replaces a single
 *   node. The node's {@link SessionEvent.sourceEventSeqs} must include every
 *   shadowed surface node. Used by compaction; any surface-replacing producer
 *   may use it.
 */
type SurfaceOp =
  | 'append'
  | { op: 'replace'; start: SessionSeq; end: SessionSeq }
```

`'append'` is the normal tail-append path. `replace` shadows surface entries from `start` through `end` inclusive (both must be valid surface seqs; `start === end` replaces a single entry) and inserts the new event in their place.

### `SurfaceIntent` — the parameter to `session.append()`

```ts type-equiv
/**
 * Surface placement and cited source-event seqs for {@link Session.append}. Required on
 * message-producing events and forbidden on log-only events.
 */
interface SurfaceIntent {
  surfaceOp: SurfaceOp
  /**
   * Complete set of known source-event seqs. `assistant/message` may use a
   * present empty array for a known empty provider stream; when the field is
   * absent, the event does not record which earlier events produced the message.
   * Other surface events require a non-empty set when this field is present.
   */
  sourceEventSeqs?: SessionSeq[]
}
```

Required for `SurfaceEventType` events — every message-producing event must declare how it joins the surface, the sole source of derived model history. A human-facing transcript is the other projection and reads the log's append-origin events instead, because the surface deliberately shadows the ranges a replacement summarizes (`isAppendSurfaceEvent` in [avn-session](../../packages/core/session/README.md)). Non-surface types reject it at compile time. They accept `InformationalIntent`, `{ ignorable: true }`, instead: a build that does not know the event's type then skips the event rather than refusing the session.

Only `assistant/message` may carry a present empty `sourceEventSeqs`; when the field is absent, the event does not record which earlier events produced the message, and the provider may still have emitted chunks.

### `SessionSurface` — the live readonly surface projection

`Session.surface` returns the session's stable `SessionSurface` view. The same incremental manager validates append candidates before commit and advances this projection from committed events; callers can observe membership and replacement generation but cannot invoke validation.

`SurfaceManager(log, baseSeq?)` can instead fold a contiguous loaded window whose first event has the absolute sequence `baseSeq`. Every event remains contiguous in that absolute sequence space, and a replacement that crosses the window head fails because its declared range is absent.

```ts type-equiv
/** Readonly live projection of the message-producing session events. */
interface SessionSurface {
  /** Current surface event sequences in model-visible order. */
  readonly nodes: readonly SessionSeq[]
  /** Monotonic count of committed positional replacements and `session/rewind` events. */
  readonly replaceGeneration: number
}
```

### `SurfaceFoldReplacement` and `SurfaceFoldResult` — a complete surface replay

`foldSurface(events)` returns detached current event sequences together with the actual sequences shadowed by each declared replacement range. The live manager uses the same transitions without retaining replacement history. Its `replaceGeneration` increments for each committed replacement so incremental consumers can distinguish pure tail growth from a rewrite.

```ts type-equiv
/** One replacement operation observed while folding a session surface. */
interface SurfaceFoldReplacement {
  /** Seq of the event that replaced the prior surface range. */
  seq: SessionSeq
  /** Declared inclusive start seq of the replaced surface range. */
  start: SessionSeq
  /** Declared inclusive end seq of the replaced surface range. */
  end: SessionSeq
  /** Actual surface entries removed by the operation, in surface order. */
  shadowedSeqs: SessionSeq[]
}
```

```ts type-equiv
/** Complete result of replaying the surface operations in a session log. */
interface SurfaceFoldResult {
  /** Current surface event sequences in model-visible order. */
  nodes: SessionSeq[]
  /** Replacement operations in event order. */
  replacements: SurfaceFoldReplacement[]
}
```

## `Session` public API

The body-stripped declaration keeps the plain class's detached factory, state accessors, append method, and history projections synchronized with source. Store operations remain in the generated [`ctx.sessions` section](#ctxsessions--sessionstore).

```ts public-api
/**
 * An event-sourced session: an append-only log of {@link SessionEvent}s.
 *
 * Plain class (not a Service) — create live instances via
 * `ctx.sessions.create()` and detached instances via {@link create}.
 * Seeding with an existing event log replays/forks a session.
 * @typert object
 */
declare class Session {
  /** The ordered surface over this session's event log. */
  get surface(): SessionSurface;
  /**
     * Detached, deep-frozen creation metadata (format version, cwd, lineage,
     * and whether fork history exists). Supplied by the store via `ctx.sessions.create()`. When a
     * `Session` is created without a store-owned header, a minimal header is
     * synthesized (stamped with the current {@link SESSION_FORMAT_VERSION}) so
     * `session.header` is always present. Kept out of the event log — it is a
     * storage concern, not replayable conversation state.
     */
  readonly header: SessionHeader;
  /** Number of leading events inherited from this Session's fork parent. */
  readonly inheritedEventCount: SessionLogOffset;
  /** The session identity, derived from its durable header's single copy. */
  get id(): SessionId;
  /**
     * The first seq appended IN THIS PROCESS: the length of the constructor
     * seed (0 without one). Events with smaller seq values entered through
     * construction — replay, fork, or resume — and were never published on the
     * `session/event` firehose (constructor seeds do not emit), so consumers
     * that replay the log as a publication substitute
     * start here. Distinct from {@link inheritedEventCount}, the DURABLE
     * fork-lineage cut: a resumed session's constructor seed is its full stored
     * log, while the inherited count keeps the original fork value — this field is the
     * in-process construction fact.
     *
     * Not persisted itself: a seeded session projects it into the log as the
     * `session/end-seed` event, which is what a consumer reading STORED history
     * reads. Locate the LAST such event, not necessarily one at this seq — a
     * seed already ending in one is not re-marked, so reopening an untouched
     * session leaves that event at a smaller seq than `firstLiveSeq`. Prefer
     * this field in-process: it is exact before the marker reaches storage.
     *
     * When this lifecycle appends the marker, it occupies this seq before the
     * store attaches and therefore does not publish either. Otherwise this seq
     * holds an ordinary published write.
     */
  readonly firstLiveSeq: SessionLogOffset;
  /**
     * Create a detached session by validating and snapshotting borrowed seed
     * events and storage metadata.
     * @param id - session identity.
     * @param seed - optional borrowed replay or fork events.
     * @param header - optional borrowed storage metadata.
     * @param inheritedEventCount - exact fork-inherited prefix length for a seeded header.
     * @returns a detached session.
     */
  static create(
      id: SessionId,
      seed?: readonly SessionEvent[],
      header?: SessionHeader,
      inheritedEventCount?: SessionLogOffset,
    ): Session;
  /**
     * Restore a detached session by taking ownership of fresh persistence values.
     * The storage format, event envelopes, sequence continuity, surface transitions,
     * and header fields are validated before the restored objects are frozen.
     * @param id - restored session identity.
     * @param seed - fresh detached events whose ownership is transferred.
     * @param header - fresh detached metadata whose ownership is transferred.
     * @param inheritedEventCount - exact fork-inherited prefix length decoded from storage.
     * @returns a restored detached session.
     */
  static fromRestore(
      id: SessionId,
      seed: readonly SessionEvent[],
      header: SessionHeader,
      inheritedEventCount: SessionLogOffset,
    ): Session;
  /**
   * {@link fromRestore} as a computation that can pause: it yields between groups of events, so the caller can let
   * other work run while a long log is validated and frozen. The caller hands `seed` over at the first step and reads
   * neither it nor the Session before the computation returns.
   * @param id - restored session identity.
   * @param seed - fresh detached events whose ownership is transferred.
   * @param header - fresh detached metadata whose ownership is transferred.
   * @param inheritedEventCount - exact fork-inherited prefix length decoded from storage.
   * @returns the computation, which returns the restored detached session.
   */
  static *restoring(
    id: SessionId,
    seed: readonly SessionEvent[],
    header: SessionHeader,
    inheritedEventCount: SessionLogOffset,
  ): Generator<undefined, Session, undefined>;
  /**
     * Return the immutable event stored at one exact sequence number.
     * @param seq - event sequence number.
     * @returns the accepted event, or undefined when the log does not contain it.
     */
  eventAt(seq: SessionSeq): SessionEvent | undefined;
  /**
     * Materialize an immutable snapshot of a half-open event sequence range.
     * A full current snapshot is reused until the next append; every previously
     * returned snapshot remains stable after later appends.
     * @param fromSeq - non-negative inclusive sequence number; defaults to the log start.
     * @param toSeqExclusive - non-negative exclusive sequence number; defaults to the current end.
     * @returns a frozen array of the selected deeply frozen events.
     */
  snapshotEvents(
      fromSeq: SessionLogOffset = SessionLogOffset(0),
      toSeqExclusive: SessionLogOffset = this.seq,
    ): readonly SessionEvent[];
  /**
     * Return this Session's events after its fork-inherited prefix.
     * @returns a fresh array containing child-owned events in log order.
     */
  ownEvents(): readonly SessionEvent[];
  /**
     * The member who started the work of a shared project's Session: the sender named by the first human
     * `user/message` of the latest turn that has one. Messages sent into a running turn do not change it.
     * @param claimed - during `agent/pre-step` of a turn's first step, the messages it claimed and has not logged yet;
     * their first human message opens the turn.
     * @returns the sender, or undefined outside a shared project or when the opening human message names none.
     */
  turnSender(claimed: readonly Message[] = []): MessageSender | undefined;
  /**
     * The account a turn acts for: whose credits pay for it, whose connectors and credentials it uses, and whose jail
     * runs its commands. In a shared project's Session it is {@link turnSender}'s account; otherwise, and when no
     * sender is logged, it is the header's `owner`.
     * @param claimed - during `agent/pre-step` of a turn's first step, the messages it claimed and has not logged yet.
     * @returns the account id, or undefined for a Session nobody owns.
     */
  actor(claimed: readonly Message[] = []): string | undefined;
  /**
     * The client app the running turn answers: the one a person's message of this turn was sent from, its opening message
     * or one sent into it. A turn with no person's message, such as a goal round, a retry or a wake-up, keeps
     * {@link inputClientApp} as it stood when the turn opened.
     * @returns the app, or undefined when none is named.
     */
  turnClientApp(): ClientApp | undefined;
  /**
     * The client app of the latest input before `end`: a `client/app` record, or the last turn a person wrote into.
     * @param end - how much of the log to read; the whole log by default.
     * @returns the app, or undefined when none is named.
     */
  inputClientApp(end: number = this.log.length): ClientApp | undefined;
  /**
     * Whether one existing event position is outside the fork-inherited prefix.
     * @param seq - event position in this Session.
     * @returns true when the event belongs to this Session rather than its parent.
     */
  isOwnSeq(seq: SessionSeq): boolean;
  /** The next event's sequence number — always the log length (the `seq = log.length` contiguity contract). */
  get seq(): SessionLogOffset;
  /**
     * Append one typed event to the log and synchronously notify observers via
     * the store-owned, module-private publication hooks. The hot path never blocks
     * on I/O — persistence plugins buffer asynchronously. Once the event enters
     * the log, the append is committed: observer failures are logged and
     * contained per listener, so they do not change the return value or prevent
     * later listeners from observing the same accepted event.
     *
     * @param type - The event type (key of {@link SessionEventMap}).
     * @param data - The event payload; must be JSON-serializable.
     * @param opts - Surface metadata: `surfaceOp` controls how the event enters
     *   the ordered surface; `sourceEventSeqs` lists the seq numbers of earlier
     *   events this one derives from. REQUIRED for
     *   {@link SurfaceEventType} events (every message-producing event must
     *   declare how it joins the surface, the sole source of derived model
     *   history) and
     *   rejected by the compiler for non-surface types like `turn/start` or
     *   `assistant/chunk`, which accept `{ ignorable: true }` instead when the
     *   event is informational ({@link InformationalIntent}).
     * @returns the logged event — its assigned `seq`/`time` plus the SNAPSHOT of
     *   `data` that entered the log, so reading `event.data` back sees the logged
     *   value, never the caller's still-mutable input.
     * @throws if `data` or surface metadata is not losslessly JSON-serializable
     *   (BigInt, function, symbol, undefined, negative zero, non-finite number,
     *   circular reference, sparse array, or an exotic object such as
     *   Map/Set/Date/class instance), or when the candidate violates the
     *   canonical surface contract (marker shape and eligibility, unique
     *   earlier source-event references, positional replacement validity, and complete
     *   shadowed-node coverage). One iterative pass reads, validates, and
     *   copies each nested value once, so a stateful getter cannot supply one value
     *   to validation and another to storage. The event log is the durable source
     *   of truth, so a bad event fails at the append site rather than later during
     *   a backend flush. A synchronous internal dispatch validation failure or an
     *   append reentered while this acceptance/publication boundary is open also
     *   rejects before the log changes.
     */
  append<T extends SessionEventType>(
      type: T,
      data: SessionEventMap[T],
      ...opts: T extends SurfaceEventType ? [opts: SurfaceIntent] : [opts?: InformationalIntent]
    ): SessionEvent<T>;
  /**
     * The {@link EpochHeader} in force after the log's last header event — the
     * header the NEXT request will be compared against — or undefined before
     * the first `request/header` snapshot. The live, incrementally-maintained
     * form of `foldRequestHeader(session.snapshotEvents())`: each header event is folded
     * once, when first seen, so a per-step read costs O(new events).
     * @returns the folded header, or undefined when no header event exists yet.
     */
  requestHeader(): EpochHeader | undefined;
  /**
     * Return the latest resolved route metadata, or `undefined` before the first
     * `request/context` event. Each event is folded once.
     * @returns the latest immutable route metadata.
     */
  requestContext(): RequestContext | undefined;
  /**
     * Derive the LLM message history by walking the ordered sequences of
     * message-producing events maintained by `surfaceOp` markers. The
     * surface is the single source of derived history: every message-producing
     * append records its `surfaceOp`, so a raw event with no marker (a chunk, a
     * turn boundary) is correctly absent, a compaction `replace` deletes the
     * shadowed nodes from the derivation, and a `session/rewind` restores the
     * surface that preceded its target turn. The projection rules are
     * {@link deriveEventMessage}, folded per node.
     *
     * CACHED: each surface node is projected exactly once, when first seen — a
     * call costs O(new nodes), and a surface rewrite (a `replace` or rewind;
     * {@link SessionSurface.replaceGeneration}) rebuilds. The returned array is
     * a fresh snapshot per call (later appends never grow an array a caller
     * already holds); the `Message` objects in it are SHARED and **deep-frozen**.
     * Their content reuses the already frozen durable event data, so the cache
     * needs no second deep clone and consumers still cannot mutate the log.
     * @returns a fresh array of the shared, frozen derived history.
     */
  deriveMessages(): Message[];
  /**
     * Instance face of the pure per-node `deriveEventMessage` export from
     * `surface.ts`.
     * @param event - the event to project.
     * @returns the derived message, or null when the event produces none.
     */
  deriveEventMessage(event: SessionEvent): Message | null;
}
```

## Derived history: `deriveMessages()` and `deriveEventMessage()`

`Session.deriveMessages()` projects the event log into the `Message[]` the model sees — cached (each surface node projected once, when first seen; a surface rewrite rebuilds) and frozen (a fresh array per call over shared, deep-frozen messages, so mutating logged history through a projection is unrepresentable). `deriveEventMessage(event)` is the per-node pure function the fold applies — public so external reconstructors and the dev invariant project a log prefix with exactly the same rules and cannot disagree with the cache. The projection rules:

- `user/message` → a user message carrying exact `content`; an optional envelope remains log-only display metadata.
- `assistant/message` → an assistant message with the provider and model that produced it plus optional adapter-private replay state. Raw `assistant/chunk` events are replay/UI data and are **skipped** in derivation (the assembled message is authoritative). An **empty-content** `assistant/message` is also skipped — a max-tokens step cut off with no content still records an `assistant/message` to hold its usage, provider, and model, but a content-less assistant turn must not enter the provider transcript.
- `tool/result` → a user message carrying a `tool-result` block.
- `user/message` (injected context, i.e. non-`user` source) → a user-role message carrying its `content` verbatim at its chronological position; its typed source names the producer and carries any producer-specific data.

Everything else (`turn/*`, `step/*`, plugin-owned `llm/retry`) is structural and does not project into a message. Token accounting reads per-step `assistant/chunk { type: 'usage' }` records and treats `assistant/message.usage` as the committed-step fallback when no usage chunk exists; failed model-request attempts have no assistant message, so their usage chunk is the durable accounting record. Because this unreleased format intentionally has no compatibility promise, seed/load validation rejects request headers and assistant messages that omit provider/model instead of guessing a route for historical data.

## Live-session fork API

`ctx.sessions.create(id, { seed, meta })` is the low-level replay/fork primitive. For ordinary live-session forks, `SessionStore` exposes one policy API:

- `fork(source, boundary?, childSessionId?)` accepts a live `Session` object or live `SessionId`, selects source events through the inclusive `SessionSeq` boundary (default: current last event), requires the selected prefix to end outside an open turn, then creates a live child session with deep-cloned seed events, `parentSession`, `isSeeded: true`, the exact `inheritedEventCount`, and inherited `cwd`.

An explicit `boundary` lets callers fork from any stable between-turn position, including a previous `turn/end` or a later standalone log-only event, even if the source has newer events or an open current turn. The API rejects a prefix that ends inside an open turn instead of clipping silently. Broader execution-relation sanity stays in the existing `avn-invariants` plugin and persistence repair path rather than being duplicated in `fork()`. `avn-subagent-fork-in-process` keeps its completed-prefix clipping because tool-time delegation usually starts while the parent turn is open; ordinary session branching should make the requested boundary explicit.

## Why a turn ended: `TurnEndReasonMap`

`turn/start` has no trigger field. The entered `user/message` batch records what entered each step, `llm/retry` records request recovery, and idle injection remains pending until a waking delivery reaches a later pre-step. Live turns retain the typed [`AgentCancelCause`](core.md#the-agent-handle) that stopped the driver; persistence uses the additional `{ kind: 'legacy' }` cause only when importing a supported coarse cancellation record that did not store its caller.

```ts type-equiv
/** Durable cancellation cause, including imports whose original coarse record carried no cause. */
type TurnEndCancelCause = AgentCancelCause | { readonly kind: 'legacy' }
```

```ts type-equiv
/**
 * Why a turn ended. Merge-extensible sum type.
 */
interface TurnEndReasonMap {
  completed: { kind: 'completed' }
  /** A cancellation request interrupted the live turn. */
  aborted: { kind: 'aborted'; reason: TurnEndCancelCause }

  blocked: { kind: 'blocked' }
  /**
   * The turn failed. `error` is always a structured failure: the `LlmError`
   * facts verbatim, or `{ message: errorChain(error), code: 'UNKNOWN' }`
   * flattened from any other error.
   */
  error: { kind: 'error'; error: LlmFailure }
  /** At least one step reached its output-token ceiling, even if a plugin continued the turn. */
  'max-tokens': { kind: 'max-tokens' }
  /**
   * A persistence backend closed a crash-orphaned turn on reload. The loop never
   * emits this marker, and the events recorded before the crash remain intact.
   */
  interrupted: { kind: 'interrupted' }
}
```

`max-tokens` mirrors the model-call `FinishReason` of the same name: any `max-tokens` step in a turn makes the whole turn end `max-tokens` rather than `completed` (the cut-short fact wins over a later continuation), so a consumer can tell a clean stop from a truncated one. Cancellation and errors remain distinct outcomes. `interrupted` is the one reason no loop emits—it is synthesized by crash recovery (see [persistence.md](persistence.md)). The map is merge-extensible.

## Execution enclosure and standalone events

A turn encloses one model-loop execution, not the whole session log. AgentLoop records injected `user/message` events only from entering pre-step batches inside a turn; plugin-owned log-only events may still appear between `turn/end` and the next `turn/start`, consuming event seqs without incrementing turn numbers. Persistence admits every contiguous accepted event into a bounded durable batch, while crash repair closes only a genuinely open trailing turn. A producer that needs an immediate durability barrier explicitly awaits `ctx.sessions.flush(session)`.

The optional `avn-session/invariant` companion enforces the relations owned by core: turn and step numbering, execution-event enclosure, and same-step tool call/result pairing. Merge-extensible event relations belong to the plugin that declares them, so core does not reject an unknown event merely because no turn is open. See [the standalone-event decision](../../.agents/notes/implemented/simplification/2026-07-28-remove-synthetic-log-only-turns.md).

## The end-seed boundary: `session/end-seed`

A Session constructed with an explicit seed — restore, fork, or replay — appends this log-only event immediately after that constructor seed, as its first live write. Events before it have smaller seq values and came through construction. It is the durable projection of `firstLiveSeq`: that field answers where this lifecycle's writes start for a consumer holding the object, while the event answers the same question for one holding only stored bytes. It does not define fork ownership; `isSeeded` plus `inheritedEventCount` do. The payload is empty, so position and `time` carry the whole meaning, and it produces no message. `Session`'s constructor is the only legitimate writer.

An explicitly supplied empty seed writes `session/end-seed` at seq 0, which distinguishes an empty resumed session from a fresh one. A seed already ending in `session/end-seed` is not re-marked, so reopening an untouched session does not grow its log per pickup. Locate the LAST `session/end-seed` in stored history rather than assuming one exists at `firstLiveSeq`: after a pickup with no work, the event has a smaller seq than the next lifecycle's `firstLiveSeq`.

It exists because seed history and live work are otherwise byte-identical, which defeats any plugin owning a standalone open/close bracket: an unmatched `compaction/start` reads the same whether the writer crashed mid-compaction or is compacting right now. An opening marker before `session/end-seed` came from the constructor seed and belongs to an ended lifecycle, whatever ended it (a crash, a succeeding process, or a fork out of a still-running parent), so its owner may treat it as dead. That covers only brackets *this* session inherited: a concurrently live session holding an open bracket over the same history has its own boundary elsewhere, so tolerating concurrent writers needs a liveness signal beyond the log. Core writes the boundary and reads nothing from it — a bracket's vocabulary stays with its owning plugin, which is why crash repair closes turn/step/tool boundaries and never `compaction/*`.

Consumers that order Sessions by human activity exclude this boundary: picking a Session up is not work, so ordering by the log tail would float every opened Session to the top.

## Plugin-contributed log-only events

A plugin may declaration-merge extra `SessionEventMap` types. These are **log-only**: NOT `SurfaceEventType`s (they carry no `surfaceOp` and contribute nothing to derived history). Their owner decides whether they belong to an open execution turn or may stand between turns, and enforces any relation in its own invariant companion. The generated [persistence log event catalog](../persistence-catalog.md) enumerates every core and plugin-contributed event; the compaction seam's `compaction/*` semantics are discussed on [compaction.md](compaction.md).

When several events in one plugin-owned family assemble into one Web Client Conversation Node, every start, update, result, resource, or interruption event in that family carries or independently derives the same stable business id. This requirement applies to correlated Node families, not to every Session event; it lets the client group each event without guessing from adjacency or scanning history. See the [Conversation subsystem](conversation.md).

The hook bridges' `hook/invoked` / `hook/result` pairs (from `@aeven/hook-protocol`) correlate by `handlerId`. `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, and `Stop` fire inside the loop's open turn, so their `hook/*` records are turn-enclosed by construction. `SessionStart` gets no `hook/*` record because it runs before turn 1; its context remains pending in the inbox until a waking delivery opens a turn (see [the hook-bridges Agent Note](../../.agents/notes/implemented/feature/2026-06-30-hook-bridges.md)).

## Durability contract

What a persistence backend relies on: the durable log persists every event losslessly, **including** `assistant/chunk` — `seq` must stay contiguous, so chunks cannot be filtered out of the canonical log. A backend may choose its own storage encoding for an event batch as long as `load` returns the exact appended events (the JSONL backend's default packed chunk rows are such an encoding — see [persistence.md](persistence.md)). All `event.data` must be JSON-serializable; `Session.append` enforces this at the source (throwing on non-serializable data), so a bad event never enters the log and `session.snapshotEvents()` always equals what a backend can persist. Adding an event type that carries non-serializable data, corrupts core execution nesting, or violates its owner's declared relation is a breaking change to the on-disk format.

The backends that consume this contract are on [persistence.md](persistence.md).

## Remote catalog and workspace opening

`ModelCatalog` is the Host-generation model directory returned by `session/modelCatalog`: it carries the deployment default, routable provider ids, successful provider groups, and isolated provider failures. It is not derived from one Session and remains separate from Session projections.

`SessionOpenWorkspacePathRequest` carries an absolute or workspace-resolved `path`. `SessionOpenWorkspacePathValue` confirms that the Host accepted the native handoff. A Session-aware Client resolves relative paths against its current Session cwd when known; the controller hands the path to the opener unchanged and reports invalid requests, cancellation, and opener failures through the Session Remote error vocabulary.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxsessioncontroller--sessioncontroller"></a>

### `ctx.sessionController` — `SessionController`

Host service backing the generated `ctx.remote.session` namespace.

```ts cordis-catalog
/**
 * Resolve or resume one ordinary Session for another Host API domain.
 * @param sessionId - Session identity whose Agent owns the operation.
 * @returns the live Agent or the stable Session-domain failure.
 */
resolveAgent(sessionId: SessionId): Promise<ApiSessionAgentResult>

/**
 * Run one change that writes a Session's log from another Host API domain. A synced Session is a read-only copy
 * on this device until the device claims it; this takes the acting account's claim, resolves the Agent, runs the
 * change, and gives the hold back.
 * @param sessionId - the Session to change.
 * @param change - the change, given the live Agent.
 * @returns the change's value, or undefined when another device of the account runs a turn of the Session now.
 */
changeLog<T>(sessionId: SessionId, change: (agent: Agent) => Promise<T> | T): Promise<{ value: T } | undefined>

/**
 * Inspect one attached or persisted Session without activating its Agent.
 * @param sessionId - durable Session identity.
 * @param signal - optional caller cancellation for persistence reads.
 * @returns the current attached state or persisted header and event prefix; in a shared project's chat that hides
 *   its earlier history from members who joined later, only the events such a caller may read (`callerReadableFrom`).
 */
async inspect( sessionId: SessionId, signal?: AbortSignal, ): Promise<SessionInspection>

/**
 * Read all visible Session rows without resuming an Agent.
 * @param _request - the projection keys each row's hints carry, and the Sessions to list, when the caller limits
 * them. The parameter keeps its name because the name is the wire argument, and a Web client of another release
 * sends it.
 * @param signal - cancellation for persistence reads.
 * @returns visible Session summaries ordered by activity.
 */
@Remote('list') async list(_request: SessionListRequest, signal: AbortSignal): Promise<SessionListValue>

/**
 * Search visible Session content without resuming an Agent.
 * @param request - literal message-content query.
 * @param signal - cancellation for list and search reads.
 * @returns authorized bounded Session search results.
 */
@Remote('search') search(request: SessionSearchRequest, signal: AbortSignal): Promise<SessionSearchValue>

/**
 * Create or idempotently adopt one ordinary Session.
 * @param request - requested identity, location, and Agent preset.
 * @returns the Session identity and resolved preset when configured.
 */
@Remote('create') create(request: SessionCreateRequest): Promise<SessionCreateValue>

/**
 * Select one Session-local model after explicitly resuming the Session.
 * @param request - Session identity and requested model selection.
 * @returns the normalized selection installed for the Session.
 */
@Remote('selectModel') selectModel(request: SessionSelectModelRequest): Promise<SessionSelectModelValue>

/**
 * Read the model selection a live Agent's next request uses.
 * @param agent - live Agent whose selection to read.
 * @returns the selected provider, model, and reasoning effort.
 */
modelSelectionOf(agent: Agent): ModelSelection

/**
 * Install one reasoning effort on a live Agent's current provider and model, recorded in its Session like a picked
 * selection but not saved as this device's default for new conversations.
 * @param agent - live Agent that owns the selection.
 * @param effort - adapter-owned effort the current model offers.
 * @returns the installed selection.
 * @throws when the current model does not offer `effort`.
 */
selectReasoningEffort(agent: Agent, effort: ReasoningEffortId): Promise<ModelSelection>

/**
 * Describe every currently routable model for Host-generation selectors.
 * @returns provider-grouped models, the deployment default, and isolated provider failures.
 */
@Remote('modelCatalog') async modelCatalog(): Promise<ModelCatalog>

/**
 * Describe every image model this deployment can generate with.
 * @returns the models in provider registration order; empty where no media seam is composed.
 */
@Remote('imageModelCatalog') imageModelCatalog(): Promise<ImageModelCatalog>

/**
 * Describe every video model this deployment can generate with.
 * @returns the models in provider registration order; empty where no media seam is composed.
 */
@Remote('videoModelCatalog') videoModelCatalog(): Promise<VideoModelCatalog>

/**
 * Report whether this deployment can hand a Session workspace path to a native desktop.
 * @returns true when the matching open operation is available.
 */
@Remote canOpenWorkspacePath(): boolean

/**
 * Open one path prepared by a Session-aware caller on the Host desktop: in
 * its default application, in one registered application, or revealed in
 * the file manager.
 * @param request - path after best-effort Session workspace resolution, and the requested handoff.
 * @param signal - caller lifetime; abort terminates the native command.
 * @returns confirmation after the native opener accepts the path.
 * @throws RemoteError when this deployment opens no paths, nothing exists at the path, or the request is invalid,
 * cancelled, or the opener fails.
 */
@Remote('openWorkspacePath') async openWorkspacePath( request: SessionOpenWorkspacePathRequest, signal: AbortSignal, ): Promise<SessionOpenWorkspacePathValue>

/**
 * Query the serving desktop's current handlers for one file.
 * @param request - file path in Host filesystem syntax.
 * @param signal - caller lifetime, propagated to the desktop query.
 * @returns application names, icons, and default selection; empty when desktop opening is unavailable.
 * @throws RemoteError when the path is invalid, the query is cancelled, or native discovery fails.
 */
@Remote('workspacePathApplications') async workspacePathApplications( request: { readonly path: string }, signal: AbortSignal, ): Promise<readonly SessionWorkspacePathApplication[]>

/**
 * Forget an input failure the user has seen.
 * @param request - the failure.
 * @returns acknowledgement.
 */
@Remote('dismissInput') dismissInput(request: SessionDismissInputRequest): { readonly accepted: true }

/**
 * Rename one Session after explicitly resuming it.
 * @param request - Session identity and proposed title.
 * @returns the accepted title and durable event sequence.
 */
@Remote('rename') rename(request: SessionRenameRequest): Promise<SessionRenameValue>

/**
 * The moves between the account's devices this device offers for one synced Session.
 * @param request - Session identity.
 * @returns the offered moves.
 */
@Remote('placement') placement(request: SessionPlacementRequest): Promise<SessionPlacementValue>

/**
 * Run a synced Session's next turns on this device or on the account's always-on device.
 * @param request - Session identity and the device to continue on.
 * @returns acceptance.
 */
@Remote('continueOn') continueOn(request: SessionContinueOnRequest): Promise<SessionContinueOnValue>

/**
 * Fork one cold-readable completed-turn prefix into a new Session.
 * @param request - source Session and optional event anchor.
 * @returns the new Session identity.
 */
@Remote('fork') fork(request: SessionForkRequest): Promise<SessionForkValue>

/**
 * Move one idle Session into another Workspace, replacing it with a new
 * Session at the target directory and deleting the original.
 * @param request - source Session and target Workspace.
 * @returns the identity of the replacing Session.
 */
@Remote('move') move(request: SessionMoveRequest): Promise<SessionMoveValue>

/**
 * Permanently delete one Session and everything recorded about it on every device of the account: its log, its
 * subagents' conversations, and each plugin's records about it. A running turn is stopped first.
 * @param request - Session identity.
 * @returns acknowledgement once this device erased it.
 */
@Remote('delete') delete(request: SessionDeleteRequest): Promise<SessionDeleteValue>

/**
 * Move one Session to the Trash, where it stays restorable for the registry's configured days before it is
 * deleted as `delete` deletes it. A running turn is stopped; a Session `delete` refuses is refused here.
 * @param request - Session identity.
 * @returns acknowledgement once it is in the Trash on this device.
 */
@Remote('trash') trash(request: SessionTrashRequest): Promise<SessionTrashValue>

/**
 * Take one Session out of the Trash.
 * @param request - Session identity.
 * @returns acknowledgement once it is listed again on this device.
 */
@Remote('restore') restore(request: SessionTrashRequest): Promise<SessionRestoreValue>

/**
 * Admit one prompt after explicitly resuming its Session.
 * @param request - Session identity, prompt content, source metadata, and delivery mode.
 * @param signal - caller cancellation before prompt admission begins.
 * @returns acknowledgement that the Agent accepted the prompt.
 */
@Remote('prompt') prompt(request: SessionPromptRequest, signal: AbortSignal): Promise<SessionPromptValue>

/**
 * Replace one user prompt's text, discard it (with its turn when it opened
 * one) and everything after, and run the edited prompt as the next turn.
 * @param request - Session identity, edited message seq, replacement text, and source metadata.
 * @param signal - caller cancellation before the edit begins.
 * @returns the committed rewind position.
 */
@Remote('edit') edit(request: SessionEditRequest, signal: AbortSignal): Promise<SessionEditValue>

/**
 * Tell the caller what it may do with one Session.
 * @param request - Session identity.
 * @param signal - caller cancellation before the read begins.
 * @returns `read`, `write`, or `manage`.
 */
@Remote('access') access(request: SessionAccessRequest, signal: AbortSignal): Promise<SessionAccessValue>

/**
 * Remove one person's message from a shared project's chat, as the project's owner or an admin.
 * @param request - Session identity and the message's seq.
 * @param signal - caller cancellation before the removal begins.
 * @returns the seq of the notice that took the message's place.
 */
@Remote('removeMessage') removeMessage(request: SessionRemoveMessageRequest, signal: AbortSignal): Promise<SessionRemoveMessageValue>

/**
 * Read a chat's history setting: whether members who join its shared project later read its earlier history, and
 * whether the caller may change that.
 * @param request - Session identity.
 * @param signal - caller cancellation before the read begins.
 * @returns the setting.
 */
@Remote('historySetting') historySetting(request: SessionHistoryRequest, signal: AbortSignal): Promise<SessionHistoryValue>

/**
 * Set whether members who join a shared project's chat later read its earlier history, as the project's owner or
 * an admin.
 * @param request - Session identity and the setting.
 * @param signal - caller cancellation before the change begins.
 * @returns the setting.
 */
@Remote('shareHistory') shareHistory(request: SessionShareHistoryRequest, signal: AbortSignal): Promise<SessionHistoryValue>

/**
 * Continue a Session whose latest turn failed, keeping that turn's work.
 * @param request - Session identity.
 * @param signal - caller cancellation before the retry begins.
 * @returns acknowledgement that the continuation entered the Agent inbox.
 */
@Remote('retry') retry(request: SessionRetryRequest, signal: AbortSignal): Promise<SessionRetryValue>

/**
 * Change the Session's goal on the device of the account that writes the Session.
 * @param request - Session identity and the goal change.
 * @param signal - caller cancellation before the change begins.
 * @returns the goal's new revision when this device applied the change, or the forward receipt.
 */
@Remote('goal') goal(request: SessionGoalRequest, signal: AbortSignal): Promise<SessionGoalValue>

/**
 * Run one slash-command line on the device of the account that writes the Session.
 * @param request - Session identity, command line, and composer images.
 * @param signal - caller cancellation of a line this device runs.
 * @returns the local execution, an unmatched line, or the forward receipt.
 */
@Remote('command') command(request: SessionCommandRequest, signal: AbortSignal): Promise<SessionCommandValue>

/**
 * Read one image proven reachable from the addressed Session log.
 * @param request - Session and attachment identities used for authorization.
 * @returns the durable attachment reference and base64-encoded bytes.
 */
@Remote('attachment') attachment(request: SessionAttachmentRequest): Promise<SessionAttachmentValue>

/**
 * Mutate one still-pending queue occurrence on a live Agent.
 * @param request - Session, queue item, and requested mutation.
 * @returns acknowledgement that the queue mutation was applied.
 */
@Remote('updateQueue') async updateQueue(request: SessionUpdateQueueRequest): Promise<SessionUpdateQueueValue>

/**
 * Cancel one active Agent turn without dropping its pending inbox.
 * @param request - Session whose active Agent turn is cancelled.
 * @returns acknowledgement that cancellation was requested.
 */
@Remote('cancel') async cancel(request: SessionCancelRequest): Promise<SessionCancelValue>

/**
 * Read one cold-safe, message-aligned Session history page.
 * @param request - durable address, backward cursor, and page budget.
 * @param signal - cancellation for persistence reads.
 * @returns one chronological page.
 */
@Remote('page') page(request: SessionPageRequest, signal: AbortSignal): Promise<SessionPage>

/**
 * Read one Session's opening window by a plain request. A Client reads it this way so a conversation's first page
 * does not wait for the stream carrier to open; {@link follow} then delivers the events after it.
 * @param request - durable address and page budget.
 * @param signal - cancellation for persistence reads.
 * @returns the newest page and projection baseline at the Session's current cursor.
 */
@Remote('opening') opening(request: SessionFollowRequest, signal: AbortSignal): Promise<SessionOpening>

/**
 * Follow one Session log from its opening or resume cursor.
 * @param request - durable address and last committed sequence already held by the caller.
 * @param signal - cancellation owned by the Remote stream carrier.
 * @returns a complete opening snapshot followed by gap-free event frames.
 */
@Remote({ mode: 'stream' }) follow(request: SessionFollowRequest, signal: AbortSignal): AsyncIterable<SessionFollowFrame>

/**
 * Stream a complete live-control baseline followed by replacement frames.
 * @param signal - cancellation owned by the Remote stream carrier.
 * @returns one complete baseline followed by live replacement frames.
 */
@Remote({ mode: 'stream' }) control(signal: AbortSignal): AsyncIterable<SessionControlFrame>
```

Types: [Agent](core.md) · [ImageModelCatalog](media.md) · [ModelSelection](core.md) · [ReasoningEffortId](llm-streaming.md) · [SessionId](core.md) · [SessionInspection](persistence.md) · [SessionSearchRequest](session-query.md) · [VideoModelCatalog](media.md)

Source: [`packages/api/session-controller/src/index.ts`](../../packages/api/session-controller/src/index.ts)

<a id="ctxsessionhandoff--sessionhandoff-abstract-seam"></a>

### `ctx.sessionHandoff` — `SessionHandoff` (abstract seam)

Session handoff capability.

```ts cordis-catalog
/**
 * List the account's conversation metadata without downloading bodies.
 * @param owner - account.
 * @returns shared metadata currently received by this device.
 */
abstract catalog(owner: string): readonly SharedSession[]

/**
 * Download a shared conversation before it is opened or continued locally.
 * @param owner - account.
 * @param sessionId - conversation to read.
 * @param signal - cancellation of the opening operation.
 * @param current - also wait while a copy already stored here imports what other devices published since, for an
 * operation that copies the whole log; without it such a copy returns at once and imports in the background.
 * @returns when its published event prefix is stored locally, or with `current` its whole published history.
 * @throws with `current`, when this device cannot hear what the account's other devices published, as while offline.
 */
abstract fetch(owner: string, sessionId: SessionId, signal?: AbortSignal, current?: boolean): Promise<void>

/**
 * Whether a session belongs to the account's device-independent conversation index.
 * @param owner - account.
 * @param sessionId - session.
 * @returns whether workspace membership is independent of the header's device-local path.
 */
abstract shared(owner: string, sessionId: SessionId): boolean

/**
 * The device writing a session when it is not this device.
 * @param owner - the account.
 * @param sessionId - the session.
 * @returns the writing device, or undefined when this device writes the session or it is not synced.
 */
abstract runnerOf(owner: string, sessionId: SessionId): SessionRunner | undefined

/**
 * The sessions {@link runnerOf} names a device for, for a caller that asks about many at once: few sessions run at a
 * time, so one call replaces a lookup per session.
 * @param owner - the account.
 * @returns their ids, as of this call.
 */
abstract runElsewhere(owner: string): ReadonlySet<SessionId>

/**
 * The device running a turn of a session when it is another device, for inputs that only a running turn can apply
 * (stop, queue edits). Besides {@link runnerOf}'s live runner it counts a session the shared index marks as running
 * on another writing device, because a device whose build publishes no live runner still runs turns. A stale mark
 * costs one forwarded input that expires unapplied.
 * @param owner - the account.
 * @param sessionId - the session.
 * @returns the running device, or undefined when no other device is known to run a turn of it.
 */
turnElsewhere(owner: string, sessionId: SessionId): SessionRunner | undefined

/**
 * Whether a device of the account erased a session or moved it to another workspace, so records other devices still
 * hold about it, such as the files they list, name nothing to show. The default records no erasures.
 * @param _owner - the account.
 * @param _sessionId - the session.
 * @returns whether the session was erased.
 */
isErased(_owner: string, _sessionId: SessionId): boolean

/**
 * The session that holds a moved session's log now, so an address, a notification or another device that still
 * names the moved session reaches the conversation. A session moved more than once answers with its latest
 * replacement. The default records no moves.
 * @param _owner - the account.
 * @param _sessionId - the session.
 * @returns the replacement, or undefined when no device of the account moved the session.
 */
movedTo(_owner: string, _sessionId: SessionId): SessionId | undefined

/**
 * Whether this device publishes a model route to the account's other devices, as a desktop does for a route only it
 * serves, such as a Claude subscription. A shared project's chat runs a member's turn on such a route on the
 * member's own desktop instead of on the always-on device that takes the chat's other turns. The default publishes
 * none.
 * @param _provider - the route's provider id, as a model selection names it.
 * @returns whether this device publishes the route.
 */
publishesRoute(_provider: string): boolean

/**
 * The always-on device, such as Aeven Cloud, that ran a session's latest turn, when it is another device.
 * A session stays on that device, where its files and background jobs live: this device forwards a turn-starting
 * input to it instead of claiming the session, and it gets the first chance to run the input.
 * @param owner - the account.
 * @param sessionId - the session.
 * @returns that device, or undefined when this device ran the latest turn, that device is not always on, or an
 *   older build published the session without recording it.
 */
abstract homeOf(owner: string, sessionId: SessionId): SessionRunner | undefined

/**
 * Forward one input to the device writing a session. Input reaches it in the order it was forwarded and waits
 * while that device is unreachable.
 * @param owner - the account.
 * @param sessionId - the session.
 * @param input - the input.
 */
abstract forward(owner: string, sessionId: SessionId, input: SessionHandoffInput): Promise<void>

/**
 * Make this device the one writing a session another device writes, when no device runs a turn of it. This
 * device's copy must hold everything the writing device published; it becomes writable here, and the other
 * device stops writing it.
 * @param owner - the account.
 * @param sessionId - the session.
 * @returns whether this device writes the session now.
 */
abstract claim(owner: string, sessionId: SessionId): Promise<SessionClaim>

/**
 * Hold a session for this device while it runs a turn, so no other device claims it meanwhile.
 * @param owner - the account.
 * @param sessionId - the session.
 * @param running - whether a turn runs; false lets other devices claim it again.
 */
abstract holdRunner(owner: string, sessionId: SessionId, running: boolean): Promise<void>

/**
 * Where a synced session runs, for offering the user to move it. On an always-on device a session not yet synced
 * has one too: its home is the desktop its first input would be forwarded to.
 * @param owner - the account.
 * @param sessionId - the session.
 * @returns the placement, or undefined when account sync has not started, or the session is not synced and this
 *   device is not always on.
 */
abstract placementOf(owner: string, sessionId: SessionId): HandoffPlacement | undefined

/**
 * The account's devices, for offering the user where work runs outside one session.
 * @param owner - the account.
 * @returns them, or undefined while account sync has not started.
 */
abstract devicesOf(owner: string): HandoffDevices | undefined

/**
 * Make a device of the account the session's home, so its next turn runs there: this device, or an always-on device
 * a later input is forwarded to. The session's log does not change. On an always-on device a session not yet
 * synced keeps the choice for its first input.
 * @param owner - the account.
 * @param sessionId - the session.
 * @param device - the device id, this device's or an always-on device's.
 * @throws when another device runs a turn of the session now, or the device is neither.
 */
abstract moveTo(owner: string, sessionId: SessionId, device: string): Promise<void>

/**
 * The input sent from this device that was never applied and its user has not dismissed.
 * @param owner - the account.
 * @returns one entry per failure.
 */
abstract inputFailures(owner: string): readonly SessionInputFailure[]

/**
 * The messages any device of the account sent that wait to be applied, for showing them on every device.
 * @param _owner - the account.
 * @param _sessionId - one session, or every session when absent.
 * @returns them in the order they apply; a provider without a shared input log returns none.
 */
pendingInputs(_owner: string, _sessionId?: SessionId): readonly SessionPendingInput[]

/**
 * Forget a failure its user has seen.
 * @param owner - the account.
 * @param id - as {@link inputFailures} returned it.
 */
abstract dismissInputFailure(owner: string, id: string): void

/**
 * Give back the hold a claim for a change took, such as a rename or a model selection, once the change is applied
 * and no turn runs here; the session stays writable here, and another device may take its next turn at once.
 * @param owner - the account.
 * @param sessionId - the session.
 */
abstract endChange(owner: string, sessionId: SessionId): Promise<void>

/**
 * Download an attachment of one account, such as an image, video, or file a synced conversation cites, when this
 * device does not hold it yet. One no device has published is asked of the account's devices: a device that holds it
 * and stores a conversation or waiting input of the account citing it publishes it. Waits for that publication at
 * most the provider's configured wait in all, however many of the account's sync scopes it asks.
 * @param _attachmentId - the attachment's content address.
 * @param _owner - the account whose sync the attachment comes from.
 * @param _signal - ends the wait early; the fetch then reports false unless a scope already holds the attachment.
 * @returns whether this device holds the attachment now.
 */
fetchAttachment(_attachmentId: string, _owner: string, _signal?: AbortSignal): Promise<boolean>

/**
 * Publish the live state of a session this device writes, such as whether a turn runs and what waits in its
 * queue, to the account's other devices. The state is the publishing Consumer's JSON; undefined clears it.
 * @param owner - the account.
 * @param sessionId - the session.
 * @param live - the state, or undefined once nothing is live.
 */
abstract publishLive(owner: string, sessionId: SessionId, live: unknown): void

/**
 * The live state the device writing a session published for it.
 * @param owner - the account.
 * @param sessionId - the session.
 * @returns the state, or undefined when the writing device published none.
 */
abstract liveOf(owner: string, sessionId: SessionId): unknown

/**
 * The live state a device published for a session and stopped confirming without clearing it, such as a desktop
 * that fell asleep or lost its connection mid-turn. `session-handoff/live` fires once the confirmation lapses.
 * @param owner - the account.
 * @param sessionId - the session.
 * @returns that device and the state it last published, or undefined while it confirms the state or cleared it.
 */
abstract lapsedLiveOf(owner: string, sessionId: SessionId): { readonly runner: SessionRunner; readonly live: unknown } | undefined

/**
 * Share this device's background jobs of a session with the account's other devices, whichever device writes the
 * session: jobs outlive the turn that started them and stay on the device that runs them. The jobs are the
 * publishing Consumer's JSON; undefined withdraws this device's share. A share stops reading as current on the other
 * devices when this device shuts down, or when it stops confirming the share for the provider's runner lease, as a
 * sleeping desktop does. The default shares nothing.
 * @param _owner - the account.
 * @param _sessionId - the session.
 * @param _jobs - the jobs, or undefined once this device holds none of the session.
 */
publishJobs(_owner: string, _sessionId: SessionId, _jobs: unknown): void

/**
 * The background jobs the account's other devices currently share for a session, one entry per device.
 * @param _owner - the account.
 * @param _sessionId - the session.
 * @returns each sharing device with its jobs; the default returns none.
 */
jobsOf(_owner: string, _sessionId: SessionId): readonly SharedDeviceJobs[]

/**
 * Ask the device that shares a session's background job to act on it, such as to stop it. The request reaches that
 * device's `session-handoff/job-request` listeners once, while it is online; one it never reads expires after the
 * provider's runner lease. The default drops the request.
 * @param _owner - the account.
 * @param _sessionId - the session.
 * @param _device - the device id, as {@link jobsOf} names it.
 * @param _request - the request, in the asking Consumer's JSON.
 */
requestJob(_owner: string, _sessionId: SessionId, _device: string, _request: unknown): void
```

Types: [SessionId](core.md)

Source: [`packages/session/session-handoff/src/index.ts`](../../packages/session/session-handoff/src/index.ts)

<a id="ctxsessions--sessionstore"></a>

### `ctx.sessions` — `SessionStore`

In-memory session store (`ctx.sessions`).

Persistence is intentionally not implemented here — persistence plugins subscribe to `session/event` and flush on `session/flush` / dispose.

```ts cordis-catalog
/**
 * Create a session owned by the calling fiber: disposing that fiber stops
 * event notification and removes the session from the store. `options.seed`
 * populates the session with a copy of those events (replay/fork);
 * `options.meta` attaches creation metadata (validated absolute `cwd`, seed
 * and parent lineage, and delegation depth) as the immutable
 * {@link SessionHeader} (the store fills `version`/`id`/`createdAt`).
 *
 * For an agent whose session must be torn down IN ORDER with its loop (so the
 * loop's final events are published before the store attachment ends), do NOT use this
 * — fold the session lifecycle into the agent's own effect via
 * {@link prepare} + {@link enter} + {@link announce} (see
 * `avn-agent-loop`'s creation transaction).
 *
 * @param id - the session id; omitted, the store mints `session-<n>`.
 * @param options - seed events and/or creation metadata for the header.
 * @returns the live session, already entered and announced.
 * @throws if a session with `id` already exists, metadata is not a plain
 *   lossless-JSON record with valid scalar fields, or `meta.cwd` is a
 *   non-absolute path (storage backends key directories off it).
 */
create(id?: SessionId, options?: CreateSessionOptions): Session

/**
 * Build a session WITHOUT entering it into the store — validate the id/cwd and
 * construct the {@link Session} (with its immutable {@link SessionHeader}).
 * Pairs with {@link enter} + {@link announce}: a caller that owns a composite
 * `ctx.effect` (the agent factory) folds the session lifecycle into that ONE
 * effect so a fiber unload tears the session + agent down as a single ORDERED
 * chain rather than as racing sibling effects — which would remove the publication hooks
 * before the driver's closing events commit, dropping them.
 *
 * @param id - the session id; omitted, the store mints `session-<n>`.
 * @param options - seed events and/or creation metadata for the header. With
 *   `seedSource: 'persistence'`, metadata and events must be fresh detached
 *   graphs whose ownership transfers to this call: they are validated and
 *   frozen in place through {@link Session.fromRestore}, so the caller must
 *   retain no mutable aliases.
 * @returns the constructed session, NOT yet in the store.
 * @throws if a session with `id` already exists, metadata is not a plain
 *   lossless-JSON record with valid scalar fields, or `meta.cwd` is a
 *   non-absolute path.
 */
prepare(id?: SessionId, options?: PrepareSessionOptions): Session

/**
 * {@link prepare} a stored session as a computation that can pause between groups of events.
 * @param id - the stored session's id.
 * @param options - the stored events and metadata, whose ownership transfers to the computation.
 * @returns the computation, which returns the constructed session, NOT yet in the store.
 * @throws at the first step when a session with `id` already exists.
 */
*restoring(id: SessionId, options: RestoredSessionOptions): Generator<undefined, Session, undefined>

/**
 * Enter a {@link prepare}d session into the store: install the module-private
 * append publication hooks and add it to the store. Returns the DETACH
 * disposer (hooks + store removal). Does NOT emit `session/created` —
 * the caller yields this disposer inside its effect and THEN calls
 * {@link announce}, so a throwing `session/created` listener rolls the attach
 * back instead of leaking it.
 *
 * Re-checks the id for a duplicate: `prepare` and `enter` are public
 * cross-package primitives and a caller may interleave arbitrary work (or
 * another create) between them, so a stale prepared session must NOT overwrite
 * a live store entry of the same id — its detach disposer would later delete
 * the REAL session. The {@link create} convenience and the agent factory call
 * the two back-to-back so they never trip this, but the public API cannot
 * assume that.
 *
 * @param session - a {@link prepare}d session not yet in the store.
 * @returns the detach disposer (publication hooks + store removal). When called from
 *   a synchronous `session/created` listener, removal and disposal wait until
 *   that creation dispatch unwinds.
 * @throws if a session with this id is already in the store.
 */
enter(session: Session): () => void

/** Emit `session/created` exactly once for an {@link enter}ed session (with
 * the carrier {@link enter} captured). Separate from {@link enter} so the
 * caller can yield the detach disposer first (rollback safety — see
 * {@link enter}).
 * @param session - the entered session to announce to listeners.
 * @throws if the session is not live or its announcement already began,
 *   including a reentrant call from a creation listener. */
announce(session: Session): void

/**
 * Dispatch the awaited `session/flush` durability checkpoint for `session`,
 * with the carrier captured at {@link enter}. THE flush entry point: the
 * store owns the carrier, so callers (the checkpoint policy's per-request
 * barrier, goal-round-driver's idle checkpoint, teardown drains, and consumers
 * that flush themselves before reading storage) must come through here
 * rather than dispatch a raw `ctx.parallel('session/flush', …)` — one owner,
 * one spelling, and the scoped-dispatch invariant can pin it.
 * @param session - the session whose buffered events must reach durable storage.
 * @returns whether at least one durability listener participated, after every
 *   listener has settled successfully.
 * @throws the first registered listener failure after every listener settles.
 */
async flush(session: Session): Promise<boolean>

/**
 * Dispatch the awaited `session/settle` checkpoint for `session`, with the
 * carrier captured at {@link enter}: listeners finish background work
 * derived from the session. A one-shot driver awaits it before it exits.
 * @param session - the session whose owner is about to end it.
 * @returns after every listener has settled; a listener failure is logged
 *   and contained, since settlement only finishes optional derived work.
 */
async settle(session: Session): Promise<void>

/**
 * Look up a live session.
 * @param id - the session id to look up.
 * @returns the session, or undefined when no live session has that id.
 */
get(id: SessionId): Session | undefined

/**
 * All live sessions, in creation order.
 * @returns a fresh array; mutating it does not affect the store.
 */
list(): Session[]

/**
 * Create a live child session from a stable prefix of a live source.
 * `boundary` is an inclusive source event seq; omitted means the source's
 * current last event. The selected slice may end with a between-turn event
 * but must not end inside an open turn.
 *
 * @param source - Live source session object or id.
 * @param boundary - Inclusive source event seq to fork through; omitted means
 *   the source's current last event, and omitted on an empty source forks an
 *   empty child.
 * @param childSessionId - Optional child session id; omitted delegates to
 *   `SessionStore`'s id policy.
 * @returns The created live child session.
 */
fork(source: SessionForkSource, boundary?: SessionSeq, childSessionId?: SessionId): Session
```

Types: [CreateSessionOptions](persistence.md) · [PrepareSessionOptions](persistence.md) · [RestoredSessionOptions](persistence.md) · [SessionId](core.md)

Source: [`packages/core/session/src/index.ts`](../../packages/core/session/src/index.ts)

<a id="api-session-events"></a>

### `api-session/*` events

<a id="api-sessionactivity--emit"></a>

#### `api-session/activity` — emit

One user-authored durable message advanced Session list activity.

```ts cordis-catalog
/**
 * One user-authored durable message advanced Session list activity.
 * @mode emit
 * @param sessionId - addressed Session identity.
 * @param updatedAt - durable message time used for list ordering.
 */
'api-session/activity'(sessionId: SessionId, updatedAt: number): void
```

Types: [SessionId](core.md)

Source: [`packages/api/session-controller/src/types.ts`](../../packages/api/session-controller/src/types.ts)

<a id="api-sessionadded--emit"></a>

#### `api-session/added` — emit

A Session became visible to Session list consumers.

```ts cordis-catalog
/**
 * A Session became visible to Session list consumers.
 * @mode emit
 * @param summary - initial list row for the Session.
 * @param owner - account for metadata-only rows whose Session is not live locally.
 */
'api-session/added'(summary: SessionSummary, owner?: string): void
```

Source: [`packages/api/session-controller/src/types.ts`](../../packages/api/session-controller/src/types.ts)

<a id="api-sessionerror--emit"></a>

#### `api-session/error` — emit

One Agent failed outside a durable turn position.

```ts cordis-catalog
/**
 * One Agent failed outside a durable turn position.
 * @mode emit
 * @param sessionId - Agent and Session identity.
 * @param message - user-safe failure chain.
 */
'api-session/error'(sessionId: SessionId, message: string): void
```

Types: [SessionId](core.md)

Source: [`packages/api/session-controller/src/types.ts`](../../packages/api/session-controller/src/types.ts)

<a id="api-sessioninput-failed--emit"></a>

#### `api-session/input-failed` — emit

Input sent to another device of the account was never applied.

```ts cordis-catalog
/**
 * Input sent to another device of the account was never applied.
 * @mode emit
 * @param sessionId - Agent and Session identity.
 * @param notice - what was not applied and why.
 * @param owner - the account that typed it, which the event is delivered to.
 */
'api-session/input-failed'(sessionId: SessionId, notice: SessionInputNotice, owner: string | undefined): void
```

Types: [SessionId](core.md)

Source: [`packages/api/session-controller/src/types.ts`](../../packages/api/session-controller/src/types.ts)

<a id="api-sessionpublished-apps--bail"></a>

#### `api-session/published-apps` — bail

Ask, before a Session is deleted, for the published apps it made. A listener that keeps published apps answers their public addresses, and the delete is refused with `session/delete-unavailable` until none is left; no answer lets the delete go on. Synchronous: a listener answers from what it holds in memory.

```ts cordis-catalog
/**
 * Ask, before a Session is deleted, for the published apps it made. A listener that keeps published apps answers
 * their public addresses, and the delete is refused with `session/delete-unavailable` until none is left; no
 * answer lets the delete go on. Synchronous: a listener answers from what it holds in memory.
 * @mode bail
 * @param header - the Session about to be deleted.
 */
'api-session/published-apps'(header: SessionHeader): readonly string[] | undefined
```

Types: [SessionHeader](persistence.md)

Source: [`packages/api/session-controller/src/types.ts`](../../packages/api/session-controller/src/types.ts)

<a id="api-sessionreach--emit"></a>

#### `api-session/reach` — emit

Which Sessions an account may see changed without any of them changing, as when it joined, left or changed role in a shared project; its Clients read their Session list again. Delivered to that account only.

```ts cordis-catalog
/**
 * Which Sessions an account may see changed without any of them changing, as when it joined, left or changed role in
 * a shared project; its Clients read their Session list again. Delivered to that account only.
 * @mode emit
 * @param account - the account whose list changed.
 */
'api-session/reach'(account: string): void
```

Source: [`packages/api/session-controller/src/types.ts`](../../packages/api/session-controller/src/types.ts)

<a id="api-sessionremoved--emit"></a>

#### `api-session/removed` — emit

A Session left the live Host registry.

```ts cordis-catalog
/**
 * A Session left the live Host registry.
 * @mode emit
 * @param sessionId - removed Session identity.
 * @param reach - the account and shared project the Session belonged to, since nothing on this Host names them
 * once it is gone.
 */
'api-session/removed'(sessionId: SessionId, reach: SessionReach): void
```

Types: [SessionId](core.md)

Source: [`packages/api/session-controller/src/types.ts`](../../packages/api/session-controller/src/types.ts)

<a id="api-sessionstatus--emit"></a>

#### `api-session/status` — emit

One Agent changed running state.

```ts cordis-catalog
/**
 * One Agent changed running state.
 * @mode emit
 * @param sessionId - Agent and Session identity.
 * @param running - whether the Agent is running.
 */
'api-session/status'(sessionId: SessionId, running: boolean): void
```

Types: [SessionId](core.md)

Source: [`packages/api/session-controller/src/types.ts`](../../packages/api/session-controller/src/types.ts)

<a id="session-events"></a>

### `session/*` events

<a id="sessioncreated--emit"></a>

#### `session/created` — emit

Creation announcement during session publication. A synchronous throw vetoes and rolls back with a paired disposal; detach requested during dispatch is deferred. A returned-promise rejection is logged but cannot retroactively veto this synchronous boundary. Scope-filtered dispatch (`@aeven/scope`): agent-scoped listeners receive only sessions entered through that agent's context.

```ts cordis-catalog
/**
 * Creation announcement during session publication. A synchronous throw vetoes and rolls
 * back with a paired disposal; detach requested during dispatch is deferred.
 * A returned-promise rejection is logged but cannot retroactively veto this
 * synchronous boundary.
 * Scope-filtered dispatch (`@aeven/scope`): agent-scoped listeners
 * receive only sessions entered through that agent's context.
 * @param session - the session just entered and announced.
 * @avnScopeScan unsupported
 * @mode emit
 */
'session/created'(this: Scoped<Session>, session: Session): void
```

Types: [Scoped](scope.md)

Source: [`packages/core/session/src/index.ts`](../../packages/core/session/src/index.ts)

<a id="sessiondisposed--emit"></a>

#### `session/disposed` — emit

Emitted once when an announced session leaves the store, including publication rollback, but never for an entry whose creation announcement did not begin. Listener failures are logged and contained. Scope-filtered dispatch (`@aeven/scope`) reuses the owner scope.

```ts cordis-catalog
/**
 * Emitted once when an announced session leaves the store, including
 * publication rollback, but never for an entry whose creation announcement
 * did not begin. Listener failures are logged and contained.
 * Scope-filtered dispatch (`@aeven/scope`) reuses the owner scope.
 * @param session - the session that is no longer live in the store.
 * @avnScopeScan unsupported
 * @mode emit
 */
'session/disposed'(this: Scoped<Session>, session: Session): void
```

Types: [Scoped](scope.md)

Source: [`packages/core/session/src/index.ts`](../../packages/core/session/src/index.ts)

<a id="sessionevent--emit"></a>

#### `session/event` — emit

Post-commit, fire-and-forget append feed. The listener snapshot resolves before the log push, but callbacks run after it; observer failures are logged and contained without making the committed append fail. Scope-filtered dispatch (`@aeven/scope`): agent-scoped listeners receive only events from sessions entered through that agent's context.

```ts cordis-catalog
/**
 * Post-commit, fire-and-forget append feed. The listener snapshot resolves
 * before the log push, but callbacks run after it; observer failures are
 * logged and contained without making the committed append fail.
 * Scope-filtered dispatch (`@aeven/scope`): agent-scoped listeners
 * receive only events from sessions entered through that agent's context.
 * @param session - the session whose log grew.
 * @param event - the appended event, exactly as recorded.
 * @avnScopeScan unsupported
 * @mode emit
 */
'session/event'(this: Scoped<Session>, session: Session, event: SessionEvent): void
```

Types: [Scoped](scope.md)

Source: [`packages/core/session/src/index.ts`](../../packages/core/session/src/index.ts)

<a id="sessionflush--parallel"></a>

#### `session/flush` — parallel

Awaited parallel durability checkpoint: every listener runs and the caller awaits all of them, with no waterfall veto. Scope-filtered dispatch (`@aeven/scope`) reuses the session's owner scope.

```ts cordis-catalog
/**
 * Awaited parallel durability checkpoint: every listener runs and the
 * caller awaits all of them, with no waterfall veto. Scope-filtered dispatch
 * (`@aeven/scope`) reuses the session's owner scope.
 * @param session - the session whose buffered events must reach durable storage.
 * @avnScopeScan unsupported
 * @mode parallel
 */
'session/flush'(this: Scoped<Session>, session: Session): Promise<void> | void
```

Types: [Scoped](scope.md)

Source: [`packages/core/session/src/index.ts`](../../packages/core/session/src/index.ts)

<a id="sessionsettle--parallel"></a>

#### `session/settle` — parallel

Awaited parallel settlement before a process ends its ownership of a session, such as a one-shot run about to exit: listeners finish background work derived from the session before their promise settles. Long-running hosts need not dispatch it. Scope-filtered dispatch (`@aeven/scope`) reuses the session's owner scope.

```ts cordis-catalog
/**
 * Awaited parallel settlement before a process ends its ownership of a
 * session, such as a one-shot run about to exit: listeners finish
 * background work derived from the session before their promise settles.
 * Long-running hosts need not dispatch it. Scope-filtered dispatch
 * (`@aeven/scope`) reuses the session's owner scope.
 * @param session - the session whose owner is about to end it.
 * @avnScopeScan unsupported
 * @mode parallel
 */
'session/settle'(this: Scoped<Session>, session: Session): Promise<void> | void
```

Types: [Scoped](scope.md)

Source: [`packages/core/session/src/index.ts`](../../packages/core/session/src/index.ts)

<a id="session-handoff-events"></a>

### `session-handoff/*` events

<a id="session-handoffcatalog--emit"></a>

#### `session-handoff/catalog` — emit

The account's conversation metadata changed, including histories not downloaded here.

```ts cordis-catalog
/**
 * The account's conversation metadata changed, including histories not downloaded here.
 * @mode emit
 * @param owner - account whose catalog changed.
 */
'session-handoff/catalog'(owner: string): void
```

Source: [`packages/session/session-handoff/src/index.ts`](../../packages/session/session-handoff/src/index.ts)

<a id="session-handoffimported--emit"></a>

#### `session-handoff/imported` — emit

Events another device published for a session were stored on this device; one import pass emits once.

```ts cordis-catalog
/**
 * Events another device published for a session were stored on this device; one import pass emits once.
 * @mode emit
 * @param owner - the account the session belongs to.
 * @param sessionId - the session whose stored log grew.
 */
'session-handoff/imported'(owner: string, sessionId: SessionId): void
```

Types: [SessionId](core.md)

Source: [`packages/session/session-handoff/src/index.ts`](../../packages/session/session-handoff/src/index.ts)

<a id="session-handoffinput--parallel"></a>

#### `session-handoff/input` — parallel

An input some device of the account submitted is to be applied on this device. Listeners apply it as the session's owner and reject when this device cannot apply it, such as when it cannot serve the session's model; a rejected input stays in the account's inbox for another device.

```ts cordis-catalog
/**
 * An input some device of the account submitted is to be applied on this device. Listeners apply it as the
 * session's owner and reject when this device cannot apply it, such as when it cannot serve the session's
 * model; a rejected input stays in the account's inbox for another device.
 * @mode parallel
 * @param owner - the account the session belongs to.
 * @param sessionId - the session.
 * @param input - the submitted input.
 */
'session-handoff/input'(owner: string, sessionId: SessionId, input: SessionHandoffInput): Promise<void>
```

Types: [SessionId](core.md)

Source: [`packages/session/session-handoff/src/index.ts`](../../packages/session/session-handoff/src/index.ts)

<a id="session-handoffinputs--emit"></a>

#### `session-handoff/inputs` — emit

The messages waiting to be applied to a session changed; read them with SessionHandoff.pendingInputs.

```ts cordis-catalog
/**
 * The messages waiting to be applied to a session changed; read them with {@link SessionHandoff.pendingInputs}.
 * @mode emit
 * @param owner - the account the session belongs to.
 * @param sessionId - the session.
 */
'session-handoff/inputs'(owner: string, sessionId: SessionId): void
```

Types: [SessionId](core.md)

Source: [`packages/session/session-handoff/src/index.ts`](../../packages/session/session-handoff/src/index.ts)

<a id="session-handoffjob-request--emit"></a>

#### `session-handoff/job-request` — emit

Another device of the account asked this device to act on a background job of a session that runs here, such as stopping it; the request is the asking Consumer's JSON, delivered once.

```ts cordis-catalog
/**
 * Another device of the account asked this device to act on a background job of a session that runs here, such as
 * stopping it; the request is the asking Consumer's JSON, delivered once.
 * @mode emit
 * @param owner - the account the session belongs to.
 * @param sessionId - the session.
 * @param request - the request, as {@link SessionHandoff.requestJob} received it.
 */
'session-handoff/job-request'(owner: string, sessionId: SessionId, request: unknown): void
```

Types: [SessionId](core.md)

Source: [`packages/session/session-handoff/src/index.ts`](../../packages/session/session-handoff/src/index.ts)

<a id="session-handoffjobs--emit"></a>

#### `session-handoff/jobs` — emit

The background jobs another device shares for a session changed, or that device's share lapsed; read them with SessionHandoff.jobsOf.

```ts cordis-catalog
/**
 * The background jobs another device shares for a session changed, or that device's share lapsed; read them with
 * {@link SessionHandoff.jobsOf}.
 * @mode emit
 * @param owner - the account the session belongs to.
 * @param sessionId - the session.
 */
'session-handoff/jobs'(owner: string, sessionId: SessionId): void
```

Types: [SessionId](core.md)

Source: [`packages/session/session-handoff/src/index.ts`](../../packages/session/session-handoff/src/index.ts)

<a id="session-handofflive--emit"></a>

#### `session-handoff/live` — emit

The live state another device publishes for a session it writes changed; read it with SessionHandoff.liveOf.

```ts cordis-catalog
/**
 * The live state another device publishes for a session it writes changed; read it with
 * {@link SessionHandoff.liveOf}.
 * @mode emit
 * @param owner - the account the session belongs to.
 * @param sessionId - the session.
 */
'session-handoff/live'(owner: string, sessionId: SessionId): void
```

Types: [SessionId](core.md)

Source: [`packages/session/session-handoff/src/index.ts`](../../packages/session/session-handoff/src/index.ts)

<a id="session-handoffreleased--parallel"></a>

#### `session-handoff/released` — parallel

Another device of the account took over writing a session this device wrote. Listeners stop running it here; its new events arrive like any other device's.

```ts cordis-catalog
/**
 * Another device of the account took over writing a session this device wrote. Listeners stop running it
 * here; its new events arrive like any other device's.
 * @mode parallel
 * @param owner - the account the session belongs to.
 * @param sessionId - the session.
 */
'session-handoff/released'(owner: string, sessionId: SessionId): void | Promise<void>
```

Types: [SessionId](core.md)

Source: [`packages/session/session-handoff/src/index.ts`](../../packages/session/session-handoff/src/index.ts)
<!-- END GENERATED cordis-surface -->
