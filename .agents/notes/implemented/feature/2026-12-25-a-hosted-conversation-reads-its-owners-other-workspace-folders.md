# Agent Note: A hosted conversation reads its owner's other workspace folders

Status: implemented

English | [中文](2026-12-25-a-hosted-conversation-reads-its-owners-other-workspace-folders.zh.md)

## Problem

`project-context` gives every conversation the titles and paths of its owner's other project folders and tells the model to read them when a question reaches into them. On the hosted Host that never worked: the jail mounts the conversation's own workspace alone, and `read` and `read_image` refuse every path outside it. A person building a website from an earlier one in another workspace was told the source could not be found.

## Decision

`SandboxExecutionPolicy` gains `additionalReadableRoots`, a read-only grant. `SandboxPolicyService` fills it with the folder workspaces of the session's owner, other than the session's own, when the deployment sets `ownerWorkspaceReads`; the hosted bundle sets it. A shared project's chat, a private chat in a shared project's workspace and a session without an owner get none. A shared project the owner works on is one of the folders: the person who reported the gap kept the earlier website in one. The jail mounts each granted folder with `--ro-bind-try` before the writable roots, after checking that it lies inside the same account folder, or is the folder of a shared project the account is a member of on this Host, and is not around the workspace. `tool-fs` accepts read targets under the same folders. The selection matches the one `project-context` names, so the prompt and the sandbox agree.

## Alternatives considered

- **A tool that copies a named workspace into the current one.** It duplicates files against the account's disk limit and leaves the prompt promising a read that fails.
- **Reuse `readableRoots`.** That field is a limit: setting it removes reads elsewhere, and only a shared project's chat uses it.
- **Mount the account's whole folder.** It holds the chats folder, other sessions' attachments and the `.transfer` folder the jail hides on purpose.
- **Remove the list from the hosted prompt.** The person's request, an earlier project as the starting point of a new one, would still fail.

## Consequences

A private conversation now reads files other members wrote into a shared project the owner works on, as a chat opened in that project always did. Text planted in one workspace can make a hosted conversation read the owner's other workspaces and send them to any host the egress proxy allows; the desktop has always had this reach. Each command carries one more mount per workspace. Commands in another workspace see whatever part of it has synchronized so far. Local backends leave reads unconfined and ignore the field.
