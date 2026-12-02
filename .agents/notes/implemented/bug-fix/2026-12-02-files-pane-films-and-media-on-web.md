# Agent Note: Films, images and file lists in Aeven Web's Files pane

Status: implemented

English | [中文](2026-12-02-files-pane-films-and-media-on-web.zh.md)

## Problem

On Aeven Web, a Motion film opened in the Files pane read "This film is not available on this device". The hosted bundle turns `api-motion`'s folder routes off, because they read any absolute Host path, so `/api/motion/preview` answered 204 and the pane could play only a film's stored copy; a folder the agent edited without a new `show_motion` call has none.

A turn that made a film listed its HTML sources under "Edited" and "Created" (`index.html`, `compositions/<scene>.html`), which a reader cannot use: the film card already shows the film.

An image opened in the pane showed an empty column until its bytes arrived, and every later view waited for one request to the Host, because `/api/workspace-file` answers are checked with their `ETag` before each use ([file cache](../architecture/2026-12-02-web-file-cache-service-worker.md)).

## Decision

With `folderRoutes` off, `api-motion` registers a preview and an export that take the conversation: `GET /api/motion/preview?sessionId=&dir=` and `POST /api/motion/export` with `{ sessionId, dir }`. The folder's `index.html` resolves through `workspaceFiles.locateFile`, the read rule of `/api/workspace-file`, so another account's folder reads as absent. `motion-sandbox` bundles only files inside the folder, and the export renders under the conversation's sandbox policy and answers with the MP4 itself, as `/api/motion/export-call` does. The pane sends the conversation with both requests; a Host with the folder routes on ignores it.

A turn's file list leaves out a film's own files: every file inside a folder a `show_motion`, `review_motion` or `render_motion` call of the turn named, every `compositions/<scene>.html` scene file, and the files of the folder holding such a scene. The shared reader `withoutFilmSources` in `session-turn-outline` serves both the client's turn fold and the Host's `turnDeliverables` projection, which records each turn's film folders (`stateVersion` 2). The Created page already folds these files into one film card by the same layout.

The pane shows a rounded square in the theme's well colour (`#f2f2f2` in the light theme) with the loading mark until an image has loaded.

Listing entries carry each file's `stamp`, its filesystem version and size, which the listing already reads. The pane adds it as `v` to the URL of an image, video or audio file its tree listed, and `/api/workspace-file` answers a request whose `v` equals the current stamp as `immutable`, so the service worker serves later views with no request. A changed file has another stamp, so another URL, and the file cache removes the older stamped copy. A file opened before its folder was listed keeps the plain URL for that view, so its bytes load once.

## Alternatives considered

**Turning the folder routes on for hosted Web.** They read any absolute Host path, so one account could read another's files.

**Hiding every HTML file from the turn's list.** A page the agent made for the reader is a deliverable; only a film's sources are not.

**A stamp in every file URL.** Chat cards and the Created page name files by path without a version, so each would need a request for the stamp first, which costs the same round trip as the `ETag` check it replaces. The tree listing already holds the version.

## Consequences

Aeven Web plays and exports a film's folder from the pane wherever the folder is in the caller's own conversation, with no stored copy needed. `api-motion` on a Host with the folder routes off now needs `ctx.workspaceFiles`, `ctx.sessionController` and `ctx.fs` for its preview and export. The `turnDeliverables` projection's state version rises to 2, so stored projection state is folded again from the log. A file the pane opens from a chat card or the Created page, whose folder the tree has not listed, is still checked with its `ETag` on each view.
