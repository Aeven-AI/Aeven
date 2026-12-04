# Agent Note: Withdraw erasures to restore conversations erased by mistake

Status: implemented

English | [中文](2026-12-04-withdraw-erasures.zh.md)

## Problem

On 2026-12-03 Delete session erased about 278 archived conversations of one account by mistake. Each left a tombstone in the account's `sessions/index` document, and tombstones are never removed ([note](2026-12-03-delete-session-erases-everything.md)). Aeven Cloud still stored 274 of them because it ran a build that ignores tombstones; once it ran a current build, it would erase its copies too, and no device of the account would hold them any more.

## Decision

session-sync gains the `withdrawErasures` configuration: erased session ids whose tombstones a device withdraws when the account's index opens, before any erasure applies on that device. For each id the device stores, it lists the session in the index again with the entry its log gives (header without the device-local replica flag, inherited count, next `seq`, title, last prompt time, workspace), as before the erasure. The relay still holds each session's encrypted stream, so every device imports the history from there as for any listed session; the device that lists it publishes no new batch, so no claim competes with the accepted history. Each id is handled once per device, recorded in the device-local value `session-sync-withdrawn`, so erasing the conversation again later stands.

The owner chose on 2026-12-04 to restore every erased conversation, including the bot runs, before deploying Aeven Cloud again. The ids go in that Host's local profile patch layer, not in a shipped bundle.

## Alternatives considered

- **Let Aeven Cloud adopt its copies.** Rejected: adopting publishes the whole log again under a new claim from `seq` 0, which the fold rejects behind the accepted history, and the device then reconciles against a history it did not write.
- **Edit the index document on disk.** Rejected: a document update written into the sync database bypasses the encrypted outbox, so no other device receives it.

## Consequences

Archive marks of erased sessions are removed with them and come back unset; the owner archives the restored conversations again. Attachments and chats-folder files the erasure removed on other devices come back only through their own sync or a backup.

Memories follow the same rule in memory-memos: a forgotten row's tombstone in its shard document blocks a row written again under its key, and the session row's key is the conversation id, so the memories cannot come back under new keys. `sync.withdrawForgotten` lists memory sessions whose tombstones a device withdraws when its mirror starts, before it applies other devices' changes or publishes; the rows that device holds for the session (put back from a backup of the database while the Host is stopped) then publish again. Each session is handled once per device, recorded in the database's `sync_state`. The option stays available for later mistakes; an id listed after its session was erased again on purpose withdraws that erasure on a device that never handled the id.

## Verification

A session-sync spec erases a session on one device while a second device is away, restarts the second device with the id listed: its copy is not erased, the index lists the session at its stored length, and the first device imports the history from the stream again; erasing it once more stands after another restart.
