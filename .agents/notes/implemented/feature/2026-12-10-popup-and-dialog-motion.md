# Agent Note: Popups, dialogs, and sidebar folds animate open and closed

Status: implemented

English | [中文](2026-12-10-popup-and-dialog-motion.zh.md)

## Problem

Popups (menus, composer cards, pickers), dialogs, and the sidebar's workspace folds appeared and disappeared in one frame. Every owner mounted its surface while open and unmounted it on close, so there was no frame in which a close could play, and each surface would have needed its own copy of any motion.

## Decision

- `@aeven/client-ui-primitives` owns the motion. `useLeaveAnimation(open, ref)` keeps an element mounted after `open` turns false until the leave animation its stylesheet starts on `[data-leaving]` ends; an element with no running animation (reduced motion, or a DOM without the Web Animations API such as jsdom) unmounts at once.
- `usePopupMotion` adds the popup animation: the popup grows out of the corner its owner names with `--avn-popup-origin` (and `--avn-popup-shift`), from 80% scale with a 140ms fade and a 340ms grow, and leaves in 180ms toward the same corner. The fade ends well before the grow: growth hidden by a still transparent popup reads as a plain fade. Placement code measures a popup with `offsetWidth`/`offsetHeight`, which the scale does not change. It uses the individual `scale`/`translate` properties so it composes with any `transform` an owner positions with.
- `useDialogMotion` gives a dialog over a page mask its motion: the mask fades and the card fades with a zoom from 85%, in and out. The mask and the card each animate their own opacity, because a fading ancestor is a backdrop root and drops the mask's blur until the fade ends. `Modal` uses it, as do the Settings panel and session search, which draw their own dialogs. `Modal` draws the content it last showed while it leaves, since owners clear dialog content as they close it.
- Owners whose stores clear on close (the popup-select picker, the slash menu, the browser suggestions) draw a last-open snapshot while leaving; placement hooks run while the surface is present, not only while it is open, so a closing popup does not jump.
- Applied to `Menu` lists and submenus, the account and sign-in header menus, the composer's Options card and its row cards, the model seat and its drilled Effort pane, the model and image pickers, the slash menu, browser suggestions, provider and voice pickers, turn usage cards, the feedback note, hover cards, and the video save card. The sign-in header menu imports `@aeven/client-ui-primitives/src/usePopupMotion.ts` directly so those screens keep loading the rest of the package on first use.
- The sidebar's `GroupFold` animates a workspace's session rows and the rows past "Show all" by height and fade only. Its animated height is the part of the rows on screen (fold top to window bottom), so a long list moves only where it is visible; a group mounted expanded shows its rows without motion.
- The Trash section is titled Deleted conversations and sits above Archived conversations; its view option reads Show deleted, above Show archived.
- Move to Trash asks first, for a Session (from the conversation's options menu) and for a Workspace row: a confirmation says the item, and for a Workspace all its conversations, moves to Deleted conversations and can be restored from there. This replaces the no-dialog commit the [Trash Agent Note](2026-12-09-trash-for-conversations-and-workspaces.md) first recorded.

## Alternatives considered

**Per-owner CSS-only entry animations.** An `@keyframes` on mount needs no hook, but close is the half users notice, and a close needs the surface kept mounted; each owner would have re-implemented that state.

**Animating the dialog root's opacity.** One animation on the overlay is simpler, but the root then becomes a backdrop root and the mask's blur vanishes until the fade finishes.

**A grid-row (`0fr`→`1fr`) fold.** It animates to the content height without measuring, but a 14,000px "Show all" list moved off screen for most of its duration and then snapped; the measured on-screen height keeps the visible motion full-length.

**`@starting-style` and `transition-behavior: allow-discrete`.** They express enter/leave in CSS alone, but React unmounts the node on close, so the leave never plays without the same mounted-while-leaving state.

**Move to Trash without a dialog, as Archive does.** It is reversible, but it takes the item out of every list at once, and the reader asked to confirm before it.

## Consequences

Every popup, dialog, and fold shares one timing and one reduced-motion rule. A closing surface stays in the DOM for up to 200ms, ignores pointer input meanwhile, and still matches role queries such as `ConversationRoot`'s open-popup detection, which keeps the composer seat raised until the popup is gone. Owners that clear state on close moved that reset to open (the voice card, the provider picker, the model seat's pane) so the leaving surface keeps what it showed.
