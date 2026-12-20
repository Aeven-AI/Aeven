# Agent Note: A change that lost is not missing

Status: implemented

English | [中文](2026-12-20-a-change-that-lost-is-not-missing.zh.md)

## Problem

Deleting the same conversation on two devices at once could stop the account from publishing any app. Each device's [mark](../../../../packages/sync/file-sync-syncthing/README.md) names the files it changed with their versions, and a publish waits until this device holds them. Syncthing keeps one of two simultaneous changes to a file, also when both are deletions, and the version of the other one never reaches any device. `holds` compared versions only, so it stayed false on every device, and each publish waited its full limit and ended in a timeout, whichever app it was for. A file a device made and deleted at once, such as the temporary file of an atomic save, did the same: Syncthing records no deletion of a file a device never had, so the other devices went on without any version of it.

## Decision

`holds` also counts a file as held when its version here and the marked one were made apart, the version here is the one the folder agreed on, and this device has received the marking device's index up to the mark. The marked version was then known here and lost. A file that is deleted in the folder and absent here is judged by the version the folder agreed on. A file that is merely older, absent, or still to be replaced remains missing.

## Alternatives considered

**Treating any two versions made apart as settled** was rejected: before the other device's index arrives, its change may still win. **Ignoring deleted files in a mark** was rejected: the same happens to two simultaneous edits, and a publish must not include a file another device deleted.

## Consequences

Asking about such a file costs one more request to the local Syncthing, the folder status, at most once per question. Of two simultaneous edits, the one that lost stays beside the file as Syncthing's conflict copy, as before.
