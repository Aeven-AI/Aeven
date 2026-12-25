# Agent Note: One press takes the suggestion after a send on a touch screen

Status: implemented

English | [中文](2026-12-25-one-press-takes-the-suggestion-after-a-send-on-a-touch-screen.zh.md)

## Problem

A press on the suggested next message fills it in only when the draft held the focus as the press began; otherwise it focuses the draft. Since a send on a touch screen gives the focus back ([note](2026-12-25-a-send-on-a-touch-screen-gives-the-focus-back-and-a-sign-out-restarts-the-native-client.md)), the suggestion that follows a reply always met an unfocused draft there, so it took two presses, with the keyboard rising in between. In the native client it could not be taken at all: the press read the focus from `editor.getRootElement()`, and Lexical has no root element there.

## Decision

`InputBar` keeps two refs. `draftFocused` follows the draft's own `focus` and `blur` events and replaces the comparison with the editor's root element, so the native client's field counts as well. `sentAway` is set when `leaveFieldOnTouch()` took the focus after a send and cleared when the draft is focused again, when a suggestion press reads it, and when the session changes. A suggestion press fills the suggestion in when either ref is set.

## Alternatives considered

- **Take the suggestion on any press on a touch screen.** A press on the composer of a conversation opened later would insert a suggestion where the person meant to type their own message.
- **Keep the focus after a send when a suggestion may follow.** The keyboard would cover the reply again, which the owner asked to end.
- **Make the native client's editor return its field from `getRootElement()`.** Tried: Lexical's own update path reads that call, and typed text stopped reaching the draft.

## Consequences

After a send on a touch screen, the first press on the following suggestion fills it in and raises the keyboard. A draft that was focused and left again in between needs two presses, as before.
