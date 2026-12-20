# Agent Note: No conversation waits for itself to open

Status: implemented

English | [中文](2026-12-20-no-conversation-waits-for-itself.zh.md)

## Problem

In [`session-sync`](../../../../packages/session/session-sync/README.md), a read of one conversation's stream waited while any other conversation was being opened, so the one on screen got the connection first. Waiting reads were resumed only once no conversation was being opened. When a second conversation was opened while its own background import waited for the first, its opening queued behind that import, and the import waited for the opening to end. Neither finished, and every later read on the device waited for them: it showed nothing new from other devices until the Host restarted. Taking a turn and ending one read the stream the same way, so a message waited until other conversations had opened, and in this state was never sent.

## Decision

A read that a caller waits for is counted per conversation while it runs: opening a conversation, taking its next turn, and ending one. Background imports wait only for conversations other than their own in that count, and check again each time it changes. An import that waits therefore goes on as soon as a caller waits for its conversation, and no awaited read waits for another.

## Alternatives considered

**Cancelling the waiting import when its conversation is opened** was rejected: the opening would repeat reads the import already did, and other work may queue behind the import. **A time limit on the wait** was rejected: the opening would still take that long.

## Consequences

Background imports also wait while a turn is taken or ended, which reads only what this device has not read yet.
