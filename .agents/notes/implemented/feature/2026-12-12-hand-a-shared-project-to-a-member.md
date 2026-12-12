# Agent Note: Hand a shared project to a member

Status: implemented

English | [中文](2026-12-12-hand-a-shared-project-to-a-member.zh.md)

## Problem

A person who makes an app for a client works in a shared workspace with the client as a member, then wants the client to own it. A transfer of a shared workspace was refused ([copies and transfers of apps](../bug-fix/2026-12-12-copies-and-transfers-of-apps.md)), because a transfer by email uploads the folder, gives the recipient a new copy and trashes the sender's workspace. The client already holds the project, so none of that applies. Earlier chats in a workspace stayed private when it was shared, the Work together and Members dialogs opened on a spinner and then changed layout, and a member's own workspace did not match its project in the dialog, whose project id names the owner's workspace.

## Decision

The owner hands the project to one of its members with a transfer offer that names the project and the member's account. Nothing is uploaded and nothing is sealed; the offer is pending at once and mailed. On accept, the Aeven API moves the owner's app sites linked to the project to the member with their databases and secret values, then makes the member the owner and the owner an admin, in that order, so a refused move leaves the project as it was. The former owner keeps its workspace: the answer's notification names no workspace, which also keeps older Hosts from trashing it. A new transfer of the same project replaces an open one, and removing the recipient from the project cancels it.

The Host lists each project with `linkedWorkspaceId`, the caller's own workspace of it on this Host, and the client matches a workspace to its project by that link. Sharing a workspace already linked to a project answers that project.

The Work together dialog opens with the project already read: the browser reads shared workspaces ahead and keeps the last answer per workspace and chat; a first opening waits for the read. While a workspace is not shared yet, the dialog offers to share the reader's earlier chats with the first invitation, through a session move with `shared`.

## Alternatives considered

**Transfer by email, as for any workspace.** It would upload a folder the member already syncs, make a second copy, and trash the owner's workspace.

**Clear the secrets as a transfer by email does.** The new owner then has to ask the client for keys the apps already use; the person asked for the secrets to become the new owner's.

**Share earlier chats through `shareChat`.** For a workspace not linked yet, it makes a separate chat project; a session move with `shared` refuses instead.

## Consequences

- A first opening of Work together for a workspace not read yet shows nothing until the read answers.
- A member whose address is not verified cannot receive the project.
