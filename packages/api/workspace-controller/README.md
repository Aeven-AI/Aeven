---
description: "Host and Client workspace control: mutate workspace navigation and follow its complete projection."
kind: "package-reference"
---
# Workspace Controller

English | [中文](README.zh.md)

## Summary

`@aeven/api-workspace-controller` owns the Host `ctx.workspaceController` service and the generated Client `ctx.remote.workspace` namespace. Its Remote methods create, rename, remove, reorder, trash, and restore Workspaces, reorder Sessions within a Workspace, archive Sessions from Workspace navigation, and follow the complete Workspace projection. Use it through API Gateway when a Client must change or follow Workspace navigation. The package also owns `ctx.directoryPickerController` and the generated `ctx.remote.directoryPicker` namespace, because the directory-picking seam it carries is abstract and never a Loader entry of its own.

Each projected Workspace carries `files`, its file status on this Host as the file sync Consumers report it to the registry, with a progress share and a failure reason, or `null` while its files are here and up to date; a status change publishes the Workspace again on the follow stream. `getFiles` passes the user's request for a Workspace's files, such as accepting to install Git, to the registry. `filesSettings` reports `storage` while the Host's `aevenFolder` service manages storage; `storage` lists the calling account's removable folders and trash, and `changeStorage` moves folders to the trash, restores or deletes trashed folders, or empties the trash, skipping ids no longer listed.

The built-in Chats Workspace also lists the chats of each shared project linked to a hidden Workspace, so a chat shared on its own shows under Chats for every member rather than under a Workspace of its own; a change to such a hidden Workspace publishes the built-in one again.

`conflicts` and `resolveConflict` list a Workspace's files with two versions, with both texts when they are small text files, and keep one version. Each conflict names the other version's file (`copy`), and `resolveConflict` takes that name, since a file changed on three devices has one conflict per other device.

## Table of Contents

- [Use this package](#use-this-package)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

The Host controller serializes mutations whose correctness depends on current registry state and throws `RemoteError` with a stable `workspace/*` or `directory-picker/*` code for expected failures. Its `follow()` stream synchronously attaches to durable Workspace changes, emits one complete baseline first, then emits ordered `upsert`, `remove`, `order`, `archived`, and `trashed` increments; each projected Workspace carries `trashedAt`, and the baseline and `trashed` increments list the caller's trashed Sessions. The unary `list` Remote answers the same complete projection; the Client reads it when it starts and shows it until the first follow baseline arrives, so the Workspace list does not wait for the stream carrier, and ignores it once a baseline has arrived. A reconnect starts another generation with a replacement baseline, so consumers do not depend on receiving every increment while disconnected. A hidden Workspace (`Workspace.hidden`) appears in no baseline, increment, or file-settings list until a reader registers its directory; it then arrives as an `upsert` followed by an `order`. Each projected Workspace lists only the Sessions the caller may reach (`IdentityUsers.mayReach`). A shared project's Sessions belong to the project, whichever Workspace files them: a Workspace linked to the project (`workspace/shared-project`) lists every Session of the project indexed on this Host (`WorkspaceRegistry.projectSessionIds`), so each member sees the project's chats in their own Workspace, and a Workspace not linked to it, such as the folder of a member who left, lists none of them while another Workspace here is linked to the project. A change to one linked Workspace publishes the others again, and `workspace/sharing` also publishes each Workspace that files one of the project's Sessions. Each projected Workspace also carries `shared`, true while it is linked to a shared project.

The Client entry provides `ClientWorkspaceModel` and `createWorkspaceStateStream()`. The model owns Workspace rows, registry order, archived Session ids, unary mutation echoes, and stream/unary race resolution. A newer Host row wins by `updatedAt`; a committed stream order outranks an older unary response; a removed Workspace id cannot be resurrected by delayed data. The package exposes framework-neutral snapshots and subscriptions, leaving navigation policy and React hooks to the UI owner.

-----

<a id="model-experience"></a>
## Model Experience

None, as Workspace organization is browser and Host control state and registers no prompt, tool, or session event.

#### KV Cache effect

No direct effect; Workspace mutations do not alter model requests.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- `follow()` replaces the whole projection after reconnect and has no durable cursor or incremental catch-up protocol.
- Process-local deletion markers prevent delayed data from reviving a removed Workspace only for the lifetime of the Client model.


<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>

**Runtime invariant:** No companion is published. Workspace Registry owns persistence; every stream generation is a full projection.
