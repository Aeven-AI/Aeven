---
description: "Workspace entity registry (ctx.workspaceRegistry) for hosts choosing, mounting, or debugging durable workspace records and header-validated session membership."
kind: "package-reference"
---

# @aeven/workspace

English | [中文](README.zh.md)

## Summary

`avn-workspace` gives a host a persistent set of workspaces: named user directories, each with the sessions that ran in it, kept in a stable order across restarts. With it, a UI can show a sidebar of projects, attach sessions to the right project, hide a session from the grouping without losing it, and remove a project — removal never deletes the folder or the session histories, which are archived. Use it in GUI or host compositions that need durable project grouping; headless and minimal runs can omit it entirely. The package is host-side only: the model, tools, and agent loop never see it, so it adds no tokens, prompts, or request context. It needs a session store and a persistence backend mounted alongside it; setup is a few composition rows.

`shared-projects.ts` names the synced documents that tie an account's workspaces to shared projects: the account's `workspace/shared-projects` maps a workspace id to its project id and, once a device joined the project, its sync scope; a project's `project/members` maps each member account to its role; and a project's `file-sync/peers` maps each member device's file-sync peer id to its member account. `@aeven/host-project-offer` writes them and `@aeven/workspace-file-sync` reads them. The registry indexes the shared project each session header records: `sessionProject` names it, `projectSessionIds` lists a project's sessions whichever workspace files them, leaving out subagent sessions, which no workspace files, and `sessionWorkspace` names the workspace that files a session. `workspace/sharing` names the workspace whose link or project roles changed and the accounts that may now see different sessions of it. On a Host serving many accounts, `placeManagedProject` creates a project's one folder, `<managedRoot>/.projects/<project id>`, which the leading dot keeps apart from account folders.

A workspace's directory holds a `.aeven-workspace` marker naming the workspace (`writeMarker`), so `markedDirectory` recognizes a copy this device already holds. `registerConflicts` lets a file sync Consumer list and resolve conflicting versions through `conflicts` and `resolveConflict`, which names a conflict by its other version's file (`copy`). `onBatteryPower` and `byRecentUse` let the Consumers defer large first downloads on battery and get the most recently changed workspaces first.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Use this package to give the product a project list: named directories the user works in, the sessions that ran in each, a stable order, and a way to hide sessions without losing them. The API contracts behind each action live in the implementation section.

### When to use it

Use it when the product shows a persistent workspace surface — a sidebar, session grouping, or automation that names directories and orders them. It is invisible to the model, so it adds no token or request cost. Skip it when there is no grouping surface; nothing else in the harness needs it.

### Setting up

The package takes no configuration of its own; it needs a session store, a session persistence backend, and the storage rows that keep its records. A minimal composition:

```yaml
- name: '@aeven/session'
- name: '@aeven/session-persistence-jsonl'
- name: '@aeven/storage'
- name: '@aeven/storage-json'
- name: '@aeven/storage-domain'
  config:
    backend: json
- name: '@aeven/workspace'
```

With these rows mounted, creating a project shows up in the list immediately and survives a restart; the first start also groups existing sessions by the directory they ran in. If a required peer is missing, the workspace feature stays unavailable until it is mounted.

### Creating and ordering projects

