# Agent Note: Chat Options dialog and history set before sharing

Status: implemented

English | [中文](2026-12-12-chat-options-dialog.zh.md)

## Problem

The chat's ⋯ menu listed "New members see earlier messages" as a checked row, and the Host offered it only in a shared project's chat. The setting decides what people read when they join, so the owner has to choose it before inviting anyone, and an unshared chat had no way to set it. The ⋯ menu and the workspace menu also listed their rows in one run, with an ellipsis after the rows that open a dialog.

## Decision

The chat's ⋯ menu opens an Options dialog that holds Fork session, as a text row, and the earlier-messages switch. The Host's `historySetting` lets whoever manages the chat change it, its owner included before the chat is shared, and `shareHistory` logs the `group/history` event in an unshared chat too. Sharing a chat moves it with its whole log, so the setting arrives in the project with the chat.

Both menus group their rows and set the groups apart with a blank `MenuSeparator` (`blank: true`), which keeps the separator's spacing without the hairline. Menu rows carry no ellipsis. The chat's Share chat row and dialog read Members; the workspace's delete row reads Delete workspace and still moves the workspace to the Trash.

## Alternatives considered

**Keep the setting for shared projects only.** The owner could then set it only after the first member joined, when that member has already read or missed the earlier messages.

**Show the switch in the Members dialog.** Members manages people; the setting belongs to the chat whether or not anyone is invited yet.

## Consequences

- A plain member of someone else's shared chat sees no switch; the Options row shows only when the dialog holds Fork session or the switch.
- The avatar menu lists Notifications between Help center and Sign out.
