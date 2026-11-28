# Agent Note: Housekeeping a copy appends never takes the head from the writing device

Status: implemented

English | [中文](2026-11-28-copy-housekeeping-never-takes-the-head.zh.md)

## Problem

Three conversations of one account diverged on 24 November ([repair note](2026-11-28-stop-refolding-history-the-fold-rejects.md)). Reading their streams by sender device showed which device took the head: a desktop that only held copies of them. At 13:24:51 it published, into all three within a second, a claim of two events, `session/end-seed` and a regenerated `session/title`; at 13:30–13:33 it published a `step/end` and `turn/end` with reason `interrupted`, closing the turn the writing device was still running, then a seed marker and inbox splices. The writing device's batches after those positions all started past the new head and were rejected: 11,870, 2,528, and 2,186 events.

Two rules made it possible. The settle pass publishes the tail of any stored log that runs past the accepted head as a new claim at that head; that is meant for a device that slept mid-turn, and it also published housekeeping. And `knownHead` returned the larger of the accepted head and the stored log's length, so a copy holding such a local tail counted as current and never imported the writing device's continuation until the index advertised more events than the copy held.

## Decision

The settle pass publishes a stored tail only when it holds a turn: a `turn/start` or a `user/message` at or after the accepted head. `knownHead` returns the fold position or recorded head when either is known, and the stored log's length only before any fold. A housekeeping tail stays local; when another device's continuation arrives, the fold compares it with the stored tail, rewrites the copy to the accepted history, and, since the tail held no prompt, asks nothing again.

## Alternatives considered

- **Stop the Host from appending housekeeping to a copy.** Rejected as the only fix: the events come from several plugins (seed marker, title, turn recovery, inbox splices), each correct on the device that runs the conversation, and a new one would reopen the hole.
- **Publish housekeeping without taking the head.** Rejected: the fold accepts a batch only at the head; a batch that does not take it is dropped by every device anyway.

## Consequences

A device that shows a conversation another device is writing can no longer reject that device's turn. A device that slept mid-turn still publishes its turn at the head. A copy's housekeeping, such as a title it regenerated, never reaches the other devices. `tests/session-sync.spec.ts` covers a copy that appends housekeeping and restarts while the writing device's turn is unpublished; it fails on the previous code and with only one of the two changes.
