# Agent Note: A restarted device frees its sessions, and an unstarted command survives

Status: implemented

English | [中文](2026-11-28-crashed-devices-and-unstarted-commands.zh.md)

## Problem

[Multi-device input](2026-11-28-multi-device-input-is-not-lost.md) left three cases open:

- A Host that crashed kept its turns' relay leases until they expired, even once it had restarted.
- A forwarded command left the account inbox before it ran, so quitting while its session loaded lost it.
- A not-applied edit reported for a conversation the window had not opened was discarded.

## Decision

At start the session mirror releases the lease of every session its own published live state still names, which a clean stop would have cleared. A forwarded command stays queued, marked as taken, until the applying Consumer calls `SessionHandoffInput.started`; a failure before that is retried, and nothing applies it afterwards. The client's session manager keeps a not-applied edit for a Session it has not opened and shows it when one is.

## Alternatives considered

- **Log a request id with each command and skip a logged one.** Rejected: it changes the command events and both SDKs to cover the same window, and still cannot tell whether an interrupted command had its effects.
- **Shorten the runner lease.** Rejected for the same reason as before: a brief network stall would hand a running turn over.

## Consequences

A device that crashes and restarts frees its sessions as soon as it is online again; one that stays down or off the network holds them until the lease expires. A command interrupted while running is still not run again. A not-applied edit is lost when the window closes before the conversation is opened. `tests/session-sync.spec.ts` in `@aeven/session-sync`, `manager.client.spec.ts` and `commands-handoff.host.spec.ts` in `@aeven/session-controller`, and `host-commands.spec.ts` in `@aeven/desktop-host` cover these.
