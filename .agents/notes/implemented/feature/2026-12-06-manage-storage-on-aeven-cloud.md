# Agent Note: Manage storage on Æven Cloud

Status: implemented

English | [中文](2026-12-06-manage-storage-on-aeven-cloud.zh.md)

## Problem

On 2026-12-06 one account's folder on Aeven Cloud held 4.4 GB, of which about 1.5 GB sat in folders no file view shows: 875 MB of workspace copies in `.aeven-projects`, one of them a copy the registry no longer pointed to; 421 MB of Syncthing's old versions in `.stversions`; and 250 MB of packages and caches the agent installed under `chats/.local` and `chats/.cache`. File sync carries none of them, so they exist only on the Host, where they count toward the account folder's disk quota. The owner asked for a way to see and remove them that can be undone.

## Decision

- **Manage storage in Files settings, cloud copy only.** Settings → Sync → Files shows **Manage storage** while `filesSettings` reports `storage`, which only Aeven Cloud does: its `aeven-folder-sync` row sets `storage`. A desktop's Aeven folder is the user's own, so a desktop offers none.
- **Every removable folder with its size, grouped.** The dialog lists old file versions, packages and caches, and unused project copies, each folder with its size and a checkbox, all checked; **Move to Trash** moves the checked ones.
- **A trash per account outside the folder.** A trashed folder moves to `<trashPath>/<account>/<entry id>/item` beside an `entry.json` record of where it came from. On Aeven Cloud the account folders are a separate file system with a project quota, so the move is a copy and the trash does not count toward the quota; file sync never sees it, and no session's jail mounts it.
- **The trash empties on request or a month after.** The Trash view restores or deletes each folder and empties the whole trash; an entry is deleted 30 days after it went in, by a pass every six hours and before each listing.
- **Unused copies by the registry, never by age.** A copy goes when the registry no longer lists its workspace, or when its workspace is bound to another directory and is not syncing. A copy of a listed workspace bound nowhere stays, because Git sync clones into a placed copy before it binds it.
- **Ids are checked against a fresh listing.** `changeStorage` moves only folders the listing names at that moment and restores only entries the trash lists, so a reader cannot name another path.

## Alternatives considered

- **A Clean workspace button that deletes at once.** The first version did this; the owner replaced it with the list and the trash so a removal can be undone.
- **The platform trash.** Aeven Cloud has no trash a reader can restore from in the app.
- **Manage the cloud copy from the desktop as well.** No Client of a desktop Host has a channel to Aeven Cloud's Workspace Controller; the row shows where the Host is Aeven Cloud, which is Æven Web.

## Consequences

Moving a large folder to the trash or back copies it, which takes as long as the copy. A restore the quota refuses removes its partial copy and leaves the folder in the trash. A restored folder whose place was taken again, for example a cache the agent rebuilt, comes back numbered. `.npmcache` is not in the default sync ignores, so trashing one also removes it on the account's desktops.

## Verification

Typecheck of `aeven-folder-sync`, `api-workspace-controller` (Host and Client faces), and `client-ui-workspace`; `verify-typert`; a scratch run of the listing, trash, restore, and expiry against a folder laid out like an account's.
