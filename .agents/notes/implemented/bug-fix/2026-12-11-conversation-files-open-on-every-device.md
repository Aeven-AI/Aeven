# Agent Note: Conversation files open on every device

Status: implemented

English | [中文](2026-12-11-conversation-files-open-on-every-device.zh.md)

## Problem

On chat.aeven.io, the two files of a desktop conversation's "Edited 2 files" card answered `404 not found`. The conversation worked in `~/Projects/Nodejs/Aeven/website`, a folder that is itself a Git repository with two local commits of unrelated history and the same remote as the site, with the site's own clone in `site/`. Four defects met:

- **A nested repository travelled nowhere.** Git lists `site/` as one untracked folder, and a checkpoint copies files only, so nothing of the site reached the cloud copy through the workspace.
- **The cloud copy stood one folder too high.** The Host cloned the workspace's remote, which holds the site, so `website/site/src/…` mapped to `<copy>/site/src/…` while the file was at `<copy>/src/…`.
- **A new copy inherited an old copy's applied checkpoint.** The applied record named the workspace alone; after the copy was made again it never received the desktop's work.
- **The file route had no fallback.** A file the Host does not hold answered 404 even when the conversation's log stored a copy of it.

And the reader saw the failure as a bare `not found` page that replaced the app, or as an empty Files pane, from the turn's file row, a prose link, and a card on the Created page alike.

The same conversation also grew its log on every scan: the file version token held the volume number, which macOS changes for an APFS volume after a restart, so an unchanged screenshot was copied and logged again on three days.

## Decision

- [`nested.ts`](../../../../packages/workspace/workspace-git-sync/src/nested.ts) finds repositories inside a work tree, untracked or ignored folders holding `.git` and commit entries, and keys each as `<workspace id>#<encoded path>`. The describing device publishes them with the workspace; a device holding the workspace clones a missing one into the same folder, and each gets its own checkpoints, applied after the workspace's own.
- The applied record names the copy. A record from an older build still counts on a desktop, so local work is not stashed for it again, and does not count on a Host serving many accounts, whose copies nobody works in by hand; that repairs the existing cloud copies on the next turn or read.
- `/api/workspace-file` serves the newest `tool/result-file` copy the conversation stored for the exact path before it waits for the workspace syncs, also when the workspace has no folder on the Host.
- The local version token leaves out the volume number, and `host-artifacts` records no copy whose content id equals the path's latest copy.
- A file neither the Host nor a stored copy holds opens one missing-file dialog, owned by `ui-sidebar-files`: `sidebarFiles.open` asks the file route with a `HEAD` request that reads no bytes and answers `missing`, a Created card of a file another device holds without a copy shows the dialog without opening its conversation, a PDF's tab opens blank within the click and closes for the dialog, and every download saves rather than navigates.

## Alternatives considered

**Rewriting paths by stripping a leading folder.** It would open this conversation's files and open the wrong file wherever two folders share a name.

**Asking the device that holds the file.** A cloud Host reading a file from a desktop on demand is the cloud-to-device routing declined for bots on 2026-11-10, and it fails exactly when the desktop is off.

**Carrying nested repositories as untracked files of the outer checkpoint.** It loses their history, makes their edits on the cloud copy return as untracked files the desktop keeps its own version of, and counts them against `checkpointMaxBytes`.

## Consequences

- The desktop must run this build to publish nested repositories; until then the cloud copy keeps its current files.
- A nested repository without a remote the receiving device reaches does not arrive; the copy from a device covers the workspace's own repository only.
- Every file a conversation's turns produced, not only its artifacts, gets a stored copy on the device that holds it (decided 2026-12-11: files must open everywhere), up to 512 MiB, the most the file route serves, and outside the account's Aeven folder, which syncs on its own. Copies are taken once the latest turn has ended, and each new copy names the copy it `replaces`, which every device's attachment store removes in a batched collection pass once no log names it outside superseded copies, so a file costs its size once rather than once per version. The relay keeps the chunks of every published copy; a page still gets no copy, and a file a command wrote without declaring it is not a produced file and opens only where a sync carries it.
- A git checkpoint over `checkpointMaxBytes` leaves behind only the untracked files that do not fit, named in a warning, instead of the whole uncommitted work.
