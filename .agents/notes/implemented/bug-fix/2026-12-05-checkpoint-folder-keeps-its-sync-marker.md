# Agent Note: A republished checkpoint keeps its transfer folder, and a stalled handoff wait ends early

Status: implemented

English | [中文](2026-12-05-checkpoint-folder-keeps-its-sync-marker.zh.md)

## Problem

The first turn of a hosted conversation in a repository workspace started 60 s late for the third time. The session log shows `turn/start` at 15:43:09 and the first `step/start` at 15:44:09; the model call itself took 1.4 s. `WorkState.apply` in `@aeven/workspace-git-sync` had found a newer checkpoint with work from the user's desktop, which was connected, and waited `handoffWaitMs` (60 s) for its transfer folder.

The desktop never sent it. Its Syncthing reported the checkpoint folder in `error: folder marker missing` since 15:42:23, the second the desktop rewrote that checkpoint. `WorkState.checkpointNow` replaced a checkpoint by removing the transfer folder and renaming a staging folder into its place. That also removed `.stfolder`, the marker Syncthing keeps in every folder it shares, and Syncthing stops scanning and sending a folder whose marker is gone. `share` returns early for a folder it already shares, so nothing wrote the marker again. The first checkpoint of a Host run travelled; every later one for the same workspace did not, until the Host restarted.

The two earlier fixes ([turn-start handoff wait](2026-11-06-turn-start-handoff-wait-and-motion-linux-arm64.md), [offline devices](2026-11-28-handoff-wait-skips-offline-devices.md)) each removed one reason a checkpoint does not arrive. The wait itself still ran its full length whenever a connected device sent nothing.

## Decision

- `checkpointNow` keeps the transfer folder and replaces only the checkpoint's own entries: it removes `checkpoint.json`, `changes.diff`, `commits.bundle` and `untracked`, moves the new ones in from the staging folder by name, and writes `checkpoint.json` last. Entries the file transport keeps in the folder stay.
- `untilFolder` takes an optional `stallMs` and resolves false once the folder's status has not changed for that long. `WorkState.apply` passes the new `handoffStallMs` (default 10 s). A transfer under way keeps changing the folder's status, so it still gets up to `handoffWaitMs`; a wait for a checkpoint the other device is not sending ends after `handoffStallMs`.

## Alternatives considered

- **Write the marker again after the rename.** Rejected: the marker's name belongs to the Syncthing provider, and `@aeven/workspace-git-sync` reaches the transport only through `ctx.fileSync`.
- **Shorten `handoffWaitMs`.** Rejected as on 2026-11-28: it cuts off transfers from connected devices that need longer.
- **Start the turn without waiting and apply the checkpoint when it arrives.** Rejected: applying stashes and moves the work tree, which a running turn's tools read and write.

## Consequences

A checkpoint written again in the same Host run reaches the account's other devices, so the turn that continues the work waits only as long as the transfer takes. When a connected device sends nothing for another reason, the first turn starts after `handoffStallMs` instead of `handoffWaitMs`, the Host logs the miss once, and later turns do not wait for that checkpoint. A folder whose marker an older build removed is shared again, with its marker, at the next Host start. A receiver that sees no status change for `handoffStallMs` while the publishing device is still scanning a large checkpoint runs the turn without it, and the next turn applies it.
