# Agent Note: A sync store is compacted beside its writers

Status: implemented

English | [中文](2027-01-01-a-sync-store-is-compacted-beside-its-writers.zh.md)

## Problem

`sync-yjs` removed the free pages of an account's store with `VACUUM` on a worker thread. `VACUUM` holds SQLite's write lock until it ends, and the Host writes to the store synchronously on its main thread with a busy timeout raised to ten minutes for that period. One write to that account's store during the rewrite therefore stopped the event loop, and with it every account of the Host, for the rest of the rewrite: about one second for a store that keeps 200 MB.

## Decision

The worker writes the copy with `VACUUM INTO`, which only reads, flushes it to disk, and moves the write-ahead log into the store's file with a passive checkpoint, so that closing the store leaves little to do. The main thread then puts the copy in place of the file in one synchronous step, `SyncStore.replaceFile`, when all of these hold:

- No connection wrote to the store since the copy began. `SyncStore.writeMark` combines `total_changes()`, which counts this connection's changes, with `data_version`, which reports the commits of others.
- The shared sync worker closed its connection and holds no request for the store. A connection that stays open would go on writing to the replaced file, and those writes would be lost.
- Closing the main connection deleted the write-ahead log, which SQLite does only for the last open connection.

Otherwise the copy is deleted and the store is considered again after `reclaimDelayMs`. The directory is flushed after the rename and before the store is opened, so a log written for the new file is never found beside the old one after a power loss.

## Alternatives considered

**`auto_vacuum = INCREMENTAL` with bounded steps.** SQLite changes that setting of an existing file only through a complete `VACUUM`, so every store that exists today would still stop the Host once.

**`VACUUM` while the store is closed, at startup or shutdown.** Clients open an account's documents as soon as the Host starts, so the wait would move to the start of the app, and a shutdown would take seconds longer for each large store.

**Replay the writes made during the copy onto it.** It would finish under constant writes, but needs a second record of every change to every table. Free pages cost only disk space, so waiting for a quiet moment is enough.

## Consequences

No write waits for the rewrite; taking the copy holds the main thread for 20 to 40 ms with a store that keeps 200 MB. A store that is written during every attempt keeps its free pages, and each attempt costs one copy of the kept data on a worker thread. The rewrite needs free disk space for that copy, as `VACUUM` did.
