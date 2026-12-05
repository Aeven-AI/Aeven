# Agent Note: The Created page lists an app a Session scaffolded

Status: implemented

English | [中文](2026-12-05-created-lists-scaffolded-apps.zh.md)

## Problem

On 2026-12-05 the owner asked a desktop conversation for a bakery website. The agent ran `npm create vite` as a background job, wrote the app's sources, moved the folder outside the checkout with `mv`, and changed its working directory to it. The app ran in the Files pane, and the Created page showed no card for it.

`collectArtifacts` listed a file only when a file tool created it, a command declared it, or a reply named it by a path. A scaffolder writes the app's `index.html`, so the log held only edits of it, and the same holds for `aeven-new-app` on hosted Aeven Web. Relative paths also resolved against the Session header's working directory, so every path logged after the `session/cwd` event named a file that did not exist.

## Decision

The collector names candidate app pages from the log, and the list step confirms each on disk.

- **Candidates.** When one of the Session's own `bash` or `pwsh` calls ran a package manager's `create` or `init`, a `create-*` package, or `aeven-new-app`, the `index.html` of each folder from a changed file up to the working directory of that change is a candidate. The `index.html` beside a `package.json` a file tool created is one too. A candidate carries `project: true`, which never leaves the Host.
- **Working directory.** The collector follows `session/cwd` events for candidates and for the `edited` time of a folder's `index.html`.
- **Confirmation.** `present` keeps a candidate only while the file is on this device, `appProjects.projectAt` recognizes its folder, and the folder's `package.json` has a birth time at or after the Session's creation. Another device lists it only from this device's record of holding it. An erasure skips candidates, so it never deletes a page the Session only worked beside.

Card pictures, the Files pane, and publishing already address an app by its `index.html`, so they needed no change.

## Alternatives considered

- **Have the agent declare or name the app.** The web-apps skill was loaded in the reported conversation and the reply still named only the folder and the dev server's address; a list that depends on the reply's wording misses apps.
- **Widen bash output detection.** It watches foreground commands for extensions their text names; a scaffolder runs in the background and names no `.html`.
- **List every project folder a Session changed files in.** A development Session that edits an existing Vite app, including a subagent in a fresh git worktree, would list that app as made. The scaffolder evidence and the birth time together leave those out.
- **A session event written by the scaffolder.** Only `aeven-new-app` is Aeven's own; `npm create` on the desktop would stay unlisted.

## Consequences

An app without an `index.html`, such as a TanStack Start project, is still not listed: the card, the Files pane and a publish all address a page file, and the API serves published sites as static files. An app started by a command outside the scaffolder pattern, such as a template copied with `cp`, is listed only when a file tool created its `package.json`. A file system that reports no birth time lists no scaffolded app. `CACHE_VERSION` is 13, so every Session's list is read again once.
