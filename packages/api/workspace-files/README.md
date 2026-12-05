---
description: "Host Remote readings of a Session workspace: directory listings, text previews, and bounded name search."
kind: "package-reference"
---

# @aeven/api-workspace-files

English | [中文](README.zh.md)

## Summary

`@aeven/api-workspace-files` owns the `workspaceFiles` Remote namespace, the Host half of the right sidebar's file explorer. `list` returns the direct children of a directory, `read` returns the leading page of a UTF-8 text file, `open` returns a whole text file up to `maxEditBytes` (64 MiB by default) with its version, the SHA-256 of its bytes, and whether a save may change it, `write` saves an edited file, inside the workspace or the account's Aeven folder, only when it is still at the version the edit started from, refusing otherwise with `workspace-file/conflict` and the version now on disk, and `search` walks a folder breadth-first for entries whose name contains a query. Each call names the Session by id. The workspace root is this device's folder for that Session, with the sandbox policy's root as the fallback: a live Agent answers through `sessionWorkspaceRoot`, and an idle Session or a replica answers from its stored log through `WorkingDirectoryService.observed`, so browsing never starts an Agent or takes a Session over from another device. A Session another account owns answers as absent. Listings and searches stay inside that root, except that a folder outside it lists and searches wherever a `read` may reach, such as an app's folder in the account's Aeven folder; outside paths come back absolute. `createFile`, `createFolder`, `rename`, `duplicate`, and `deleteEntry` change it from the explorer, and `changes` streams what changed in it; they work only when the composed filesystem maps the workspace onto the Host's own disk, the writes only while the Session's file policy is wider than read-only (`access` reports both, and whether `deleteEntry` goes to the platform trash or deletes permanently). Each write names the entry inside its folder resolved as a listing is, never following a symbolic link. Both halves read the same composed filesystem as the model's file tools, so a deployment keeps one access policy for the explorer and for the agent.

## Table of Contents

- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

## Model Experience

### Workspace file readings

#### What the model sees

The tool `sidebar_files` with an `action`, sent through the `workspace-files/explorer` waterfall to the windows showing the Session; every window answers `status` with when the reader last pressed, typed in, or brought it forward, the window used last wins, and every other action goes to that window alone, so a second window open on the same chat neither answers for nor is changed instead of the one the reader uses: `status` returns one line per open Files tab, the tab on screen first, naming its file and how it is shown (rendered page, source, Motion film, Markdown, text, image, video, audio), a film's, video's, or audio file's playhead, the docked tree, and the search or expanded folders; `open` stats `path` here and shows a file in a viewer tab or expands the tree to a folder inside the workspace, and also opens a missing `index.html` whose folder holds a `package.json`, the page a project without a page file such as a TanStack Start app is opened by; `close` closes the viewer of `path`, or of every file without one; `search` fills the name search with `query`; `view` changes the tab showing `path`, or the tab on screen, through `html`, `tree`, `seconds`, and `playing`. Each change returns one sentence naming what was done, and the tool fails when a path is missing, a folder lies outside the workspace, a file has no viewer, no tab shows the named file, a seek or playback change finds nothing playing, or no window answers within `showTimeoutMs`. Each turn's first step also asks that window for its Files tabs, for at most `statusTimeoutMs` and while the later pre-step listeners run, and when at least one is open appends the same lines as a `sidebar-files` plugin snapshot message, which the session log records. When the reader saved files in the Files editor since the previous turn, the same message carries a `sidebar-files-edits` section listing them ("Since your last turn, the user edited and saved these files themselves in the Files sidebar: … Read a file again before you change it, so their edits are kept."); the first step that goes ahead reports them once, and a Host restart forgets unreported saves. The Remote namespace itself registers no prompt section, so what a model reads of a file's content stays `avn-tool-fs`'s.

#### Token effect

The `sidebar_files` call and its result, and on the first step of a turn with a Files tab open, a context message of three lines plus one line per open tab; a listing, a preview page, and a search result are drawn in the browser and never join a request.

#### KV Cache effect

Append-only: the `sidebar_files` result and the first-step context message join the conversation after the user's message, so the cached prefix before them is unchanged. The Remote calls neither assemble nor change a model request.

## Known Limitations and Deferred Work

