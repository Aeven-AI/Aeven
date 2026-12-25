# Agent Note: A moving composer height reaches the root once it rests

Status: implemented

English | [中文](2026-12-25-a-moving-composer-height-reaches-the-root-once-it-rests.zh.md)

## Problem

`ConversationRoot` published the composer seat's measured height as `--avn-composer-seat-height` on its root from a `ResizeObserver`. A fold of the to-dos changes that height for 360 ms, so the property was rewritten on every report: 33 times in a desktop browser, 10 in the native client. An inherited custom property on the root restyles every element of the transcript, and the fold stuttered in long conversations. The same file had already removed a column-width property from the root for that reason.

## Decision

The layer that ends at the composer, `.viewChrome`, takes every height on itself, which restyles only that layer. The root takes a height once the seat has kept it for `SEAT_REST_MS` (120 ms, longer than the gap between two reports of a fold in either client), and the layer's own value is removed then. The first measurement goes to the root at once.

## Alternatives considered

- **Wait for `transitionend` in the seat.** Rejected: a draft that re-wraps changes the height without a transition, and the seat's occupants are other plugins' components.
- **Animate the fold with transforms only.** Not done here: the transcript's floor follows the fold, so the seat, its fill and the transcript would all need one coordinated motion.

## Consequences

The pages that clear the composer through the root's value (the trajectory ledger, Inspiration, Created) see a changed height 120 ms later. On the Android emulator the root was written once per fold and three rounds had no late frame; the web was not seen with the change.
