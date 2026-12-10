# Agent Note: Deleted conversations and workspaces go to a 14-day Trash

Status: implemented

English | [中文](2026-12-09-trash-for-conversations-and-workspaces.zh.md)

## Problem

Deleting a conversation erased it at once on every device of the account, so a delete made by mistake could only be undone from server backups. Deleting a workspace removed its registration with no way back.

## Decision

Delete moves a conversation or a workspace to a Trash, as Google Drive does, and the Trash keeps it for `trashDays` (14 by default) before it is deleted for good.

- The workspace registry owns the Trash. Trashed sessions live in the domain global as `trashedSessions` (session id to move time); a trashed workspace records `trashedAt` on its own record. Like the archive set, the Trash leaves workspace accounting alone, so a restored item returns to its place.
- The Trash travels between the account's devices in the workspaces document: the `trashed` map for sessions and the `trashedWorkspaces` map for workspaces, latest move or restore wins. Workspace marks have their own map because a stale record publish from another device would otherwise revert a record field.
- The registry checks the Trash at start and every `trashSweepMs`. An expired workspace goes through `delete(id)`, as before: its sessions are archived and its folder and logs stay. Expired sessions are announced on `workspace/trash-expired`; the session controller erases each one through the same path `session.delete` uses, and a session it cannot erase stays and is announced again.
- `session.trash` refuses what `session.delete` refuses (a subagent's session, a session with a published app), so the published-app dialog still appears at the delete gesture. A running turn is stopped.
- The sidebar mirrors Archived: Show deleted in the view options, a trailing section titled Deleted conversations, above Archived conversations, with Empty Trash, Restore and Delete forever for workspaces, and a read-only Restore bar on a trashed conversation. Move to Trash, Delete forever, and Empty Trash all ask first; the Move to Trash confirmation is recorded in [the popup and dialog motion Agent Note](2026-12-10-popup-and-dialog-motion.md).

## Alternatives considered

**Delete apps from the Trash too.** Apps have no delete of their own; an app's site goes when its conversation is erased, so the conversation Trash covers it.

**Erase a trashed workspace's sessions when it expires.** Deleting a workspace never deleted sessions; the Trash keeps that rule rather than turning a registration delete into a data delete.

**A Trash dialog or page instead of a sidebar section.** The user asked for a section that shows and hides like Archived.

## Consequences

- A trashed conversation keeps its log, memories, and files until it expires, so storage is freed 14 days later than before.
- An expired workspace's sessions land in Archived, not in the Trash.
- The sweep runs on every Host of the account; the first to erase a session publishes the erase as before, and the others drop it from their Trash on `session-persistence/erased`.
