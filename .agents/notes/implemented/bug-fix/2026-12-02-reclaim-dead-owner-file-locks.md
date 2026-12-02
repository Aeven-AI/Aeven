# Agent Note: Reclaim file locks whose owner process is gone

Status: implemented

English | [中文](2026-12-02-reclaim-dead-owner-file-locks.zh.md)

## Problem

`withFileLock` serializes writers through a `wx`-created `<file>.lock` sibling. The holder removes it in a `finally`, so a process that dies while holding it leaves the sibling behind. The [settings write-path note](../architecture/2026-07-30-settings-write-path-integrity.md) made recovery an operator action, because a lock's age cannot distinguish a crashed owner from a paused live writer.

In practice no operator is there. A Host killed during a Codex token refresh left `~/.aeven/.codex-oauth-auth.json.lock` naming a PID that had exited days earlier. Every later account request failed with `timed out waiting for the writer lock`, and Settings showed the Codex subscription as broken until someone deleted the file by hand.

## Decision

The lock records its creator's PID and host name. When acquisition meets an existing lock, the contender reads the owner. It reclaims the lock only when the recorded PID names no running process (`process.kill(pid, 0)` fails with `ESRCH`) and the lock names this host. A lock with no host line, as every lock written before this change has, counts as this host's, because these files live in the per-user Aeven home on local disk.

Reclaiming moves the lock aside with one `rename` and reads the moved file again. A file that still names the dead PID is deleted and acquisition retries at once. A file that names another owner is a lock created after the first read, so it is linked back to the lock path unless a newer lock already took its place. Two contenders therefore cannot both delete one lock, and a fresh lock is not lost to a stale read.

Age still never counts, and no deadline changes. A PID held by any live process keeps the lock, including an unrelated process after PID reuse.

This supersedes only the orphan-recovery sentence of the settings write-path note; that note's lock protocol, deadlines, and reader rules stand.

## Alternatives considered

**Age-based takeover.** Rejected for the reason the settings note gives: a paused writer, such as one waiting on a network round trip under a long `waitMs`, would lose its lock and two writers would overlap.

**Deleting stale locks at Host startup.** At startup the Host cannot tell its own leftovers from a lock held by the other Aeven process sharing the home (desktop Host and CLI). Checking the recorded PID answers that directly, at the moment of contention.

**OS advisory locks (`flock`).** They release on process exit automatically, but Node has no portable built-in `flock`. Adding a native dependency to a zero-dependency package that every file-backed store uses costs more than a PID check.

## Consequences

A crashed writer no longer blocks its file. The next writer on the same machine recovers within one contention cycle.

A lock written by a process on another machine sharing the directory is never reclaimed, and neither is a lock whose PID a live process reuses. Both still need an operator, and the package README lists them.

The lock file format gains a second line. Readers of the lock file are this package alone.
