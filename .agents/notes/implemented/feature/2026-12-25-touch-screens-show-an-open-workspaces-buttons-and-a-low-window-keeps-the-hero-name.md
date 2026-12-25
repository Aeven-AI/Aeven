# Agent Note: Touch screens show an open Workspace's buttons, and a low window keeps the hero's name

Status: implemented

English | [中文](2026-12-25-touch-screens-show-an-open-workspaces-buttons-and-a-low-window-keeps-the-hero-name.zh.md)

## Problem

A Workspace row shows its menu and New Session buttons on `:hover`, so a touch screen showed them only after a tap that also toggled the folder. The native client stood in for hover with its own `keeps-hover` property. In a sideways phone window, 402px high, the hero's name began 4px above the window: the hero group is centred and then lifted 66px, and less than 66px was free above it.

## Decision

Under `@media (hover: none)` a row with `aria-expanded='true'` shows its actions, so an open Workspace shows both buttons and a closed one stays clean. The native client's `keeps-hover` property and its `HOVER` element state are removed; the same web rule serves it. Under `@media (orientation: landscape) and (max-height: 500px)` the hero's composer seat drops the lift and stays centred.

## Alternatives considered

- **Show the buttons on every row on touch screens.** A sidebar of closed folders would carry two buttons per row that the reader seldom needs there.
- **Keep the tap-held hover.** It needs a tap that also opens or closes the folder, and the web has no equivalent.
- **Clamp the lift to the free room.** The free room depends on the group's own height, which no CSS condition states; a low sideways window never has 66px to spare.

## Consequences

On a touch screen a closed Workspace has to be opened to reach its menu. A desktop window lower than 500px in landscape centres the hero group without the lift as well.
