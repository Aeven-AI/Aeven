# Agent Note: Waiting messages show on every device, on the inbox older builds read

Status: implemented

English | [中文](2026-11-29-waiting-messages-show-everywhere-on-the-existing-inbox.zh.md)

## Problem

A message waiting for a device showed only where it was typed, and nothing recorded which device sent it. Conversations with several people need both. Installed apps cannot be made to upgrade, so devices on different builds share one account's `sessions/inbox`. On such an account a chat moved from a newer device while an older build ran its turn was never moved: only the running device applied the move, and older builds do not know it.

## Decision

The inbox entries keep their format. A provider reads the waiting prompts and edits from them, takes the author from the sending device each entry already names, and offers them through `pendingInputs`; every client appends them to the session's queue, without queue edits. An applied message records its author on its `user/message` source. A move is applied by the device that ran the turn or the device that asked, once the turn is published.

## Alternatives considered

- **An append-only input log beside or instead of the inbox.** Rejected: older builds neither read nor write it, so a message, Stop, or answer between builds would be lost or run on the wrong device.
- **Both carriers, chosen by what each device understands.** Rejected: version detection and two consumption paths for features the existing entries already support.

## Consequences

Older builds keep working and simply do not show the added rows or record authors. Two devices that set the same move both write the same target. Specs in `session-sync.spec.ts`, `control-live.host.spec.ts`, and `commands-handoff.host.spec.ts` cover the rows, the authors, an entry an older build queued, and the move; compatibility with a released build rests on the unchanged format and was not exercised with an installed app.
