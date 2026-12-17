---
description: "The right sidebar's Files content kind: the session workspace as a tree loaded one folder at a time, a name search, and a viewer for the open file."
kind: "package-reference"
---

# @aeven/client-ui-sidebar-files

English | [中文](README.zh.md)

## Summary

The Files pill in the right sidebar shows the session's workspace: a tree that loads one folder per request, a name search over the workspace, a CodeMirror source view and Markdown rendering for the open file, image, video, and audio views, the rendered film (`renders/<folder>.mp4`) in place of the page for a Motion composition's root `index.html`, a download action, and desktop-open actions for row paths. Content plugins join the column through its registry, so this package contributes the `files` pane, its copy, and the `sidebarFiles` opener. Folders, file text, and search hits come from the `workspaceFiles` Remote on demand; the open folders, the query, and the tree's dock state and width are remembered per session and pill in browser memory, so a reload starts at the root. The tree docks on the left of an open file only while the pane leaves the file at least 340px and the tree at least 180px, and its right edge drags or takes Left and Right arrow keys to resize it within those floors; narrower, as on a phone, the file takes the pane, the options menu offers no tree toggle, and closing the file returns to the tree. An HTML file also opens as its rendered page, in a frame sandboxed with scripts alone: the page's workspace stylesheets, scripts, images, media, and ES modules — reached through relative imports or the page's import map — are inlined, each module once under a generated import map, with a dependency module this copy lacks (`node_modules` does not travel with file sync) loaded from the npm CDN at the version the project's lock file records, and the page is read whole rather than as the capped text view. Where `session.canOpenWorkspacePath` reports no desktop, as on hosted Web, the rendered page's bar offers Open in browser in place of Open with: it opens the built page in a new browser tab, in a frame under the same sandbox, while the app keeps answering the page's runtime file requests and builds another page of the site that a link opens. The page of an app project with no page file, such as a TanStack Start app, shows as the running app alone: with no source to read, the page view stays and its source toggle is hidden.

## Table of Contents

