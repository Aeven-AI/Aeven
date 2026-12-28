# Agent Note: one arriving conversation reads one conversation

Status: implemented

English | [中文](2026-12-28-one-arriving-conversation-reads-one-conversation.zh.md)

## Problem

On 2026-12-28 profiles of the hosted Host, which stores about 2,000 conversations, showed its main thread busy in bursts up to 56% while one desktop synced beside it and nobody visited. Each conversation arriving from the desktop listed every stored conversation twice: `host-artifacts` ran a whole search-index update, and `workspace` read every header when it met a Session id its header index did not hold. One listing is a `readdir` and a `stat` per conversation. After every restart, `session-sync` also parsed every stored conversation of an account into events and serialized each event again, to learn whether one cites an attachment another device requested; that pass was half of the main thread's work two minutes after a restart.

## Decision

- `host-artifacts`: a live list change and `session-persistence/stored` name their Session. Once one whole update has finished, the index reads that Session with `sessionPersistence.snapshot(id)` and indexes it, or removes it when storage no longer holds it. `list` and `search` still start a whole update, which is what notices Sessions that left storage unannounced.
- `workspace`: `readSessionHeader` reads the one header with `sessionPersistence.snapshot(id)` on a miss.
- `session-sync`: `citedByAccount` searches a conversation's stored text from `readRaw` when the backend declares `supportsRawArtifacts`, and its parsed events otherwise. An attachment id is written in the stored text exactly as in a serialized event.

## Alternatives considered

- A listing kept in memory and reused for some time: every reader would see stored conversations late by that time, and the first reader after it expires still pays for the whole listing.
- Saving `citedByAccount`'s record of conversations that cite nothing across restarts: a second file to keep consistent with the logs, for a pass that reading the stored text already makes cheap.

## Consequences

A stored Session that changes before the first whole search-index update finished is indexed by the next whole update, not at once. The stored text of a conversation can hold an event a later read hides; an attachment only such an event cites is still published to the account that owns the log. `list.spec.ts` "makes a conversation that ran elsewhere searchable without listing every stored conversation again", `workspace.spec.ts` "reads a session it has not seen where it is stored, without listing every stored session" and `session-sync.spec.ts` "searches the stored text of a conversation for a requested attachment where the backend keeps one" fail on the earlier code.
