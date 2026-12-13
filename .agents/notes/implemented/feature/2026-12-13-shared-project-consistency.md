# Agent Note: Shared projects keep access, copies and folders consistent

Status: implemented

English | [中文](2026-12-13-shared-project-consistency.zh.md)

## Problem

Several paths around shared projects and copies let state drift from what each person may see or what the Host committed:

- A copy's transcripts and brief carried messages an admin removed, messages a member deleted, edits' older text, and history a late joiner may not read; a private fork copied that hidden history into a chat the member owns.
- A Client whose account left a project could still answer a pending scoped event, and prompts, removals and history changes checked permission only before their waits.
- Accepting answered the offer before the files were registered, two accepts of one offer could import twice, two folder reservations could pick the same name, and a membership left while its copy could not be removed was forgotten at restart.
- On a Host of many accounts, the first member's files were copied straight into the shared project folder, so an interrupted copy left a partial tree that later passes took as seeded.

## Decision

Every read that leaves the Host for another person derives from what the sender reads: transcripts and the brief drop removed, deleted and superseded messages and start at the sender's readable history. A fork of a shared chat whose earlier history the caller cannot read is refused, since the log's events refer to one another by position and cannot lose their beginning.

Permission is checked at the commit point: the gateway withdraws deliveries from Clients an `api-session/reach` broadcast excludes, and settles an event as `next` once its last delivery is withdrawn after another Client passed; the session controller re-checks reach or role after admission and idle waits.

A send re-checks that the workspace is unchanged and its files settled before the bundle, upload and mail, and reads a file that changed while it was read again, up to three times, refusing it only when it keeps changing. The brief is still written into the sender's folder from every chat the sender reads, as the copy decision of 2026-12-12 sets, now through a temporary file and a rename. A picture the attachment store lost leaves the transcript without it instead of refusing the send, which no retry could fix.

Accepting registers the workspace before answering and removes it only when the API refuses the answer. Concurrent accepts of one offer share one run. Folder names are reserved by `mkdir`. Departed memberships whose copy removal failed persist in the account's known-projects file and are retried.

Seeding a managed project folder stages the copy beside it and moves each top-level entry in whole; a `.seeding` file names the source while entries move, so a later pass finishes from that source, or from the workspace's folder once that source moved away.

A Git work tree is not shared: file sync leaves it to Git sync, which reaches only the account's own devices, so members would get the chats without the files.

Work together lists the workspace's chats as a checklist, none ticked, as Send a copy does, since a workspace can hold hundreds of chats. A new chat in a shared project's workspace, from its row or from the New Session workspace choice, asks whether it is shared or private; the separate "New private chat" menu item is gone. Admins invite, change and remove admins as well as members, on the Host and in servers/node.

A download from another device leaves the disk's reserve free: `minFreeDiskRatio` of the disk, but at most `maxFreeDiskBytes` (10 GiB by default), so a large disk is not held to tens of gigabytes; the hosted server sets no cap. A disk too full for a workspace's files shows only in Settings → Sync → Files, not in each workspace's menu.

## Alternatives considered

**Refuse a send whose pictures cannot all be read.** Each retry fails the same way, so the project could never be sent with that chat ticked.

**Write the brief only into the bundle, from the ticked chats only.** A copy without ticked chats would then arrive without a brief, against the copy decision, and the sender could no longer read or edit what was sent.

**Show the `folder` failure on a shared Git work tree.** Its copy reads "Folder not found", which is false; the share refusal keeps new shared projects out of that state.

**Treat every non-idle transfer state as syncing.** Every scan after a local edit would show a complete folder as syncing.

## Consequences

- A member who joined after hidden history cannot fork that chat.
- Sharing a Git repository needs a member-reachable Git path before it can be allowed.
- A pending `.seeding` file beside a managed project folder marks an unfinished first copy.
- A desktop with less than 10% free still receives workspaces while 10 GiB stay free.
