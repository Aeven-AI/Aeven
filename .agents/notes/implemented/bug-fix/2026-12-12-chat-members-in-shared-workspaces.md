# Agent Note: A chat in a shared workspace offers Members

Status: implemented

English | [中文](2026-12-12-chat-members-in-shared-workspaces.zh.md)

## Problem

A chat's ⋯ menu showed no Members in a shared workspace. [`chatSharingOf`](../../../../packages/host/project-offer/src/index.ts) answered `shareable: false` for every chat of a shared workspace and for a project chat whose project was of kind `workspace`. A chat made before its workspace was shared stayed private to its owner, and no action could share it: `shareChat` refused it, and `sessionController.move` refused a move into the workspace that already held it. A member who joined the workspace saw its files but none of the chats made before the share.

## Decision

- `chatSharingOf` answers `shareable` for every member of the chat's project, whatever the project's kind, with the project's id; the [Together dialog](../../../../packages/client/ui-workspace/src/client/rows/TogetherDialog.tsx) leaves role changes and invitations to the owner and admins. A chat of the caller's own in a shared workspace that is not the project's yet answers `shareable` with no project.
- [`shareChat`](../../../../packages/host/project-offer/src/index.ts) shares such a chat in place: `sessionController.move({ shared: true })` into its own workspace copies the whole log under a new id with the workspace's project and erases the private source, as a shared move into another workspace does.
- [`SessionCommandController.move`](../../../../packages/api/session-controller/src/commands.ts) accepts the same workspace when the move shares the chat; a plain move into the same workspace is still refused.
- The [ui-workspace](../../../../packages/client/ui-workspace/src/client/index.ts) Members invitation treats `already-member` for a chat as done: a member of the project reads every chat of it once the chat is shared.

## Alternatives considered

**Share every existing chat when the workspace is shared.** A chat its owner meant to keep private would reach every member without a choice.

**A separate "Share with project" item.** The Members item already shares a chat outside a workspace at its first invitation; sharing in place on the same item keeps one action for adding people to a chat.

## Consequences

- Sharing a chat in place gives it a new id, as every shared move does; the reader's client opens the replacement.
- Any member of a project chat opens its Members dialog; only the owner and admins see the controls that change it.
