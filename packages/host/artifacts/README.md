---
description: "The account's artifacts on a Host: the artifacts Remote lists the finished files Aeven made across stored Sessions, searches them through a full-text index, and sends a running Session's changed list as artifacts/change."
kind: "package-reference"
---

# @aeven/host-artifacts

English | [中文](README.zh.md)

## Summary

`@aeven/host-artifacts` serves the Created page of [`ui-artifacts`](../../client/ui-artifacts/README.md). Its `artifacts` Remote lists the finished files Aeven made — documents, slides, PDFs, pages, images and videos — across every stored Session the acting user may read, newest Session first, and searches them by name, title, the conversation that made them, and their own text. Each list is derived from the Session log and checked against the files on this device on every read. A Session running on this Host also sends its changed list as the `artifacts/change` event. The service reads persisted history only and never creates or resumes an Agent or Session.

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

The [`avn-web-app` bundle](../../bundle/web-app/README.md) mounts it with both files under the Aeven home directory:

```yaml
- id: artifacts
  name: '@aeven/host-artifacts'
  config:
    cacheFile: !!js avnHomePath('artifacts', 'lists.json')
    searchFile: !!js avnHomePath('artifacts', 'search.sqlite')
```

The service requires `sessionPersistence` and `identityUsers`. When present it also reads `fs` (presence checks, page titles and file text), `workspaceFiles` (relative paths of a Session with no working directory), `aevenFolder` (files another device of the account wrote into its Aeven folder), `attachments` (stored copies), `documentExtract` (PDF, Word and other office text for search), and `sessionQuery` (conversation matches for search).

### Configuration

| Field | Default | Meaning |
| --- | --- | --- |
| `readsPerPage` | 20 | Session logs one `list` call reads at most; Sessions whose list is already kept do not count. |
| `backgroundScanMs` | 0 | How often every account whose Sessions this Host stores is scanned in the background, each as that account, so its card pictures are drawn and its present files recorded without anyone opening the page; 0 scans only on request. One pass runs at a time, one account after another, lists the stored Sessions once for every account and page, and reads only Session logs that changed. A pass scans an account again only when the Sessions it may reach, or their revisions, differ from those of its last scan, or when that scan left copies for a later one; what each account was scanned from is kept in `cacheFile`, so a restart scans no account whose Sessions stood still. The hosted and desktop bundles set 30 minutes. |
| `followDelayMs` | 2,000 | How long another device's changes to one conversation, or to the files it holds, must pause before this Host reads them for the list, so a turn running elsewhere is read once at its end. |
| `cacheFile` | absent | JSON file the derived lists and each account's last complete answer are kept in across restarts; absent, they are kept in memory only. |
| `titleChars` | 65,536 | Characters of a page's opening searched for its `<title>`. |
| `searchFile` | absent | SQLite database of the search index; absent, the index lives in memory and is rebuilt after a restart. |
| `searchContentChars` | 20,000 | Characters of a file's own text the index keeps. |
| `searchContextChars` | 4,000 | Characters of a file's conversation context the index keeps. |
| `searchExtractBytes` | 32 MiB | Largest file whose text is read or extracted for the index. |
| `searchLimit` | 1,000 | Most ids one search returns. |
| `searchSessionLimit` | 50 | Most conversations the session search contributes to one search. |
| `copyMaxBytes` | 0 | Largest file this Host stores a copy of when the conversation's log names none for its current version: a listed artifact or any other file the conversation's turns produced, such as a source file a turn edited, on this device, outside the account's Aeven folder and, in a shared project's chat, outside the project's folder, which the project's file sync carries to every member's devices, that is not a page. The copy goes into `ctx.attachments` and a `tool/result-file` event names its path and file version in the conversation, so session sync carries it and the account's other devices open it while this device is off. A conversation running on this Host records its copies itself; any other stored conversation, including one another device of the account wrote last, is changed through `ctx.sessionController.changeLog`, which claims it for this device as a rename does. Copies are taken once the conversation's latest turn has ended, so a turn that rewrites a file stores its settled version only. Each file version is copied once, a changed file again unless its bytes equal the latest copy's, and the new copy's `replaces` names the copy it replaces, which every device's attachment store then removes; 0 stores none. The web bundle sets 512 MiB, the most `/api/workspace-file` serves. |
| `copySessionsPerScan` | 10 | Most stored conversations one scan changes to record copies in; each is claimed and its Session resumed, and the rest follow at later scans. A conversation another device runs a turn of, or one that cannot be opened to record its copies, is tried again later. |

