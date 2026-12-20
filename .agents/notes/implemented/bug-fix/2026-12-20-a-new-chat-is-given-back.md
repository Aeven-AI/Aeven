# Agent Note: A new conversation is given back after its first turn

Status: implemented

English | [中文](2026-12-20-a-new-chat-is-given-back.zh.md)

## Problem

A device that starts a conversation takes its runner lease and renews it while the turn runs. [`session-sync`](../../../../packages/session/session-sync/README.md) publishes nothing of a conversation that holds initialization events only, and dropped the claim such a publication found. When that publication ran after the turn had started and before its first message was stored, the claim took its lease with it: the end of the turn found no lease to release, and the timer kept renewing it until the Host stopped. Every other device was refused the conversation for as long, and the timer also kept a stopping Host running. A publication already under way when the turn took the conversation worked on its own copy of the claim, so it did not see the lease, and it recorded on that copy what it had sent: the turn sent those events a second time.

## Decision

A claim that continues stays one object, which the turn and a publication under way share, and it never carries a replaced lease. A claim that holds a lease stays, whatever its publication found. A stopping mirror no longer sets the timer that watches another device's turn. A `LeaseHolder` that was disposed or retired does not start again, so a turn that begins while its Host stops leaves no timer behind; `pause` still allows a later `start`.

## Alternatives considered

**Waiting for the first message before taking the lease** was rejected: two devices could then start the same conversation at once. **Letting the process exit with the timer running** was rejected: it hides the lease that no other device can get.

## Consequences

A conversation abandoned before its first message keeps its claim in memory until the Host stops, as any conversation that ran here does; its lease is released at the end of the turn.
