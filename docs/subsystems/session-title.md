# Session Titles

English | [中文](session-title.zh.md)

Durable latest-wins title state and the optional asynchronous provider vocabulary owned by [`@aeven/session-title`](../../packages/session/session-title). The shared LLM helper owns the exact auxiliary request record. Package READMEs own timing, fallback, failure, and fork behavior; the generated [persistence catalog](../persistence-catalog.md) owns the complete event declarations.

Sources: [`packages/session/session-title/src/index.ts`](../../packages/session/session-title/src/index.ts), [`packages/session/session-title-llm/src/index.ts`](../../packages/session/session-title-llm/src/index.ts)

## Durable title state

`SessionTitleProviderId` is recorded for provider-produced revisions. `SessionTitleEventData` lists the exact human-message seqs used for the title, while `SessionTitleSnapshot` adds the durable event envelope facts returned by `ctx.sessionTitle.get()` and `foldSessionTitle()`. The `title` projection keeps its version-1 state and client view as only the title string or `null`, so existing persisted cache rows remain readable.

```ts type-equiv
/** Identifies one session-title provider registration. */
type SessionTitleProviderId = Branded<'SessionTitleProviderId'>
```

```ts type-equiv
/** Exact auxiliary model route that produced a title. */
interface SessionTitleModelProvenance {
  /** Registered LLM provider route. */
  readonly provider: string
  /** Provider model id. */
  readonly model: string
}
```

```ts type-equiv
/** Durable ownership record for an accepted session title. */
type SessionTitleSource =
  | { readonly kind: 'fallback' }
  | {
    readonly kind: 'provider'
    readonly provider: SessionTitleProviderId
    readonly model?: SessionTitleModelProvenance
  }
  | {
    /** Explicit user rename: pins the title — automatic generation stops scheduling. */
    readonly kind: 'user'
  }
```

```ts type-equiv
/** Payload of the log-only `session/title` event. */
interface SessionTitleEventData {
  /** Normalized non-empty title text. */
  readonly title: string
  /** Exact human `user/message` seqs used to derive this title; empty for an explicit user rename. */
  readonly messageSeqs: SessionSeq[]
  /** Whether the built-in fallback, a registered provider, or the user supplied the title. */
  readonly source: SessionTitleSource
}
```

```ts type-equiv
/** Latest folded title plus the title event's durable envelope facts. */
interface SessionTitleSnapshot extends SessionTitleEventData {
  /** Seq of the latest `session/title` event. */
  readonly eventSeq: SessionSeq
  /** Timestamp of the latest `session/title` event. */
  readonly updatedAt: number
}
```

## Auxiliary request record

The shared LLM helper records each validated, dispatchable title request before calling the model. The payload reproduces the model-visible system and message input, routing, output limit, provider ownership, and source-message attribution even when generation later fails.

```ts type-equiv
/** Exact model-visible request recorded before one auxiliary title dispatch. */
interface SessionTitleLlmRequestEventData {
  /** Registered title-provider identity responsible for the request. */
  readonly titleProvider: SessionTitleProviderId
  /** Exact human `user/message` seqs represented in `messages`. */
  readonly messageSeqs: SessionSeq[]
  /** Exact auxiliary LLM route. */
  readonly route: SessionTitleModelProvenance
  /** Exact auxiliary system prompt. */
  readonly system: string
  /** Exact auxiliary message list. */
  readonly messages: Message[]
  /** Exact auxiliary output-token cap. */
  readonly maxTokens: number
}
```

## Provider input and output

The service snapshots eligible messages through one revision. A provider returns only seqs from that request; service-owned acceptance verifies ordering, normalizes the title, enforces the byte limit, and appends the title with its source-message seqs and source kind.

```ts type-equiv
/** One eligible human title input exposed to title providers. */
interface SessionTitleUserMessage {
  /** Source `user/message` event seq. */
  readonly seq: SessionSeq
  /** Concatenated text blocks, or `Image` for an image-only prompt. */
  readonly text: string
}
```

```ts type-equiv
/** Automatic generation cadence owned by a registered provider. */
type SessionTitleAutomaticMode = 'first-prompt' | 'all-prompts'
```

