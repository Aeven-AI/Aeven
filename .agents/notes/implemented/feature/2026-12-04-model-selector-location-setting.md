# Agent Note: Model selector location setting

Status: implemented

English | [中文](2026-12-04-model-selector-location-setting.zh.md)

## Problem

The composer control row carried the model selector as its own disc beside attach, dictation, and Send. The person wanted that row quieter by default, with the model and effort choice one step away in the composer Options popup, while keeping the disc available for anyone who switches models often.

## Decision

- **One account setting picks the site.** [`avn-client-ui-model-selection`](../../../../packages/client/ui-model-selection/README.md) registers an account-reach `ui-model-selection` settings section on the Host with one field, `placement`: `menu` (default) or `composer`. Its **Model selector location** row sits in Settings › General › Appearance at order 14, right after Conversation display (13), with a description line under its title.
- **The composer renders the seat twice and the occupant picks.** The `conversation.input.model` slot owner is `ModelSeatOwnerProps`, which adds `placement: 'composer' | 'menu'` to `InputControlOwnerProps`. `InputBar` renders the slot on the control row with `placement: 'composer'` and hands `ComposerOptions` a second render with `placement: 'menu'`, which becomes the popup's last row. `ModelSelect` reads the preference and renders nothing at the site that does not match, so the slot stays one occupant and no other plugin learns about the setting.
- **In menu, the seat is a row and its chooser opens beside it.** The row reads "Model & effort" with the same icon, label, and chevron layout as the other Options rows; the Model/Effort card places itself beside the row with `useBesidePlacement` from `avn-client-ui-primitives`, stacking above or below where the viewport has no room at the side.
- **An open composer popup rises over the top band.** While the composer seat holds an open menu, listbox, or dialog, `ConversationRoot` marks it `data-composer-popup` from a `MutationObserver` on its own subtree, since occupant plugins draw those popups, and the stylesheet lifts the marked seat to z-index 53: above the header bar and its fade (30), the sidebar (50), and the corner controls (52), below the toast and dialog layer (55). On a phone with the keyboard open, a popup that reaches the column's top therefore paints over the fade and the corner buttons. The lift applies only while a popup is open, so the width handles (29) stay grabbable the rest of the time.

## Alternatives considered

**Moving the seat with a second slot.** A `conversation.input.options` row from the same plugin would have duplicated the seat's state, routing, and lock handling across two occupants; one occupant with an owner-supplied site keeps one source.

**A `:has()` selector on the seat.** It would need no script, but Safari before 15.4 lacks it, below the client's iOS/Safari 14.5 baseline.

**A per-device setting.** The choice is a layout preference that should follow the account across desktop and web, like Conversation display.

## Consequences

New accounts see no model disc on the control row; the model and effort stay reachable from Options. Anyone who wants the disc back switches the setting to **In composer**.

## Verification

Checked live in the desktop app: with **In menu** the control row has no disc and "Model & effort" is the last Options row, opening its card beside the row; the Settings row shows its title, description, and current value. In a 390×420 viewport the open model list covers the top fade and the sidebar toggle, and the seat returns to z-index 7 once closed.
