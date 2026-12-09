# Agent Note: A publish from another device runs on the desktop that holds the folder

Status: implemented

English | [中文](2026-12-09-publish-forwarded-to-the-holding-desktop.zh.md)

## Problem

[Sites managed from kept copies](2026-12-09-sites-managed-from-kept-copies.md) left two gaps between Aeven Web and the desktop. A kept copy was taken only when a page was opened or listed, so a publish from it missed what a turn's commands or a Files pane save changed since. A project's publish needs a build the copy lacks, so Aeven Web refused it with `422` even while the desktop that could build it was running.

## Decision

The copy follows the folder. A desktop keeps it again when a turn of its conversation ends (`agent/status` `idle`) and when the Files pane changes a file in the folder; `@aeven/api-workspace-files` emits `workspace-files/changed` for each explorer and editor write. `listFolder` reuses each file's hash while its filesystem version is unchanged, so keeping again reads only changed files. The kept list names the device that wrote it, from `sessionHandoff`.

A publish on a Host that does not hold the folder goes to that device when `sessionHandoff` reports it present. The request travels through the account's copies folder, which file sync already shares: the Host writes `requests/<key>.json` and calls `fileSync.scan` so it leaves at once; the desktop, on `file-sync/folder` or every `requestPollMs`, serves requests for keys whose copy it wrote, settles the account's sites, publishes from its own files (building a project), and writes `results/<key>.json`. The publish route answers `202 { forwarded, device }` and the progress route reports the forwarded state, which the publish dialog polls.

A device that does not start within `forwardAckMs` loses the request: a page served as files then publishes from the copy, and a project fails with `desktop-unreachable`. With the device absent, a page publishes from the copy at once and a project answers `409 desktop-offline` with the device's name, which the dialog shows as "Open Æven on {device}". An unpublish withdraws a request the device has not started.

The Files pane asks the open route again when its window comes back into focus or view and when the Publish dialog opens, since the other device may have published, updated, renamed or unpublished the site meanwhile; the open route settles the account's sites before it answers. A Turn's app card previews the folder the Turn moved the app to: when the Turn's last produced file lies under another folder named like the page's folder, as after an agent built the app where the sandbox let it write and copied it into the workspace with a command, the page is the one at the same place there.

## Alternatives considered

**A relay or WebSocket call from the hosted Host to the desktop.** The hosted Host has no channel to a desktop besides file sync and the account's session vault; the copies folder already reaches every device of the account, and its answers survive a restart of either side.

**Keep the copy on a timer.** It reads every folder whether or not it changed, and still misses a change made just before a publish; turn ends and Files pane writes are the moments the folder changes.

**Build a project on the hosted Host from the copy.** The copy holds what the preview loaded, not the project's sources and dependencies.

## Consequences

- A publish from Aeven Web of a desktop folder waits for file sync to carry the request and the answer, besides the desktop's own publish.
- A file changed by a program outside Æven while no turn runs reaches the copy on the next open, listing, turn end or Files pane change, and reaches a forwarded publish at once.
- Requests and results stay small JSON files beside the copy; an answered request is withdrawn by the device that served it, and a timed-out one by the Host that asked.
