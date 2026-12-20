# Agent Note: A publish takes what others sent

Status: implemented

English | [中文](2026-12-20-a-publish-takes-what-others-sent.zh.md)

## Problem

A file saved in the Files pane on one computer and published straight after on another could go online in its earlier version. A publish waits for files only when the account's documents say that another device changed them ([turns and checkpoints](../../../../packages/workspace/workspace-file-sync/README.md)), and that statement could be missing in two windows. In a conversation not open on the saving device, and in a Git project, the save answered before the statement was written. And the relay tells a writer that it has a change before the other devices received it, so the publishing device could read its documents a moment too early. Run alone, the device test for it failed two times in three.

## Decision

`workspace-files/changed` is a `parallel` event that the Files pane awaits, and both listeners that make the statement return its promise, so a save answers once its statement is written. `Sync.receive` applies everything the relay had stored when it was called, by the request a connection already uses to catch up. A publish calls it for the account, and for the conversation's shared project, before it decides where to publish and whether files are missing. It waits at most `receiveMs` and goes on with what is here when the device is offline or the wait ends.

The stand-in relay of the device tests pushes a change 50 ms after it answered the writer, as a real network does, so a Consumer that treats "sent" as "received" fails there every time.

## Alternatives considered

**A short delay before every publish** was rejected: it has no right length, and slows every publish. **Having the relay answer a writer only after every device received the change** was rejected: one device with a bad connection would hold up all others. **`Sync.synchronize`** does receive, but also waits for this device's own uploads and rejects while offline, which a publish must survive.

## Consequences

A publish makes one more request to the relay, a single round trip on a connected device that is up to date. A save in the Files pane waits for a local document change, not for the network.
