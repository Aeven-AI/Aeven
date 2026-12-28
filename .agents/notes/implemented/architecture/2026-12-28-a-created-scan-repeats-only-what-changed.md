# Agent Note: a Created scan repeats only what changed

Status: implemented

English | [中文](2026-12-28-a-created-scan-repeats-only-what-changed.zh.md)

## Problem

From 2026-12-27 the hosted Host's main thread stood at 100% for 20 hours, and a step of a running conversation waited 33–49 seconds to start. `host-artifacts` scanned every account in each background pass, and each scan looked on disk for every file each stored conversation ever produced. On a Host most of those files were written on other devices and are never found, so every pass and every restart paid for all of them again, and passes queued faster than they finished. `session-sync` likewise read every conversation of an account again each time a device repeated its request for an attachment none of them cites.

## Decision

- A produced file that was not found is looked for again only after its conversation's log changed, and a conversation waits in the copy queue once. The paths not found are saved with the conversation's entry in `cacheFile`, so a restart does not look for them again.
- A background pass scans an account only when the Sessions it may reach, or their revisions, differ from those of its last scan, or when that scan left copies for a later one. What each account was scanned from is saved in `cacheFile`. A scan reads its listing of stored Sessions once.
- `session-sync` keeps, per conversation and revision, the requested attachments it does not cite, and reads it for them once.

## Alternatives considered

- A longer interval between background passes: each pass would cost the same, and a restart would still pay for everything.
- Looking for missing files on a timer: a file another device wrote arrives with a change to its conversation's log or to that device's present record, and both already start a scan.

## Consequences

A file put in place by hand, without a change to its conversation, is found at the next change of that conversation, not at the next pass. Seen on the hosted Host on 2026-12-28: all 54 accounts scanned within two minutes of a restart, where a pass had still run after 23 minutes. `copies.spec.ts`, `list.spec.ts` and `session-sync.spec.ts` hold the specs.
