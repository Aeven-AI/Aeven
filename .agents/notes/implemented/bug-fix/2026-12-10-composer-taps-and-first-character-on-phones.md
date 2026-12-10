# Agent Note: Taps never raise the keyboard, and a phone's first character stays

Status: implemented

English | [中文](2026-12-10-composer-taps-and-first-character-on-phones.zh.md)

## Problem

On a phone, the on-screen keyboard rose without the user tapping a text field: when they tapped the composer's plus or Options button, picked a model, opened a session from the sidebar, or picked a folder for a new chat. Each of these moved focus into a text field from code: the buttons' `mousedown` handler (`keepFocus` in `InputBar`) focused the draft, the composer's unlock effect focused it whenever it mounted, switched session, or unlocked, the popup-select shell focused its search field on open, and Lexical focused the draft whenever a program edit (a saved draft seeded on open, the send clear) placed a DOM selection.

Separately, the first character typed after a send, or into a newly opened composer, sometimes did not appear. The draft's Lexical root held no paragraph in those states: `createEditor` starts with an empty root, and the send cleared the root without adding one back. A phone keyboard or IME writes its characters into the DOM itself, and Lexical removes DOM it did not render from the root, so the first character was dropped.

## Decision

- `@aeven/client-ui-primitives` exports `lastPressWasTouch()`: whether the latest press came from a finger or pen. Window capture listeners installed at module load follow `pointerdown`; a key press counts as not touch, so keyboard users keep focus moves; before any press, a coarse primary pointer counts as touch.
- After a touch press, nothing moves focus into a text field on its own: `keepFocus` still keeps the button from taking focus but no longer focuses the draft, the unlock effect does not focus it, and the popup-select shell does not focus its search field. After a mouse press or a key press all three behave as before, so on a computer the draft stays selected.
- Program edits that are not the user's typing (the saved-draft seed, a dictated append, the send clear, the failed-send restore) carry `SKIP_DOM_SELECTION_TAG` while the draft does not hold focus, so Lexical moves its selection without focusing the draft. Picking Goal, Plan, or Feedback from the plus menu still places the caret after the inserted command, since the user types next.
- The composer's root always holds a paragraph. A `RootNode` transform appends an empty paragraph whenever the root is empty, the constructor marks the new editor's root dirty so the transform runs once, and the send clear puts the caret into a fresh paragraph, as Lexical's own `CLEAR_EDITOR_COMMAND` does.

## Alternatives considered

**A device query alone, such as `(pointer: coarse)`.** It needs no listener, but a touchscreen laptop used with a mouse would lose the draft focus on every click; the per-press answer keeps that, and the query only seeds the state before the first press.

**Listeners installed while a reader is mounted.** A session opened from a page without a composer mounts the composer after the tap, when no listener had seen it.

**Blurring the draft on every tap.** It also hides a keyboard the user already had up while typing; leaving focus where it is changes nothing for a user who is typing.

## Consequences

On a phone the keyboard rises only when the user taps the draft or a search field, or picks a command that waits for text. Any future edit that empties the draft keeps a paragraph without its own code.
