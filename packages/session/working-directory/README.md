---
description: "The session working directory and workspace root as a logged capability: header cwd overridden by replayable session/cwd changes, resolved to this device's workspace binding for every file, search, shell, and sandbox consumer."
kind: "package-reference"
---

# @aeven/working-directory

English | [中文](README.zh.md)

The session's working directory as a logged capability. Every tool that resolves a relative path asks this service instead of reading the session header.

## Summary

`@aeven/working-directory` answers two questions for the whole harness: which directory is this session working in now, and which workspace may it write? A session is created in a directory recorded in immutable header metadata, but work moves — into a subdirectory, a fresh checkout, a worktree — so the service folds the last logged `session/cwd` over that header and resolves relative paths against the result. File, search, shell, and LSP tools ask it for their working directory, the sandbox policy asks it for the workspace root, and `@aeven/tool-working-directory` exposes the directory to a model. Use it wherever a session's directory must change and survive resume, fork, and replay.

Those recorded paths name a directory on the device that wrote them. A session of a synced account reaches other devices, where the path may not exist and may name an unrelated directory of the same spelling, so the service resolves against the local workspace registry: the shared workspace identity is the portable fact, and the directory is this device's binding for it ([decision](../../../.agents/notes/implemented/architecture/2026-10-29-synced-session-directory-is-the-local-binding.md)).

## Table of Contents

