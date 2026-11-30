# Agent Note: A finished turn's account publication no longer holds the session's queue

Status: implemented

English | [中文](2026-11-28-turn-end-publication-off-the-session-queue.zh.md)

## Problem

A message sent 30 to 60 seconds after the previous reply sat for up to a minute before its turn started. On the hosted Host, the request `POST /api/session/prompt` for one such message got no answer until the browser gave up (nginx status 499), and its retry was accepted at once.

Timers attached to the running Host's `SessionMirror` showed the cause. When a turn ends, `holdRunner(sessionId, false)` publishes the session and then awaits `sync.synchronize(owner)`, all inside the session's serialized queue (`own`). `synchronize` waits for the account's whole outbox and relay backlog, which on an account that also syncs its memory took 52 to 57 seconds after every turn. A prompt takes the session through `claim`. While this device's lease is still held, `claim` returns without the queue; the lease cannot be renewed while the vault publishes (`exclusive sync work needs the account connected to the relay`), so it lapses after `runnerLease.ttlMs` (30 s). From then until the publication ends, `claim` queues behind it: recorded waits were 22.8 s and 6.6 s for two prompts, and one relay round trip itself took 15 ms.

## Decision

`holdRunner(sessionId, false)` runs in three parts. The session's own publication and the final release (giving up the lease, clearing the running mark, the confirming fold) each take the session's queue. The account-wide `synchronize` between them runs outside it. Each release is identified, and a `claim` of the session on this device, or a turn that starts here, replaces it: the pending release then gives nothing up. A claim that arrives during the publication therefore takes the session at once and its turn runs here.

## Alternatives considered

- **Shorten the relay request timeout or bound the lease round trip.** Rejected: the round trip took 15 ms, and no relay request timed out during the hangs. The wait was the queue, not the relay.
- **Skip `synchronize` at turn end.** Rejected: another device that takes the session next needs the complete history on the relay before the lease is released.
- **Let `claim` skip the queue whenever this device holds a claim.** Rejected: it would also run a claim in the middle of a fold or an import of the same session, which the queue exists to prevent.

## Consequences

Input for the next turn on the same device no longer waits for the account's publication. A turn that starts while the vault is publishing runs without a renewed relay lease until the vault is online again, when the claim's lease holder renews it; the fold settles a conflict with another device, as it does when the relay is unreachable. The promise `holdRunner(sessionId, false)` returns still settles only after the whole release. `tests/session-sync.spec.ts` covers a claim during a pending publication after the lease lapsed; it waits on the previous code.
