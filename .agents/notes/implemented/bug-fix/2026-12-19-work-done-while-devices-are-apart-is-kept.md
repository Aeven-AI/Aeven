# Agent Note: Work done while devices are apart is kept

Status: implemented

English | [中文](2026-12-19-work-done-while-devices-are-apart-is-kept.zh.md)

## Problem

[Account stores state how they synchronize](../architecture/2026-12-19-account-data-states-how-it-synchronizes.md), but that gate does not cover what happens when two devices change something while they cannot hear each other, when the user has sync off, or when a device works on a copy without its packages. A review of those cases found losses in every transport:

- Yjs keeps one of two concurrent map entries by writer id, not by time, so an older change could win. A document did not open while sync was off, so changes made then were lost.
- The Trash of a device that had been off erased items another device had restored.
- Uncommitted work of two devices in one repository went to a stash, where nobody looked for it.
- A folder-synced project that gained a `.git` folder was taken by Git sync too, and the two undid each other.
- An app made on one device could not be built on another, published an earlier build, or counted as changed at once.
- A chat moved from a device that was behind lost the turns of the others; prompts waiting for the old chat, a rename on a rejected history, and an erasure made with sync off were dropped.
- Created chose an app's page by a rule of its own and opened a build copy that has no published site.
- A chat reached another device seconds before the files its last turn changed. A turn there edited the older file, a publish put the version before the change online, and opening the app said it was not available.
- In a Git project, a second change reached the other devices' transport seconds after its announcement, when a turn there had given up waiting and ran on the older files. A device that only showed the project kept the older files until a turn ran there.
- Each handover in a Git project left an entry in the user's `git stash`, and an editor holding the index lock stopped one halfway, with the work tree set back.
- With sync off, a message could not be sent at all: the chat's event stream refused what its documents accepted.
- A page whose request for its site failed once showed without its Publish button, and a pane opened while the app restarted kept its error, until the window was left and entered again.

## Decision

Each change carries the time it was made, later than the one it replaces, and the device whose later change lost writes it again (`laterThan`, `keepLaterWrites`). A document opens whenever this device holds the account key, and a change it cannot take yet is remembered across restarts.

An operation that destroys a copy, such as emptying the Trash or moving a chat, first requires this device to have caught up with the account. When it cannot, the Trash waits and the move is refused.

One transport owns a folder. File sync keeps the folder it has even after `git init`. Git sync combines the uncommitted work of two devices; where both changed the same lines, the later version of the file stays and the earlier one is kept in a Git stash.

The device that can do the work does it: a Host with an older build asks the desktop holding the folder to publish, and a desktop installs the packages of an app it received.

Created and the chat call one function, `previewPage`, to name an app's page.

The device that ran a turn states the versions of the files it left in `file-sync/turns`, and another device waits for those versions before its first tool call in the chat, before a publish, and before it answers that a file is missing (`workspace/session-files-missing`). Waiting for exact versions, not for an idle folder, keeps the wait to the time the files take.

In a Git project the same wait covers the work-state checkpoint. The device writes it a second after the turn, has the transport read it before announcing it, and the other devices bring it in as it arrives. Changes the checkpoint already holds are replaced and kept once under `refs/aeven/replaced`, and a command that another program's index lock refuses is tried again. A stash that crashed leaves its own index locked under its process id; confined commands get the same id every time, so one such lock stopped every later handover on the cloud Host, and is now deleted. A confined copy into a transfer folder keeps the modes of the work tree and belongs to the jail's user, so a private file could not be sent, and a directory without group write stopped the next checkpoint and the account's start after a restart; the jail's user now opens what it copied, and a refused deletion opens the folder and tries again. The user's ignore patterns also applied to transfer folders, so a `.tmp` folder the checkpoint named never arrived; transfer folders are now shared as `exact` and ignore nothing. A device that starts again clears its transfer folders and the transport's record of them, so the transport fetches files it had removed back from the receivers; the cloud Host copied the whole folder and kept a renamed file under both names, and now copies only the files the checkpoint names. It makes their directories first: GNU `cp --parents --update=none` fails for a file that is already there once it has made a directory itself.

A project kept inside the Æven folder was shared twice: with that folder and as a folder of its own. Each folder took what the other had just written for a change made on this device, so a rename or a deletion soon after a change lost to it: the old file came back on the device that renamed it, and conflict copies appeared. Such a project now travels with the Æven folder alone, at the same place on every device. A shared project needs a folder of its own, because other people's devices do not have the Æven folder; of the owner's devices only one keeps it inside.

A shared folder inside another one also stopped both from being watched. On macOS Syncthing 2 stops noticing changes in both once the inner one's watch ends, which every change of its configuration does, and reports no error: files changed outside Æven then waited for the hourly rescan. Only the outer folder watches now, and the provider scans in the inner one the paths the outer one reports there.

Descriptors travel in documents and arrive before the files they describe, while the folder still reports that it is up to date. A device therefore takes neither silence for completeness nor an unknown place for its own move: a workspace is complete once the marker of the device that made it arrived, a checkpoint once everything it names is here, and a place this device never had the workspace at is another device's move, waited for. A device without an Æven folder changes no descriptor.

What another device names is checked as foreign input: a checkpoint's paths reach `.git` under none of the names a file system knows it by, and a Host serving many accounts follows no symbolic link inside an account's folder.

A stored document is compared with the same rule when it opens (`keepLaterEntries`), because a change can arrive while the document is closed, and compaction keeps the content of an entry until a write that saw it replaces it. Only writes made without seeing each other are compared by time; a write that saw the other one stands.

Git sync knows its own stash entry by its commit, never by its position, so it neither drops nor applies an entry of the person. Going back removes only files the checkpoint added. Members of a shared project on one Host share one work tree, so arrivals are queued by repository and turns and applies by work tree path. While this device has not joined a project's scope, the project's data travels nowhere, rather than in the member's own account. Erasing an account ends the sharing of its folder before it deletes a file, so the deletion reaches no other device.

A claim on a chat's history sends its first event in a batch of its own. Every build then accepts the turn whole or drops it whole, while a stricter acceptance rule would make devices on different builds read one stream differently. A device continues the claim it already sent instead of opening a second one, and publishes a rejected turn again under a new claim when it still continues the history. A rename or model change left at the end of a log is published under the runner lease, so it never takes the head from a turn running elsewhere. Every publication raises the position the chat's index entry names, and an entry that lost a later position to a concurrent one gets it back. A chat mirror that fails to start is closed and started again.

What a chat writes waits in the outbox while sync is off, as its documents do. The Files pane asks again for a site whose request failed, loads once the app answers, and says in plain words when the app cannot be reached.

## Alternatives considered

- **Order changes by Yjs clocks alone:** the order is the same on every device but says nothing about which change the person made last.
- **Let a move proceed while offline and repair it later:** the erased source is the only copy of another device's turns, so nothing remains to repair it from.
- **Copy packages and builds between devices:** they differ by system and dominate the folder's size.
- **Ignore the project's directory in the Æven folder:** the cloud's copy in the Æven folder, which chats and Created read, would stay at an old version, and deleted files would return from it once the project was closed.

## Consequences

A chat cannot move to another workspace while the device is offline, unless the account has only that device. A device on an earlier build still keeps the entry Yjs chose until an updated device writes the later one again. Times come from device clocks, so a change made by a device whose clock is ahead stands over an unseen change made shortly after it.
