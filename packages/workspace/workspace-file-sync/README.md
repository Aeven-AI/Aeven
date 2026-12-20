---
description: "File sync Consumer for workspaces: folder workspaces follow the account to its other devices."
kind: "package-reference"
---

# @aeven/workspace-file-sync

English | [中文](README.zh.md)

## Summary

A folder workspace opened on one device of an account syncs as one `ctx.fileSync` folder with the account's other devices. Each device publishes its file transport peer id in the account's `file-sync/peers` document, and shares folders with exactly the devices `ctx.sync` lists whose peer id is known. Each folder workspace's folder id, size, and location hint (its directory relative to the home directory) travel in `file-sync/folders`. A device that receives the workspace without a directory gives it one without asking: the hint under its own home directory when that directory does not exist or is empty, otherwise the workspace title under `root`, numbered when taken; it downloads at once when the download leaves `minFreeDiskRatio` of the disk free, a reserve capped at `maxFreeDiskBytes` (10 GiB by default) however large the disk, and otherwise reports the `disk` failure. A Git work tree publishes no folder; [`@aeven/workspace-git-sync`](../workspace-git-sync/README.md) carries repositories. A folder that already syncs and becomes a Git work tree later keeps syncing as a folder, because the account's other devices hold it without a `.git`, and Git sync leaves every workspace described here alone. A description another device withdrew is not written again. A workspace whose folder fails, such as one on a disconnected drive, reports `failed` with the `folder` reason and is tried again on the next pass; the other workspaces sync on. A folder whose workspace left the device stops syncing and keeps its files, and so does one the workspace no longer syncs as, such as its account folder after it became a shared project's. The design is in the [workspace file sync Agent Note](../../../.agents/notes/proposed/architecture/2026-11-03-workspace-file-sync.md). Each folder's transport status becomes its workspace's file status: `syncing` with the share already here until the folder first holds every file, `syncing` without progress while later changes arrive, `waiting` while no device that holds the files is reachable, and `failed` with the `folder` reason when the transport reports an error; a complete folder that is only being scanned stays current. A folder counts as complete once it holds at least as many files as its descriptor records, after the device that described it counted the folder and marked the descriptor counted, or when this device described it; until that count, a device that received nothing reports `waiting`, even for an empty folder; a marker under `completeDirectory` keeps that across restarts, and only a complete folder records its size, so an empty folder that has not reached a peer yet never shrinks the descriptor.

A workspace inside the account's Aeven folder shares no folder of its own: its descriptor names its place there (`within`), the Aeven folder carries its files, and every device binds it at that place, a Host serving many accounts included. Its file status and conflicts come from the Aeven folder. A workspace an earlier version shared there as a folder of its own keeps that folder until it was current with a connected device for `carryAfterMs` without a break; a Host's copy in `.aeven-projects` then stays where it is, unused. It counts as complete once the marker another device wrote arrived with its files. A workspace moved inside the Aeven folder is followed by the other devices once its files are at the new place, and one moved out of it syncs as a folder of its own again; each device remembers the place it last had the workspace at, which tells its own move from another device's. An account whose Aeven folder another account of the device owns gets no files for it and sees `failed` with the `folder` reason, and leaves the descriptor as it is. A Host serving many accounts refuses a place that leads through a symbolic link with the same reason, since the link may name another account's files. A shared project does travel through a folder of its own, so of the owner's devices only the first, the descriptor's `keeper`, keeps it inside the Aeven folder; the others move theirs to `root`, and a member's device never places one there.