- **A preview is the head of a text file** — `read` returns at most `maxLines` lines and at most `maxBytes` bytes, cutting a longer page at the last whole character within the cap and reporting it not at EOF, so a file with very long lines, such as a page with inlined images, shows its start; and a file holding NUL bytes or one the filesystem refuses as text is reported not-text rather than decoded.
- **Very long lines are shortened, never refused** — `open` returns a file over `maxEditBytes`, or one with a line longer than `maxLineChars` (10,000 by default), as a read-only view of every line with each long line cut to `maxLineChars` characters and listed in `clipped` with the characters left out; the view stops at `maxViewBytes` (16 MiB) and reports `complete: false`.
- **Earlier versions are kept on desktop** — with `historyDir` set (the web-app bundle sets `avnHomePath('file-history')`; hosted keeps none), the content just before each agent file-tool write or edit (`fs/write-intent`, `fs/edit-intent`) and each editor save is kept per file: a burst of changes by one author within `historyCoalesceMs` keeps one version, each file keeps its newest `historyMaxVersions`, and a file over `historyMaxBytes` keeps none. `fileHistory` lists them and `historyVersion` reads one; shell commands and other programs leave no version.
- **A save is atomic and never overwrites unseen changes** — `write` compares the file's current bytes with the version it names, writes the new content to a hidden file beside it, and renames that over the file, keeping its permissions and any byte-order mark; it needs a policy wider than read-only and a file inside the workspace on this Host's own filesystem, follows a symbolic link to a target inside the workspace, and treats a removed file as a conflict rather than recreating it. A larger file is not opened whole, so the editor shows its first page read-only.
- **Search matches names, not content** — it walks directories breadth-first, compares entry names case-insensitively (or the relative path when the query holds a `/`), stops at `searchMaxDirectories` or `searchMaxHits` and reports the truncation, and never descends into the names in `searchSkip`.
- **Previews follow read access unless confined** — by default a `read` or a `sidebar_files` file preview follows the file tools' read access, which may reach outside the workspace; `confineReads: true` keeps previews, listings, and searches inside the workspace and the account's Aeven folder, for a Host whose readers must not see its own files.
- **Paths another device recorded open from this device's copies** — a conversation names its files by the absolute paths of the device that ran it. Every listing, preview, file route request, `sidebar_files` call, and explorer write resolves a path through one rule: a path under a workspace root the conversation's log recorded on any device (its header's `cwd` and every `session/cwd` root) names the same entry under the workspace root here, and for reads and the file route, a path inside the account's Aeven folder on any device reads that folder's copy here through `ctx.aevenFolder`, and a path inside another workspace of the account on any device, such as a project folder the conversation made outside its own workspace, reads this device's directory of that workspace through `WorkspaceRegistry.locateRecordedPath`. Opening the explorer, or a read that finds nothing, first asks the workspace syncs for the conversation's workspace through `WorkspaceRegistry.wantSessionFiles`, as a turn here would, and for a path in another workspace asks for that workspace through `WorkspaceRegistry.wantFiles`, waiting at most `arrivalWaitMs` (10 s by default) for the workspace and then for the file; a file still absent after that is reported missing.
- **`/api/workspace-file` holds the whole file in memory** — the route serves one file of the caller's own Session, under the same read rule as a preview or, for a path inside the account's Aeven folder on any of its devices, from that folder here through `ctx.aevenFolder` whether or not the workspace contains it, up to `maxFileBytes` (512 MiB by default); each request, including each byte range a media player asks for, reads the file whole through the composed filesystem. An answer carries the file's version as its `ETag` with `Cache-Control: private, no-cache`, and a request whose `If-None-Match` names that version is answered 304 before the file is read, so a cache that holds the file, such as Aeven Web's service worker, checks it with one small request and receives the bytes only after a change. Listing entries carry each file's `stamp`, its filesystem version and size; a request whose `v` equals the file's current stamp is answered with `Cache-Control: private, max-age=31536000, immutable`, because a changed file has another stamp, so the Files pane's media load from the browser's copy with no request on later views.
- **Invariant omission** — No invariant companion is published because every call recomputes its answer from the composed filesystem and retains nothing: the workspace confinement, the entry and line caps, and the byte refusal are enforced in the operation that builds each value, so there is no second observation to compare and no state that could drift between calls.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