### Remote methods and event

`artifacts/list` takes an optional `cursor` and answers one page: the artifacts of the next Sessions in newest-first order, the `nextCursor` (`null` after the last Session), the Sessions `scanned` so far, and the `total` the acting user may read. A cursor names a position in the order, so a page still continues after its Session is deleted. The first page also starts a search-index update.

`artifacts/search` takes the typed `query`: every word must appear, and the last one may be the start of a word. It answers the matching artifact ids the acting user may read, best first, and `complete`, which is false while an index update is still running so that a later search may find more. A query with no letter or digit answers no ids.

`artifacts/change(sessionId, items)` carries all of a running Session's showable artifacts, newest first, whenever the result of a call that writes, edits, generates or shows a file, a result that declares output files, a reply that links or names a file by path, a new title, or a rewind changes the list. An unchanged list is not sent again. A `session-persistence/erased` Session is sent with no artifacts at once, after it is dropped from the cache, every kept answer, and the search index; its files in the account's Aeven folder that no other stored Session lists are deleted, and a file another device still records for a Session the account erased is not listed. [`api-remotes`](../../api/remotes/README.md) forwards it to that Session's Clients.

### What counts as an artifact

A file counts when a tool of the Session created it or a command declared it as an output, read from the `turnDeliverables` fold of [`session-turn-outline`](../../session/session-turn-outline/README.md), so the list and the chat's file cards name the same files. The kind comes from the extension; source code, configuration and extensionless files are never listed, and neither are scratch files: hidden files and files whose name or folder starts with `_`. A later change to a file the Session did not create does not count, a path created more than once is listed once at its latest creation, and events a fork inherited are left to the parent Session. A file one device recorded by its absolute path and another, such as Aeven Cloud running the same chat in a different folder, by a folder-qualified relative path that the absolute path ends in is listed once, by the relative path, with the earlier creation time, either record's stored copy, and the edits logged under both paths.

Explicit app entries include edited HTML and command outputs with any HTML filename. Reference pages stay out of Created even when linked or inferred by a scaffolder.

An app the Session made is listed by its folder's `index.html`, which a project scaffolder writes and no file tool creates. The log names the candidate pages: when one of the Session's own `bash` or `pwsh` calls, or Claude Code's `Bash`, ran a package manager's `create` or `init`, a `create-*` package, `aeven-new-app`, or the web-apps skill's `new-app.mjs`, the `index.html` of each folder from a file the Session changed up to the working directory that change was made in, or of the four nearest folders of a file changed outside that directory, such as an app made in the Aeven folder, or logged by its absolute path in a Session without a working directory, leaving out build outputs, installed packages and hidden folders; and the `index.html` beside a `package.json` a file tool created. When such a command ran, an `index.html` the Session showed with `sidebar_files` action `open` is a candidate too, which covers an app whose files only commands wrote; the page in a build output stands for the `index.html` of the app above it. A relative path resolves against the working directory in force when it was logged, which follows the log's `session/cwd` events, so a project the Session moved into is found where it is. A candidate is listed only while it is on this device as the page of a project [`appProjects.projectAt`](../app-preview/README.md) recognizes, a Vite, TanStack Router or other project that depends on `vite` and has a `dev` script, whose `package.json` was written after the Session began; that leaves out a project the Session only changed. Another device lists it from this device's record of holding it. An erasure never deletes a candidate page. A project with no `index.html`, such as a TanStack Start or Expo app, is listed by the same path while its folder is such a project, with its `package.json` as the file whose version the card follows, also when only a reply named that path. Where the Session has no working directory, as on the web, the path is relative to the Session's own folder, and the project is the one whose `package.json` is found there. A confirmed app's folder is named to `ctx.workingDirectory.adoptFolder`, when that service is mounted, which registers a folder outside every workspace and account folder as a hidden workspace of the account, so its files reach the account's other devices and no workspace list shows it. An app whose commands write a page of another name, such as `game/game.html` beside `game/dist/index.html`, is listed by the page the chat's app card opens or the Session showed with `sidebar_files`, under its absolute path when the log names one; its build's `index.html` and its `src/index.html` are not listed beside it, also when another device recorded them.

