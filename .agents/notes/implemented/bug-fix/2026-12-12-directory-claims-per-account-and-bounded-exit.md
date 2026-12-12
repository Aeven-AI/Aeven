# Agent Note: Directory claims are per account, and a forced exit is bounded

Status: implemented

English | [中文](2026-12-12-directory-claims-per-account-and-bounded-exit.zh.md)

## Problem

The web Host crash-looped for about four minutes ([post-mortem 0005](../../../../docs/postmortem/0005-shared-project-folder-stopped-the-web-host.md)). Accepting a Work together invitation bound the new member's workspace to the shared project's one folder, which the owner's workspace already named. [`WorkspaceRegistry.bind`](../../../../packages/workspace/workspace/src/index.ts) refuses a directory only within one account, but the startup check `validateStoredState` refused a directory named by two workspaces of any accounts, so the next start threw and every account lost the Host. The same path-only keying left `reconcileMembership` re-admitting at most one account's sessions per directory.

Deploys also had about 30 s of downtime on some restarts. systemd sent SIGTERM to the whole control group, the executor helper and the jail's helpers ended first, and the Host started them again. The Host's forced exit after its 5 s grace then waited inside `process.exit`, which joins every worker thread, and a worker inside a native call returns only when that call does. systemd killed the unit at its 30 s stop timeout.

## Decision

- [`directoryClaim(owner, path)`](../../../../packages/workspace/workspace/src/spec.ts) is the one key for directory uniqueness. `validateStoredState`, `reconcileMembership`, and the [invariant companion](../../../../packages/workspace/workspace/src/invariant.ts) key through it, and `bind`, `create`, and `resolveByPath` already compare owner and path. The companion now fails a committed folder record whose directory another workspace of the same account claims, the condition that stops the next start.
- [`exitNow`](../../../../apps/cli/src/process-shutdown.ts) starts a detached watchdog before `process.exit`: if the process still exists after `FORCED_EXIT_GRACE_MS`, the watchdog sends SIGKILL. The watchdog ends as soon as its parent is gone, so it never signals a reused pid; Windows does not reparent orphans, so there the exit runs without one. The forced path now logs why it ran.
- The jail's [systemd drop-in](../../../../packages/sandbox/sandbox-jail/host/systemd-dropin.conf) sets `KillMode=mixed`: SIGTERM reaches the Host alone, which disposes its helpers and jailed commands; systemd sends SIGKILL to what remains.

## Alternatives considered

**Start the Host with an inconsistent workspace table and skip the offending records.** One account's bad record would no longer stop the others, but a skipped record silently drops a workspace and its sessions from every list, which the repository's fail-loud rule forbids. Keeping the write rule and the startup rule identical, with a test that restarts after every kind of write, removes the divergence that let the table go bad.

**Force exit with SIGKILL directly.** It ends the process at once, but every forced exit would report signal 9 instead of the requested exit code, including a terminal's second Ctrl+C.

## Consequences

- [`sync.spec.ts`](../../../../packages/workspace/workspace/tests/sync.spec.ts) restarts the registry after each kind of write two accounts sharing folders make; the old path-only rule fails it on the first write.
- [`forced-exit.spec.ts`](../../../../apps/cli/tests/forced-exit.spec.ts) ends a process whose worker is inside a native call within the grace; `process.exit` alone waits until the call returns.
- The production unit needs the drop-in's `KillMode=mixed`; the drop-in in this repository is its record.
