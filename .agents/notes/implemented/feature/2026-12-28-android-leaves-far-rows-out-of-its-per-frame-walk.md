# Agent Note: Android leaves rows far from the reader out of its per-frame walk

Status: implemented

English | [中文](2026-12-28-android-leaves-far-rows-out-of-its-per-frame-walk.zh.md)

## Problem

A long conversation in the phone app scrolled with missed frames on a 120 Hz Android phone, most of all near its start. A frame trace on the phone showed 4,524 attached views where one screen needs a few hundred. Android walks every view of a scroller before each frame, also those off the screen: 2.3 ms of the 8.3 ms a frame has, against 0.9 ms with 1,900 views. A second fault showed in a screen recording: the jump to the end from far up travelled for about a second over rows that are not mounted, as empty screens.

## Decision

Rows further than three screens from the reader come to rest: `rows.ts` names their views to the motion module, and `Resting.kt` sets them invisible, which leaves them out of the parent's drawing list and so out of the walk. A resting row keeps its place, its content and its React state. Before each frame `Resting` places every resting view by its own position: within one screen of the window it is shown whatever the app last said, so a scroll the JavaScript side has not heard of yet cannot show a gap. React Native shows a view again whenever it lays it out; the same pass sets it back. The rule is in the shared row code, so every list whose rows use `content-visibility: auto` has it.

A travel of more than two screens (`document.ts` `glide`) first mounts the rows it ends on (`Rows.bring`), then starts one and a half screens before them and glides the rest.

## Alternatives considered

- **React Native's `removeClippedSubviews`.** Rejected: it tests a child's layout rectangle and ignores transforms, so a `position: sticky` box that is drawn by a translation would be removed while in sight, and every box between the scroller and the rows would need the flag.
- **Keeping fewer rows mounted.** Rejected: a row that is dropped mounts again on the way back, which costs the JavaScript thread more than the walk costs the render thread.
- **Travelling the whole way with rows mounting on the way.** Rejected: the JavaScript thread cannot mount forty screens of rows within the travel's one and a half seconds.

## Consequences

On the phone, the same flings to the start of the same conversation: missed frames 3.3% and 6.9% before, 1.3% and 2.7% after; the walk 2.3 ms before, 1.0 ms after. On the iPhone simulator the jump to the end shows no empty frame. iOS has no such walk and gets no resting. The native call is one-way and unacknowledged: a row whose view does not exist yet when it is named is named again when its content lands.
