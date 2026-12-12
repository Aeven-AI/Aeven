# Agent Note: Every workspace on the web Host gets a folder

Status: implemented

English | [中文](2026-12-12-every-workspace-gets-a-folder-on-hosted.zh.md)

## Problem

A workspace created on the web had no Send a copy, Transfer, or Work together in its menu, while a workspace that arrived from a desktop had all three. The web Host created named workspaces with `createVirtual`, which records no folder. The three actions carry or share a workspace's folder: [`project-offer`](../../../../packages/host/project-offer/src/index.ts) refuses a workspace that is not `kind: 'folder'` with a path, and the [workspace row](../../../../packages/client/ui-workspace/src/client/rows/WorkspaceBrowser.tsx) hides them when the group has no `cwd`. A workspace's menu depended on the device it was made on. The files its chats made also landed in the account's shared `chats` folder rather than in the workspace.

## Decision

- [`WorkspaceRegistry`](../../../../packages/workspace/workspace/src/index.ts) takes `managedRoot`. With it, every workspace an account owns has a folder: `createVirtual` binds the new workspace to `<managedRoot>/<owner>/.aeven-projects/<workspace id>` through `placeManagedWorkspace` before returning it, and a pass at start and after each account sync binds every account-owned workspace still without a folder. Built-in workspaces such as Chats keep none. A folder that cannot be made is logged and tried again at the next start or sync.
- [`WorkspaceEntity.bindDirectory`](../../../../packages/workspace/workspace/src/entity.ts) accepts a workspace without a folder as well as one another device registered. A session whose header records no directory stays a member of a folder workspace that lists it, so a workspace's chats stay in it when it gets a folder. Admission is unchanged: a new session joins a folder workspace only by its cwd, as a replica, or through a move.
- The [web Host bundle](../../../../packages/bundle/hosted-app/cordis.patch.yml) sets `managedRoot` under the same condition as `working-directory`, so sessions in such a workspace work in its folder, inside the account's jail.

The web Host's folder workspaces that arrived from desktops already used `.aeven-projects/<workspace id>`. A workspace made on the web now follows the same path through file sync, project offers, and the jail.

## Alternatives considered

**Show the actions on folderless workspaces and make the folder when one is chosen.** Every action would need a create-on-demand step, and the chats would keep working in the shared `chats` folder until then, so a copy would still miss their files.

**Create the folder in `workspace-controller` only.** It would not reach workspaces created before the change, or workspaces received from another device without a folder.

## Consequences

- A workspace made on the web syncs its folder to the account's desktops through workspace file sync, where it is placed and bound like a workspace made on another desktop.
- Files that a workspace's chats made before it had a folder stay in the account's `chats` folder; moving them into the new folder is a data step outside this change.
- A chat listed before its workspace got a folder now works in that folder.
