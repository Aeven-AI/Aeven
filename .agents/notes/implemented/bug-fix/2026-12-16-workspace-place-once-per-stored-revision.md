# Agent Note: An Idle Conversation's Place Is Read Once Per Stored Revision

Status: implemented

English | [中文](2026-12-16-workspace-place-once-per-stored-revision.zh.md)

## Problem

On pink the hosted Host's event loop was held for 300–1,100 ms in every 10 s window for about three minutes, starting about 60 s after each restart and recurring every 30 minutes: the Created page's background scan of every account (`backgroundScanMs: 1800000`). During the scan after the 2026-12-16 09:15 restart the Host used 108–134 % CPU and grew from 1.1 GB to 6.3 GB; a 240 s CPU profile spent 66 s in whole-log restores (`prepareCore`, `readZstdPrefix`, `Session.fromRestore`) and 15 s in garbage collection.

The restores came from the scan's presence check. For each file path a conversation names that is not found where the log recorded it, `@aeven/host-artifacts` calls `workspaceFiles.locateFile`, whose `placeOf` read the conversation's whole log through `sessionQuery.observeSession` to learn its header and folded `workingDirectory`. Nothing kept that answer, so a conversation was read once per such path, in every scan. pink's artifacts cache listed 6,600 paths recorded on desktops (`/Users/…`, `C:\…`) across 575 conversations, about 11.5 paths per conversation, none of which exist on pink.

## Decision

`placeOf` in `@aeven/api-workspace-files` keeps, per idle Session, the header and `workingDirectory` read from its log together with the stored revision `sessionPersistence.snapshot` reported before the read. A later call compares a fresh `snapshot` revision and reuses the kept answer while it matches, so it costs a header read; callers that ask at the same time share one read. The answer is kept only when `snapshot` reports the same revision after the read as before, so a log appended to during the read is read again; a failed read is dropped, and a Session whose log is gone is read again and answers as absent. The header always comes from the current `snapshot`, so access is checked on every call against the stored header, and `observedSessionDirectory` still runs per call, so a workspace that arrives or leaves this device is seen at once. Without `sessionPersistence`, every call reads the log as before.

With `placesFile` set, the folded `workingDirectory` of each settled entry is also written to that file, with its revision and the projection unit's `stateVersion`, one write at a time through a temporary name. A restarted Host loads it before its first lookup: a file of another format or `stateVersion` is ignored, an entry whose value fails `wire.viewSchema` is left out, and an entry is used only while `snapshot` still reports its revision, which for the JSONL backend derives from the log file's device, inode, size and times and so survives a restart. The web-app and hosted bundles set `avnHomePath('workspace-files', 'places.json')`, in the Host's own home rather than an account folder.

## Alternatives considered

**Read `workingDirectory` from the projection cache.** Rejected: the cache is a fold shortcut that may lag the log, and the header records no last sequence number to prove a row current, while `placeOf` decides which folder reads and writes reach.

**Cache the place in `@aeven/host-artifacts` once per scan.** Rejected: it would still read every affected log on every scan, and file browsing and reads through `placeOf` would keep paying per call.

**Delay or pace the first background scan after a restart.** Rejected: with the places in memory only, the restart at 09:59 still held the loop for about 95 s at up to 153 % CPU and 4.4 GB, because the first scan read each affected log once; pacing spreads that work without removing it, while `placesFile` removes it for logs unchanged across the restart.

## Consequences

Measured on pink after the in-memory half shipped: the scan 30 minutes after a restart rebuilt logs for 0.5 s instead of 64 s, showed two CPU bursts of about 10 s, and grew no memory. With `placesFile`, a restart reads only the logs that changed while the Host was down. The file holds one small entry per idle Session asked about; an entry leaves it when its Session's log is gone at the next lookup, so entries of Sessions never asked about again stay. `tests/stored-place.spec.ts` fails on the earlier code, its restart cases on the in-memory version; `jsonl.spec.ts` pins that `snapshot` reports the listed revision until the log changes, which the reuse depends on.