```ts type-equiv
/** Immutable input supplied to one title-provider call. */
interface SessionTitleProviderRequest {
  /** Live session being titled. */
  readonly session: Session
  /** All eligible human messages through this generation revision. */
  readonly messages: readonly SessionTitleUserMessage[]
  /** Exact current logged main-request route, when one has been recorded. */
  readonly route?: SessionTitleModelProvenance
  /** Cancellation for supersession, disposal, timeout composition, or the explicit caller. */
  readonly signal: AbortSignal
}
```

```ts type-equiv
/** Provider output before service-owned normalization and log acceptance. */
interface SessionTitleProviderResult {
  /** Proposed title text. */
  readonly title: string
  /** Exact seqs from `request.messages` used by this result. */
  readonly messageSeqs: readonly SessionSeq[]
  /** Auxiliary LLM route, when generation used a model. */
  readonly model?: SessionTitleModelProvenance
}
```

```ts type-equiv
/** One optional asynchronous title implementation registered with the service. */
interface SessionTitleProvider {
  /** Stable id of the provider recorded with the title. */
  readonly id: SessionTitleProviderId
  /** When new human prompts start automatic generation. */
  readonly automatic: SessionTitleAutomaticMode
  /**
   * Produce one title revision.
   * @param request - message snapshot, current route, session, and cancellation.
   * @returns proposed title plus exact input seqs and the optional provider/model route used to generate it.
   */
  generate(request: SessionTitleProviderRequest): Promise<SessionTitleProviderResult>
}
```

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxsessiontitle--sessiontitleservice"></a>

### `ctx.sessionTitle` — `SessionTitleService`

Log-backed title fold plus asynchronous fallback generation.

```ts cordis-catalog
/**
 * Read the latest folded title from one live or replayed session.
 * @param session - session whose log is the title source of truth.
 * @returns latest title snapshot, or `undefined` before eligible input.
 */
get(session: Session): SessionTitleSnapshot | undefined

/**
 * Accept an explicit user title. Appends a `session/title` event with the
 * `user` source, which pins the title: in-flight automatic generation is
 * superseded and later user messages schedule none (an explicit
 * {@link SessionTitleService.refresh} remains the deliberate unpin).
 * @param session - exact live session to rename.
 * @param title - raw user input; normalized before acceptance.
 * @returns the accepted title snapshot.
 * @throws {SessionTitleInvalidError} when the title normalizes to empty.
 * @throws {Error} when the session is not live or the service is disposed.
 */
rename(session: Session, title: string): SessionTitleSnapshot

/**
 * Explicitly retry the registered provider, or materialize the built-in
 * fallback when no provider is registered.
 * @param session - exact live session to refresh.
 * @param signal - optional caller cancellation.
 * @returns latest accepted title, or `undefined` when no eligible input exists.
 */
async refresh(session: Session, signal?: AbortSignal): Promise<SessionTitleSnapshot | undefined>

/**
 * Register the sole optional title provider. Disposal aborts its pending and
 * active work before another provider may register.
 * @param provider - provider identity, cadence, and generation function.
 * @returns exact Cordis effect disposer, which settles after active calls quiesce.
 */
register(provider: SessionTitleProvider): () => Promise<void>
```

Types: [Session](session.md)

Source: [`packages/session/session-title/src/index.ts`](../../packages/session/session-title/src/index.ts)

<a id="ctxworkingdirectory--workingdirectoryservice"></a>

### `ctx.workingDirectory` — `WorkingDirectoryService`

Directory resolution and change for one session.

