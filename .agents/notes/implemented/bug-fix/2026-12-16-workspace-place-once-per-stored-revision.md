# Agent Note: An Idle Conversation's Place Is Read Once Per Stored Revision

Status: implemented

English | [中文](2026-12-16-workspace-place-once-per-stored-revision.zh.md)

## Problem

On pink the hosted Host's event loop was held for 300–1,100 ms in every 10 s window for about three minutes, starting about 60 s after each restart and recurring every 30 minutes: the Created page's background scan of every account (`backgroundScanMs: 1800000`). During the scan after the 2026-12-16 09:15 restart the Host used 108–134 % CPU and grew from 1.1 GB to 6.3 GB; a 240 s CPU profile spent 66 s in whole-log restores (`prepareCore`, `readZstdPrefix`, `Session.fromRestore`) and 15 s in garbage collection.

The restores came from the scan's presence check. For each file path a conversation names that is not found where the log recorded it, `@aeven/host-artifacts` calls `workspaceFiles.locateFile`, whose `placeOf` read the conversation's whole log through `sessionQuery.observeSession` to learn its header and folded `workingDirectory`. Nothing kept that answer, so a conversation was read once per such path, in every scan. pink's artifacts cache listed 6,600 paths recorded on desktops (`/Users/…`, `C:\…`) across 575 conversations, about 11.5 paths per conversation, none of which exist on pink.

## Decision

`placeOf` in `@aeven/api-workspace-files` keeps, per idle Session, the header and `workingDirectory` read from its log together with the stored revision `sessionPersistence.snapshot` reported before the read. A later call compares a fresh `snapshot` revision and reuses the kept answer while it matches, so it costs a header read; callers that ask at the same time share one read. The answer is kept only when `snapshot` reports the same revision after the read as before, so a log appended to during the read is read again; a failed read is dropped, and a Session whose log is gone is read again and answers as absent. Access is checked on every call against the kept header, and `observedSessionDirectory` still runs per call, so a workspace that arrives or leaves this device is seen at once. Without `sessionPersistence`, every call reads the log as before.

## Alternatives considered

**Read `workingDirectory` from the projection cache.** Rejected: the cache is a fold shortcut that may lag the log, and the header records no last sequence number to prove a row current, while `placeOf` decides which folder reads and writes reach.

**Cache the place in `@aeven/host-artifacts` once per scan.** Rejected: it would still read every affected log on every scan, and file browsing and reads through `placeOf` would keep paying per call.

**Delay or pace the first background scan after a restart.** Deferred: with this change the first scan reads each affected log once instead of once per path; pacing is reconsidered if a measured restart still holds the event loop.

## Consequences

A scan of an unchanged account reads no logs for its presence checks; the first scan after a restart reads each affected log once. The kept answers live in memory, one small entry per idle Session asked about, and a restart forgets them. `tests/stored-place.spec.ts` fails on the earlier code; `jsonl.spec.ts` pins that `snapshot` reports the listed revision until the log changes, which the reuse depends on.
