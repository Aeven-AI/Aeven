# Agent Note: Delete session erases everything recorded about it

Status: implemented

English | [中文](2026-12-03-delete-session-erases-everything.zh.md)

## Problem

A Session could be archived but never deleted. Archive hides the row and keeps the log, so a conversation the user wants gone stays on every device, in search, in memory, and in the files it produced.

## Decision

The owner asked on 2026-12-03 for a Delete session action in the Session menu in the sidebar, placed just above Archive, which stays the last row, confirmed in a dialog, that deletes everything in the Session. Asked about scope, the owner chose to remove the memories learned in it, its uploads and produced files, and the files it wrote in the chats folder, on every device of the account.

`session.delete` (session-controller) stops a running turn and the Session's live subagents, then calls `sessionPersistence.erase` on each subagent conversation below it and on the Session. `erase` reads the log, deletes it, and emits `session-persistence/erased` with the header, the events, and an origin. Each plugin that keeps records about a Session removes its own on that event, so no central list of stores exists to fall out of date:

- **Lists:** the projection cache forgets the record, the workspace registry forgets the Session and its synced archive mark, and every controller relays `api-session/removed`.
- **Other devices:** session-sync writes a tombstone in the account's sessions index (`erased` map); each device erases its copy with origin `synced`, and no tombstoned id is imported, filed, or published again.
- **Memory:** the memory provider forgets every record whose provenance is the Session.
- **Feedback, spill, previews:** message-feedback, spill-local, and artifact-previews drop the Session's records.
- **Files:** attachment-local deletes each attachment the log names once no remaining stored or live log references it; working-directory deletes the files the log records creating inside the account's chats folder, never outside it.

Forks are independent Sessions and stay. A move erases its source with `replacedBy` naming the moved copy, which keeps the records that copy uses ([note](../bug-fix/2026-12-03-moved-session-erased-on-every-device.md)).

## Alternatives considered

- **One controller method that calls every store.** Rejected: each new per-session store would have to be added there, and a synced erase on another device would need the same list again.
- **Reuse `session/disposed` or `api-session/removed`.** Rejected: both mean the Session stopped being live, which happens on every idle release.

## Consequences

The dialog says the delete is permanent and reaches every device. The attachment proof scan reads every stored log on the Host on each erase, which is slow on a Host with many accounts. Relay copies of the stream stay encrypted on the relay, tombstones are never pruned, and a command's undeclared output files stay in the chats folder; the session-sync, attachment-local, and working-directory READMEs list these limits.

## Verification

Delete a Session with a subagent, an upload, and a produced file in the chats folder: the row leaves the sidebar on this device and on a second device of the account, search finds nothing, the memory list shows none of its records, the files are gone from the chats folder, and the Session does not return after restarting either device.