Create a project from any fully qualified directory that exists: filesystem roots such as `C:\` and ordinary directories are valid. Relative paths, Windows drive-relative paths such as `C:work`, missing paths, and files are rejected without creating a project; creating a project for a directory that already has one returns the existing project unchanged. A new project takes the place directly below the built-in Chats workspace, which holds the head of the list and refuses every move, rename, and delete; the projects below it keep their order. Rename a project at any time, and move it to any position under the head:

```text
// Host consumer code, after the composition above is loaded:
const project = await ctx.workspaceRegistry.create('/path/to/dir', 'My Project')
await project.setTitle('Renamed')
ctx.workspaceRegistry.list() // Chats first, then the project
```

A plugin can declare its own built-in workspace with `ctx.workspaceRegistry.builtIn(key, title)`. Like Chats it has no directory, every account sees it, and it refuses every move, rename, and delete; the key binds to the same registration across restarts, and a new one lands directly below Chats. `@aeven/automations` declares the Automations workspace this way.

`ctx.workspaceRegistry.createVirtual(title, owner)` creates a project under a title with no directory. On a Host serving many accounts, `managedRoot` gives every project an account owns a folder: one created by title, one received from another device without a folder, and one kept without a folder from before are bound to `<managedRoot>/<owner>/.aeven-projects/<workspace id>`, so each offers what a folder project offers. The sessions such a project listed before its folder, which record no directory, stay in it and work in its folder.

`ctx.workspaceRegistry.createHidden(path, owner)` registers a directory only so its files travel between the account's devices: the workspace syncs and is read like any other, its `hidden` is `true`, and no workspace list shows it. The account document keeps it in a `hidden` map beside `records`, which builds from before hidden workspaces never read. Calling `create` for its directory, on any device, lists it. `create` and `createHidden` take a last argument `prepare(id)`, run with the workspace's id before any reader sees the workspace; when it rejects, no workspace is made.

### Grouping sessions under a project

A session joins the project of the directory it runs in: create a session in a project's directory and it appears under that project, newest first. A session can only belong to one project. A session whose directory cannot be validated — no recorded directory, or a moved or deleted folder — cannot join and stays ungrouped.

### Hiding sessions and removing projects

Hide a session from the grouping when it should stop appearing there: it disappears from the visible list, while its session, history, and place in the project stay intact. Remove a project when it is no longer needed: it leaves the list, and its folder, files, and session histories are never touched — those sessions are archived. Adding the same directory again afterwards starts a fresh project without the old sessions.

Move a session or a project to the Trash when the user deletes it: `trashSession(id)` and `trashWorkspace(id)` take it out of every list but the Trash while its history, folder, and place stay, and `restoreSession(id)` and `restoreWorkspace(id)` put it back. After `trashDays` (14 by default) the registry deletes a trashed project as `delete(id)` does and announces trashed sessions on `workspace/trash-expired`, whose Consumer erases them; the check runs at start and every `trashSweepMs`. Items of an account that syncs wait until this device is connected and has caught up, since another device may have restored one meanwhile. A move to the Trash, a restore, an archive change or a removal made while the account's document cannot open is published when it opens, with the time it was made.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains the design decisions behind the feature and points at the code that realizes them; the observable behavior is fully covered in [Use this package](#use-this-package).

### Design philosophy

- **One record per canonical path.** `fs.realpath` is the single uniqueness canon: paths are stored canonicalized, so a symlink to an owned directory collides, and uniqueness is string equality of canonical paths.
- **Membership is ownership plus a live cwd fact.** The record's ordered `sessionIds` is the ownership truth; the startup header index validates it, and `sessionIds` filters on read while the next mutation prunes durably.
- **Header-only reads.** Bootstrap and attach validation read `SessionHeader` fields only; event bodies are never loaded.
- **Two-write mutations with an explicit marker.** Create and delete persist a `pendingMutation` marker before the record/order pair can diverge, so startup completes exactly the interrupted operation and unmarked divergence fails loud as corruption.
- **Serialized writes.** Registry operations run on one operation chain; entity mutations go through `table.update` on the domain write chain, stamping `updatedAt` and deciding membership at their chain slot.

### API behavior

The API is one small family with two owners: `WorkspaceRegistry` creates, orders, and deletes projects and manages their session accounting; the `Workspace` entity exposes the display title, directory status, and the session projection. `placeSession(sessionId)` answers where one session sits on *this* device — the workspace that accounts it, the shared workspace name it awaits, or nothing — and `replicated(sessionId)` says whether its log came from another device; `@aeven/working-directory` reads both to resolve a local execution directory from the workspace binding rather than from the path a session's header recorded elsewhere. Per-method contracts live in the code, not this README — see [src/index.ts](src/index.ts) and [src/entity.ts](src/entity.ts).

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Plugin entry: `WorkspaceRegistry` service, header index, bootstrap, operation serialization |
| [`src/entity.ts`](src/entity.ts) | Package-private `Workspace` implementation and its single `mutate` write path |
| [`src/spec.ts`](src/spec.ts) | Domain declaration: record schema, registry state, `defineDomain` spec |
| [`src/types.ts`](src/types.ts) | Public `Workspace` interface and `WorkspaceId` brand |
| [`src/paths.ts`](src/paths.ts) | The `realpath` uniqueness canon |
| [`src/invariant.ts`](src/invariant.ts) | Invariant companion: the entity cache mirrors the durable table |

### Durable shape

The registry opens the `workspace` domain (version 2): a `workspaces` table keyed by `WorkspaceId` plus one global state holding `workspaceIds` (the authoritative display order), `archivedSessionIds`, `trashedSessions` (each trashed session's move time), and the optional `pendingMutation` marker. A trashed workspace records `trashedAt` on its own record. Records written before `archivedSessionIds` or `trashedSessions` existed parse with an empty set through the schema default.

The domain uses the `per-record` layout, so a write rewrites only the record it changes. Under the previous whole-unit layout every write republished the writing process's entire in-memory snapshot, so two harness processes sharing one home overwrote each other's workspaces and archive set. An existing `workspace.json` initializes the per-record tree on first open, global included, and is left in place unchanged.

Two processes sharing one home converge: each observes the other's record and global writes through the domain layer's [cross-process coherence](../../../.agents/notes/implemented/architecture/2026-09-16-cross-process-domain-coherence.md). Convergence is eventual rather than transactional, so simultaneous edits to the order or archive set — both of which live in the single `global.json` — still resolve last-writer-wins.

While account sync serves an account, that account's workspaces also travel between its devices through the synced `workspaces` document: each workspace's title and timestamps, and the account's display order. A directory path stays on the device that opened it, so a workspace another device receives arrives pathless as `remote` and opens once this device registers a directory of its own. Each device also states the directory it keeps each folder workspace in, under its own key of the document's `directories` map; `locateRecordedPath(owner, path)` reads a path any device recorded as the workspace whose directory there contains it and the segments inside it, and `wantFiles(id, signal)` asks the Consumers that sync workspace files for that workspace through `workspace/files-wanted`. The registry stores a received workspace only as the account whose document lists it, skips an entry whose fields it cannot read, and writes each new one with the same pending marker a create uses, so a stop between the writes leaves a registry that still starts. Session accounting and the archive set stay device-local, because a session body lives where it ran; a row only this device holds keeps its place beside the account's. A removal drops the record without touching a directory or a session log. Of a title and a removal, or two titles, written on devices that are apart, the later one wins; a project renamed on one device after it was deleted on another is listed again. A session archived here that the account has no mark for is marked once the account's history arrived, so a session another device took out of the archive stays out. The Trash travels in the same document: each session's and each workspace's latest move to the Trash or restore wins on every device.

Every committed change to the registry, including one received from another device, emits `workspace/changed`, so a Consumer such as `@aeven/workspace-file-sync` reacts to a new, bound, renamed, or removed workspace without polling. `workspace/session-files-missing` is a serial event a Consumer awaits before it acts on a conversation's files: it answers the device whose latest files are not here yet, or nothing once they are.

The file sync Consumers share one placement for a workspace whose files arrive from another device. `locationHint` records a directory relative to the home directory, and `hintedDirectory` turns a hint back into a directory here, refusing one that would leave the home directory. `placeWorkspace` creates the hinted directory when it is free, otherwise the title under a root, numbered when taken, where free means absent or empty. `fitsDisk` checks a download against a free-disk share capped at a size.

The registry also holds each workspace's file status on this device, which is never persisted or synced: `syncing` with an optional progress share during a first download, `installing`, `waiting`, `git-needed`, or `failed` with a reason (`access`, `network`, `disk`, `folder`, `git-install`, `unknown`). The file sync Consumers report it through a `WorkspaceFileStatusReport`, which withdraws what one Consumer reported when a workspace leaves it or the Consumer stops; `setFileStatus` emits `workspace/files` when a status changes, and no status means the files are here and up to date. `requestFiles` emits `workspace/files-requested` when the user asks for a workspace's files now, such as by accepting to install Git. `wantSessionFiles` emits the parallel `workspace/session-files-wanted` when a reader on this device, such as the file explorer of a client following a session, needs that session's workspace files here; the file sync Consumers bring them as for a turn here and the call settles once they have or once the reader's signal aborts. `fitsDisk` checks a download against the capped free-disk share only; there is no limit on the download's own size.

The same rule governs sessions: a synced session's `SessionHeader.cwd` and its logged `session/cwd` events name directories on the device that wrote them, so neither is a local path here. Consumers that need a directory ask `placeSession` for the session's workspace and act in *this* device's binding ([decision](../../../.agents/notes/implemented/architecture/2026-10-29-synced-session-directory-is-the-local-binding.md)).

### Lifecycle

On start, the registry opens the domain, completes a marked mutation if one is pending, validates stored state — a directory claimed twice by one account, duplicate session accounts, and order drift all fail loud — and, when not yet initialized, bootstraps history from persisted headers before writing the initialized marker last, so an interrupted bootstrap resumes safely. A fresh empty registry is real once initialized; it never re-bootstraps.

### Failure and recovery

A create or delete whose second write fails rolls the cache and the prior order back; when both the operation and its rollback fail, the durable marker still names the interrupted operation and the next startup completes or rolls it back. A committed delete whose marker cleanup fails still reports success, and the next startup clears the marker idempotently.

### Invariant

The `workspace-invariant` companion registers the owned relationship: every durable `domain/changed` for the `workspaces` table must name a record the entity cache already holds — a delete is valid only after the registry removed the entity from its cache, so a bypassing write path fails the invariant. It also checks each written folder record's directory against the other workspaces of its account (`directoryClaim`), the rule the startup validation applies, so a write that would stop the next start fails at the write. A directory is unique per account, not per Host: every member's workspace of a shared project names the project's one folder on a Host that serves them all, and on start each re-admits only its own account's sessions.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when this package's view is not enough: the subsystem reference is the authoritative feature contract, and the Agent Notes record why projects start from session history and why removal is non-destructive.

- [Workspace subsystem](../../../docs/subsystems/workspace.md) — the feature contract for projects and their sessions, and the generated API for the workspace service.
- [Workspace package map](../README.md) — the group's single package and its repository position.
- [domain KV storage Agent Note](../../../.agents/notes/proposed/architecture/2026-07-24-domain-kv-storage-and-workspace.md) — why project records use the domain data form.
- [Workspace UI product-flow Agent Note](../../../.agents/notes/implemented/feature/2026-07-25-workspace-ui-product-flow.md) — how the first start builds projects from session history and how the GUI orders them.
- [Workspace registration deletion decision](../../../.agents/notes/implemented/feature/2026-07-27-workspace-registration-deletion.md) — why removing a project never deletes its folder or sessions.

-----

<a id="model-experience"></a>
## Model Experience

### Workspace records and session accounts

#### What the model sees

Nothing. `ctx.workspaceRegistry` serves workspace records to host-side consumers only: the package registers no tools, injects no prompts, and writes no session events, so no request field ever carries this package's data.

#### Token effect

Zero direct tokens on every request.

#### KV Cache effect

Independent of live requests: the package never touches a request prefix, so it cannot invalidate provider cache reuse.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define when the project list is a poor fit or needs special operational care. They are current package constraints, not a task backlog.

- **Removal never deletes data** — removing a project, whether by `delete(id)` or when its days in the Trash run out, leaves its folder, files, and session histories in place; those sessions are archived, except a shared project's chats while another member's workspace here still links the project; a session belongs to one workspace at a time, and filing it in a second throws `WorkspaceSessionHeldError`; folder removal is an absent capability, and session deletion is the separate `session.delete` erase, after which the registry forgets the session on `session-persistence/erased` ([decision](../../../.agents/notes/implemented/feature/2026-07-27-workspace-registration-deletion.md)).
- **A received workspace opens after this device binds a directory** — a workspace that arrived from another device carries no path here, so it lists as `remote` until a path binding exists.
- **A moved directory is relinked, not re-filed** — choosing the workspace's folder again ("Link workspace" in the row menu) points it at the new directory and records the old one as an anchor, so the sessions recorded there stay attached; the workspace keeps both spellings for this device only.
- **A session joins only with a recorded directory** — a session belongs to a project only when its record carries a directory that resolves to the project's path; sessions without one stay ungrouped, and a session from another directory cannot be moved in.
- **External changes are seen late** — if another process deletes or damages a directory, the project reflects it only at the next refresh or restart.
- **Archiving is one-way** — a hidden session keeps its history and its place, but no unarchive action exists yet; the archive set is a durable display filter.
- **Re-adding a directory starts fresh** — after removal, adding the same directory again creates a new project with an empty session list; the old sessions do not come back automatically.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers: open questions and directions that are not decided. It is explicitly non-authoritative — shipped behavior, limits, and accepted rationale live in the sections above, the package code, and the linked Agent Notes.

#### Open: the `create(path, title?)` title parameter

The `title` parameter has no production caller since the gateway's create-by-name branch was removed; a code TODO proposes dropping the parameter and its `@param` clause together ([note](../../../.agents/notes/implemented/simplification/2026-07-31-one-route-to-add-a-workspace.md)).

</details>
