# Agent Note: A message sent as another device starts a turn shows as queued

Status: implemented

English | [中文](2026-11-28-near-simultaneous-sends-show-queued.zh.md)

## Problem

A live check sent from a desktop and Aeven Web at once. The web message reached the desktop 0.36 s after the desktop's own, waited behind its turn, and showed on the web as sent: neither the page nor the hosted Host knew yet that a turn ran, so neither the client's running flag nor the `queued` prompt receipt applied.

## Decision

The running device marks a queued message `waiting` in the live state it shares once its open turn has taken input off the queue, and the client moves a matching transcript echo to the queue. Only the shared state carries the mark; a Host's own queue frames do not.

The shared state also names the messages the turn took off the queue and has not logged, so another device keeps showing them until they arrive. That state can arrive ahead of the session events, so the queue frame names the claiming turn and the end of an earlier turn no longer clears what a later one claimed; a live run had shown such a message blink out for 0.4 s.

Input that was never applied stays in the account inbox, addressed to the device it came from, until a window shows it: an edit that could not be applied, a command whose device stopped while running it (never run again), and input nobody took in `inputExpiryMs`, which is no longer dropped. The control baseline lists them, the client shows each when its conversation is on screen, and `session/dismissInput` removes it.

A message sent once the web knows a turn runs is filed as a steer, because a local Host would slip it into the turn. Another device queues a forwarded steer that does not name the turn it still runs ([forwarded steers](2026-12-01-forwarded-steer-joins-the-shown-turn.md)), so a `waiting` mark and the `queued` receipt move a steering echo to the queue as well; before, the steering echo showed no label and hid the queued row. A live run at a 1.7 s gap reproduced it after two earlier fixes had covered only the case where the web did not know yet.

## Alternatives considered

- **Mark every queued message another device lists.** Rejected: a message sent to an idle device is listed for a moment before the turn takes it, so every such send would flash `Queued`.

## Consequences

The web shows `Queued` when the running device's state arrives, which can be shortly after the message appears. `control-live.host.spec.ts` and `session.client.spec.ts` in `@aeven/session-controller` cover the mark and the move.
