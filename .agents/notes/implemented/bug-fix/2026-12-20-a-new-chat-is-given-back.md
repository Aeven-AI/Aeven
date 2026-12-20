# Agent Note: A new conversation is given back after its first turn

Status: implemented

English | [中文](2026-12-20-a-new-chat-is-given-back.zh.md)

## Problem

A device that starts a conversation takes its runner lease and renews it while the turn runs. [`session-sync`](../../../../packages/session/session-sync/README.md) publishes nothing of a conversation that holds initialization events only, and dropped the claim such a publication found. When that publication ran after the turn had started and before its first message was stored, the claim took its lease with it: the end of the turn found no lease to release, and the timer kept renewing it until the Host stopped. Every other device was refused the conversation for as long, and the timer also kept a stopping Host running.

## Decision

A claim that holds a lease stays, whatever its publication found. A claim that continues an earlier one no longer carries the earlier claim's replaced lease. A `LeaseHolder` that was disposed or retired does not start again, so a turn that begins while its Host stops leaves no timer behind; `pause` still allows a later `start`.

## Alternatives considered

**Waiting for the first message before taking the lease** was rejected: two devices could then start the same conversation at once. **Letting the process exit with the timer running** was rejected: it hides the lease that no other device can get.

## Consequences

A conversation abandoned before its first message keeps its claim in memory until the Host stops, as any conversation that ran here does; its lease is released at the end of the turn.
