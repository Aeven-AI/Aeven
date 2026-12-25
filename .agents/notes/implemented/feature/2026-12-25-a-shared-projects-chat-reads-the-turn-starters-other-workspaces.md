# Agent Note: A shared project's chat reads the turn starter's other workspaces

Status: implemented

English | [中文](2026-12-25-a-shared-projects-chat-reads-the-turn-starters-other-workspaces.zh.md)

## Problem

On hosted Aeven a conversation reads the other workspace folders of its owner (`ownerWorkspaceReads`), but a shared project's chat got none. A person who works on two projects, each shared with someone else, could not have the chat of one read the source of the other, although both are theirs.

The grant was withheld because the chat runs requests other members wrote, and the folders were chosen by the chat's owner: any member's turn would have read the owner's folders.

## Decision

In a shared project's chat, and in a private chat filed in a shared project's workspace, `SandboxPolicyService` grants the other workspace folders of the member who started the current turn (`Session.actor()`), and adds them to the chat's `readableRoots`. `sandbox-jail` no longer drops `additionalReadableRoots` for a command in a shared project's folder; it already runs that command as the turn's starter and mounts only folders that account may read (`reads`).

## Alternatives considered

- **Grant the chat owner's folders.** Rejected: another member's turn in that chat would read them.
- **Grant only projects whose members all belong to both.** Rejected: it refuses the case reported, two projects shared with different people.

## Consequences

Each member reads, through the shared chat, exactly what they read in their own chats. What a member's turn reads from their other workspaces appears in the shared chat, where the project's other members see it, and a file another member put in the project can ask the model to read them during that member's turn; the folders stay read-only.
