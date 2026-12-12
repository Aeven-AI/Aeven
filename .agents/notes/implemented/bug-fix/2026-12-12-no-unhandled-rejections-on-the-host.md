# Agent Note: Background work on the Host settles without an unhandled rejection

Status: implemented

English | [中文](2026-12-12-no-unhandled-rejections-on-the-host.zh.md)

## Problem

The hosted Host installs `installFailLoud`, whose `unhandledRejection` handler exits the process, so one rejected promise nobody handles stops the Host for every account ([post-mortem 0005](../../../../docs/postmortem/0005-shared-project-folder-stopped-the-web-host.md)). An audit of Host-side fire-and-forget calls found nine whose callee can reject on one account's disk, file, or Syncthing failure: personalization's document open, the purged-account folder removal, the Grok sign-in status read after a sign-in, the person profile's failure record, the file-sync peer updates on a remote change, the git-sync copy timeout, Syncthing's ignore-pattern reapply, the session-log consolidation sweep, and the artifacts background pass. Cordis `emit` drops what an async listener returns, so the same rule covers listeners on emitted events.

## Decision

Each site settles in a handler that logs the failure at the operation that dropped the promise, and keeps the behavior that follows a failure: the next interval, change, or start tries again. Personalization closes a document whose preferences could not be stored and opens it again on the next call. A purged account's folder that cannot be removed leaves the other purged accounts to go. A Grok sign-in whose stored status cannot be read reports `error` instead of rejecting `status()`.

## Alternatives considered

**Stop exiting on an unhandled rejection.** It would hide every future one, including those that leave state half-written. Exiting stays; each discarded promise ends in a handler.

## Consequences

Each site has a spec that drives its failure; on the code before it, vitest reports the unhandled rejection and fails the run.
