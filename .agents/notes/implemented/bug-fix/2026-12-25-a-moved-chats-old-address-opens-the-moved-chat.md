# Agent Note: A moved chat's old address opens the moved chat

Status: implemented

English | [中文](2026-12-25-a-moved-chats-old-address-opens-the-moved-chat.zh.md)

## Problem

Sharing a chat with a project moves it: `session.move` writes the whole log into a new Session with a new id and erases the source, recording the move in the account's sync index. Anything that still names the old id then pointed at nothing. On the hosted Host on 2026-12-25 a notification tapped two minutes after a chat was shared loaded the old `/c/<id>` address. The Web client treats an address that names no listed chat as a New Session link and asked the Host to create that id, and the Host did: an empty chat appeared under the old id inside the shared project, beside the conversation, and the reader took the conversation for stopped. Account sync never lists an erased id, so that empty chat also existed on one device only.

The same day the `@` popup of a shared chat no longer offered Æven or the members. A change of 2026-12-14 had replaced the popup rows with grey inline text that only Tab or the right arrow accepted, which a phone keyboard has neither of, and which spelled `@ae` as `@aeen`.

## Decision

- `SessionHandoff.movedTo(owner, sessionId)` names the Session that holds a moved Session's log, following later moves. The session-sync provider answers from the account index's move records, including moves made before the index opened or while the account's mirror had not started.
- `session.create` with a requested id asks it first. A moved id creates nothing and answers `{ sessionId: <replacement>, movedFrom: <requested> }`; a deleted id, or a moved id whose replacement was deleted, answers `session/not-found`. An id the account never erased is created as before, and a Host without sign-in or without session sync is unchanged.
- The Web client already opens the id a creation returns. When that differs from the address's id it replaces the address, so Back does not return to the old address and repeat the request.
- The `member` source of the `@` popup is back as it was before 2026-12-14: Æven first, then the other members, filtered by the typed text. The inline grey mention text and its `mentionNames` slot are removed, so Tab acts on the highlighted popup row again. The grey next-message suggestion is unchanged.

## Alternatives considered

- **Refuse a moved id with an error that names the replacement.** The client would need a second request to open it; answering with the replacement lets the existing "open what the creation returned" path do the work.
- **Keep the inline grey mention text beside the popup.** Tab reaches the grey text before the highlighted popup row, so the two would disagree about what Tab inserts.

## Consequences

The move record already travels in the account's index document, so every device of the account resolves an old id the same way once it has synced; no new stored data. A device that has not received the record yet behaves as before the fix.

A page reload on a deleted chat's address now opens an ordinary chat instead of creating an empty one under the deleted id.

## Verification

Specs that fail on the earlier code: `commands-create-moved.host.spec.ts`, the `movedTo` case in `erasures-at-start.spec.ts`, the moved-address case in `workspaces-service.client.spec.ts`, and the restored member case in `browser-plugin.client.spec.ts`.