Four further sources add artifacts. A `show_motion` result adds one Motion film as a `video`, at the MP4 under its folder's `renders/`, and the folder's scene pages are left out, as are those of a folder no call showed. A film whose call stored a page, or nothing, is listed with `pending: true` and no stored copy until `/api/motion/film-video` renders its video for `callId`; a video added after the call by a `tool/result-file` event is listed as that stored copy. Pictures and clips from `generate_image` and `generate_video` are stored copies with no file on disk (`stored: true`), titled by the prompt. A reply that links an image or names a finished file by a path one of the turn's tool calls mentioned adds that file. A home-relative path such as `~/Decks/Pitch.key` is made absolute against the home folder of the device that wrote the Session, read from the user folder its working directory lies in, so every device that reads the log names the same file. A page beside an export of the same name, such as `deck.html` next to `deck.pdf`, is listed as the publishable version. Files other than pictures and clips in a folder holding a skill source, `cv.json` or `deck.json`, and files beside a slides file of the same stem carry `family: 'resume'` or `family: 'deck'`. The first chat of a received project copy lists the copy's app pages and documents that its `project-offer/received` event names, relative to the chat's folder ([`@aeven/host-project-offer`](../project-offer/README.md)). A rewind drops what the rewound events added.

### What a read shows

Each artifact is checked on every read, because a file can be deleted or moved without its Session changing. A file found on this device carries a `version` token that changes with the file, and a page that declares its own `<title>` is titled by it. A file not found whose stored copy exists is shown with `missing: true`, except a page, whose copy lacks the folder its styles and pictures load from. Each full scan records the files found on this device, as the list shows them, through `artifactThumbs.publishPresent`, in the account's shared folder that file sync carries to its other devices. A file not found that another device recorded as holding is shown with `missing: true`, with that device's card picture, whether or not that device is reachable, so every device lists the same files. A file another device recorded whose Session's log here does not name it, as when this Host's copy of the log lags, is listed as that device recorded it. Before any other device has recorded its files, every file outside this device's home folder and the account's Aeven folder is shown instead. Any other file not found is left out. A folder's `index.html` carries `edited`, the time of the Session's latest change to a file in that folder outside build outputs, installed packages and hidden folders, so the card picture of an app follows edits to its sources. When a Session lists both an app's `index.html` and the one its build wrote under `dist`, `dist/client`, `.output/public` or `build`, the app is listed by the build's page alone, which carries the edits of the app's folder. A page found on this device carries `published`, whether its site has a published copy, read from `appProjects.published` where [`@aeven/host-app-preview`](../app-preview/README.md) is mounted, and its folder is named to `appProjects.keepCopy` under each path a preview may open it by, so the account's other devices open the page while this one is off; a page another device holds carries `published` from the same registry. Each shown artifact carries `thumb`, its card picture's id, where [`@aeven/host-artifact-previews`](../artifact-previews/README.md) is mounted. A generated picture or clip carries the id of its stored copy's picture. Without `fs`, the derived list is returned unchecked.

### Observable failures

Each failure costs one round and is logged at debug level under `artifacts`. A live update that fails is not sent, and the page reads the Session again on its next visit. A Session log that cannot be read is skipped by the index update and tried on the next. A failing session search leaves the files' own matches. A cache file that is missing, unreadable or of another version starts an empty cache, and a failed cache write is retried by the next `list` call. Carrier cancellation aborts `list` and `search`.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### Derived lists and paging

`collectArtifacts` folds one Session log into its artifacts. `list` keeps each Session's result by stored revision, in memory and in `cacheFile` (written through a temporary name, one write at a time) with the produced files a scan did not find on this device, so that a restart looks for none of them again while the Session's log stands still, and forgets Sessions gone from storage while keeping other accounts' entries. A page stops after `readsPerPage` log reads, so a cold scan answers its first cards while older logs are still unread and a warm scan answers in one call. The last complete answer for each account is kept in memory and in `cacheFile`: a later first-page call, also the first after a restart, returns it at once, a scan of every page runs again behind it, and each Session whose artifacts differ is announced with `artifacts/change`. Three changes made elsewhere are announced without a visit: an app published, renamed or unpublished (`app-preview/published`) at once, and a conversation another device wrote (`session-handoff/imported`) and the files another device holds (`artifact-previews/present`) once they paused for `followDelayMs`. The background and refresh scans read page after page, yielding the event loop between pages, and record the files this device holds once the last page is read. Presence checks run beside the scan, 25 Sessions at a time with the event loop yielded between batches, and each folder is checked once for a skill source.

