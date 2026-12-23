# Agent Note: Cloud terminals close, and leftover transfer folders never stop an account's sync

Status: implemented

English | [中文](2026-12-22-cloud-terminals-close-and-transfer-cleanup-never-blocks-sync.zh.md)

## Problem

The hosted log of 2026-12-22 repeated two failures.

`Browser terminal cleanup failed: terminal cleanup failed; surviving pids: …` returned about every minute for one closed terminal until the Host restarted; since 2026-12-10 five terminals did so, one of them 814 times in 14 hours, each keeping its processes. A cloud terminal's shell runs through `aeven-sandbox-exec`, whose Host-side process starts everything else as the sandbox user. The Host may not signal that user's processes, and the refusal (`EPERM`) was ignored like an exit. `LocalTerminalHandle` stops descendants before the shell and failed when one survived, so it never reached the launcher, whose end is what kills the sandboxed command.

`ENOTEMPTY … .aeven-projects/.transfer/incoming` came at two starts, on 2026-12-20 and 2026-12-22, for the same account. File sync still had the previous run's transfer folders and marked them again while the Host deleted them. The rejection stayed the account's prepared state, so its repositories neither served nor fetched until the next restart.

## Decision

A descendant whose signal was refused with `EPERM` does not stop the teardown before the shell. The launcher stops next, and the sweep that follows still fails when any member remains. A descendant the Host may signal and that survives fails the cleanup before the shell, as before.

Deleting a transfer folder starts again up to five times when the folder fills meanwhile. Clearing what a previous run left logs a warning when it fails, and the account or shared project syncs regardless: those folders are never resumed and only take space.

## Alternatives considered

- **Stop the shell first for every terminal.** Rejected: descendants of an ordinary shell then reparent, and the next scan may no longer find them.
- **Give the Host the right to signal the sandbox user.** Rejected: the launcher drops every capability on purpose and already ends its command.
- **Withdraw the transfer folders from file sync before deleting them.** Rejected: that needs file sync to be ready, which the account's start would then wait for.

## Consequences

Closing a cloud terminal takes the grace of its descendants, then that of the launcher when it does not leave on the first signal. `terminal.spec.ts` covers a launcher whose descendants refuse signals and descendants that outlive it; `managed.spec.ts` covers folders that refill and folders that cannot be deleted. The earlier teardown failed and this one succeeded with the real launcher and a second user on Linux, without the namespace jail around the shell.
