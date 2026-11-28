# Agent Note: A turn does not wait for the work of a device that is not connected

Status: implemented

English | [中文](2026-11-28-handoff-wait-skips-offline-devices.zh.md)

## Problem

The first turn of a hosted conversation in a repository workspace started 60 s late. The session log shows `turn/start` at 12:48:54 and the first `step/start` at 12:49:54, and the Host logged `the work from another device did not arrive in time` at 12:49:54. `WorkState.apply` in `@aeven/workspace-git-sync` had found a newer checkpoint with work from the user's desktop and waited `handoffWaitMs` (60 s) for its transfer folder. The desktop application was closed: the Host's Syncthing reported no connection to that peer, so the folder could not arrive. The same warning appears five times in the hosted log since 2026-11-23. The record of a wait that ran out lives in memory, so the first turn in that workspace after each Host restart waited again.

## Decision

`ctx.fileSync` gains `connected(peer)`, which answers whether this device holds a transport connection to a peer now. The Syncthing provider reads `/rest/system/connections` and answers false while its process is not running. `WorkState.apply` reads it for the checkpoint's peer before it shares the incoming folder, because sharing a folder with a connected peer restarts Syncthing's connection to it. When the peer is not connected, the turn checks once whether the folder already holds the checkpoint and runs without waiting. The folder stays shared, so the checkpoint arrives in the background once the device connects. The checkpoint is not recorded as missed, so the first turn after the device connects waits up to `handoffWaitMs` as before.

`@aeven/workspace-file-sync` had the same wait in two places: `bash`, `grep`, and `glob` waited `gateWaitMs` (60 s) on every call while a folder's first download was unfinished, and a read of a file that had not arrived waited `readWaitMs` (30 s). `ctx.fileSync` gains `reachable(folder)`, which answers whether any device the folder travels to, the file cloud included, is connected, and both waits are skipped while none is. The tree-tool call still gets its note that files are arriving.

## Alternatives considered

- **Shorten `handoffWaitMs` on the hosted Host.** Rejected: it delays every such turn by the shorter time and cuts off transfers from connected devices that need longer.
- **Persist the missed record across restarts.** Rejected: it removes the repeat after a restart and keeps the first 60 s wait for an offline device.
- **Read device presence from `@aeven/session-sync`.** Rejected: presence is a 150 s window over a stamp written every 60 s, so a device that quit without a clean shutdown counts as present for minutes, and the transport connection is the fact the transfer depends on.

## Consequences

A turn in a workspace whose newest checkpoint comes from an offline device starts at once and works on the tree this device holds; the checkpoint applies on the first turn after that device is connected and the folder has arrived. During the seconds after a Host start in which Syncthing has not yet connected to an online device, a turn also runs without waiting and the next turn applies the checkpoint. `tests/handoff.spec.ts` covers the offline, connected, and reconnected cases, `workspace-file-sync/tests/waits.spec.ts` the two file waits, and `file-sync-syncthing/tests/rest.spec.ts` the connection listing.