### The search index

`SearchIndex` holds one SQLite FTS5 document per artifact in its own database: the file and folder names, the card title, the conversation context (the conversation's title, the names of files the reader attached, and the readable messages of the turn that made the file, without injected blocks or trace markers), and the file's own text. Ranking weights these columns 10, 8, 2 and 1. Markdown, text and HTML files are read directly, with HTML markup removed; other files go through `documentExtract` when it accepts them; pictures and clips have no text. A Markdown or text file that is neither on this device nor a stored copy is indexed by the text its Session's log wrote, through `rebuildTexts` of `@aeven/host-artifact-previews`, so a Host finds another device's notes by their words. Each file version's text is kept, so an unchanged file is never read twice. A Session is indexed under its stored revision prefixed with the list format's version, so a change to what a log lists reindexes every Session without reading any file's text again.

An update starts with the first `list` page and with every search, and one more runs when a request arrives during an update. It forgets Sessions gone from storage, then indexes every Session whose stored revision moved, newest first, yielding the event loop after each. A live list change, or a stored Session another device changed, names its Session: once one update has finished, only that Session is read from storage and indexed, and storage is not listed. A database of another schema version is emptied and rebuilt from the logs. A search returns the files that match themselves first, then the artifacts of the best `searchSessionLimit` conversations the session search finds in the reader's and assistant's messages of each current thread, within the acting user's account; every hit is filtered by `identityUsers.mayReach`.

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | `ArtifactsService`: Remote methods, live feed, list cache, presence checks, index updates |
| [`src/collect.ts`](src/collect.ts) | `collectArtifacts` and the kind, name and title helpers |
| [`src/search.ts`](src/search.ts) | `SearchIndex` and the query and message-text helpers |
| [`src/types.ts`](src/types.ts) | Request, value and `Artifact` types; the `artifacts/change` event |

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these for the facts the list is built from and the services it reaches.

- [Session turn outline](../../session/session-turn-outline/README.md) — the `turnDeliverables` fold that records produced files.
- [Session persistence](../../session/session-persistence/README.md) — the snapshots and stored revisions each list is keyed by.
- [Session query](../../session-query/session-query/README.md) — the conversation search that `artifacts/search` adds to.
- [Document extract](../../document/document-extract/README.md) — the text of PDF, Word and other office files.
- [Aeven folder sync](../../sync/aeven-folder-sync/README.md) — where another device's files are found on this one.

-----

<a id="model-experience"></a>
## Model Experience

None, as the service reads stored Session logs and files for the Created page; it appends nothing to a Session log and changes no model request.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **The extension table is fixed** — spreadsheets, data files, archives, audio and source code are never listed, whatever the Session made.
- **An app started by a command the scaffolder pattern does not name is not listed** — such as a template copied with `cp` or cloned with `git`, unless a file tool created its `package.json`.
- **Undeclared command output is listed only in named cases** — a file a shell command wrote without declaring it is listed only when a reply names it by a path the turn's calls mentioned, or when it is an export beside a skill source the Session wrote.
- **A missing page has no copy to show** — its stored copy lacks the folder it loads from, so a page deleted or moved on this device disappears from the list even when the log stored it.
- **A file deleted on another device stays listed here** — this device cannot tell a deleted file from one it never held, so the card stays as long as its picture does.
- **The first list call after a Host start is not answered from memory** — the kept answers are not written to disk.
- **A deletion on another device is announced late** — the files another device holds are announced when its record arrives, which it writes after a scan or a turn, so a file deleted there outside Aeven stays listed until that device's next scan.
- **Search can lag new work** — Sessions are indexed only after their log is stored, and without `searchFile` every restart rebuilds the index, during which searches answer `complete: false`.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>

**Runtime invariant:** No runtime invariant companion is published because the lists and the search index are both derived from one source, the stored Session logs and the files they name, and are rebuilt from it; there is no independent second observation to compare.
