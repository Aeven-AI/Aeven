# Agent Note: A steer from another device joins the turn it saw running

Status: implemented

English | [中文](2026-12-01-forwarded-steer-joins-the-shown-turn.zh.md)

## Problem

On 2026-11-30 a conversation ran on a desktop while the user typed on Aeven Web with the composer set to Steer, the default busy-Enter behavior. Each of four messages sent during one 5-minute desktop turn showed `Queued`: the desktop log records each one inserted into `next-turn`, then cancelled and inserted into `next-step` 2–16 s later when the user pressed Send now. A steer typed on the desktop itself joins the running turn at once.

Since [8b00f270c7](https://github.com/Aeven-AI/aeven/commit/8b00f270c7) the device applying forwarded input rewrote every prompt to `mode: 'queue'`, so a forwarded steer never steered, and the [queued-echo decision](2026-11-28-near-simultaneous-sends-show-queued.md) moved the sender's steering echo to the queue to match. The sending Host also reported `queued` whenever `runnerOf` named another device, including one whose published live state said no turn ran.

## Decision

A forwarded steer joins the running turn only when it is the turn the sending device showed. The sending Host adds `turn`, the turn number from the running device's live state (as a forwarded Stop already does), to a steer it forwards, and reports `queued` only when that live state says a turn runs and the prompt carries no `turn`. The applying device steers when the agent is running and `currentTurn` equals `turn`; every other forwarded prompt, including one sent again (`resent`) and a steer that arrives after its turn ended, queues as its own turn. A waiting inbox entry for such a steer lists as a `steering` row without `waiting`, so the sender's steering echo stays a steer.

## Alternatives considered

- **Pass the requested mode through unchanged.** Rejected: a steer that waited in the account inbox, for example while the desktop slept, would join whichever turn runs when it is applied, the case 8b00f270c7 guarded against.
- **Keep queuing forwarded steers and label them differently.** Rejected: the user chose Steer, and the same message typed on the running device steers.

## Consequences

A steer sent from another device folds into the running turn's answer exactly as a local steer does, so that turn shows one answer for both messages. A Queue send, the Cmd/Ctrl+Enter chord with Steer preferred, and any send while no turn is shown keep their own turn. `commands-handoff.host.spec.ts` covers the forwarded `turn`, the receipt, and the turn match on the applying device.
