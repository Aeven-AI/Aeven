---
description: "Yjs Service Provider for account sync: the local store, encrypted frames, local-network links, and the Aeven relay connection."
kind: "package-reference"
---

# @aeven/sync-yjs

English | [中文](README.zh.md)

## Summary

The `ctx.sync` provider. Each account keeps `accounts/<hash>/sync/sync.db` (a store that cannot be opened is logged and leaves only its own account unsynced here) with its device id, the account key and who holds it, document updates, outbox, and replay counters, and holds one relay connection while it holds a credential the relay accepts: the access token a signed-in client of the account presented on this Host, or the sync grant the first such connection received. The relay binds a grant to that sign-in, so the connection lasts until the user signs out; an access token the relay refused with HTTP 401 is not presented again and a grant it refused is dropped, any other answer keeps the credential for the next reconnect, and when no credential remains the status carries `error: 'sign-in'` until a client signs in. A store written in an earlier format is migrated in place; a store in a format this build cannot migrate, earlier or later, keeps its device id, the account key and who holds it, the sync grant, the sync preference, and the sender counters, and reads its documents from the relay again, so an update never leaves a passkey account locked until its passkey unlocks this device again. Frames are applied in relay order; documents are compacted locally and snapshotted so the relay can prune covered updates. Compaction drops overwritten values, except a map entry hidden by a write whose device had not seen it, which stays so a Consumer can still pick the later of the two when it opens the document. Every device counts the same frames of a document, so only the device whose own update passes `snapshotAfter` uploads the snapshot, the others start counting again when it arrives, and a device that only receives uploads one after twice the count; a document that takes more than `churnUpdates` updates within `churnWindowMs` is reported once per window as a warning naming it; a store whose file is more than `reclaimFreeRatio` free pages is rewritten without them, `reclaimDelayMs` (2 min) or more after it opened and once its account is idle, one store at a time: a worker thread of its own copies the store while it is read and written as usual, and the copy takes the file's place unless the store was written meanwhile, in which case it is considered again after `reclaimDelayMs`; unacknowledged frames remain in the outbox. A transient relay refusal closes the connection so publication resumes through the configured reconnect loop; other refusals remain visible as upload failures. Two devices linked on a local network exchange document updates and stream batches directly, so a conversation that streams keeps reaching the other device while the relay is unreachable. Devices find each other over mDNS, and each device without `keepConnected` also advertises its private and Tailscale IPv4 addresses on its device entry with every presence stamp; a device dials those of a device that stamped within `routeWindowMs`, so links form where multicast is dropped, across subnets, and across a tailnet. The handshake proves the account key, and links are accepted only from loopback, private, link-local, and tailnet sources. A device with `keepConnected` marks itself always on in the account's device list, which session sync reads to keep conversations on it; any other device stamps `seenAt` every `presenceMs`, which it reports as `sync/devices`, and on a clean shutdown marks itself `offline` and waits up to `leaveMs` for the mark to reach the relay, so the always-on device stops sending it conversations at once. The relay connection pings every `heartbeatMs` (60 s) so a NAT or captive gateway does not forget it, and reconnects when nothing at all, the relay's own pings included, arrived for `silenceTimeoutMs` (300 s); the relay pings an idle connection at least every 120 s, and a ping queued behind a slow upload never decides alone. The `Date` header of the relay's handshake tells what its clock reads; when this computer's clock differs by more than `clockToleranceMs` (5 s), changes are stamped by the relay's, so a computer whose clock is wrong neither wins nor loses against the account's other devices by that error. Every `trafficReportMs` (10 min), and when a connection closes, a warning itemizes what the relay sent an account's connection when it exceeds `trafficReportBytes` (100 MiB): the five largest request types by bytes, each stream read under its stream id, and pushed frames. Configuration: `relayUrl`, `credentialRef`, `deviceName`, `reconnectMs`, `connectTimeoutMs`, `heartbeatMs`, `silenceTimeoutMs`, `clockToleranceMs`, `compactAfter`, `snapshotAfter`, `churnUpdates`, `churnWindowMs`, `reclaimFreeRatio`, and `reclaimDelayMs`. See the [account sync group](../README.md).

A device without its account key, including one locked until a passkey unlocks it and one waiting for the user to accept a key the relay took back, stays in `starting`; `connecting`, `online`, and `offline` allow local documents to open. So does `disabled`, while the user has sync off, when this device holds the account key: the status then carries `documents: true`, changes, event streams included, are stored here and wait in the outbox, and turning sync on sends them.

A shared project syncs as its own scope, `project-<project id>`, once a member account signed in on this Host calls `joinProject` with the project key: a store at `projects/<project id>/sync.db`, documents encrypted under the project key, and one relay connection opened with the credential of a joined member and the `x-aeven-sync-scope` header. The relay answers `key.get` with the project key id only; a device whose key has another id drops its project documents and waits locked in `starting` until it joins with the current key. This provider names no device in a project scope's device list (session sync writes the project's device entries), takes no sync grant and opens no local-network links for it, and a refused project connection never marks the member's own credential refused. `sync/project-status`, `sync/project-document` and `sync/project-reset` announce its changes. When the last member on the Host calls `leaveProject`, `sync/project-left` listeners settle while the scope's documents still open, then the connection closes and the project's store directory is deleted; a member who joined meanwhile keeps the scope.

Status distinguishes a connected relay from completed download catch-up. A failed catch-up reconnects from the durable cursor. Upload queue operations reuse prepared SQLite statements, and received batches group updates without copying each document's accumulated updates for every frame.

Sender counters only rise: each is one past the stored counter and never below the current time in microseconds, and dropping the account key keeps them, so the account's other devices never refuse a device whose stored counters restarted as replaying old frames. Once per store, after catch-up, the device compares each document it wrote with the relay's copy (`docs.get`) on the sync worker and publishes, as one update, the structs and deletions the other devices never received; the relay deletes frames a later snapshot covers, so this device's copy can be the only one left. A relay without `docs.get` leaves the comparison to a later connection.

A received frame whose counter is not above the highest one seen from its sender is still applied when it carries structs the stored copy lacks, so a frame that arrived after a later one of its sender, over a local-network link or a relay backlog, is not lost. A copy whose updates wait for one it never received queues no snapshot, because the snapshot's `covers` would let the relay delete the frames that carry the missing update. It writes a request to the account's `sync/repair` document naming the document and each writer's first missing clock, and removes the request once its copy is complete; every device that stores the document answers each request once by publishing its whole stored copy as one update under a new counter, which devices on any build accept; a comparison with the relay's copy can miss what the asking device lacks, because the relay can hold that device's own snapshot claiming the same clocks.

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

**Runtime invariant:** No runtime invariant companion is published because the store rows and the relay frames are the only copies, compared by package tests over the database itself.