- [Use this package](#use-this-package)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Compose it in a web client whose sidebar should browse the session workspace. It needs `sidebarContent`, `remote`, `remote.workspaceFiles`, and `remote.session`. `apply` registers the `files` pane and its dictionaries inside effects on the plugin fiber, so disposing the fiber withdraws the kind, and the registration waits for the column's registry rather than racing the column's own apply. The pane lists a folder with `workspaceFiles.list`, reads the open file with `workspaceFiles.read`, searches names with `workspaceFiles.search`, and asks `session.canOpenWorkspacePath`, `session.workspacePathApplications`, and `session.openWorkspacePath` for the row menu.

`sidebarFiles.open(sessionId, path, copy?)` focuses a Files pane already showing the requested file, or opens a new pane, and shows the sidebar; an image, video, or audio file opened with a stored copy's URL plays from that copy, so a file another device wrote still plays. The opener returns what it did: `shown`; `external` for PDF, Office, iWork, OpenDocument, and other binary files without a sidebar viewer, so callers can use the default app; or `missing` for a file that neither this Host's folders nor the conversation's stored copies hold, which a `HEAD` request on `/api/workspace-file` finds, after which it shows the missing-file dialog, a `shell.overlay` entry, instead of an empty Files pane. A text file only that route serves, from the conversation's stored copy, is read from the route. `sidebarFiles.showMissing(path)` shows the same dialog for a surface that knows a file is absent without opening it, and a tree or search open of a file that is gone shows it too. Tree, search, and row-menu opens send these files directly to the Host default application without opening a sidebar viewer, and download them through the browser where `session.canOpenWorkspacePath` reports no desktop. `sidebarFiles.fileUrl(sessionId, path, download)` names a file's bytes on the authenticated `/api/workspace-file` route, which images, video, audio, and downloads read. Requests wait for the selected pane to mount and apply once there, so a file the reader closes stays closed; the viewer reads through `workspaceFiles` and retains its workspace access checks. `sidebarFiles.shows(sessionId, path)` reports whether a mounted Files pill of the session shows the file, and `sidebarFiles.subscribe(listener)` calls the listener after any pill opens or closes a file or unmounts; the Artifacts plugin uses them to keep an artifact's address while its file is on show. `sitePages.prepare(sessionId, path)` is provided from the plugin's start, before any pane can mount, and asks the Host for an HTML page's preview site ahead of the page's viewer; `@aeven/client-ui-artifacts` calls it for the page an artifact link names. `sitePages.view(sessionId, path)` opens a page on its preview site in a new browser tab, or, in the desktop app, wherever the app opens addresses, and answers whether the Host serves a site for it; `sitePages.openIn(sessionId, path, application)` opens the preview address in a browser of the Host's desktop, as Open with does. The Created page's View on an unpublished app calls `openIn` with the page's default browser where the Host opens files on its desktop, else `view`.

The pane answers the model's `sidebar_files` requests, which arrive through the `workspace-files/explorer` waterfall for the session this window displays; a window that holds the session but displays another delegates, since that session's Files pills mount only while it is displayed. Each window keeps a fresh id and the time the reader last pressed, typed in, or brought it forward; it answers `status` with both, keeps the answer of whichever window after it was used later, and delegates every other action that names another window: `status` lists every mounted Files pane with its file, the view its viewer marks with `data-file-view`, the playhead of the film, video, or audio element in it, whether the tree shows, the search text, the expanded folders, and whether the pane is on screen; `open` goes through `sidebarFiles.open` or the folder reveal; `close` closes a file viewer and leaves the tree; `search` fills the search field of the pane on screen (opening a Files pane first when the session has none) and shows the tree, which in a pane too narrow to dock it replaces the open file, and the answer names that file; and `view` switches an HTML file between page and source, shows or hides the docked tree, and seeks, plays, or pauses the player. A change the model makes to the HTML view applies to that pane only and is not saved as the reader's preference. The Host package turns these answers into the tool results and the first-step context; the model reads file contents with its own tools.

-----

<a id="further-exploration"></a>
## Further Exploration

Read these when the pane's contract is not enough: the column it joins and the composition model behind that seat.

- [ui-sidebar-select](../ui-sidebar-select/README.md) — the content registry and pill set this pane registers into.
- [ui-sidebar-right](../ui-sidebar-right/README.md) — the column that renders a session's pills.
- [Web client architecture](../../../docs/subsystems/web-client.md) — how browser plugin rows load and register slots.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through `@aeven/api-workspace-files`, whose `sidebar_files` results and per-turn Files context carry what this pane reports about its tabs and the changes it makes to them.

#### KV Cache effect

No direct invalidation; `@aeven/api-workspace-files` owns the Files context message and its effect on the request prefix.

## Known Limitations and Deferred Work

These limits define what the explorer shows and what it leaves to the Host.

- **No invariant companion** — No invariant companion is published because the pane owns only effect-scoped registrations, the `files` entry in the content registry and its locale dictionary, while every value it shows is re-read from the `workspaceFiles` Remote, so nothing here holds a copy an observer could compare against the Host's answer.
- **The tree loads one folder per request** — a folder arrives when it is opened, so a file whose parent folders are closed is reachable only through the name search.
- **Search matches names, not contents** — a file whose text mentions the query is not a hit.
- **Source grammars are a fixed set** — the source view highlights HTML, CSS, JavaScript and TypeScript, JSON, Markdown, Python, XML, YAML, and shell; other files show unhighlighted, because the client's module loader serves one file per plugin and cannot load grammars on demand.
- **Edits save themselves** — a file the Host opens whole and may write is editable in the source view, with undo, Tab indenting, and ⌘S/Ctrl+S; edits save a second after typing pauses, and on closing the file, over the version they started from. While something is unsaved, the pill's name carries a dot. A change on disk loads by itself when nothing is unsaved; with unsaved edits, a dialog in the app's standard modal asks whether to use the new version or keep the reader's edits (or, for a removed file, to keep editing or discard them), and a failed save offers Try again; closing the dialog leaves the decision for the next ⌘S. A file larger than the Host's `maxEditBytes` shows its first page read-only.
- **Huge files show every character** — a file with very long lines, or one too large to edit, opens read-only: first with each long line shortened to an ellipsis, then, once the whole file has loaded, with every long line wrapped onto continuation lines of 10,000 characters that carry no line number of their own. A text over 4 MiB shows without colouring.
- **HTML files open as a site** — an HTML file's bar shows an editable path pill, the page's path from its site folder (the folder of the page the reader opened), beside the page/source toggle and the options button. Typing a path and pressing Enter opens that page of the site, a link in the live page to another page of the site opens it in the same pane, and a path to a page that does not exist leaves the pane as it was. The browser keeps each page's site address per signed-in account, at most 200, so a page opened again is framed before the Host answers; the Host's answer then replaces what was kept, and a page the Host refuses is dropped.
- **A folder in the file's path opens the explorer** — the file bar reads the file's path from the workspace's name, also for a file opened by its absolute path inside the workspace; a file outside the workspace reads its own absolute path. Pressing a folder there, or the workspace's name, closes the file and shows the tree in the whole pane, open on that folder, whose row dims as selected and glides as far up the list as it scrolls (the workspace's name glides the list to its start), with the path kept above it: the folder on show reads as plain text, the folders past it are dimmed, and pressing the file's name opens the file again. Pressing another folder of the kept path moves to it; opening any file drops the path. A folder of a file outside the workspace opens in the docked tree instead.
- **A phone app shows in a phone** — the page of an Expo project is drawn in an iPhone of fixed size, scaled to the pane. The bar below it opens the app on one of the machine's simulators or emulators, whose screen then shows in the device pane, switches the page between light and dark, and turns the phone. Without device support on the Host the bar offers no devices; where device support is not set up, its button opens the device pane. The menu opens with the devices last read, which are read when the phone shows and again each time the menu opens.
- **The docked tree follows the open file** — toggling the tree, or opening another file while it shows, expands the folders down to the open file and scrolls its row into view; while an HTML file shows as its page, the tree and its toggle are hidden and return with the source. Docked beside a file, the tree drops its refresh button, since the file's options menu reloads the file. A file row's menu offers Open in new tab below Open with, which opens the file in a new Files pill (`openInNewTab`). A file outside the workspace, such as an app in the Aeven folder, docks a read-only tree of its own folder (the site the reader opened, or the file's folder) instead of the workspace, and the search walks that folder.
- **Line numbers and wrapping are the reader's choice** — right-clicking the source view opens a menu with the edit actions (Undo and Redo in an editable file, then Cut, Copy, Paste, and Select All) and below them Wrap lines and Show line numbers; inside the desktop shell it is the native menu and the shell runs the edit actions, while in a browser the pane draws it and runs them on the editor. Both options start off, so long lines scroll sideways under the margin with a fade at each edge that has text past it. The choice is kept in `localStorage` for every source view opened after it; the earlier-versions dialog always numbers and wraps its lines.
- **Earlier versions and review** — the open file's options button (⋮) holds Close file, Reload file, Download file, Earlier versions, and Show file tree, the only place the tree is toggled; Earlier versions opens a dialog in the app's standard modal listing the versions the Host kept ("Before Æven's edit · 14:30"), with the changes since the chosen one in a read-only preview and Close and Restore this version. `sidebarFiles.review(sessionId, path)`, which a turn's file menu offers as Review changes, opens the same dialog on the version kept just before the agent's latest change.
- **Outside changes are marked, for this view only** — a change on disk that loads into the editor applies line by line, keeping the reader's place, and each changed run of lines gets a bar between the line numbers and the code: green for added lines, blue for changed ones, a red tick where lines were removed. Pressing a bar shows the old lines with Keep and Revert; Revert puts them back as an edit, which saves. The reader's own typing is never marked, and the marks last while the file stays open.
- **Remembered navigation does not survive a reload** — open folders, the query, and the dock state live in browser memory for the mounted session and pill.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
