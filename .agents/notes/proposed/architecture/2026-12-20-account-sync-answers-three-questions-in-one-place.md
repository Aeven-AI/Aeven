# Agent Note: Account sync answers three questions in one place each

Status: proposed

English | [中文](2026-12-20-account-sync-answers-three-questions-in-one-place.zh.md)

## Problem

Every feature that keeps account data on several devices answers three questions. Which of two changes wins? Has everything arrived, so a device may act on what it holds? Which device does a piece of work? Each feature wrote its own answers, and most sync bugs came from two answers that differ. [Work done while devices are apart is kept](../../implemented/bug-fix/2026-12-19-work-done-while-devices-are-apart-is-kept.md) and [Account data states how it synchronizes](../../implemented/architecture/2026-12-19-account-data-states-how-it-synchronizes.md) share part of the answers.

## Proposal

Keep the four transports and their stored formats: chats as append-only streams with leases, documents in Yjs, files in Syncthing, Git projects as checkpoints. Give each question one owner above them, and replace the differing places one system at a time.

| Question | Shared rule | Owner |
| --- | --- | --- |
| Which change wins | A change made after seeing another one replaces it. Of two changes made without seeing each other, the later time wins. A write takes its time from `laterThan`. | `@aeven/sync` |
| Has everything arrived | Account documents: `caughtUp(status)`. A shared folder: `folderSettled(status)`. The files of a chat's last turn: `workspace/session-files-missing`. | `@aeven/sync`, `@aeven/file-sync`, `@aeven/workspace` |
| Which device does it | Work any device can do: a `LeaseHolder`. Work only some devices can do: the first present device of `devicesOf(owner).desktops` that can. | `@aeven/sync`, `@aeven/session-handoff` |

What a document lacks has two meanings: the account has no such entry, or it has not arrived. A Consumer asks `caughtUp` before it acts on the first meaning, and again at each `sync/status` until then. An entry that carries the time of its change needs no such wait, because a later entry that arrives afterwards still wins. A change the person makes is published at once. What changed while a document could not open is kept in `WaitingKeys` with its time.

## Built

Each row was first reproduced by a spec that failed on the earlier code.

| Wrong result | Rule now |
| --- | --- |
| A corrected memory returned to its old text when an older row of the same document arrived first | A received row leaves a change that waits for publication alone, unless another device wrote that row since this device last read the document |
| A deleted project returned, or an earlier name stood, after a rename and a removal on devices that were apart | Project records follow the later time, and a device never writes over a removal it has seen |
| A changed rating or a removed board differed between devices when one clock was ahead | Both take their time from `laterThan` |
| A device that started to sync overruled newer skill switches, standing facts and archive states | Records without a time of change are published once the account's history arrived |
| A project restored from the Trash after a transfer went there again | Retiring a transferred project waits for the account's history |
| Personalization set before sync did not reach other devices | Fields the document lacks are published once the history arrived |
| Ratings given before sync stayed on their device | Opening the document publishes them with their time |
| A settings section jumped back to an earlier change made apart, overruled the account's while its history arrived, was lost when changed before the document opened, or kept its value on other devices after a reset to the defaults | Each section carries its time and follows `writeField`, `keepLaterFields` and `WaitingKeys` |
| A personalization field that waited for sync overruled a later change of another device | The waiting field counts from when it changed |
| A Trash, archive, project, bot, board, rating or capability change made while the document could not open was lost | `WaitingKeys` publishes it when the document opens |
| Of two moves of one project made apart, the one that arrived last stood | A folder descriptor carries the time of the move in the optional field `movedAt`, and the later move stands |
| A file saved on one device counted as not written while a finished listing of another device arrived after it | A finished listing ends only the writes its device had seen |
| A file renamed or deleted in a Git project, or an edit taken back there, returned from a device that still held the earlier state | A device keeps the states it published and compares both copies with the last one they shared |

## Guard against copies

`folderSettled` and `missingFiles`, `devicePresent` and `deviceGone` replaced the copies of their rules. `verify-account-sync` reports a new copy: a read of `catchingUp`, a comparison of `needFiles` with `failedFiles`, or arithmetic on `seenAt` outside their owners. It does not judge a comparison of a sync state with `disabled` or `starting`, which Consumers of files and leases use to ask whether the device exchanges anything at all.

## Alternatives considered

- **One engine for everything.** It needs a data migration and gives up what each transport does well. None of the wrong results came from a transport.
- **Every store on `AccountRecords` at once.** Recordings carry audio, personalization merges per field, and projects span several maps. The class would need options that only one store uses.
- **`updated_at` to settle two edits of one memory.** A person's edit does not set it: `traces` has no such column, the other tables stamp `edited_at`, and creating a new embedding sets `updated_at`. Two edits of one memory made apart stay settled by the Yjs writer id.
- **Times from the relay.** A change made offline has none until it is sent, and the time of sending is the mistake this note removes.

## Acceptance criteria

- Each remaining step starts with a spec that fails before it, and the copies that its function replaces are gone.
- A device on the build before a step and one on the build after it exchange every store without an error.
- No step changes a stored format in a way that needs a migration.

## Risks

- A clock that is far ahead still wins between changes made apart. The rule then picks the wrong one, but the same one on every device, and the next change made after seeing it stands.
- A change that waited for its document is compared by this device's clock alone. If it replaced an entry from a device whose clock is ahead by more than the time between the two, that entry stands.
- A device that never reaches the relay publishes no records without a time. It has no device to publish them for.
- A device on an earlier build still writes without these rules, so a wrong result can recur until every device is updated.
