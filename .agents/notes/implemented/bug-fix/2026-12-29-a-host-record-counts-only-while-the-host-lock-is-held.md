# Agent Note: a Host record counts only while the Host lock is held

Status: implemented

English | [中文](2026-12-29-a-host-record-counts-only-while-the-host-lock-is-held.zh.md)

## Problem

On 2026-12-29 a person restarted their Mac and the desktop app no longer started: "Aeven could not start", `the existing Aeven Host (pid 716) did not become ready; stop that Host before starting another`. A restart of the machine ends the Host without its teardown, so `runtime/host.json` stays. `liveHostLease` judged that record by `isHostProcessAlive(pid)` alone. After the restart process id 716 belonged to a system program, so `planDesktopBackend` took the record for a Host that does not answer, waited 30 s and refused to start. Every later start failed the same way until the file was removed by hand. `claimOrAttachHost` had the same fault: holding the kernel lock, it still waited for the process named in the record.

## Decision

A Host holds the kernel lock `runtime/host.lock` from boot until it stops, and the kernel frees the lock when the process ends. `liveHostLease` therefore returns a record only when its process id is in use and the lock is held; it tests the lock by taking and releasing it. `claimOrAttachHost` writes its own record as soon as it holds the lock, whatever record it finds.

`planDesktopBackend` no longer refuses a launch because a desktop-started Host (`lifetime` other than `foreground`) holds the lock without answering, or was asked to stop for a newer release and did not: when `waitMs` runs out it ends that process with SIGKILL, waits `endWaitMs` (5 s) for it to disappear, and starts its own Host. The reader has no means to stop a Host by process id, so the refusal left them with no window. A `foreground` Host belongs to a terminal and still rejects the launch.

## Alternatives considered

- **Comparing `startedAt` with the machine's start time.** It covers a restart but not an id given out again while the machine stays up, and it depends on the wall clock, which a person or a time server changes.
- **Comparing the process's start time or command line with the record.** It needs a different system call on each platform and still only infers what the lock states.
- **Removing the record when the shell quits.** The shell does not own the record, and a restart of the machine runs no teardown at all.

## Consequences

A Host that is ended this way runs no teardown, so a turn it was still running is lost and its record stays until the next Host replaces it. A reader that tests the lock holds it for an instant; a Host that boots in that instant retries after its poll interval. A reader that cannot open the lock file gets the error; `planDesktopBackend` treats that as no Host and starts one, which then fails on the same file with its own message. `host-lease.spec.ts` and `attached-host.spec.ts` each hold a spec that writes a record with a live foreign process id and a free lock; both fail on the earlier code.
