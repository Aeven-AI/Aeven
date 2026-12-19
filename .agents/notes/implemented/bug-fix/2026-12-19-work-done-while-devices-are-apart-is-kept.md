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

## Decision

Each change carries the time it was made, later than the one it replaces, and the device whose later change lost writes it again (`laterThan`, `keepLaterWrites`). A document opens whenever this device holds the account key, and a change it cannot take yet is remembered across restarts.

An operation that destroys a copy, such as emptying the Trash or moving a chat, first requires this device to have caught up with the account. When it cannot, the Trash waits and the move is refused.

One transport owns a folder. File sync keeps the folder it has even after `git init`. Git sync combines the uncommitted work of two devices; where both changed the same lines, the later version of the file stays and the earlier one is kept in a Git stash.

The device that can do the work does it: a Host with an older build asks the desktop holding the folder to publish, and a desktop installs the packages of an app it received.

Created and the chat call one function, `previewPage`, to name an app's page.

## Alternatives considered

- **Order changes by Yjs clocks alone:** the order is the same on every device but says nothing about which change the person made last.
- **Let a move proceed while offline and repair it later:** the erased source is the only copy of another device's turns, so nothing remains to repair it from.
- **Copy packages and builds between devices:** they differ by system and dominate the folder's size.

## Consequences

A chat cannot move to another workspace while the device is offline, unless the account has only that device. A device on an earlier build still keeps the entry Yjs chose until an updated device writes the later one again. Times come from device clocks, so a change made by a device whose clock is ahead stands over an unseen change made shortly after it.
