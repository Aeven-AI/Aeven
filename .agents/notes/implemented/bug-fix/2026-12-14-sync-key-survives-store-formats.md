# Agent Note: The Sync Key Survives Store Formats, and a Locked Account's Copies Continue

Status: implemented

English | [中文](2026-12-14-sync-key-survives-store-formats.zh.md)

## Problem

`SyncStore` deleted and recreated `sync.db` whenever its `user_version` differed from `SCHEMA_VERSION`. Raising the version from 2 to 3 to store update sizes therefore deleted every account's account key on the hosted Host. Server-key accounts got their key back from the relay. Passkey accounts stayed in `starting` until a passkey unlocked this device again. With no key, `SessionSync` ran no mirror for the account, and `SessionSync.claim` answered `{ claimed: true }` without making the stored copy writable. Each prompt in a conversation imported from another device then failed with `SessionPersistenceReadOnlyError` ("replicated from another device; fork it to continue").

## Decision

`SyncStore` upgrades a store in one transaction. A chain of steps in `MIGRATIONS` keeps everything, and version 2 adds `doc_updates.size` in place. A store in any other format, earlier or later, keeps `meta` (device id, account key, key mode, sync grant, preference) and `counters`, drops the synced data as `dropAccountKey` does, and continues the `doc_updates` sequence, so a document version never repeats one the memory mirror stamped as applied.

`SessionSync.claim` starts the mirror of an account that syncs here before its first `sync/status` arrives, and claims through it. When no mirror can run, because sync is off on this device or the key is locked, the account's copy becomes writable (`setReplica(false)`). `recordUnsyncedClaim` records a claim no device published, so if another device continued the conversation meanwhile, the fold that rejects this device's turns asks their prompts again on the accepted history. A shared project's chat stays a copy, because other members may continue it meanwhile.

## Alternatives considered

**Keep the copy read-only and tell the user to unlock with a passkey.** Rejected because the user cannot continue any imported conversation until they find the unlock in Settings.

**Continue the copy without recording a claim.** Rejected because the fold drops the turns this device wrote while locked when another device continued the conversation meanwhile, and nobody asks their prompts again.

## Consequences

A store format change never locks a passkey account again. While an account stays locked here, its conversations continue from this device's copy, which can lag behind the other devices until the key unlocks. A turn the account's history rejects is asked again rather than lost. `tests/store-format.spec.ts` (sync-yjs) and `tests/locked-account.spec.ts` (session-sync) fail on the earlier code.