```ts cordis-catalog
/**
 * The directory pair in force for a session on this device.
 * @param session - the session to resolve.
 * @returns the local directory and workspace root, why this device has none,
 *   or the fact that the session records no directory at all.
 */
local(session: Session): LocalDirectory

/**
 * The directory pair in force on this device for a session this process
 * holds no Session object for — an idle one, or a replica another device
 * runs — from its stored header and folded `workingDirectory` projection.
 * Answers exactly as {@link local} would for the same log.
 * @param header - the session's stored header.
 * @param logged - the folded `workingDirectory` projection of its log, when one was read.
 * @returns the local directory and workspace root, why this device has none,
 *   or the fact that the session records no directory at all.
 */
observed(header: SessionHeader, logged: WorkingDirectoryProjection | undefined): LocalDirectory

/**
 * The directory in force for a session on this device.
 * @param session - the session whose tool calls resolve paths against it.
 * @returns the local directory, or undefined when this device has none — read
 *   {@link local} to tell a refusal from a session that records none.
 */
of(session: Session): string | undefined

/**
 * The workspace root in force for a session on this device: the directory
 * sandboxed writes are confined to.
 * @param session - the session to resolve.
 * @returns the local root, or undefined when this device has none.
 */
rootOf(session: Session): string | undefined

/**
 * Resolve a path the way the tools do, without touching the filesystem.
 * @param session - the session supplying the base directory.
 * @param path - absolute, or relative to {@link of}.
 * @returns the normalized absolute path.
 * @throws {WorkingDirectoryUnavailableError} when this device has no directory
 *   for a session that records one, so a relative path cannot resolve here.
 * @throws when the session records no directory at all and `path` is relative.
 */
resolve(session: Session, path: string): string

/**
 * Move the session into a directory and record it in the log. The
 * workspace root stays where it is.
 *
 * The directory must already exist: this changes where later calls run, it
 * does not create directories. A relative target resolves against the current
 * directory, so successive changes compose the way a shell's `cd` does.
 * @param session - the session to move.
 * @param target - absolute, or relative to the current directory.
 * @returns the absolute directory now in force.
 * @throws when the target is empty, missing, or not a directory.
 */
async change(session: Session, target: string): Promise<string>

/**
 * Register a folder on this device that a session made or works in as a hidden workspace of the session's account
 * when no workspace of that account and no account folder holds it, so workspace sync carries its files to the
 * account's other devices while no workspace list shows it. The workspace is the nearest folder from `directory`
 * upward that holds a `package.json` or a `.git`, else `directory` itself. The session stays in the workspace it
 * is filed in.
 *
 * Nothing is registered for the home directory or a folder above it, a filesystem root, the system's temporary
 * folder, or a folder that contains a workspace or the account folder, and nothing on a Host without folders of
 * its own or for a subagent's session. The caller vouches that the folder on this disk is the session's, which a
 * path read from a copy of another device's log does not show. A failed registration is logged.
 * @param header - the header of the session.
 * @param directory - an absolute folder on this device that the session made or works in.
 */
adoptFolder(header: SessionHeader, directory: string): void

/**
 * Move the session into another workspace: the directory becomes both the
 * working directory and the root sandboxed writes are confined to.
 * @param session - the session to move.
 * @param target - absolute, or relative to the current directory.
 * @returns the absolute directory now in force.
 * @throws when the target is empty, missing, or not a directory.
 */
async enter(session: Session, target: string): Promise<string>

/**
 * {@link enter} for a directory the caller has just created and checked, in
 * a window that cannot await — a child agent's creation setup.
 * @param session - the session to move.
 * @param path - absolute path of an existing directory.
 */
enterVerified(session: Session, path: string): void

/**
 * Start a child session where its parent works: copy the parent's logged
 * directory and workspace root onto the child's log. A parent still in its
 * header directory leaves the child on its own header.
 *
 * A parent working through this device's workspace binding has no portable
 * directory to copy: the child's own header already names this device's
 * directory, and copying the parent's recorded path would carry another
 * machine's spelling into the child's synced log.
 * @param child - the child session, inside its creation window.
 * @param parent - the delegating session.
 */
inherit(child: Session, parent: Session): void
```

Types: [Session](session.md) · [SessionHeader](persistence.md)

Source: [`packages/session/working-directory/src/index.ts`](../../packages/session/working-directory/src/index.ts)

<a id="ctxworktrees--worktrees"></a>

### `ctx.worktrees` — `Worktrees`

The git worktree service, registered as `ctx.worktrees`.

