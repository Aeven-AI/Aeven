---
description: "Service Definition for account sync (`ctx.sync`): per-account encrypted documents, streams, devices, and leases."
kind: "package-reference"
---

# @aeven/sync

English | [中文](README.zh.md)

## Summary

The `ctx.sync` Service Definition. Consumers open a document by logical name in an account's vault and edit its Yjs state, append to and read streams, receive a stream's batches as another device sends them (`watchStream`, including over a local network with no relay), count the devices linked to this one directly (`linked`), list and remove devices, keep a per-account value that stays on the device (`localValue`, `setLocalValue`), and take and release a lease on exclusive work (`acquireLease`, `releaseLease`); `synchronize` publishes the outbox and takes the relay's backlog before that work moves, and `receive` takes only what other devices had sent when it was called. `sync/status` and `sync/document` tell listeners when an account's status or a document changed, and `sync/projects` when the relay asks the account's Hosts to read its shared projects. `tests/memory.ts` is an in-memory network of devices for Consumer tests. See the [account sync group](../README.md).

`joinProject` syncs a shared project's documents for a member account signed in on the device and returns the project's scope, which every method that takes an `owner` accepts; `leaveProject` stops it for one member and deletes the device's copy once no member on the device syncs it. `projectMembers` lists the members syncing a project on the device. The scope's changes are announced by `sync/project-status`, `sync/project-document` and `sync/project-reset`, never by the account events, so account Consumers do not mistake a project for an account; `projectOf` names the project of a scope those events carry. Once the last member on the device leaves, the provider awaits `sync/project-left` listeners, which still read the scope, before it deletes the device's copy. A provider without shared projects refuses both.

`AccountRecords` keeps one kind of an account's locally stored records the same on its devices, for a Consumer that stores them under a key. The Consumer names a document, reads its local records, stores what another device wrote, and calls `changed(owner, key)` after each local write or removal. The entry written last wins, a removal leaves a tombstone, a write made before the account's document could open is published once it does with the time it was made, also after a restart, and devices that held different records end with all of them: a record the document lacks is published once the account's history arrived, so a newer record or removal of another device stands. It emits `sync/changed` with the account and the Consumer's `kind` after a local change and after storing another device's, which the [Remote assembly](../../api/remotes/README.md#forwarded-host-events) forwards to the account's open pages. A Consumer with its own document emits the same event itself, opens the document whenever `opensDocuments(status)` holds, which includes the time the user has sync off, and keeps the same rules with these helpers: `caughtUp(status)` tells whether what a document lacks is missing from the account, rather than still arriving, before the Consumer acts on it, `WaitingKeys` remembers what changed while the document could not open and when, `laterThan(previous, at)` gives a write a time after the one it replaces even when that came from a device whose clock is ahead, where `at` names the time of a change published after the fact, `keepLaterWrites(event, timeOf)`, called first in the map's observer, puts back the later of two entries written while the devices were apart, and `keepLaterEntries(map, timeOf)`, called once when the document opens and before the map is read, does the same for entries that arrived while the document was closed.

`caughtUp(status)` tells whether the account's history arrived, `devicePresent` and `deviceGone` whether another device is there, and `laterThan` gives a write a time that counts as later than the one it replaces. A provider states what its server's clock reads (`stateServerTime`), and `accountNow()` is the time by that clock: a Consumer stamps with it whatever another device compares, and measures its own waits with the computer's clock. For a map whose fields merge independently, `writeField` stores a field with its time and `keepLaterFields` puts back what this device wrote later. `verify-account-sync` refuses a Consumer that writes the first two rules out itself.

`sync/progress` collects conversation publication counters, including discovered history that has not yet entered the transport queue. These counters are separate from queued relay frames. Status also reports download catch-up and the transfer that failed; `sync/devices` reports changes to the device list.

## Table of Contents

- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="model-experience"></a>
## Model Experience

None, as account sync moves stored data between devices and adds nothing to model requests. Imported conversations and memory reach a model only through the packages that already own them.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Shared with the group** — the limits of account sync are listed once in the [group README](../README.md#known-limitations-and-deferred-work).

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>

**Runtime invariant:** No runtime invariant companion is published because the Service Definition declares the seam, and each provider owns every value a listener could compare.
