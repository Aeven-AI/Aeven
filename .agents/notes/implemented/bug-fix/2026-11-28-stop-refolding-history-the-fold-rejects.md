# Agent Note: Stop re-reading a stream whose rest is history the fold rejects

Status: implemented

English | [中文](2026-11-28-stop-refolding-history-the-fold-rejects.zh.md)

## Problem

A desktop signed in to one account showed "Syncing… 79 / 82" without ever finishing, and the hosted Host folded the same three of that account's conversations several times a second. Reading their relay streams with the fold rule showed why. Each stream holds an accepted history, then a claim another device of the account wrote on 24 November that starts behind the accepted head: `047f7717` accepted events 0–135, and the other claim starts at 84 with a `session/end-seed` where the accepted history has a `turn/start` from 9 October; `be2caacd` and `1350adb4` follow the same pattern at 23,866 against 23,921 and 31,675 against 31,690. The claim's first batch only overlaps the accepted history, so the claim never becomes current, and every later batch of it starts past its base, so the fold rejects all of them: 2,186, 11,816, and 2,514 events. The writing device raised the index entry's `next` to the end of its own copy (2,270, 35,737, 34,204).

The index's `next` is a hint, but three places treated it as a promise: `downloadPending` counted the session as pending, the import pass folded it on every index change of the account, and the settle pass folded it on every pass. A complete fold reached the same head every time.

## Decision

`SessionRecord.unreached` records the index `next` a complete fold read the stream for without reaching it. While the entry still advertises that `next`, the import and settle passes do not fold the session, opening it does not wait, and progress does not count it as pending. A warning names the session, the head it stops at, and the advertised `next`. A different `next` folds again from the recorded cursor and replaces the record; a fold that reaches the advertised `next` clears it.

## Alternatives considered

- **Accept a claim that starts behind the head when its overlap matches.** Rejected for these streams: the overlap differs from the accepted history at the first event, so the claim continues a diverged copy and the fold is right to reject it.
- **Lower the index `next` to the accepted head.** Rejected: the writing device raises it again with its next batch, and the index is a hint the fold does not rely on.
- **Recount the stored log before reporting a gap.** Rejected: a spec of a stale recorded length passed on the previous code, because the in-memory length cache already guards it.

## Consequences

Devices stop re-reading these conversations and finish their progress; each change to the index that advertises new history still reads once from the recorded cursor. The history the other device wrote on its diverged copy stays on that device and in the stream until the conversation is repaired. Why that device wrote on a truncated copy, and why it did not rewrite its log to the accepted history as the fold rule expects, is not settled by this change. The hosted Host's multi-gigabyte relay traffic is not explained by these conversations: its recorded cursors were already at the end of their 1.4–2.4 MB streams. `tests/session-sync.spec.ts` covers a stream whose rest continues a diverged claim; it fails on the previous code.
