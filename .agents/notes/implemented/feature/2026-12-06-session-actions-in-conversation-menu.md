# Agent Note: Session actions live in the conversation's options menu

Status: implemented

English | [中文](2026-12-06-session-actions-in-conversation-menu.zh.md)

## Problem

On 2026-12-06 the person asked that the options beside each Session in the left sidebar move to the conversation's options menu, in the order Rename, Fork session, Export session, Delete session, Archive session, Choose desktop, Move to workspace, and that the sidebar rows drop them. The same day they asked that the sidebar's New Session link and `sidebar.nav` rows scroll with the Session list, with the top fade under the search row.

## Decision

The conversation band's options control (`ui-conversation` `NavigationOptions`) lists the Session's actions in that order ahead of the View rows. Rename, Fork, Delete and Archive are hidden on a blank Session; Rename also waits while a running Session has no durable title yet; Archive is hidden once the Session is archived. Session rows in `ui-workspace` carry no actions menu. The rename form and the permanent-delete confirmation stay in the Workspace browser, which opens them for `UiWorkspace.requestSessionDialog`, one request channel carrying `dialog: 'rename' | 'delete'`. The sidebar shell's body (`ui-sidebar` `.sideContentInner`) is the column's one scroller with a sticky foot, and the shell owns both fades.

## Alternatives considered

**A second rename form and delete confirmation inside `ui-conversation`.** Two copies of the empty-title rule and the pending-delete state would drift; asking the region that already owns them keeps one of each.

## Consequences

A Session's actions are reachable only for the open conversation, so acting on another Session means opening it first. An archived Session listed in the Archived section is restored from its conversation's Unarchive bar. The Workspace browser contract no longer carries `forkSession`, `archiveSession` or `unarchiveSession`.