A workspace that the account's `workspace/shared-projects` document links to a shared project syncs in the project's sync scope instead. A device shares a linked folder only for an account that `ctx.sync.projectMembers` lists as syncing the project there, and each such device publishes its peer id with its member account in the project's `file-sync/peers`. The folder travels to and from the devices of the members the project's `project/members` document lists. Only the project's owner describes the folder in the project's `file-sync/folders`, keyed by project id, keeping the folder id it synced with between the owner's devices; a member's device shares nothing until that descriptor arrives, nor while its workspace's link has no scope because none of the member's devices holds the project key yet. Shared folders carry no workspace marker, because each member's workspace has its own id. A Host serving many accounts keeps one copy of each project's folder, `<managedRoot>/.projects/<project id>`, and binds every member account's linked workspace there; a workspace that sits elsewhere is first copied into the project folder while it holds no files beyond the transport's metadata, leaving out an installed `node_modules` but keeping one that is a link, such as an app's link to the Host's shared app template, and its old folder stays where it was. The copy is staged beside the project folder and each top-level entry moves in whole, one copy per project folder at a time; `<project id>.seeding` names the source while entries move, and a later pass finishes an interrupted copy from that source, or from the workspace's folder once that source is gone, without replacing an entry already moved. A work-tree workspace is not moved. The folder reports its status to every member workspace bound to it and stays shared until the last of them leaves this Host. A project's folders pause on a device, which the transport keys by the project's scope, while every member account bound to them there paused file sync; one member's pause leaves the copy syncing for the others. When the last member account on this device leaves a project (`sync/project-left`), the service closes the project's documents and stops sharing its folder, whose files stay; a rejoin opens the documents afresh. A change in a project's scope reconciles only the open accounts that link a workspace to it, which the service indexes as each account's links change.

Each shared folder gets a `.aeven-workspace` marker, and a received workspace binds a marked copy at a placement candidate instead of downloading it again. While a folder's first download runs, a read of a file that has not arrived moves it to the front of the queue and waits up to `readWaitMs`, and `bash`, `pwsh`, `grep`, and `glob` wait up to `gateWaitMs`. Once a folder arrived, a read of a file another device changed since, and those tools while any announced change is missing, wait up to `staleWaitMs` for the newer version; what a wait did not bring is not waited for again until more arrives. A call that ran before the files arrived gets a note in its result. Neither waits while no device the folder travels to is connected. Files the agent reads or writes are scanned at once, gathered for `scanDelayMs`. A first download above `batteryDeferBytes` reports `paused` on battery and starts when the computer is plugged in. A current folder with conflicting versions reports `conflict` with their count, listed again at most every `conflictScanMs`; a listing that fails keeps the last count. The compare view reads the two versions of up to `conflictReadConcurrency` files at once, each up to `conflictTextMaxBytes`. A folder with a folder with files this computer cannot store reports `failed` with `unstorable`.

A conversation reaches another device before its files do. The device that runs a turn which may change files therefore states it in the `file-sync/turns` document of the folder's account or shared project, and once the turn ended it lists the versions of the files it left; a change in the Files pane is stated the same way, before the save answers. Another device waits up to `turnWaitMs` for those versions before the conversation's first tool call of a turn there, and answers `workspace/session-files-missing` for a Consumer that is about to use the files, such as a publish or a read of a file that is not here yet. It does not wait while the device that has them is not connected, nor again for what a wait did not bring, unless that device was not connected during the wait and is now. This covers every shared folder, the Aeven folder of conversations without a workspace included. The document keeps the `turnsKept` conversations used last.

A Host serving many accounts sets `managedRoot`. Every folder workspace of the account then arrives unasked, whatever its size, so its files are on that Host while the account's other devices are off; a session's turn there, or a reader there that asks for a session's files through `workspace/session-files-wanted`, such as the explorer of a client following it, or for the workspace itself through `workspace/files-wanted`, runs the pass that brings one that has not arrived yet. It lands in the account's `<managedRoot>/<owner>/.aeven-projects/<workspace id>`, without a search for an existing copy; reads wait for the files they need as on any device. Conflicts list their paths without either version's text, since that text lies in files an account's commands can write. Keeping one version runs `mv` or `rm` in the account's jail through the `sandbox` and `subprocess` capabilities, which end a stopped command after `stopGraceMs`.

## Table of Contents

- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="model-experience"></a>
## Model Experience

None, as the workspace files reach a model only through the file tools that already read the workspace directory.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Shared with the file sync group** — the limits of file sync are listed once in the [account sync group README](../../sync/README.md#known-limitations-and-deferred-work).

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>

**Runtime invariant:** No runtime invariant companion is published because the synced documents and the provider's folders are reconciled on every change rather than observed independently.
