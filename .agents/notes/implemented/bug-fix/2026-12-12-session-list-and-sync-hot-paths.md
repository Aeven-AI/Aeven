# Agent Note: Session-list and sync hot paths do work proportional to the change

Status: implemented

English | [中文](2026-12-12-session-list-and-sync-hot-paths.zh.md)

## Problem

Two source reviews with isolated Node.js measurements found paths that did work proportional to the whole account when one conversation changed, and three defects beside them:

- **List refresh.** `mergeOrderedBaseline` searched the merged list once per following baseline row for each new conversation, cubic in the worst case: 668 ms for 500 new of 1,500 conversations.
- **Unchanged list mutations.** A repeated running status, an older activity time, or the removal of an absent conversation still copied the list, reconciled every row's completion reminder, and published the list: 84–94 ms for 200 such frames at 5,000 conversations.
- **Leaving a shared project.** After the list was read again, each conversation it no longer listed went through `handleSessionRemoved`, one more list scan and reconciliation each.
- **LAN sends.** Every local update was prepared, Base64-encoded, and serialized as JSON before the transport checked for a linked device: 250 ms for 128 frames of 512 KiB with no device linked.
- **Settling stored sessions.** The pass sorted every stored conversation by recency, reading two index entries per comparison, before filtering by scope, and looked up each conversation's workspace by scanning workspace membership.
- **Row cache.** `stableEntry` ignored `createdAt`, `shared`, and `replica`, so a row kept a stale value of all three.
- **LAN dials.** A device always dialed the address mDNS reported while one was known, so a stale discovery entry took every attempt and the advertised routes were never tried.
- **Recall context.** `recallContext` did not count the `\n\n` between messages, so its result could reach three times `queryContextChars`.

## Decision

- [`mergeOrderedBaseline`](../../../../packages/api/session-controller/src/client/ordered-baseline.ts) assigns each new row the nearest following established row in one backward pass, groups the new rows by it in one forward pass, and builds the result in a third, keeping the previous order and row identities.
- In the [session manager](../../../../packages/api/session-controller/src/client/sessions/manager.ts), `applyMutation` returns the same array when the mutation changes nothing, so `recordMutation` neither reconciles nor publishes. `reconcileAfter` observes only the row the mutation names (`observeRunning`), and drops a removed row's reminder state; `syncCompletedNotifications` stays the full pass after a list read. `handleReachChanged` releases the state of the conversations the read dropped (`releaseSession`) and tells their subagents in one pass (`orphanChildren`), without a list mutation per conversation. `stableEntry` also compares `createdAt`, `shared`, and `replica`.
- [`AccountVault.setLanSender`](../../../../packages/sync/sync-yjs/src/vault.ts) takes a `LanSender` with `hasPeers()` and `send()`; the vault prepares no frame while `hasPeers()` is false, and [`LanTransport`](../../../../packages/sync/sync-yjs/src/lan.ts) is that sender. `LanTransport.dial` tries the mDNS address, then each advertised route, one per attempt; a proven link, a new mDNS report, or a changed route list starts again at the mDNS address.
- [`settleStored`](../../../../packages/session/session-sync/src/mirror.ts) filters by scope before sorting and reads each conversation's recency once. It looks a workspace up only for a listed entry that names none while online, and that entry then gains the workspace, so later passes look up none.
- [`recallContext`](../../../../packages/memory/memory-context/src/index.ts) counts each separator against `maxChars`.

## Alternatives considered

**One `sessionHomes()` map per settle pass.** The pass awaits between conversations, and filing changes membership meanwhile, so a map taken at the start can name no workspace for a conversation filed during the pass. Looking up only entries that lack a workspace gives fewer lookups in a steady state and reads current membership.

**Skip encoding only inside `LanTransport.send`.** This leaves frame preparation, which opens and reseals a frame larger than the publish limit, running with no device linked.

**Keep the full reminder pass for non-upsert mutations.** It is correct only because one row changes per mutation; observing that row gives the same result at the cost of one lookup.

## Consequences

- Unchanged frames no longer publish the session list, so a subscriber that relied on a publication per frame no longer receives one; no current subscriber does.
- `setLanSender` callers pass an object; the two vault specs pass one that reports a device linked.
- A device that changed networks reaches its advertised route on the next dial after the stale mDNS address fails, while relay sync carries updates meanwhile.
- Recent-memory recall still reads up to 1,000 traces in ten queries before filtering in [`runtime.ts`](../../../../packages/memory/memory-memos/src/runtime.ts); moving that filter into the query is not done.
- The measurements are microbenchmarks on synthetic data; desktop, browser, and multi-device gains are not measured.
