# Agent Note: The sidebar's Chat link asks which Workspace the chat starts in

Status: implemented

English | [中文](2026-12-06-new-chat-asks-for-workspace.zh.md)

## Problem

On 2026-12-06 the person asked that the sidebar's general Chat link stop opening a new chat in the active Workspace and instead open a dialog asking which Workspace the chat should start in. A Workspace row's own New Session link, and the brand button, keep starting a chat at once.

## Decision

The Chat link calls `UiWorkspace.requestWorkspaceChoice()`. With two or more Workspaces outside the managed ones, the request publishes them in the browser's group order on `workspaceChoiceRequest`; the Workspace browser opens a dialog of links, one per Workspace, and a plain press runs `startSession(workspaceId)`. Each link is a real anchor with a minted New Session address, as a Workspace row's New Session link is, so middle click and "Open link in new window" stay the browser's. With only the built-in Chats Workspace the chat starts at once, as before.

## Alternatives considered

**The dialog inside `ui-sidebar`.** The shell has no Workspace list or group order; the browsing region already owns both and the Session dialogs, so the shell asks it as the conversation band asks for rename and delete.

## Consequences

Starting a chat from the Chat link takes a second press whenever the account has a Workspace besides Chats. The managed Workspaces such as Runs are never offered.