- [Contract](#contract)
- [Operations](#operations)
- [Consumers](#consumers)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

## Contract

A session is created in a directory, and that creation path is immutable header metadata (`SessionHeader.cwd`). Work moves: into a subdirectory, into a fresh checkout, into a worktree. The effective directory is therefore

```
recorded = last logged session/cwd ?? session.header.cwd        // written where the session ran
service.local(session) = local binding for the session's workspace, when this device has one
```

`session/cwd` carries the absolute directory and, when the session moved into another workspace, its `root`. It is log-only and non-surface, and replays last-wins for each field, so resume and fork both restore what the log recorded. Changing into a subdirectory leaves the root alone, so it never narrows what the session may write.

Resolution reads two facts: the recorded pair, and where `ctx.workspaceRegistry.placeSession(sessionId)` says the session sits on this device. A session this device wrote keeps its recorded directory, which is where its work is — a subdirectory, a checkout, a worktree. A session replicated from another device acts in this device's binding for its workspace, because the recorded path belongs to the machine that wrote it. A session whose workspace reached this device without a directory, or has not arrived yet, resolves to no directory and says why; the recorded path is never used in place of a missing binding. A session that records no directory at all (a workspace-less chat) has none here either, and `of()` returns `undefined` rather than inventing one.

When a session this device wrote works in a folder that no workspace of its account and no account folder holds, after `change`, when the session is loaded, or when a reader of its files resolves its directory through `observed`, and for a folder another plugin names through `adoptFolder`, as the Created list does for an app a session made, the service registers a hidden workspace for its account, which no workspace list shows, at the nearest folder from the working directory upward that holds a `package.json` or a `.git`, else at the working directory, so workspace sync carries the files made there to the account's other devices. The session stays in the workspace it is filed in. Nothing is registered for the home directory or a folder above it, a filesystem root, the system's temporary folder, a folder that contains a workspace or the account folder, or on a Host with `folders: false`.

Virtual workspaces such as Chats have no folder binding. A chat written on this device uses its recorded directory; an imported chat uses a directory explicitly entered by this process, and refuses its foreign recorded path otherwise.

A Host that serves many accounts sets `folders: false`, so a session never acts in a folder another device recorded. The service states the setting as `folders`; `session.create` there refuses a `cwd` the caller names, since that directory would become the session's workspace. With `managedRoot` as well, the Host gives each account's sessions a folder it creates itself: `<managedRoot>/<owner>/.aeven-projects/<workspace id>` for a session filed in a folder workspace, which file sync leaves out because the workspace's files travel through the workspace, and `<managedRoot>/<owner>/chats` otherwise. A Host with folders of its own gives a session that records no directory, or that sits in a workspace without a folder such as Chats, `chats` under the account folder a `working-directory/account-folder` listener names; every device names such a workspace by its own id, so they all share the one `chats` folder; the desktop's [Aeven folder](../../sync/aeven-folder-sync/README.md) answers it, so the files such a chat makes travel to the account's other devices, and a conversation another device ran resolves its relative paths in the copy file sync brought here. Without an answer the session records no directory, as before. On a Host without folders of its own, once workspace sync binds a folder workspace there, a session of it works in that directory instead of a recorded one outside it, such as the placeholder it recorded before the workspace arrived, or instead of none. A session without an owner, or whose owner or workspace id is not a plain path segment, gets no folder.

When `session-persistence/erased` announces an erased session, the service removes the files that session created in its account's `chats` folder on this device, then the directories that removal left empty there. The created files come from the log's `turnDeliverables` fold, file-tool writes and declared command outputs alike, including turns a rewind dropped. A relative path resolves against the recorded directory, or the `chats` folder for a session without one that was unfiled or in a workspace without a folder. Only regular files and links whose parent resolves inside `chats` are removed; a file the session only edited, a workspace's files, and every path outside `chats` stay. A path another device recorded names no file here, and file sync carries that device's own removal. A listener of `working-directory/erased-folders` names folders that go whole, such as an app's project folder with its packages and build output, relative to the session's workspace root; one is removed only when it resolves inside `chats`, is not `chats` itself, and the log records a file the session produced in it.

The `workingDirectory` projection unit folds the same events for clients. Its value also lists every workspace root a `session/cwd` event recorded (`roots`), one per device that ran the session, so a Host can find a path any of them wrote under its own root. While a local directory is in force, the service adds one runtime-context line before each request: `Current working directory: "<path>". Relative paths in file, search, and shell calls resolve against it.` — or a line saying that directory no longer exists. When this device cannot honour the session's workspace, the line says so and asks the model to settle on a folder instead of guessing.

## Operations

- `local(session)` — the local directory and root, `{ state: 'unresolved', reason }` when this device has no folder for the session's workspace (`workspace-unbound`, `workspace-not-here`), or `{ state: 'absent' }` when the session records no directory. No filesystem access.
- `observed(header, projection)` — the same answer as `local` for a session this process holds no Session object for (idle, or a replica), from its stored header and folded `workingDirectory` projection.
- `of(session)` / `rootOf(session)` — the local directory and workspace root, or `undefined`; read `local()` to tell a refusal from a session that records none.
- `resolve(session, path)` — absolute paths normalize; relative ones resolve against the local directory. A session whose workspace has no local folder throws `WorkingDirectoryUnavailableError` instead of resolving against the process directory. No filesystem access.
- `change(session, target)` — resolve, require an existing directory, append `session/cwd`, return the absolute path. An empty target, a missing path, or a file throws with a message that names the path. A target already in force appends nothing.
- `enter(session, target)` — like `change`, and the directory also becomes the workspace root. `enterVerified(session, path)` does the same synchronously for a directory the caller has just created, inside a child's creation window.
- `inherit(child, parent)` — copy the parent's logged directory and root onto a child's log, so a delegated child starts where its parent works. A parent working through this device's binding logs nothing: the child's own header already names this device's directory, and copying the parent's recorded path would carry another machine's spelling into the child's synced log.

## Consumers

Consumers call one of two exported helpers, never the header:

- `sessionDirectory(ctx, session)` — the directory a file, search, shell, LSP, media, terminal, hook, or subagent call acts in.
- `sessionWorkspaceRoot(ctx, session)` — the root that confines writes, used by `@aeven/sandbox-policy`, the workspace file browser, and `@`-file references.
- `observedSessionDirectory(ctx, header, logged)` — the same answer for a stored session this process holds no Session object for, an idle one or a synced copy, from its header and folded projection; used by the workspace file browser and the desktop terminal.

Both throw `WorkingDirectoryUnavailableError` when the session's workspace has no local folder, and fall back to the header only when this plugin is not composed at all — a composition with no workspace registry, and therefore no synced sessions either. The shell tools (`tool-bash`, `tool-bash-persistent`, `tool-pwsh`, `tool-pwsh-persistent`), file tools (`tool-fs`), `glob`/`grep` (`tool-fs-search`), `tool-lsp`, `tool-media`, `bash-edit-guard`, the terminal panel, the workspace file browser, project instruction discovery, project context, hooks, and the Codex subagent provider all resolve through them. A persistent shell spawned in another directory restarts on its next command.

The package also exports `workingDirectoryProjectionDefinition`, the projection unit itself: a consumer that keeps folded values on disk, such as the workspace file browser's `placesFile`, checks them against its `stateVersion` and `wire.viewSchema`.

`@aeven/tool-working-directory` exposes the same capability to the model as `working_directory`; `@aeven/worktrees` moves sessions with `enter()`, and `@aeven/subagent` places children with `inherit()`.

## Known Limitations and Deferred Work

- **A relinked workspace translates recorded paths by anchor.** When a workspace's folder moved and the workspace was relinked, a session recorded under the old directory resolves to the same place inside the new one; a recorded directory outside every anchor is used as recorded, so a move this device never learned about still resolves to the stale path.
- **A replicated session runs at its workspace root.** Recording where inside the workspace a session works as a workspace-relative path is not implemented, so a session replicated from another device acts in the binding itself rather than in the subdirectory it last used.
- **A device-local relocation is not portable.** A worktree or a directory the session entered outside its workspace is this device's own; the move lives in this process for a replicated session and in the log for one this device wrote.
- **Identity reads stay on the header.** Session grouping, session-reference ranking, ACP session metadata, the procedural-memory scope, and the workspace registry's own cwd validation compare recorded directories rather than acting in one, so they keep reading `session.header.cwd` deliberately.
- **Erased chat files are found through the log.** A file a command wrote without declaring it as an output is not recorded, so it stays in `chats` after its session is erased; a session without a recorded directory reads its placement when the erase is announced, so a session the workspace registry forgot first is treated as a `chats` session.
- There is no directory stack: `change` is a single last-wins value, so a model that leaves a directory returns by naming the previous path.
- `change` validates that the target exists but does not confine it to a sandbox root. A confined composition must reject a target outside its permitted roots in the policy that owns confinement.

## Dev Note

No invariant companion is published because its one owned relationship — the projection agreeing with `of()` — is observed inside the unit spec on a real session log, and no independent observation exists that could diverge from it.

`of()` returns `undefined` rather than falling back to the process directory, so a session created without a `cwd` is visibly undecided instead of silently inheriting wherever the host happened to start. `resolve()` refuses the same case rather than resolving a relative path against the process directory.

The consumers look the service up with `ctx.get('workingDirectory')` rather than declaring an injection, because the plugin is optional in a composition: a profile without it keeps the header behavior instead of failing to load.
