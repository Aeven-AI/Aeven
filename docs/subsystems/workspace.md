# Workspaces

English | [中文](workspace.zh.md)

A workspace is the persistent record of a directory the user works in: a stable id over a canonical path, a display title, and the ordered account of sessions that belong to it. The subsystem is one package ([avn-workspace](../../packages/workspace/workspace), `ctx.workspaceRegistry`) — an optional host-side capability, not part of the agent-loop spine, and invisible to models (no tools, no prompt text, no session events). It stores its records through the [storage domain form](storage.md) and validates session membership against [`SessionHeader.cwd`](persistence.md#sessionheader--metadata-beside-the-log), so `storageDomain` and `sessionPersistence` are mandatory startup dependencies: an unavailable persistence peer leaves the plugin pending rather than being mistaken for an empty history. Design record: [domain KV storage Agent Note](../../.agents/notes/proposed/architecture/2026-07-24-domain-kv-storage-and-workspace.md); bootstrap and GUI ordering: [Workspace UI product-flow Agent Note](../../.agents/notes/implemented/feature/2026-07-25-workspace-ui-product-flow.md).

Source: [`packages/workspace/workspace/src/types.ts`](../../packages/workspace/workspace/src/types.ts)

## Identity

```ts type-equiv
/**
 * Identifies one workspace record. A generated uuid, never the path: path
 * normalization rewrites paths, and a reference anchor must stay stable.
 */
type WorkspaceId = Branded<'WorkspaceId'>
```

`WorkspaceId` is a [branded id](core.md#branded-ids). Path identity is separate: `realpathNormalize` (`fs.realpath`; trailing slashes, `..`, and symlinks resolved) is the one uniqueness canon — workspace paths are stored canonicalized, uniqueness is string equality of canonical paths (a symlink to an owned directory collides), and attach-time session cwd checks go through the same canon. That canon governs `kind: 'folder'` records only: a record with no directory binding has no path identity to canonicalize or to collide on, which is why uniqueness skips it rather than treating two pathless records as sharing a path neither of them has.

## The workspace entity

Consumers see only the `Workspace` interface; the implementation stays package-private.

```ts type-equiv
/**
 * One workspace: a stable id over a filesystem binding, a display title, and an
 * ordered candidate account of sessions. Membership requires an id on that
 * account, plus agreement between the session's location and the workspace's:
 * a `folder` workspace also demands a session header whose canonical cwd equals
 * the workspace path, while a workspace with no directory demands a session
 * that records no cwd either. Consumers only see this interface; the
 * implementation stays private.
 */
interface Workspace {
  /** Stable record id (generated uuid). */
  readonly id: WorkspaceId

  /**
   * Whether this is the registry's built-in workspace: the one registration the
   * product guarantees a reader has, pinned at the head of the order and
   * refusing delete, rename, and move. Consumers render it as a fixed part of
   * the product rather than as a registration the reader owns, which is why the
   * bit travels outward as a fact instead of being inferred from an id or title.
   */
  readonly isDefault: boolean

  /**
   * Whether this registration is fixed product structure: the default
   * workspace, or a pathless workspace a plugin declared through
   * `WorkspaceRegistry.builtIn`. A built-in workspace refuses delete, rename,
   * and move, and every account can reach it.
   */
  readonly isBuiltIn: boolean

  /**
   * Whether the workspace was registered only so its files travel between the account's devices, such as a project
   * folder a session made outside every workspace. No workspace list shows a hidden workspace; sync and file reads
   * treat it as any other. Registering its directory through `WorkspaceRegistry.create` clears the bit.
   */
  readonly hidden: boolean

  /**
   * When a reader moved the workspace to the Trash, as an ISO-8601 timestamp; undefined while it is listed. A trashed
   * workspace keeps its record, sessions, and directory: lists show it only in the Trash, `WorkspaceRegistry.restoreWorkspace`
   * lists it again, and the registry deletes it once it has been in the Trash for the configured number of days.
   */
  readonly trashedAt: string | undefined

  /**
   * How this workspace binds to a filesystem location. Consumers that need a
   * directory must narrow on `'folder'` (see `isFolderWorkspace`) rather than
   * assume {@link path} is present.
   */
  readonly kind: WorkspaceKind

  /**
   * Canonical directory path: the `fs.realpath` of the path given at create
   * time (trailing slashes, `..`, and symlinks all resolved). Present exactly
   * when {@link kind} is `'folder'`; a `virtual` or `remote` workspace has no
   * local directory and is always `undefined` here. Rewritten only by a
   * relink, which moves the workspace onto a new directory and records the old
   * one in {@link anchorPaths}; a directory that merely disappears stays named
   * here (see {@link status}).
   */
  readonly path: string | undefined

  /**
   * Directories this workspace occupied earlier on this device, most recent
   * first. Device-local: they never enter the account document. A session whose
   * record names one still belongs here, so a relink keeps its sessions.
   */
  readonly anchorPaths: readonly string[]

  /** Display title. Defaults to the final path segment, or a filesystem root's own spelling; duplicates are allowed. */
  readonly title: string

  /**
   * Account id of the signed-in user who created this workspace, absent when
   * nobody was signed in. A record written before workspaces carried an owner
   * answers with the one account all its sessions belong to, and with none when
   * they belong to several. One Host serves several accounts, and a workspace is
   * reachable only by its owner; the built-in workspace is the product's own
   * and is reachable by every account.
   */
  readonly owner: string | undefined

  /** ISO-8601 creation instant, stamped at create and never rewritten. */
  readonly createdAt: string

  /** ISO-8601 instant of the last durable mutation (create counts as one). */
  readonly updatedAt: string

  /**
   * Header-validated sessions in manually owned order: a new session is
   * prepended at attach, explicit reordering goes through
   * `insertSessionBefore`, and activity never reorders. The durable candidate
   * account is filtered synchronously for a folder workspace — missing
   * headers, invalid cwd values, and canonical cwd mismatches are never
   * returned — while a workspace with no directory binding has no such fact to
   * check and returns its account verbatim. A subsequent workspace mutation
   * prunes those filtered candidates durably.
   */
  readonly sessionIds: readonly SessionId[]

  /**
   * Replace the display title durably.
   * @param title - New title; any string, duplicates across workspaces allowed.
   * @returns resolution after durability.
   */
  setTitle(title: string): Promise<void>

  /**
   * Prepend a session to this workspace's candidate account. An already
   * accounted id resolves without writing, aside from the durable
   * filtered-candidate prune every accepted mutation performs. Otherwise the
   * candidate must agree with the workspace's own location: for a folder
   * workspace its live or persisted header cwd must resolve to an existing
   * directory equal to {@link path}, and for a workspace with no directory it
   * must record no cwd at all — a machine-local path inside a record expected
   * to travel between machines is refused rather than tolerated. Unknown ids,
   * missing or invalid cwd values, and mismatches reject without writing.
   * @param sessionId - The session to record.
   * @returns resolution after durability.
   */
  attachSession(sessionId: SessionId): Promise<void>

  /**
   * Move an accounted session within the manual order, DOM-insertBefore-like:
   * with an anchor the session lands before it, without one it appends to the
   * end. Only the moved id changes position. A session or anchor absent from
   * the account rejects without writing; a move to the current position
   * resolves without writing, aside from the durable filtered-candidate
   * prune every accepted mutation performs; decided on the domain write
   * chain.
   * @param sessionId - The accounted session to move.
   * @param beforeSessionId - Accounted anchor to insert before; omitted appends.
   * @returns resolution after durability.
   */
  insertSessionBefore(sessionId: SessionId, beforeSessionId?: SessionId): Promise<void>

  /**
   * Remove a session from this workspace's account. Idempotent: an id not on
   * the account resolves without writing, aside from the durable
   * filtered-candidate prune every accepted mutation performs; decided on
   * the domain write chain like attach. Never touches the session's own stored log.
   * @param sessionId - The session to remove.
   * @returns resolution after durability.
   */
  detachSession(sessionId: SessionId): Promise<void>

  /**
   * Live directory check, uncached: whether {@link path} currently exists and
   * is a directory. A missing directory never mutates the record — the
   * directory may only be temporarily moved. A workspace with no directory
   * binding is always `'ok'`: it makes no filesystem claim to check.
   * @returns `'ok'` when the directory exists, `'missing-dir'` otherwise.
   */
  status(): Promise<'ok' | 'missing-dir'>
}
```

Ownership truth is the record's ordered `sessionIds`, never derived from session cwd. Membership then requires an id on that account *plus* agreement between the session's location and the workspace's, and what "agreement" means follows from the record's `kind`: a `folder` workspace additionally requires a header whose canonical cwd equals the workspace path, so one session structurally belongs to at most one folder workspace, while a workspace with no directory binding requires the opposite — a session that records no cwd — because a machine-local path inside a record expected to travel between machines would make that record unportable. Failed writes reject (`insertSessionBefore` account errors as `WorkspaceMoveInvalidError`, storage failures as plain errors); every accepted mutation stamps `updatedAt` and durably prunes candidates that no longer pass the membership check.

## The registry: `ctx.workspaceRegistry`

`WorkspaceRegistry` ([signatures](#ctxworkspaceregistry--workspaceregistry)) owns registration and resolution. `create(path, title?)` requires a fully qualified path, canonicalizes it, rejects a nonexistent path (the original `ENOENT`) or a non-directory, returns the existing entity unchanged when the canonical path is already owned, and otherwise creates a record with `title ?? defaultWorkspaceTitle(path)` placed directly below the built-in workspace in the durable registry order, which the built-in holds against every move (different canonical paths may share a display title, and a path with no final segment uses its root spelling). `get(id)` and the ordered `list()` are synchronous cache reads; `resolveByPath(path)` applies the same fully qualified realpath canon without creating. `delete(id)` removes only the registration, order entry, and session account — the directory, user files, live sessions, and persisted logs are never touched, and the deleted workspace's sessions join the archive set in the same state write that drops it from the order ([decision](../../.agents/notes/implemented/feature/2026-07-27-workspace-registration-deletion.md)); unknown ids return `false`. Create and delete persist a pending-mutation marker before their two writes (record + order) can diverge; startup resolves exactly the marked mutation — by deleting the marked table row, which completes an interrupted delete and rolls back an interrupted create (the registration is re-creatable, so rollback is the safe direction) — and an unmarked order/table mismatch fails loud as corruption.

Sessions get their cwd at create time from whoever creates them, not from this registry — the API gateway resolves a new session's cwd from the chosen workspace's `path` (falling back to an explicit or default cwd), creates the session so the cwd lands in its immutable [`SessionHeader`](persistence.md#sessionheader--metadata-beside-the-log), then calls `attachSession`, which re-validates that stored header cwd against the workspace path. A workspace with no directory has no cwd to hand out, so that route does not apply to it. On the first successful start, the registry bootstraps history from persisted headers alone (`id`, `cwd`, `createdAt` — never event bodies), grouping sessions with a valid canonical cwd into per-directory workspaces, newest first; the initialized marker is written last so an interrupted bootstrap resumes safely. The bootstrap is one-time: cwd-less legacy sessions stay Ungrouped, and sessions created afterwards join a workspace only through `attachSession`. Bootstrap is also a folder-only mechanism by construction: it derives groups from header cwds, so a pathless record keeps the account it was stored with and is never re-derived from a header.

## Consumers

[`avn-workspace-controller`](../../packages/api/workspace-controller) serves workspace CRUD to GUI clients over `ctx.workspaceRegistry`, and [`avn-session-controller`](../../packages/api/session-controller) performs the create-session-then-attach flow above. [avn-agent-instructions](../../packages/context/agent-instructions) is **not** a consumer despite the name: it discovers AGENTS.md-style instruction files under an agent's own cwd and never touches `ctx.workspaceRegistry` — the shared word refers to the user's working directory, not to this registry's entities.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxappprojects--appprojects"></a>

### `ctx.appProjects` — `AppProjects`

The projects of pages on this machine's disk, and whether a page's site is published, for a reader outside the preview such as the card pictures and the Created list.

```ts cordis-catalog
/**
 * The project a page is the source page or the built page of.
 * @param page - the absolute path of a page on this machine's disk.
 * @returns the project, or undefined for a page that is not the `index.html` of a folder whose `package.json`
 * makes it a dev-server project, one of Vite or of Expo, nor of that project's build.
 */
projectAt(page: string): Promise<AppProject | undefined>

/**
 * Borrow the project's dev server, starting it when none runs; the caller releases it once done.
 * @param project - a project {@link AppProjects.projectAt} answered.
 * @returns the loan, or undefined on a Host without dev servers or when the server could not start.
 */
lend(project: AppProject): Promise<DevServerLoan | undefined>

/**
 * Open a phone app made in a conversation on a device the conversation holds, from the dev server its preview runs
 * on, which keeps running while the device stays open.
 * @param session - the conversation.
 * @param app - the app's folder as the model wrote it.
 * @param device - the conversation's open device.
 * @param signal - stops waiting for the app to open.
 * @returns whether the app opened, or why not.
 */
openOnDevice(session: Session, app: string, device: DeviceSession, signal: AbortSignal): Promise<PhoneOpenResult>

/**
 * Have a phone app's dev server compile its code for a platform while the device to show it starts. Never rejects: the
 * device asks for the code itself where this fails.
 * @param session - the conversation whose workspace holds the app.
 * @param app - the app's folder, as {@link AppProjects.openOnDevice} takes it.
 * @param platform - the device's platform.
 * @param signal - ends the work, such as when the device does not open.
 */
compileForDevice(session: Session, app: string, platform: DeviceSession['platform'], signal: AbortSignal): Promise<void>

/**
 * Whether a page's site has a published copy, read from the site registry in memory.
 * @param sessionId - the conversation whose workspace holds the page.
 * @param paths - the page's path in each form a site may have been opened under: relative to the workspace, or
 * absolute.
 * @returns true when the site of the folder named by any of the paths is published.
 */
published(sessionId: SessionId, paths: readonly string[]): boolean

/**
 * Public URL of a page's published copy, read from the site registry in memory.
 * @param sessionId - the conversation whose workspace holds the page.
 * @param paths - the page's path in each form a site may have been opened under, as for {@link AppProjects.published}.
 * @returns the published site's URL, or undefined when none of `paths` is published.
 */
publishedUrl?(sessionId: SessionId, paths: readonly string[]): string | undefined

/**
 * Keep a copy of a page's folder for the account's other devices, as the acting user: every file a preview of the
 * folder loads, including the files of {@link Config.leftOutFolders} its pages, scripts and stylesheets reference.
 * It runs in the background, one copy of a folder at a time, and a failure is logged. Nothing is kept on a Host
 * without {@link Config.keepCopies}, for a page this Host does not hold, or without an owner.
 * @param sessionId - the conversation whose workspace holds the page.
 * @param path - the page's path, relative to the workspace or absolute.
 * @param owner - the account the conversation belongs to.
 * @param stamp - a value that changes when the folder's files may have; a folder already kept under the same
 * stamp since this Host started is not read again. Absent, the folder is read.
 */
keepCopy(sessionId: SessionId, path: string, owner: string | undefined, stamp?: string): void

/**
 * Put a page's app online for a share link, as the caller: built and sent as a publish is, under a site of its own
 * whose name is derived from the account, conversation, and folder, so sharing the page again replaces that copy.
 * The page's own site, name, and published copy stay as they are. A page whose folder this Host does not hold is
 * sent from the copy another device of the account kept of it, as its preview here is served from that copy.
 * @param sessionId - the conversation whose workspace holds the page.
 * @param path - the page's path, relative to the workspace or absolute.
 * @param account - the account the share link is filed under.
 * @param signal - aborts the build and the transfer.
 * @returns the running app's address, or why it could not be put online.
 */
shareSite(sessionId: SessionId, path: string, account: string, signal: AbortSignal): Promise<SharedSiteResult>

/**
 * Find a page that has no file at its own path on this Host: in the copy another device of the caller's account kept
 * of its folder, such as one made in a folder of the desktop that file sync does not carry, or, for an app with no
 * page file, such as a phone app, in its build.
 * @param sessionId - the conversation the page belongs to.
 * @param path - the page's path, relative to the workspace or absolute.
 * @param account - the caller's account.
 * @param signal - aborts the lookup.
 * @returns the page's size and a reader of its bytes, or undefined when neither a copy the caller may read nor a
 * project held here has it.
 */
keptPage(sessionId: SessionId, path: string, account: string, signal: AbortSignal): Promise<KeptPage | undefined>
```

Types: [Session](session.md) · [SessionId](core.md)

Source: [`packages/host/app-preview/src/index.ts`](../../packages/host/app-preview/src/index.ts)

<a id="ctxartifacts--artifactsservice"></a>

### `ctx.artifacts` — `ArtifactsService`

Remote service behind the Artifacts page. It reads persisted Session history and never creates an Agent or Session; with `copyMaxBytes` set it resumes a stored Session through `sessionController.changeLog` to record the copies of its files, at most `copySessionsPerScan` per scan.

```ts cordis-catalog
/**
 * List the artifacts of the next Sessions the acting user may read, newest Session first.
 * @param request - where the previous page stopped.
 * @param signal - carrier cancellation.
 * @returns the page's artifacts, the cursor for the next page, and the scan progress.
 */
@Remote('list') async list(request: ArtifactListRequest, signal: AbortSignal): Promise<ArtifactListValue>

/**
 * Search the artifacts the acting user may read by what they are called, the conversation that made them, and
 * their own text, including PDF and Word text. The index is updated in the background from the stored Sessions;
 * a search answers from it at once and starts an update when Sessions changed since.
 * @param request - what the reader typed.
 * @param signal - carrier cancellation.
 * @returns the matching artifacts' ids, best first, and whether the index covered every Session.
 */
@Remote('search') async search(request: ArtifactSearchRequest, signal: AbortSignal): Promise<ArtifactSearchValue>
```

Source: [`packages/host/artifacts/src/index.ts`](../../packages/host/artifacts/src/index.ts)

<a id="ctxartifactthumbs--artifactthumbs"></a>

### `ctx.artifactThumbs` — `ArtifactThumbs`

The ids of card pictures, for the service that lists the files the pictures are of.

```ts cordis-catalog
/**
 * The id of the picture of a file on this device. The picture is drawn in the background when the account's
 * folder holds none under that id, so the account's other devices receive it without a reader opening the card here.
 * @param sessionId - the Session that made the file.
 * @param path - the file's path as the Session logged it.
 * @param locate - finds a path of that Session on this device.
 * @param edited - for a page, when its Session last changed a file in the page's folder, in milliseconds since the
 * epoch. For a page that is the `index.html` of an app project, it gives the picture a new id, which is drawn when a
 * card asks for it, else in the background once the project has gone `projectQuietMs` without a change.
 * @returns the id, or undefined for a file of a kind no renderer draws or one not here.
 */
idOf( sessionId: SessionId, path: string, locate: (path: string) => Promise<{ target: FsTarget; info: FsInfo } | undefined>, edited?: number, ): Promise<string | undefined>

/**
 * The picture of a file, drawn now when the file is on this device and no picture is stored for its version; for
 * one not here, the picture another device of the account last stored for it. The picture is the card's: `width` by
 * `height` WebP, or a page's or text's screenshot of that size. The caller checks that the reader may reach the Session.
 * @param sessionId - the Session that made the file.
 * @param path - the file's path as the Session or its workspace names it.
 * @param locate - finds a path of that Session on this device.
 * @returns the WebP bytes, or undefined for a file of a kind no renderer draws, one neither here nor drawn by
 * another device, one larger than `maxSourceBytes`, or one whose drawing gave no picture or failed.
 */
picture( sessionId: SessionId, path: string, locate: (path: string) => Promise<{ target: FsTarget; info: FsInfo } | undefined>, ): Promise<Uint8Array | undefined>

/**
 * The picture of a stored copy the Session's log cites, such as a generated clip or a file no longer on this
 * device, drawn now when none is stored for the copy.
 * @param sessionId - the Session whose log cites the copy, read as the acting user.
 * @param path - the file's path, whose extension names its kind.
 * @param attachmentId - the copy's content address.
 * @returns the WebP bytes, or undefined for a kind whose copy has no picture, a copy the log does not cite or this
 * Host cannot read, or one whose drawing gave no picture.
 */
pictureOfCopy(sessionId: SessionId, path: string, attachmentId: string): Promise<Uint8Array | undefined>

/**
 * The id of the picture of a stored copy.
 * @param path - the file's path, whose extension names its kind.
 * @param attachmentId - the copy's content address.
 * @returns the id, or undefined for a kind whose copy has no picture.
 */
idOfCopy(path: string, attachmentId: string): string | undefined

/**
 * The id of the picture a device of the acting user's account last stored for a file.
 * @param sessionId - the Session that made the file.
 * @param path - the file's path as the Session logged it.
 * @returns the id, or undefined when no device stored one or the picture has not arrived here.
 */
known(sessionId: SessionId, path: string): Promise<string | undefined>

/**
 * Record the files this device holds for the acting user's account in the account's shared folder, which file sync
 * carries to its other devices, so they list the same files while this device is off. Written only when it changed.
 * @param files - every file of the account found on this device, each as the list shows it: at least its Session,
 * its path as the Session logged it, and its card picture's id when it has one.
 */
publishPresent(files: readonly PresentFile[]): Promise<void>

/**
 * The files the account's other devices last recorded as holding, each as that device's list showed it, so a file is
 * listed even where this Host's copy of its Session's log does not name it yet.
 * @returns the files by `<sessionId>\0<path>`, or undefined when no other device has recorded holding any.
 */
presentElsewhere(): Promise<ReadonlyMap<string, PresentFile> | undefined>
```

Types: [FsInfo](filesystem.md) · [FsTarget](filesystem.md) · [SessionId](core.md)

Source: [`packages/host/artifact-previews/src/index.ts`](../../packages/host/artifact-previews/src/index.ts)

<a id="ctxdirectorypicker--directorypicker-abstract-seam"></a>

### `ctx.directoryPicker` — `DirectoryPicker` (abstract seam)

Abstract directory-picking service. Subclass, implement `capability()`, and load the subclass as a plugin — it registers as `ctx.directoryPicker` (one implementation per context; loading a second throws, cordis' standard duplicate-service behavior). The capability object must be stable for the service lifetime: consumers may capture it across calls.

```ts cordis-catalog
/**
 * The backend's interaction capability.
 * @returns the discriminated capability consumers switch on.
 */
abstract capability(): DirectoryPickerCapability
```

Source: [`packages/host/directory-picker/src/index.ts`](../../packages/host/directory-picker/src/index.ts)

<a id="ctxdirectorypickercontroller--directorypickercontroller"></a>

### `ctx.directoryPickerController` — `DirectoryPickerController`

Host service backing the generated `ctx.remote.directoryPicker` namespace. The seam it exports is abstract and therefore never a Loader entry of its own, so this controller carries the wire verbs: one composed backend serves either the native chooser or the browse primitives, and a verb the composition cannot serve is refused rather than approximated.

```ts cordis-catalog
/**
 * Open the host's OS chooser for a Remote caller.
 * @param directory - absolute directory the chooser opens at; absent leaves
 *   the platform's own default (its last-used folder).
 * @param signal - caller lifetime; abort terminates the chooser.
 * @returns the chosen absolute path, or null when the operator cancels.
 */
@Remote('pick') async pick(directory: string | undefined, signal: AbortSignal): Promise<string | null>

/**
 * List one directory level for a Remote caller's in-app browser.
 * @param path - absolute directory to list; absent lists the home directory.
 * @param signal - caller lifetime; abort stops the backend's scan instead of
 *   letting it outlive a disconnected caller.
 * @returns the level's listing with its ancestry.
 */
@Remote('list') async list(path: string | undefined, signal: AbortSignal): Promise<DirectoryListing>

/**
 * Create one child directory for a Remote caller's in-app browser.
 * @param path - absolute existing parent directory.
 * @param name - single non-blank path segment.
 * @returns the created directory's absolute path.
 */
@Remote('createDirectory') async createDirectory(path: string, name: string): Promise<string>
```

Source: [`packages/api/workspace-controller/src/directory-picker.ts`](../../packages/api/workspace-controller/src/directory-picker.ts)

<a id="ctxprojectoffer--projectofferservice"></a>

### `ctx.projectOffer` — `ProjectOfferService`

Remote service behind Send a copy and Transfer in the workspace menu and the Notifications list in the avatar menu.

```ts cordis-catalog
/**
 * Share one of the caller's folder workspaces as a project to work on together, with a new project key sealed to the
 * caller, and start syncing its documents. A workspace the caller already shared answers its existing project.
 * @param request - the workspace.
 * @returns the project, or why it was refused.
 */
@Remote('share') async share(request: ProjectShareRequest): Promise<ProjectOfferResult<ProjectShareValue>>

/**
 * Share one of the caller's own chats with other people. A chat in a shared workspace becomes a chat of that
 * workspace's project in place, with its whole log, under a new id. Any other chat gets a folder of its own under the
 * Aeven folder's `Shared chats` folder as a hidden workspace, a project of kind `chat` linked to it, and moves into it
 * as the project's chat, under a new id. A chat of a project the caller is a member of answers that project and
 * keeps its id. A step that fails takes back the ones before it, the project included, so a failed share leaves the
 * chat as it was.
 * @param request - the chat and its title.
 * @returns the project and the shared chat, or why it was refused.
 */
@Remote('shareChat') async shareChat(request: ProjectShareChatRequest): Promise<ProjectOfferResult<ProjectShareChatValue>>

/**
 * The members of a shared project's chat, for the `@` menu that mentions them.
 * @param request - the chat.
 * @returns the members with their names and the caller's member id; none for a chat of no shared project the caller
 *   is in.
 */
@Remote('chatMembers') async chatMembers(request: ProjectChatMembersRequest): Promise<ProjectOfferResult<ProjectChatMembersValue>>

/**
 * Whether one chat can be shared on its own, and its project when it is shared already, for the chat's ⋯ menu.
 * @param request - the chat.
 * @returns the answer, or why it could not be given.
 */
@Remote('chatSharing') async chatSharing(request: ProjectChatSharingRequest): Promise<ProjectOfferResult<ProjectChatSharingValue>>

/**
 * Invite an email address to a shared project; the Aeven API mails both people. The owner invites with any role, an
 * admin members. Inviting an address again that has not answered sends its open invitation once more.
 * @param request - the project, the address and the role.
 * @returns the invitation, or why it was refused.
 */
@Remote('invite') async invite(request: ProjectInviteRequest): Promise<ProjectOfferResult<ProjectInviteValue>>

/**
 * The caller's shared projects. Reading them also seals each project's key to members who lack it and
 * to the accounts the caller's open invitations are for, so a project opens there on accept, joins the sync
 * scope of each project whose key this device holds, and leaves those the caller is no longer a member of.
 * @returns the projects, or why they could not be read.
 */
@Remote('projects') async projects(): Promise<ProjectOfferResult<ProjectListValue>>

/**
 * Change a member's role: the owner changes any member's but its own, an admin those of members.
 * @param request - the project, the member and the role.
 * @returns the projects after the change, or why it was refused.
 */
@Remote('setRole') async setRole(request: ProjectSetRoleRequest): Promise<ProjectOfferResult<ProjectListValue>>

/**
 * Cancel an invitation to a shared project that its recipient has not answered yet, as its owner or an admin.
 * @param request - the project and the invitation.
 * @returns the caller's projects after the change, or why it was refused.
 */
@Remote('cancelInvite') async cancelInvite(request: ProjectCancelInviteRequest): Promise<ProjectOfferResult<ProjectListValue>>

/**
 * Remove a member from a shared project, or leave it by naming the caller; the owner cannot leave. A member who
 * leaves stops syncing the project on this device at once, and its other devices when they next read the list.
 * @param request - the project and the member.
 * @returns the projects after the change, or why it was refused.
 */
@Remote('removeMember') async removeMember(request: ProjectRemoveMemberRequest): Promise<ProjectOfferResult<ProjectListValue>>

/**
 * Send a copy of one of the caller's folder workspaces to an email address.
 * @param request - the workspace and the address.
 * @returns the offer, or why it was refused.
 */
@Remote('sendCopy') async sendCopy(request: ProjectOfferSendCopyRequest): Promise<ProjectOfferResult<ProjectOfferSendCopyValue>>

/**
 * Offer one of the caller's folder workspaces, with the app sites and databases of the apps in it, to an email
 * address. The sites move when the recipient accepts; the workspace goes to the Trash on the caller's devices then.
 * A request that names a member offers a shared workspace the caller owns to that member instead ({@link handOver}).
 * @param request - the workspace and the address or the member.
 * @returns the offer, or why it was refused.
 */
@Remote('transfer') async transfer(request: ProjectOfferTransferRequest): Promise<ProjectOfferResult<ProjectOfferTransferValue>>

/**
 * The caller's notifications. Reading them also publishes the caller's public key when the Aeven API lacks it, and
 * seals the caller's own offers to recipients who published a key since they were sent.
 * @returns the notifications, or why they could not be read.
 */
@Remote('notifications') async notifications(): Promise<ProjectOfferResult<ProjectNotificationsValue>>

/**
 * Mark notifications read.
 * @param request - their ids.
 * @returns the notifications after marking, or why it was refused.
 */
@Remote('markRead') async markRead(request: ProjectOfferMarkReadRequest): Promise<ProjectOfferResult<ProjectNotificationsValue>>

/**
 * Accept a project offered to the caller: download and decrypt it into a new folder in the caller's Aeven folder,
 * tell the Aeven API, which moves a transfer's sites to the caller and removes the offer's blobs, then register the
 * folder as a workspace. A refused answer removes the folder again. Accepting an invitation makes the caller a
 * member of the shared project, which syncs here once a member's device sealed the project key to the caller.
 * Accepting a transfer of a shared project the caller is a member of makes the caller its owner; its workspace here
 * stays the one it already syncs.
 * @param request - the offer.
 * @returns the new workspace, or why it was refused.
 */
@Remote('accept') async accept(request: ProjectOfferAnswerRequest): Promise<ProjectOfferResult<ProjectOfferAcceptValue>>

/**
 * Decline an offer addressed to the caller; the Aeven API removes its blobs.
 * @param request - the offer.
 * @returns the outcome, or why it was refused.
 */
@Remote('decline') async decline(request: ProjectOfferAnswerRequest): Promise<ProjectOfferResult<ProjectOfferDeclineValue>>
```

Source: [`packages/host/project-offer/src/index.ts`](../../packages/host/project-offer/src/index.ts)

<a id="ctxworkspacecontroller--workspacecontroller"></a>

### `ctx.workspaceController` — `WorkspaceController`

Host service backing the generated `ctx.remote.workspace` namespace.

```ts cordis-catalog
/**
 * Create or idempotently resolve one Workspace over an existing directory, or
 * create a Workspace with no directory under a title.
 * @param request - directory path to register, or title of a pathless Workspace.
 * @returns the Workspace and whether this call created it.
 */
@Remote('create') create(request: WorkspaceCreateRequest): Promise<WorkspaceCreateValue>

/**
 * Rename one Workspace to a unique non-blank title.
 * @param request - Workspace identity and proposed title.
 * @returns the updated Workspace projection.
 */
@Remote('rename') rename(request: WorkspaceRenameRequest): Promise<WorkspaceValue>

/**
 * Give a Workspace without a directory on this Host, such as one another device of the account registered, a
 * directory here. The directory stays on this Host.
 * @param request - Workspace identity and directory path.
 * @returns the updated Workspace projection.
 */
@Remote('bind') bind(request: WorkspaceBindRequest): Promise<WorkspaceValue>

/**
 * Ask for a Workspace's files now on the user's behalf, such as after they accept to install Git.
 * @param request - Workspace identity.
 * @returns the request receipt.
 */
@Remote('getFiles') getFiles(request: WorkspaceGetFilesRequest): Promise<WorkspaceGetFilesValue>

/**
 * Read file sync on this Host for the calling account.
 * @returns whether it is paused, the ignore patterns, and the account's Workspaces with their files' place and status.
 */
@Remote('filesSettings') filesSettings(): Promise<WorkspaceFilesSettings>

/**
 * Pause or resume file sync on this Host for the calling account.
 * @param request - whether to pause.
 * @returns file sync after the change.
 */
@Remote('setFilesPaused') setFilesPaused(request: WorkspaceFilesPauseRequest): Promise<WorkspaceFilesSettings>

/**
 * Replace the patterns no folder syncs, the same on every device of the account.
 * @param request - the patterns.
 * @returns file sync after the change.
 */
@Remote('setFilesIgnores') setFilesIgnores(request: WorkspaceFilesIgnoresRequest): Promise<WorkspaceFilesSettings>

/**
 * List the calling account's removable folders and trash on this Host.
 * @returns the folders and the trash.
 */
@Remote('storage') storage(): Promise<WorkspaceStorageView>

/**
 * Change the calling account's storage on this Host: move folders to the trash, restore or delete trashed folders,
 * or empty the trash.
 * @param request - the change; ids no longer listed are skipped.
 * @returns the folders and the trash after the change.
 */
@Remote('changeStorage') changeStorage(request: WorkspaceStorageChange): Promise<WorkspaceStorageView>

/**
 * List a Workspace's files that two devices changed differently.
 * @param request - Workspace identity.
 * @returns the conflicts with both versions' text where available.
 */
@Remote('conflicts') conflicts(request: WorkspaceConflictsRequest): Promise<WorkspaceConflictsValue>

/**
 * Keep one version of a conflicting file.
 * @param request - Workspace identity, file, and the version to keep.
 * @returns whether the file had a conflict.
 */
@Remote('resolveConflict') resolveConflict(request: WorkspaceResolveConflictRequest): Promise<WorkspaceResolveConflictValue>

/**
 * Remove one Workspace registration while retaining files and Sessions.
 * @param request - Workspace identity to remove.
 * @returns deletion confirmation.
 */
@Remote('delete') delete(request: WorkspaceDeleteRequest): Promise<WorkspaceDeleteValue>

/**
 * Move one Workspace to the Trash, where it stays restorable for the Host's configured days before it is deleted
 * as `delete` deletes it.
 * @param request - Workspace identity.
 * @returns the Workspace projection carrying when it entered the Trash.
 */
@Remote('trash') trash(request: WorkspaceTrashRequest): Promise<WorkspaceValue>

/**
 * Take one Workspace out of the Trash.
 * @param request - Workspace identity.
 * @returns the listed Workspace projection.
 */
@Remote('restore') restore(request: WorkspaceTrashRequest): Promise<WorkspaceValue>

/**
 * Move one Workspace within the registry display order.
 * @param request - moved Workspace and optional anchor.
 * @returns the complete resulting Workspace order.
 */
@Remote('insertBefore') insertBefore(request: WorkspaceInsertBeforeRequest): Promise<WorkspaceOrderValue>

/**
 * Move one accounted Session within a Workspace.
 * @param request - Workspace, Session, and optional anchor identities.
 * @returns the updated Workspace projection.
 */
@Remote('insertSessionBefore') insertSessionBefore(request: WorkspaceInsertSessionBeforeRequest): Promise<WorkspaceValue>

/**
 * Hide one known Session from Workspace grouping surfaces.
 * @param request - Session identity to archive.
 * @returns the complete resulting archive set.
 */
@Remote('archiveSession') archiveSession(request: WorkspaceArchiveSessionRequest): Promise<WorkspaceArchiveValue>

/**
 * Restore one Session to Workspace grouping surfaces.
 * @param request - Session identity to unarchive.
 * @returns the complete resulting archive set.
 */
@Remote('unarchiveSession') unarchiveSession(request: WorkspaceUnarchiveSessionRequest): Promise<WorkspaceArchiveValue>

/**
 * Read the calling account's complete Workspace projection once. A Client reads it by a plain request so its first
 * Workspace list does not wait for the stream carrier to open; {@link follow} then replaces it with a baseline
 * that later increments apply to.
 * @returns the caller's active Workspaces, archived Session identities, and Trash.
 */
@Remote('list') list(): Promise<WorkspaceBaseline>

/**
 * Stream a complete Workspace baseline followed by ordered increments.
 * @param signal - generation cancellation.
 * @returns baseline followed by ordered Workspace increments.
 */
@Remote({ mode: 'stream' }) follow(signal: AbortSignal): AsyncIterable<WorkspaceFollowFrame>
```

Source: [`packages/api/workspace-controller/src/index.ts`](../../packages/api/workspace-controller/src/index.ts)

<a id="ctxworkspacefiles--workspacefiles"></a>

### `ctx.workspaceFiles` — `WorkspaceFiles`

Host Remote listings, previews and name searches over the composed filesystem.

```ts cordis-catalog
/**
 * Resolve one file of a Session's workspace for a reader acting for the caller, under the same rules as the
 * `/api/workspace-file` route: the caller must reach the Session and the path resolves under the read rule
 * of a preview. A file not here yet is waited for as long as the workspace syncs take, up to `arrivalWaitMs`,
 * unless `wait` is false.
 * @param sessionId - the Session whose workspace the path is in.
 * @param path - workspace-relative or absolute path.
 * @param signal - aborts the resolution.
 * @param wait - whether to wait for a file that has not arrived; false answers at once.
 * @returns the entry and its stat, or undefined when nothing exists at the path.
 * @throws RemoteError `session/not-found` for an absent or foreign Session, and the filesystem's error for a refused path.
 */
async locateFile( sessionId: SessionId, path: string, signal: AbortSignal, wait: boolean = true, ): Promise<{ target: FsTarget; info: FsInfo } | undefined>

/**
 * State a path of a Session's workspace as the workspace names it, for a caller that keys records by that path and
 * may be handed the same entry as an absolute path.
 * @param sessionId - the Session whose workspace the path is in.
 * @param path - workspace-relative or absolute path, under the read rule {@link locateFile} applies.
 * @param signal - aborts the resolution.
 * @returns the path relative to the workspace root, or undefined for a path outside the workspace.
 * @throws RemoteError `session/not-found` for an absent or foreign Session, and the filesystem's error for a refused path.
 */
async workspacePath(sessionId: SessionId, path: string, signal: AbortSignal): Promise<string | undefined>

/**
 * Show a phone app's Install or Launch window beside the chat, in the window the reader used last.
 * @param agent - the agent whose Session's windows answer.
 * @param window - the app's page and the window to open.
 * @param signal - the caller's cancellation.
 * @returns whether a window showed it; false when none shows the chat.
 */
async showPhoneApp(agent: Agent, window: PhoneAppWindow, signal: AbortSignal): Promise<boolean>

/**
 * List the direct children of one directory: inside the Session's workspace, or outside it wherever a {@link read}
 * may reach, such as the folder of an app in the account's Aeven folder.
 * @param sessionId - the Session asking; this device's binding for its workspace names the root.
 * @param path - workspace-relative or absolute path; empty for the root.
 * @param signal - caller cancellation.
 * @returns the root, the listed path (workspace-relative inside the workspace, absolute outside it) and its
 * children, bounded by the entry cap.
 */
@Remote async list(sessionId: SessionId, path: string, signal: AbortSignal): Promise<WorkspaceDirectoryListing>

/**
 * Read the leading page of one UTF-8 text file.
 * @param sessionId - the Session asking; relative paths resolve against its workspace root.
 * @param path - workspace-relative or absolute path.
 * @param signal - caller cancellation.
 * @returns the file's absolute path, size, first page and whether that page reaches EOF.
 */
@Remote async read(sessionId: SessionId, path: string, signal: AbortSignal): Promise<WorkspaceFileText>

/**
 * Open one whole UTF-8 text file to edit, under the same read rule as {@link read}.
 * @param sessionId - the Session asking; relative paths resolve against its workspace root.
 * @param path - workspace-relative or absolute path.
 * @param signal - caller cancellation.
 * @returns the file's whole text, its version, and whether a save may change it.
 * @throws {RemoteError} `workspace-file/not-found`, `workspace-file/not-regular-file`, `workspace-file/not-text`, or
 * `workspace-file/too-large` for a file above `maxEditBytes`.
 */
@Remote async open(sessionId: SessionId, path: string, signal: AbortSignal): Promise<WorkspaceFileDocument>

/**
 * Save one text file the editor opened, when its content is still the version the edit started from. The new
 * content is written beside the file and renamed over it, so a reader never sees a half-written file, and the file
 * keeps its permissions.
 * @param sessionId - the Session whose workspace changes.
 * @param path - workspace-relative or absolute path, inside the workspace.
 * @param text - the whole new content.
 * @param base - the version the edit started from, as {@link open} or the previous save returned it.
 * @param signal - caller cancellation.
 * @returns the version just written.
 * @throws {RemoteError} `workspace-file/conflict` when the file changed or was removed since `base`,
 * `workspace-file/too-large` above `maxEditBytes`, and the write refusals of {@link createFile}.
 */
@Remote async write( sessionId: SessionId, path: string, text: string, base: WorkspaceFileVersion, signal: AbortSignal, ): Promise<WorkspaceFileSaved>

/**
 * The kept earlier versions of one file, newest first.
 * @param sessionId - the Session asking; relative paths resolve against its workspace root.
 * @param path - workspace-relative or absolute path.
 * @param signal - caller cancellation.
 * @returns whether this Host keeps versions, and the file's versions apart from those equal to its content now.
 */
@Remote async fileHistory(sessionId: SessionId, path: string, signal: AbortSignal): Promise<WorkspaceFileHistory>

/**
 * The text of one kept version of a file.
 * @param sessionId - the Session asking; relative paths resolve against its workspace root.
 * @param path - workspace-relative or absolute path.
 * @param version - the version, as {@link fileHistory} lists it.
 * @param signal - caller cancellation.
 * @returns the version's text.
 * @throws {RemoteError} `workspace-file/not-found` for a version the Host does not keep, `workspace-file/not-text`.
 */
@Remote async historyVersion( sessionId: SessionId, path: string, version: WorkspaceFileVersion, signal: AbortSignal, ): Promise<{ readonly text: string }>

/**
 * Put a folder's files back as an earlier version of it holds them, for a restore its reader asked for. Each file is
 * written beside its place and renamed over it, in folders created where missing, and each removed file goes;
 * a file replaced or removed keeps its content as an earlier version. The files marked `reported` are reported to the
 * agent's next turn as the reader's saves are.
 * @param sessionId - the Session whose workspace changes.
 * @param folder - workspace-relative folder the places are in; empty for the root.
 * @param files - the files to write.
 * @param removed - the files to remove; a place that holds no file is passed over.
 * @param signal - caller cancellation.
 * @throws {RemoteError} `workspace-file/invalid-name` for a place that is not a path inside the folder, and the
 * write refusals of {@link createFile}.
 */
async restoreFiles( sessionId: SessionId, folder: string, files: readonly WorkspaceRestoredFile[], removed: readonly WorkspaceRemovedFile[], signal: AbortSignal, ): Promise<void>

/**
 * Say what the explorer may change in the Session's workspace, so it shows unavailable actions disabled.
 * @param sessionId - the Session asking.
 * @param signal - caller cancellation.
 * @returns whether writes are allowed and why not, whether a delete is recoverable, and whether changes stream.
 */
@Remote async access(sessionId: SessionId, signal: AbortSignal): Promise<WorkspaceFilesAccess>

/**
 * Create one empty file.
 * @param sessionId - the Session whose workspace changes.
 * @param folder - workspace-relative folder to create it in; empty for the root.
 * @param name - the new file's name.
 * @param signal - caller cancellation.
 * @returns the new file's workspace path.
 */
@Remote async createFile(sessionId: SessionId, folder: string, name: string, signal: AbortSignal): Promise<WorkspaceEntryRef>

/**
 * Save a file the Session made only as a stored copy, such as a generated picture, as a file in the workspace's root
 * folder, so the desktop can show it in the file manager or open it in an application. The Session must belong to
 * the caller and its log must cite the copy. A file of that name holding the same bytes is reused; another name is
 * found for a different one.
 * @param sessionId - the Session whose workspace receives the file.
 * @param attachmentId - the stored copy's id, as the Session's log cites it.
 * @param name - the name the file is shown under, such as `460182ea8073.jpg`.
 * @param signal - caller cancellation.
 * @returns the file's workspace path.
 * @throws {RemoteError} `workspace-file/not-found` for a copy the Session does not cite or this Host does not hold,
 * `workspace-file/invalid-name` for an unusable name, and the write refusals of {@link createFile}.
 */
@Remote async saveCopy(sessionId: SessionId, attachmentId: string, name: string, signal: AbortSignal): Promise<WorkspaceEntryRef>

/**
 * Create one empty folder.
 * @param sessionId - the Session whose workspace changes.
 * @param folder - workspace-relative folder to create it in; empty for the root.
 * @param name - the new folder's name.
 * @param signal - caller cancellation.
 * @returns the new folder's workspace path.
 */
@Remote async createFolder(sessionId: SessionId, folder: string, name: string, signal: AbortSignal): Promise<WorkspaceEntryRef>

/**
 * Rename one entry inside its folder. A symbolic link is renamed itself, never the entry it points to.
 * @param sessionId - the Session whose workspace changes.
 * @param path - workspace-relative path of the entry.
 * @param name - the entry's new name.
 * @param signal - caller cancellation.
 * @returns the entry's new workspace path.
 */
@Remote async rename(sessionId: SessionId, path: string, name: string, signal: AbortSignal): Promise<WorkspaceEntryRef>

/**
 * Copy one file beside itself as "name copy", "name copy 2" and so on.
 * @param sessionId - the Session whose workspace changes.
 * @param path - workspace-relative path of the file.
 * @param signal - caller cancellation.
 * @returns the copy's workspace path.
 */
@Remote async duplicate(sessionId: SessionId, path: string, signal: AbortSignal): Promise<WorkspaceEntryRef>

/**
 * Count what deleting one entry takes with it, for the confirmation that names the number.
 * @param sessionId - the Session asking.
 * @param path - workspace-relative path of the entry.
 * @param signal - caller cancellation.
 * @returns the files and folders inside it, bounded by the count cap.
 */
@Remote async count(sessionId: SessionId, path: string, signal: AbortSignal): Promise<WorkspaceEntryCount>

/**
 * Delete one entry: move it to the platform's trash where one exists, otherwise remove it and everything inside it.
 * @param sessionId - the Session whose workspace changes.
 * @param path - workspace-relative path of the entry; the root itself is refused.
 * @param signal - caller cancellation.
 * @returns whether the entry went to the trash rather than being removed.
 */
@Remote async deleteEntry(sessionId: SessionId, path: string, signal: AbortSignal): Promise<{ readonly trashed: boolean }>

/**
 * Follow changes anywhere in the Session's workspace, other than inside the names `searchSkip` lists. The opening
 * batch is empty and confirms the watch; each later one gathers a burst of changes.
 * @param sessionId - the Session whose workspace is watched.
 * @param signal - the reader's observation lifetime.
 * @returns the change batches, until the reader stops or the watcher fails.
 */
@Remote({ mode: 'stream' }) async *changes(sessionId: SessionId, signal: AbortSignal): AsyncIterable<WorkspaceFileChanges>

/**
 * Find entries whose name contains `query` (case-insensitive), or whose
 * path from `folder` does when `query` holds a `/`, walking `folder`
 * breadth-first and skipping the configured directory names.
 * @param sessionId - the Session asking; this device's binding for its workspace names the root.
 * @param query - the name fragment to match.
 * @param folder - the folder to walk, as {@link list} takes it; empty for the workspace root.
 * @param signal - caller cancellation.
 * @returns the matches in walk order, each path named as {@link list} names the folder's entries, and whether a cap
 * stopped the walk.
 */
@Remote async search(sessionId: SessionId, query: string, folder: string, signal: AbortSignal): Promise<WorkspaceSearchResult>
```

Types: [Agent](core.md) · [FsInfo](filesystem.md) · [FsTarget](filesystem.md) · [SessionId](core.md)

Source: [`packages/api/workspace-files/src/index.ts`](../../packages/api/workspace-files/src/index.ts)

<a id="ctxworkspaceregistry--workspaceregistry"></a>

### `ctx.workspaceRegistry` — `WorkspaceRegistry`

Durable workspace registry. Startup waits for `sessionPersistence`, builds one canonical-cwd header index, completes the one-time history bootstrap, and re-derives membership from that index before the service becomes active. The persistence dependency is mandatory so an unavailable peer can never be mistaken for an empty history and commit the initialized marker.

Membership is re-derived rather than trusted because the durable record is not safe to trust alone: its domain is a whole-document store with no cross-process write locking, so another Host sharing this storage root can replace the record with a snapshot that never saw these Sessions. A cwd that canonically equals an existing Workspace's path is the one fact that survives on its own.

```ts cordis-catalog
/**
 * Create or reuse a workspace for an existing directory. The fully qualified
 * path is canonicalized through `fs.realpath`; a relative, nonexistent, or
 * non-directory path rejects. Repeated calls for the same canonical path and
 * owner return the existing entity without changing its title; another
 * account registering the same directory gets a workspace of its own.
 * A newly created workspace lands directly below the built-in one, which
 * keeps the head of the order — and so the first screen — where the reader
 * left it instead of handing it to whichever registration was created last.
 * Different canonical paths may share a display title.
 * @param path - Existing directory to own, in a fully qualified path spelling.
 * @param title - Display title used only when a new record is created.
 * @param owner - Account id of the signed-in user registering the directory; absent when nobody is signed in.
 * @param prepare - {@link WorkspacePreparation}, for a workspace whose id must be recorded before others see it.
 * @returns the existing or newly durable workspace.
 */
async create(path: string, title?: string, owner?: string, prepare?: WorkspacePreparation): Promise<Workspace>

/**
 * Create or reuse a hidden workspace for an existing directory: one registered only so its files travel between
 * the account's devices, which no workspace list shows. A workspace that already holds the directory for the
 * owner is returned as it is, hidden or not.
 * @param path - Existing directory to own, in a fully qualified path spelling.
 * @param owner - Account id the directory's files belong to.
 * @param prepare - {@link WorkspacePreparation}, for a workspace whose id must be recorded before others see it.
 * @returns the existing or newly durable workspace.
 */
async createHidden(path: string, owner: string, prepare?: WorkspacePreparation): Promise<Workspace>

/**
 * Create one workspace under a title, owned by the account that asks for it.
 * Without `managedRoot` it has no directory: its sessions record no cwd, so
 * the registration travels between devices unchanged, and a device that
 * later wants a folder for it binds one. With `managedRoot` and an owner it
 * is bound to its managed folder before it is returned; when that folder
 * cannot be made it is returned without one, and the next start or sync
 * tries again. Every call creates a new registration: titles may repeat.
 * The new workspace lands directly below the built-in one, like {@link create}.
 * @param title - display title of the new workspace.
 * @param owner - account id of the signed-in user creating it; absent when nobody is signed in.
 * @returns the newly durable workspace.
 */
async createVirtual(title: string, owner?: string): Promise<Workspace>

/**
 * Look up a workspace by id.
 * @param id - Workspace id.
 * @returns the workspace, or `undefined` when unknown.
 */
get(id: WorkspaceId): Workspace | undefined

/**
 * Synchronous workspace projection in durable registry order. Every
 * entity's `sessionIds` getter is already filtered by the startup/live
 * canonical-cwd header index; this method performs no persistence reads.
 * @returns a fresh ordered array of workspace entities.
 */
list(): Workspace[]

/**
 * Read a workspace's file status on this device.
 * @param id - Workspace id.
 * @returns the status a file sync Consumer reported, or `undefined` while the files are here and up to date, or
 *   for a workspace whose files no Consumer syncs.
 */
fileStatus(id: WorkspaceId): WorkspaceFileStatus | undefined

/**
 * Report a workspace's file status on this device and emit `workspace/files` when it changed. The Consumer that
 * syncs the workspace's files is its only reporter, and clears what it reported when it stops.
 * @param id - Workspace id.
 * @param status - the new status, or `undefined` once the files are here and up to date.
 */
setFileStatus(id: WorkspaceId, status: WorkspaceFileStatus | undefined): void

/**
 * Whether the user paused file sync for an account on this device.
 * @param owner - the account.
 * @returns true while paused; false when file sync runs or the account does not sync.
 */
filesPaused(owner: string): boolean

/**
 * Pause or resume file sync for an account on this device, remembered across restarts; emits
 * `workspace/files-paused`.
 * @param owner - the account.
 * @param paused - whether file sync pauses.
 */
setFilesPaused(owner: string, paused: boolean): void

/**
 * Register a file sync Consumer's conflict listing and resolution.
 * @param source - the Consumer's conflicts.
 * @returns the disposer that removes it.
 */
registerConflicts(source: WorkspaceConflictSource): () => void

/**
 * List the files of a workspace that two devices changed differently.
 * @param id - Workspace id.
 * @returns the conflicts, empty for a workspace no source syncs.
 */
async conflicts(id: WorkspaceId): Promise<readonly WorkspaceConflict[]>

/**
 * Keep one version of a conflicting file.
 * @param id - Workspace id.
 * @param copy - the conflict's other version, as {@link WorkspaceConflict.copy} names it.
 * @param keep - which version stays.
 * @returns whether a source resolved it.
 */
async resolveConflict(id: WorkspaceId, copy: string, keep: WorkspaceConflictChoice): Promise<boolean>

/**
 * Ask for a workspace's files now on the user's behalf, for example after they accept to install Git; emits
 * `workspace/files-requested` for the Consumer that syncs them.
 * @param id - Workspace id.
 */
requestFiles(id: WorkspaceId): void

/**
 * Bring the files of a session's workspace to this device for a reader that needs them, as a turn of the session
 * here would; emits `workspace/session-files-wanted` for the Consumers that sync workspace files.
 * @param sessionId - the session whose workspace files are wanted.
 * @param signal - the reader's cancellation; an abort ends the wait, not the transfer.
 * @returns once every Consumer settled: the workspace is here, or the wait ended.
 */
async wantSessionFiles(sessionId: SessionId, signal: AbortSignal): Promise<void>

/**
 * Delete one workspace registration while retaining its directory and every
 * session log. The workspace's sessions join the archive set in the same
 * write that removes it from the durable order, so no session is left
 * without a group; a shared project's chat stays out of the archive while
 * another workspace here is linked to its project, whose members still list
 * it there. The order and archive write precedes the table deletion;
 * a failed table write restores the prior order and archive set and keeps
 * the entity published. Unknown ids are an idempotent no-op for domain
 * callers.
 *
 * The built-in workspace refuses deletion. It is the one registration the
 * product guarantees a reader has, and removing it would restore the state
 * the registration exists to prevent — a first screen that demands a folder
 * before it accepts a message. A deployment that does not want one turns
 * seeding off in configuration rather than deleting it at runtime.
 * @param id - Workspace registration to remove.
 * @returns `true` when a record was deleted, `false` when it was unknown.
 * @throws {WorkspaceDefaultImmutableError} when the id names the built-in workspace.
 */
delete(id: WorkspaceId): Promise<boolean>

/**
 * Name the workspace a session belongs to in the terms every device of the account shares: `default` for the
 * built-in default workspace, `builtin:<key>` for a plugin-declared one, and the workspace id otherwise.
 * @param sessionId - the session.
 * @returns the shared name, or undefined when no workspace holds the session.
 */
sessionHome(sessionId: SessionId): string | undefined

/**
 * The workspace that files a session.
 * @param sessionId - the session.
 * @returns the first workspace, in registry order, whose `sessionIds` contains it, or undefined when none does.
 */
sessionWorkspace(sessionId: SessionId): Workspace | undefined

/**
 * Name the workspace of every filed session at once, as {@link sessionHome} names each, in one pass over the
 * registry; a caller that asks about many sessions uses this instead of one {@link sessionHome} call per session.
 * @returns each filed session's shared workspace name.
 */
sessionHomes(): ReadonlyMap<SessionId, string>

/**
 * Name the workspace that accounts a Session on this device, as a consumer that needs a directory reads it.
 *
 * The answer is about this device only: a Session imported from another device is `pending` until its
 * workspace arrives, never filed by the path in its header, because that path names another machine's folder.
 * @param sessionId - the session.
 * @returns the local workspace, the shared name it awaits, or the fact that none accounts it.
 */
placeSession(sessionId: SessionId): SessionPlacement

/**
 * Whether a Session's log was published by another device, so the directory its header records belongs to that
 * device rather than to this one.
 * @param sessionId - the session to check.
 * @returns whether this device holds a copy of another device's log.
 */
replicated(sessionId: SessionId): boolean

/**
 * File sessions another device published into the workspaces their {@link sessionHome} names, when this device
 * holds those workspaces and a session is not filed yet. Each workspace takes its sessions in one write, in the
 * order given, so the last given ends first. A session whose workspace has not arrived waits for it; one that may
 * not join its workspace is logged and stays where it was.
 * @param requests - the sessions and their workspaces, oldest first.
 * @returns the sessions now filed where their request names.
 */
async fileSessions(requests: readonly SessionFilingRequest[]): Promise<ReadonlySet<SessionId>>

/**
 * Observe sessions that {@link fileSessions} could not file earlier joining their workspace once it arrived from
 * another device.
 * @param listener - called after one or more such sessions were filed.
 * @returns the disposer.
 */
onLateFiling(listener: () => void): () => void

/**
 * Point a workspace at a directory on this device. A record another device
 * registered, or one without a folder, gains its first directory here; a
 * folder record whose directory moved is relinked to the new one. Either way the account's other devices
 * keep their own paths: the binding is device-local, while the workspace id
 * is what they share.
 * @param id - the workspace to point at a directory here.
 * @param path - existing directory, in a fully qualified spelling.
 * @returns the workspace, folder-backed and naming that directory.
 */
async bind(id: WorkspaceId, path: string): Promise<Workspace>

/**
 * Move one workspace within the durable display order, DOM-insertBefore-like.
 * With an anchor it lands before that workspace; without one it appends.
 *
 * The built-in workspace holds the head of the order: it is where a reader
 * lands when nothing is selected, so its position is part of what makes the
 * first screen predictable rather than a preference a drag can reorder. An
 * anchor of the built-in therefore lands the moved workspace directly below
 * it, the same place a new registration takes.
 * @param id - Workspace to move.
 * @param beforeId - Workspace anchor; omitted appends.
 * @returns the complete committed workspace order.
 * @throws {WorkspaceDefaultImmutableError} when the id names a built-in workspace.
 */
insertBefore(id: WorkspaceId, beforeId?: WorkspaceId): Promise<readonly WorkspaceId[]>

/**
 * Archive one session durably. The session must exist (live or in session
 * persistence); its workspace accounting — or lack of one — is irrelevant.
 * An already archived id resolves without writing.
 * @param sessionId - The session to archive.
 * @returns resolution after durability.
 */
archiveSession(sessionId: SessionId): Promise<void>

/**
 * Unarchive one session durably by dropping it from the registry-global
 * archive set; the accounting slot was never touched, so the session
 * returns to its recorded position. Removing an id cannot introduce an
 * unknown one, so no session-existence check runs. An id that is not
 * archived resolves without writing.
 * @param sessionId - The session to unarchive.
 * @returns resolution after durability.
 */
unarchiveSession(sessionId: SessionId): Promise<void>

/**
 * Move one session to the Trash durably. The session must exist (live or in session persistence). It stays
 * readable until it is restored or its days run out, when `workspace/trash-expired` announces it for erasure.
 * An already trashed id resolves without writing.
 * @param sessionId - The session to move.
 * @returns resolution after durability.
 * @throws {WorkspaceUnknownSessionError} when no session has the id.
 */
trashSession(sessionId: SessionId): Promise<void>

/**
 * Take one session out of the Trash durably; it returns to its recorded workspace position. An id that is not
 * trashed resolves without writing.
 * @param sessionId - The session to restore.
 * @returns resolution after durability.
 */
restoreSession(sessionId: SessionId): Promise<void>

/**
 * Move one workspace to the Trash durably. Its record, sessions, and directory stay; once its days run out the
 * registry deletes it as {@link delete} does. An already trashed workspace resolves without writing.
 * @param id - The workspace to move.
 * @returns resolution after durability.
 * @throws {WorkspaceDefaultImmutableError} when the id names a built-in workspace.
 */
trashWorkspace(id: WorkspaceId): Promise<void>

/**
 * Take one workspace out of the Trash durably. An unknown or listed workspace resolves without writing.
 * @param id - The workspace to restore.
 * @returns resolution after durability.
 */
restoreWorkspace(id: WorkspaceId): Promise<void>

/**
 * Drop every registry fact about a deleted session: its workspace
 * accounting, its archive entry, and its indexed header. The caller has
 * already removed the session from live state and persistence, so nothing
 * re-adopts it.
 * @param sessionId - The deleted session.
 * @returns resolution after durability.
 */
forgetSession(sessionId: SessionId): Promise<void>

/**
 * Read a path a device of the account recorded as a place inside one of the account's workspaces: the workspace
 * whose directory on some device contains the path, the innermost one when several do. That device may be this one.
 * @param owner - the account.
 * @param path - an absolute path in the spelling of the device that recorded it.
 * @returns the workspace as this device holds it and the path's segments inside its directory, or undefined when
 *   no device's directory of a workspace this device knows contains the path.
 */
async locateRecordedPath(owner: string, path: string): Promise<{ workspace: Workspace; segments: readonly string[] } | undefined>

/**
 * Bring one workspace's files to this device for a reader that needs them, as a turn of a session of it here
 * would; emits `workspace/files-wanted` for the Consumers that sync workspace files.
 * @param id - the workspace whose files are wanted.
 * @param signal - the reader's cancellation; an abort ends the wait, not the transfer.
 * @returns once every Consumer settled: the workspace is here, or the wait ended.
 */
async wantFiles(id: WorkspaceId, signal: AbortSignal): Promise<void>

/**
 * Resolve by canonical directory path without creating or mutating a
 * workspace. A missing path rejects during `realpath`; an existing unowned
 * directory returns `undefined`.
 * @param path - Existing directory path in a fully qualified spelling.
 * @param owner - Account whose workspace to find; absent finds the one no account owns.
 * @returns that account's workspace for the canonical path, when one exists.
 */
async resolveByPath(path: string, owner?: string): Promise<Workspace | undefined>

/**
 * Owner recorded in an indexed session header.
 * @param sessionId - the session to read.
 * @returns the account id, or `undefined` when the session records none or is not indexed.
 */
sessionOwner(sessionId: SessionId): string | undefined

/**
 * Shared project recorded in an indexed session header.
 * @param sessionId - the session to read.
 * @returns the project's id, or `undefined` when the session is not shared or not indexed.
 */
sessionProject(sessionId: SessionId): string | undefined

/**
 * The sessions of a shared project indexed here, whichever workspace files them; subagent sessions are left out.
 * @param project - the project's id.
 * @returns the session ids, in no particular order.
 */
projectSessionIds(project: string): readonly SessionId[]

/**
 * Seed or return one built-in workspace declared by a plugin under a stable
 * key. The registration has no directory, every account reaches it, and it
 * refuses delete, rename, and move like the default workspace. The key binds
 * durably to the registration, so repeated calls and restarts return the
 * same workspace; a changed declared title is adopted on the next call, and a
 * new one lands directly below the default workspace.
 * @param key - stable key naming the declaring plugin's registration.
 * @param title - display title the declaring plugin owns.
 * @returns the built-in workspace.
 */
builtIn(key: string, title: string): Promise<Workspace>
```

Types: [SessionId](core.md)

Source: [`packages/workspace/workspace/src/index.ts`](../../packages/workspace/workspace/src/index.ts)

<a id="app-preview-events"></a>

### `app-preview/*` events

<a id="app-previewpublished--emit"></a>

#### `app-preview/published` — emit

A conversation's sites were published, updated, renamed or unpublished, on this Host or on another device of the account or shared project.

```ts cordis-catalog
/**
 * A conversation's sites were published, updated, renamed or unpublished, on this Host or on another device of
 * the account or shared project.
 * @mode emit
 * @param sessionId - the conversation.
 * @param folders - the folders whose sites are published now, as the site registry states them.
 * @param reach - the account and shared project the conversation belongs to.
 */
'app-preview/published'(sessionId: SessionId, folders: readonly string[], reach: PublishedSitesReach): void
```

Types: [SessionId](core.md)

Source: [`packages/host/app-preview/src/types.ts`](../../packages/host/app-preview/src/types.ts)

<a id="artifact-previews-events"></a>

### `artifact-previews/*` events

<a id="artifact-previewspresent--emit"></a>

#### `artifact-previews/present` — emit

Another device of an account or shared project recorded other files it holds, as ArtifactThumbs.presentElsewhere answers them.

```ts cordis-catalog
/**
 * Another device of an account or shared project recorded other files it holds, as {@link ArtifactThumbs.presentElsewhere}
 * answers them.
 * @mode emit
 * @param bucket - the account's id, or `project-<id>` for a shared project.
 */
'artifact-previews/present'(bucket: string): void
```

Source: [`packages/host/artifact-previews/src/index.ts`](../../packages/host/artifact-previews/src/index.ts)

<a id="artifacts-events"></a>

### `artifacts/*` events

<a id="artifactschange--emit"></a>

#### `artifacts/change` — emit

A Session running on this Host changed its artifacts: it made, changed or linked a file, was renamed, or was rewound. Sent only when the list differs from the one last sent for that Session.

```ts cordis-catalog
/**
 * A Session running on this Host changed its artifacts: it made, changed or linked a file, was renamed, or was
 * rewound. Sent only when the list differs from the one last sent for that Session.
 * @mode emit
 * @param sessionId - the Session.
 * @param items - all of that Session's artifacts that can be shown, newest first.
 * @param account - the one account the list is for, when it differs between the readers of the Session: a shared
 *   project's chat that hides its earlier history from members who joined later is sent once per member, each with
 *   what that member may read, and a list read again for one account goes to that account. Absent, every reader of
 *   the Session gets it.
 */
'artifacts/change'(sessionId: SessionId, items: readonly Artifact[], account?: string): void
```

Types: [SessionId](core.md)

Source: [`packages/host/artifacts/src/types.ts`](../../packages/host/artifacts/src/types.ts)

<a id="workspace-events"></a>

### `workspace/*` events

<a id="workspacechanged--emit"></a>

#### `workspace/changed` — emit

The registry committed a change to its workspaces: one was created, bound to a directory, renamed, reordered, deleted, or received from another device. Read the registry for the new state.

```ts cordis-catalog
/**
 * The registry committed a change to its workspaces: one was created, bound to a directory, renamed, reordered,
 * deleted, or received from another device. Read the registry for the new state.
 * @mode emit
 */
'workspace/changed'(): void
```

Source: [`packages/workspace/workspace/src/types.ts`](../../packages/workspace/workspace/src/types.ts)

<a id="workspacefiles--emit"></a>

#### `workspace/files` — emit

A workspace's file status on this device changed; read it with `WorkspaceRegistry.fileStatus`.

```ts cordis-catalog
/**
 * A workspace's file status on this device changed; read it with `WorkspaceRegistry.fileStatus`.
 * @mode emit
 * @param workspace - the workspace whose status changed.
 */
'workspace/files'(workspace: WorkspaceId): void
```

Source: [`packages/workspace/workspace/src/types.ts`](../../packages/workspace/workspace/src/types.ts)

<a id="workspacefiles-paused--emit"></a>

#### `workspace/files-paused` — emit

The user paused or resumed file sync for an account on this device; read it with `WorkspaceRegistry.filesPaused`.

```ts cordis-catalog
/**
 * The user paused or resumed file sync for an account on this device; read it with
 * `WorkspaceRegistry.filesPaused`.
 * @mode emit
 * @param owner - the account.
 */
'workspace/files-paused'(owner: string): void
```

Source: [`packages/workspace/workspace/src/types.ts`](../../packages/workspace/workspace/src/types.ts)

<a id="workspacefiles-requested--emit"></a>

#### `workspace/files-requested` — emit

The user asked for a workspace's files now, for example by accepting to install Git: the Consumer that syncs them installs what they need and tries again at once.

```ts cordis-catalog
/**
 * The user asked for a workspace's files now, for example by accepting to install Git: the Consumer that syncs
 * them installs what they need and tries again at once.
 * @mode emit
 * @param workspace - the workspace whose files were requested.
 */
'workspace/files-requested'(workspace: WorkspaceId): void
```

Source: [`packages/workspace/workspace/src/types.ts`](../../packages/workspace/workspace/src/types.ts)

<a id="workspacefiles-wanted--parallel"></a>

#### `workspace/files-wanted` — parallel

A reader on this device needs the files of a workspace no session names for it, such as a file a conversation of another workspace made there. A Consumer that syncs workspace files brings them as `workspace/session-files-wanted` does for a session's workspace.

```ts cordis-catalog
/**
 * A reader on this device needs the files of a workspace no session names for it, such as a file a conversation
 * of another workspace made there. A Consumer that syncs workspace files brings them as
 * `workspace/session-files-wanted` does for a session's workspace.
 * @mode parallel
 * @param workspace - the workspace whose files are wanted.
 * @param signal - the reader's cancellation; an abort ends the wait, not the transfer.
 */
'workspace/files-wanted'(workspace: WorkspaceId, signal: AbortSignal): Promise<void>
```

Source: [`packages/workspace/workspace/src/types.ts`](../../packages/workspace/workspace/src/types.ts)

<a id="workspacesession-files-missing--serial"></a>

#### `workspace/session-files-missing` — serial

A caller on this device is about to use a conversation's files as they are now, such as to publish its app. The Consumer that syncs the files waits until the files the conversation's last turn on another device left are here.

```ts cordis-catalog
/**
 * A caller on this device is about to use a conversation's files as they are now, such as to publish its app. The
 * Consumer that syncs the files waits until the files the conversation's last turn on another device left are here.
 * @mode serial
 * @param sessionId - the conversation.
 * @param signal - the caller's cancellation, which ends the wait.
 * @returns undefined once they are here, or the device that holds files still missing when the wait ended.
 */
'workspace/session-files-missing'(sessionId: SessionId, signal: AbortSignal): Promise<SessionFilesHolder | undefined>
```

Types: [SessionId](core.md)

Source: [`packages/workspace/workspace/src/types.ts`](../../packages/workspace/workspace/src/types.ts)

<a id="workspacesession-files-wanted--parallel"></a>

#### `workspace/session-files-wanted` — parallel

A reader on this device, such as the file explorer of a client following the session, needs the files of the session's workspace here. A Consumer that syncs workspace files brings them as it would for a turn the session runs on this device, and settles once this device holds the workspace or once `signal` aborts; reads of files that have not arrived wait for them as a turn's reads do.

```ts cordis-catalog
/**
 * A reader on this device, such as the file explorer of a client following the session, needs the files of the
 * session's workspace here. A Consumer that syncs workspace files brings them as it would for a turn the session
 * runs on this device, and settles once this device holds the workspace or once `signal` aborts; reads of files
 * that have not arrived wait for them as a turn's reads do.
 * @mode parallel
 * @param sessionId - the session whose workspace files are wanted.
 * @param signal - the reader's cancellation; an abort ends the wait, not the transfer.
 */
'workspace/session-files-wanted'(sessionId: SessionId, signal: AbortSignal): Promise<void>
```

Types: [SessionId](core.md)

Source: [`packages/workspace/workspace/src/types.ts`](../../packages/workspace/workspace/src/types.ts)

<a id="workspacesession-owner--emit"></a>

#### `workspace/session-owner` — emit

The registry learned the owner of a session a workspace already lists, which changes who may see that session in the workspace; read the workspace from the registry again.

```ts cordis-catalog
/**
 * The registry learned the owner of a session a workspace already lists, which changes who may see that session
 * in the workspace; read the workspace from the registry again.
 * @mode emit
 * @param workspace - the workspace that lists the session.
 */
'workspace/session-owner'(workspace: WorkspaceId): void
```

Source: [`packages/workspace/workspace/src/types.ts`](../../packages/workspace/workspace/src/types.ts)

<a id="workspaceshared-project--bail"></a>

#### `workspace/shared-project` — bail

The shared project a workspace is linked to, as its account's `workspace/shared-projects` document records it; a session created there and not kept private is shared with the project's members.

```ts cordis-catalog
/**
 * The shared project a workspace is linked to, as its account's `workspace/shared-projects` document records it;
 * a session created there and not kept private is shared with the project's members.
 * @mode bail
 * @param workspace - the workspace.
 * @returns the project's id, or undefined when this device knows no link for the workspace.
 */
'workspace/shared-project'(workspace: WorkspaceId): string | undefined
```

Source: [`packages/workspace/workspace/src/types.ts`](../../packages/workspace/workspace/src/types.ts)

<a id="workspacesharing--emit"></a>

#### `workspace/sharing` — emit

This device learned a different link for a workspace, or different roles of its project's members, which changes whether the workspace is shared and which of its sessions each member may see; read the workspace again.

```ts cordis-catalog
/**
 * This device learned a different link for a workspace, or different roles of its project's members, which changes
 * whether the workspace is shared and which of its sessions each member may see; read the workspace again.
 * @mode emit
 * @param workspace - the workspace whose sharing changed.
 * @param accounts - the accounts that may now see different sessions of it: members given, changed or taken out of a
 * role, or every member of either project when the link itself changed.
 */
'workspace/sharing'(workspace: WorkspaceId, accounts: readonly string[]): void
```

Source: [`packages/workspace/workspace/src/types.ts`](../../packages/workspace/workspace/src/types.ts)

<a id="workspacetrash-expired--emit"></a>

#### `workspace/trash-expired` — emit

Sessions stayed in the Trash for the configured number of days: the Consumer that erases sessions erases them now, everywhere. A session it cannot erase yet stays in the Trash and is announced again at the next sweep.

```ts cordis-catalog
/**
 * Sessions stayed in the Trash for the configured number of days: the Consumer that erases sessions erases them
 * now, everywhere. A session it cannot erase yet stays in the Trash and is announced again at the next sweep.
 * @mode emit
 * @param sessionIds - the expired sessions.
 */
'workspace/trash-expired'(sessionIds: readonly SessionId[]): void
```

Types: [SessionId](core.md)

Source: [`packages/workspace/workspace/src/types.ts`](../../packages/workspace/workspace/src/types.ts)

<a id="workspace-files-events"></a>

### `workspace-files/*` events

<a id="workspace-fileschanged--parallel"></a>

#### `workspace-files/changed` — parallel

The Files pane changed an entry a Session reaches, once the change is made: an editor save, a new, renamed, copied or deleted entry, or a restore of earlier versions. Changes the agent or a command makes are not announced. The change answers its caller once every listener settled, so what a listener states about it, such as to the account's other devices, is stated by then; a listener starts longer work without returning its promise.

```ts cordis-catalog
/**
 * The Files pane changed an entry a Session reaches, once the change is made: an editor save, a new, renamed,
 * copied or deleted entry, or a restore of earlier versions. Changes the agent or a command makes are not announced.
 * The change answers its caller once every listener settled, so what a listener states about it, such as to the
 * account's other devices, is stated by then; a listener starts longer work without returning its promise.
 * @param sessionId - the Session whose files changed.
 * @param path - the changed entry as {@link WorkspaceFiles.list} names entries: workspace-relative inside the
 * workspace, else absolute; for a rename, the entry's new path.
 * @mode parallel
 */
'workspace-files/changed'(sessionId: SessionId, path: string): Promise<void> | void
```

Types: [SessionId](core.md)

Source: [`packages/api/workspace-files/src/index.ts`](../../packages/api/workspace-files/src/index.ts)

<a id="workspace-filesexplorer--waterfall"></a>

#### `workspace-files/explorer` — waterfall

Read or change the Files sidebar beside a session. The client displaying that session answers; a listener without that session calls `next()` to delegate. Scope-filtered dispatch (`@aeven/scope`): agent-scoped listeners receive only that agent.

```ts cordis-catalog
/**
 * Read or change the Files sidebar beside a session. The client
 * displaying that session answers; a listener without that session calls
 * `next()` to delegate.
 * Scope-filtered dispatch (`@aeven/scope`): agent-scoped listeners receive
 * only that agent.
 * @param request - the action and the agent it is for.
 * @mode waterfall
 */
'workspace-files/explorer'( this: Scoped<Agent>, request: WorkspaceExplorerRequestEvent, next: () => Promise<WorkspaceExplorerResult>, ): Promise<WorkspaceExplorerResult>
```

Types: [Agent](core.md) · [Scoped](scope.md)

Source: [`packages/api/workspace-files/src/types.ts`](../../packages/api/workspace-files/src/types.ts)
<!-- END GENERATED cordis-surface -->
