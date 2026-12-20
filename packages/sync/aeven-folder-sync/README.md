---
description: "The account's Aeven folder: where Aeven keeps the files it makes for the user, the same on every device through file sync."
kind: "package-reference"
---

# @aeven/aeven-folder-sync

English | [中文](README.zh.md)

## Summary

The `ctx.aevenFolder` service owns the Aeven folder: the directory where Aeven keeps the files it makes for the user, such as decks, CVs, films and their previews. The desktop app sets it to `~/Documents/Aeven` and lets every session write there without asking, through the sandbox policy's `writableRoots`.

Without `perAccount` the folder belongs to one account of the device: the first to attach records itself in the folder's `.aeven-account` file, and the device's other accounts get no Aeven folder there, so one account's files never travel with another's.

When account sync and file sync run, each device shares its Aeven folder under one folder id derived from the account (`aevenFolderId`), so the account's devices and the encrypted file cloud copy join the same folder without coordinating. Each device also records the absolute path of its folder in the account's `aeven-folder/paths` document. `localPath(owner, path)` maps a path any device of the account wrote inside its Aeven folder to the same file here; the `/api/workspace-file` route uses it, so an image a reply on one Mac shows opens on the account's other devices. With `perAccount`, each account keeps its own folder at `<path>/<account>`, for a Host serving several accounts. A folder file sync did not take, such as one attached before file sync started, is shared as soon as file sync starts or on the account's next `sync/status`. Erasing a purged account ends file sync of the folder, and of every folder shared on its own inside it, before any file is deleted, so no deletion reaches the person's other devices; while file sync refuses, the files stay. The folder is then free for another account of the device.

| Config | Default | Meaning |
|---|---|---|
| `path` | required | Absolute directory of the Aeven folder on this device |
| `perAccount` | `false` | Each account keeps its own folder at `<path>/<account>`; otherwise `path` belongs to the first account that attaches |
| `announcePeer` | `false` | List this device as the account's hosted peer in `file-sync/peers` and share with the devices listed there that the account still has, read again on every `sync/devices`, while it holds the account key; for a Host without workspace file sync. A failed announcement, such as one whose peer id read failed, is tried again on the account's next `sync/status`, as a failed opening of the paths document is |
| `advertise` | `true` | Name the folder in the model's runtime context; a Host whose sessions see only a subfolder of it sets `false` |
| `legacyChats` | none | This device's former folder of chats without a workspace. The top-level entries the account's own Sessions name by a path inside them are copied once into the Aeven folder's `chats/`, in the background after `legacyCopyDelayMs`, one at a time, never replacing a file and leaving out tooling folders such as `node_modules` and `.git`; the originals stay. An entry a Session of another account on this device also names is not copied, nor is one no Session of the account names. A marker file in the folder makes the copy run once. The path is published with the Aeven folder's, so every device maps a path into it to the same place in its own `chats/`; a path in a user folder's `.aeven/chats`, the default of earlier builds, maps there as soon as the copy exists, before the published path arrives. |
| `legacyCopyDelayMs` | `120000` | How long after the folder is first shared the copy of `legacyChats` starts |
| `storage` | none | Storage management for the account's folder, offered while set (`storageOffered`): `storage(owner)` lists the removable folders with their sizes and the account's trash, `trashFolders`, `restoreTrashed`, and `deleteTrashed` change them. Removable are copies in `.aeven-projects` of workspaces the registry no longer lists or has bound elsewhere and is not syncing (a copy of a listed workspace bound nowhere stays, because a Consumer fills a copy before it binds it), and directories named in `versionFolders` or `packageFolders` wherever they lie, outside `node_modules`, `.git`, and `.transfer`, never through a link; a folder this Host's user cannot list, such as a `mkdtemp` folder a command in the account's jail made with mode 0700, counts as holding nothing. Trashed folders move to `<trashPath>/<account>`, outside the folder, beside a record of where they came from; across file systems a folder is copied, then removed, and when removing it fails part way the trash keeps the whole copy and the trash call fails; a restore puts a folder back, numbered when its place is taken again. An entry is deleted `trashDays` (default 30) after it was trashed, by a pass every `sweepMs` (default six hours) and before each listing. Operations of one account run one at a time; each reads the folder and the trash once, returns the storage it leaves, and sizes folders with at most `readConcurrency` (default 16) reads in flight. Aeven Cloud sets it for Settings → Sync → Files → Manage storage |

## Table of Contents

- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="model-experience"></a>
## Model Experience

### Runtime context, while `advertise` is true

#### What the model sees

One runtime context entry, `aeven-folder`, after the sandbox policy, with the folder's absolute path for the session's account in place of `<path>`. It names the folder that syncs; files the model makes go in the session workspace, which is inside this folder for a conversation without a folder of its own.

##### Verbatim text for this field

```markdown
Aeven folder: "<path>". Every device of their account and Aeven Web receive what it holds. Save the files you make for the user in the session workspace, one folder per piece of work, unless they name another place.
```

#### Token effect

A fixed line of about 45 tokens plus the path, on every request.

#### KV Cache effect

Prefix-stable: the line is the same on every request of a session.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Only named entries of a former chats folder are copied** — an entry another account's chat names, or that no chat of the account names, such as a file a chat wrote by a relative name, stays reachable only on its device.
- **A folder holding one this Host cannot list may not move to the trash.** On a Host whose trash lies on another file system, the move copies the folder, and the copy fails on the folder it cannot read; the folder then stays where it was.
- **Paths map by folder prefix only.** A path that reaches the folder through a symbolic link or another spelling on the writing device does not map to the copy here.
- **Shared with the file sync group** — the limits of file sync are listed once in the [group README](../README.md#known-limitations-and-deferred-work).

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The design is in the [synced Aeven folder Agent Note](../../../.agents/notes/implemented/feature/2026-11-16-synced-aeven-folder.md).

</details>

**Runtime invariant:** No runtime invariant companion is published because the folder and its published path are written by this device alone, and file sync owns every value a listener could compare.