```ts cordis-catalog
/**
 * Registered checkouts of the session's repository, main working tree first.
 * @param session - the session whose repository is listed.
 * @param signal - cancels the git call.
 * @returns one entry per registered worktree.
 */
async list(session: Session, signal?: AbortSignal): Promise<WorktreeInfo[]>

/**
 * Create a branch-backed checkout and move the session into it.
 * @param session - the session that will work in the new checkout.
 * @param request - optional name and starting revision.
 * @param signal - cancels the git and setup calls.
 * @returns the checkout path, its branch, its base commit, the repository root, and the setup outcome.
 */
async create(session: Session, request: CreateWorktreeRequest = {}, signal?: AbortSignal): Promise<CreatedWorktree>

/**
 * Create a checkout for a delegated child from a snapshot of the parent's
 * working tree, and record it on the parent's log. The child moves in
 * through {@link adopt} while it is composed.
 * @param parent - the delegating session.
 * @param child - the child session the checkout is for.
 * @param signal - cancels the git and setup calls.
 * @returns the checkout, or undefined when isolation is off, or the parent
 *   works outside a git repository or in one without commits.
 */
async isolate(parent: Session, child: SessionId, signal?: AbortSignal): Promise<CreatedWorktree | undefined>

/**
 * Move a child session into the checkout {@link isolate} created for it.
 * @param child - the child session, inside its creation window.
 * @param worktree - the checkout created for it.
 */
adopt(child: Session, worktree: CreatedWorktree): void

/**
 * Remove a checkout and optionally its branch. When the session works in
 * the checkout, it moves back to the repository's main working tree first.
 * @param session - the session removing the checkout.
 * @param name - checkout name; omit for the checkout the session works in.
 * @param options - `deleteBranch` deletes the branch when it is merged into the main working tree's HEAD.
 * @param signal - cancels the git calls.
 * @returns what was removed and where the session works afterwards.
 * @throws when the checkout has uncommitted changes, or the branch is unmerged.
 */
async remove( session: Session, name: string | undefined, options: { deleteBranch: boolean }, signal?: AbortSignal, ): Promise<RemovedWorktree>
```

Types: [Session](session.md) · [SessionId](core.md)

Source: [`packages/session/worktrees/src/index.ts`](../../packages/session/worktrees/src/index.ts)

<a id="working-directory-events"></a>

### `working-directory/*` events

<a id="working-directoryaccount-folder--bail"></a>

#### `working-directory/account-folder` — bail

Ask for the folder an account keeps its files in on this device, where a Host with folders of its own gives a session that records no directory, or that sits in a workspace without a folder, its directory: `<folder>/chats`, the folder a Host with `managedRoot` uses under `<managedRoot>/<owner>` for the same sessions. No answer leaves the session without a directory. Synchronous, because directory resolution is.

```ts cordis-catalog
/**
 * Ask for the folder an account keeps its files in on this device, where a Host with folders of its own gives a
 * session that records no directory, or that sits in a workspace without a folder, its directory: `<folder>/chats`,
 * the folder a Host with `managedRoot` uses under `<managedRoot>/<owner>` for the same sessions. No answer leaves
 * the session without a directory.
 * Synchronous, because directory resolution is.
 * @param owner - the account, which owns the session.
 * @mode bail
 */
'working-directory/account-folder'(owner: string): string | undefined
```

Source: [`packages/session/working-directory/src/index.ts`](../../packages/session/working-directory/src/index.ts)

<a id="working-directoryerased-folders--bail"></a>

#### `working-directory/erased-folders` — bail

Ask, when a session is erased, for the folders it made that go with it whole, such as an app's project folder with its packages and build. A listener answers them relative to the session's workspace root. A folder is removed only when it resolves inside the account's chats folder and the erased log records a file the session produced inside it. Synchronous: it is asked while the erase is announced.

```ts cordis-catalog
/**
 * Ask, when a session is erased, for the folders it made that go with it whole, such as an app's project folder
 * with its packages and build. A listener answers them relative to the session's workspace root. A folder is
 * removed only when it resolves inside the account's chats folder and the erased log records a file the session
 * produced inside it. Synchronous: it is asked while the erase is announced.
 * @param header - the erased session's header.
 * @mode bail
 */
'working-directory/erased-folders'(header: SessionHeader): readonly string[] | undefined
```

Types: [SessionHeader](persistence.md)

Source: [`packages/session/working-directory/src/index.ts`](../../packages/session/working-directory/src/index.ts)
<!-- END GENERATED cordis-surface -->
