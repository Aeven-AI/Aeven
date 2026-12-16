# Agent Note: The Artifacts List Keeps Each Account's Answer Across Restarts

Status: implemented

English | [中文](2026-12-15-artifacts-keep-answer-across-restart.zh.md)

## Problem

The first search on `/created` after the desktop Host restarted took about 80 s to show its matches. `artifacts/search` answered in 11 ms, but the page shows only the matches among the cards it has read, and it read the list in 57 sequential `artifacts/list` pages of 0.4–6 s each. A Host answers a first-page call at once from the account's last complete answer, but that answer was kept in memory only. After every restart the first visit therefore scanned all 1,600 Sessions page by page, each page listing every stored Session and checking its files on disk, while the starting Host was also busy with session sync. `lists.json` already held each Session's derived items, so no log was read again; the presence checks and the per-page listing took the time. The hosted Host has the same first visit after every deploy.

## Decision

`cacheFile` also holds `answers`, the last complete answer for each account, written with the derived lists through the same debounced write. `load` keeps an answer whose items are an array and whose `nextCursor` is `null`. Every place that keeps a complete answer calls `keepAnswer`, which marks the cache dirty. The first visit after a restart is answered from the kept answer, and the refresh scan behind it announces each Session that changed while the Host was down with `artifacts/change`, as for any later visit.

## Alternatives considered

**Keep the client's last list across a connection reset.** Rejected: it helps only a window that already held a list, while the Host's answer of one call also serves a new window or another device.

## Consequences

`lists.json` grows by the answers, about the size of the derived items again (1.25 MB of items on pink). It is written after a complete scan, at most once per debounce. A kept answer can be stale for the length of one background scan after a restart, as a warm answer already is. `tests/list.spec.ts` fails on the earlier code.
