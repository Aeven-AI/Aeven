# Agent Note: Key restarts, workspace filing, and New Session selection settle in order

Status: implemented

English | [中文](2026-12-12-key-restart-filing-and-navigation-races.zh.md)

## Problem

A source review with isolated reproductions found three ordering defects and one quadratic path:

- **Relay cursor after a key change.** When the account key changed, `AccountVault.restart` reset the received position, and the store dropped its relay cursor. A batch the sync worker was still opening under the earlier key then stored its frames and set the cursor back to the earlier position (713 after a reset to 0), so the next catch-up started past frames of the new store.
- **Pending filing lost on failure.** `WorkspaceRegistry.fileSession` removed a session from its pending map before attaching it, so a failed attach left the session neither filed nor pending.
- **Filing an imported history.** Session sync filed each imported conversation with its own call: a membership scan, a validation, and a workspace write that re-checks every member, quadratic in the history (12.5 million membership checks for 5,000 conversations).
- **Out-of-order New Session.** Two New Session requests that answered in the reverse order left the earlier one selected; a delete or Trash move of the open chat could also start its replacement chat after the reader had opened another.

## Decision

- [`AccountVault`](../../../../packages/sync/sync-yjs/src/vault.ts) counts restarts; `applyFrames` stores nothing, and moves no cursor, when a restart happened while the worker opened its frames.
- [`WorkspaceRegistry.fileSessions(requests)`](../../../../packages/workspace/workspace/src/index.ts) replaces `fileSession`. It records the headers, reads every workspace's members once, groups the sessions by target workspace, and attaches each group with [`WorkspaceEntity.attachSessions`](../../../../packages/workspace/workspace/src/entity.ts) in one write, in the given order, so the last given ends first as before. A session leaves the pending map only once its workspace holds it; one its workspace refuses is logged and the others still join. The late-filing pass files every pending session in one call.
- [`SessionFiling`](../../../../packages/session/session-sync/src/mirror.ts) declares `fileSessions`, and an import pass files every unfiled conversation in one request.
- The `ui-workspace` [navigation service](../../../../packages/client/ui-workspace/src/client/navigation.ts) counts New Session requests. A created Session is selected only when no later New Session was requested and the reader did not open another Session meanwhile; a delete, Trash move, or workspace Trash starts a replacement chat only under the same condition.

## Alternatives considered

**Keep `fileSession` beside `fileSessions`.** Two entry points would keep two copies of the pending-map rules; a single session is a one-element request.

**Recompute membership incrementally inside `WorkspaceEntity.mutate`.** The write re-checks every member against its directory by design; batching keeps that check and runs it once per workspace and pass.

**Compare only the request counter in navigation.** It would still let a New Session answer replace a chat the reader opened from the sidebar meanwhile.

## Consequences

- A storage failure while attaching a batch leaves the whole batch pending for the next pass, instead of only the failing session.
- A session the target workspace refuses is reported in the Host log by the workspace registry rather than by session sync.
- Navigation that changes the selection outside that service, such as an address the reader typed, counts as opening another Session.
- The reproductions are isolated unit-level runs; a live key change on two devices was not exercised.
