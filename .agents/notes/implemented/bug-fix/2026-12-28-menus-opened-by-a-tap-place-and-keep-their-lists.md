# Agent Note: menus opened by a tap place and keep their lists

Status: implemented

English | [中文](2026-12-28-menus-opened-by-a-tap-place-and-keep-their-lists.zh.md)

## Problem

On 2026-12-28 four menu faults were reported on touch screens and in the native app, where a tap sends `pointerdown`, `pointerup` and `click` and no hover event. **Move to workspace** showed its list and hid it again: `Menu` with `closeOnPointerLeave` armed its close on the `pointerleave` a lifting finger sends. In the native app the list was not placed, because `Menu` recorded the row a submenu hangs off only on `mouseenter`. **New chat** in a workspace's options left the sidebar laid over the conversation it started. The Image and Video model lists of the composer's options opened as an empty card and filled a moment later, and a pane of the options stayed open beside them. The Move to workspace list also offered workspaces in the Trash, which the sidebar does not show.

## Decision

- `Menu` records the row in its `onClick` as well, starts a submenu that would cover its list at the list's top edge, and ignores a `pointerleave` whose `pointerType` is `touch`.
- A `MenuItem` with `opens: true` marks its row `data-opens-in-place`. `SidebarRoot` listens for clicks on `document` in the capture phase and folds a column that is laid over the conversation when such a row is clicked. The listener is on `document` because a menu is portaled outside the sidebar.
- `PopupSelectController` keeps each command's last options and shows them at once on the next opening while it fetches. `PopupSelectView` shows a pending card only after 300 ms.
- `ComposerOptions` closes its pane when a click lands outside that pane's seat.
- `ui-workspace` `takesSessions` leaves out managed workspaces and those with `trashedAt` set; `moveTargets` and `requestWorkspaceChoice` both use it.

## Alternatives considered

- Sending synthetic hover events from the native app's tap: every component that reads hover would then act on a pointer that is not there.
- A React `onClickCapture` on the sidebar: a portaled menu's clicks do not pass through the sidebar in the native app's tree.

## Consequences

A model list that changed on the server shows its earlier rows until the fetch returns. A menu with `closeOnPointerLeave` stays open on touch until a tap outside closes it. `atoms.client.spec.tsx`, `sidebar-root.client.spec.tsx`, `popup.client.spec.ts`, `popup-view.client.spec.tsx`, `input-bar.client.spec.tsx` and `workspaces-service.client.spec.ts` each hold a spec for their part.
