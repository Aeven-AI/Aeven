# Agent Note: A replica's projection record is written back after a cold read

Status: implemented

English | [中文](2026-12-09-replica-projection-records-written-back.zh.md)

## Problem

The hosted Host on pink held its event loop for seconds when Aeven Web opened conversations that run on a desktop, and nginx answered the requests queued behind it with `502`. A CPU profile of a cold open showed the longest block in `hydratePrepared`: `restore` folded projection units from the first event (`foldFromStart`) and replayed long tails for the rest, 1.2 s of a 1.86 s block, then 0.9 s again for the next request.

On pink, 885 of 971 replica records held at least one row of an older `stateVersion` (`turnOutline` 3, `turnDeliverables` 1 or 2, `contextPressure` 4, `workingDirectory` 2), and 505 lacked a unit's row. A unit with such a row refolds the whole log on every cold read. Records are written by the live write-behind and by `coldSnapshot` after an import; a replica never runs on the Host, and `hydratePrepared` wrote nothing, so these records stayed stale and every cold read of the conversation repeated the fold.

## Decision

`hydratePrepared` compares, once per prepared Session, the registry's rows at the hydrated cut with the stored record, and writes the record back when a unit had no row, a row of an older `stateVersion`, or a row at another watermark. It does so only for a replica (`header.replica`): persistence synthesizes no recovery closers for a replica and drops a torn tail from its events, so the prepared events are exactly the stored log and the record cannot get ahead of it. A Session the Host may run still writes nothing on this path, since its observation may hold closers not yet durable. The write is fail-soft and fire-and-forget like `coldSnapshot`.

## Alternatives considered

**Write back for every prepared Session.** A non-replica observation may end in synthesized closers that are not durable; a row past them would be ahead of the stored log.

**Rewrite every stale record once at startup.** It folds every replica's log at boot, including conversations nobody opens; the cold read already folds the one being opened.

## Consequences

- The first cold read of a replica with a stale record costs what it did before; later cold reads of the same log seed every unit from its row.
- A unit's `stateVersion` bump costs one full fold per replica on its next cold read instead of one per cold read.
- Preparing the log and the search index still cost a cold read 0.4–1.3 s for a log of about 300,000 events.
