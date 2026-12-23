# Agent Note: Watching a chat's files and passing on synced changes never hold the Host

Status: implemented

English | [中文](2026-12-23-files-and-sync-never-hold-the-host.zh.md)

## Problem

Recordings of the hosted Host on 2026-12-23 showed two causes of its freezes.

Opening the Files pane or a preview started `chokidar` on the chat's whole folder. It opens a watch on every file and reads every entry's status: for the largest chat folder, 45,000 entries in 6,065 folders after `searchSkip`, that took 3.5 s, within which the event loop was held for 319 ms.

For every batch of files Syncthing reported, `passOn` compared each shared folder with every other one to find which reports the other's changes. With 129 shared folders one batch held the event loop for about 200 ms.

## Decision

Where the platform has no recursive watch of its own, `watchFolders` in `@aeven/api-workspace-files` opens one `fs.watch` per folder and none per file, nearest folders first, reading one folder at a time so that other work runs in between. A folder that appears, or takes another one's place, is watched afresh and its contents reported as created. An unreadable folder is left out; it ended the whole watch before. The request and what it covers stay as they were, so phones and desktops on earlier versions gain as well.

A moved folder is reported by its own path, as on macOS, so the Files pane reads the open file again when a folder around it was moved or replaced.

`@aeven/file-sync-syncthing` works out once which folder reports each other one, by looking up the directories above it, and keeps that until the shared folders, the paused accounts or the ignore patterns change.

## Alternatives considered

- **Have the pane name the folders it shows.** Rejected: earlier phone and desktop versions send none, so the whole-folder watch would have to be fast anyway, and a page's preview needs every folder of its site.
- **Give `chokidar` a limit on open requests.** Rejected: it has no such option, and still opens a watch per file.

## Consequences

On the same server and folder the new watch held the event loop for at most 1.7 ms. Changes made in a folder before the first walk reaches it are not reported, as before. `host.spec.ts`, `nested.spec.ts` and `files-pane.client.spec.tsx` cover the changes; the Linux watch was also run there against moves, replaced folders, links and 2,000 new files. Loading whole chats and building the chat list are [a separate decision](2026-12-23-long-chats-and-the-chat-list-let-other-work-run.md).
