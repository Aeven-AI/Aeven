# Agent Note: New chat sits in the Workspace row's options menu

Status: implemented

English | [中文](2026-12-26-new-chat-sits-in-the-workspace-rows-options-menu.zh.md)

## Problem

A Workspace row carried two trailing buttons, New Session and the options menu, both shown on hover. The product owner asked for New chat to move into the options menu, to leave the row, and for the options button to show Lucide's vertical ellipsis.

## Decision

`ProjectRowItem` renders one trailing control, the menu button with `IconLucideEllipsisVertical`. The menu's first entry is New chat (`actions.newSession.tooltip`) for every Workspace that is not managed, ahead of the Workspace's own entries, and it calls the row's `onCreate`, which opens the Private or Shared choice in a shared Workspace as the button's plain press did. A Workspace without other actions still gets the menu for that one entry.

## Alternatives considered

- **Keep the row's link beside the menu entry.** Rejected: the request removes it from the row.

## Consequences

The row has no New Session anchor any more, so a new chat in a Workspace cannot be opened in a new tab from the row; the `newSessionHref` prop of the row is gone, and `WorkspaceChoiceLink` keeps its own.
