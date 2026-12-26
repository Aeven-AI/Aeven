# Agent Note: The transcript and the composer ride the keyboard natively on Android

Status: implemented

English | [中文](2026-12-26-the-transcript-and-the-composer-ride-the-keyboard-natively-on-android.zh.md)

## Problem

The phone app's page wrapper changed its bottom padding in every frame of the keyboard's motion. Each step was a layout of the whole page, and on Android that layout reached the screen up to two frames after the keyboard's own step: in a 60 Hz film of the emulator the composer stood still while the keyboard rose and then jumped. The product owner described it as a heavy animation without the GPU.

## Decision

A box with the app-only style `rides-keyboard` stands on the keyboard by itself. The motion module's `Rider` (Android 11 and newer) listens to the keyboard's insets animation on that view and, in each step, before each frame and at each change of the view's own layout, sets a vertical translation that puts the view's foot on the keyboard's upper edge. The translation is the difference between that edge and where the layout has the foot, so it is zero as soon as the page's new height lands, in whichever frame that is. The conversation's `.scrollBody`, which holds the transcript and the composer and not the header, rides. `Page.tsx` asks at `keyboardWillShow` whether the focused element lies in a riding box; if so, the page's padding changes once, after the keyboard has risen and before it sinks, and otherwise it follows the keyboard every frame as before.

## Alternatives considered

- **Translate the whole page and pad it at rest** (the keyboard library's `translate-with-padding`). Rejected: it moves the header and every top bar, the browser's address bar included, off the screen during the motion.
- **Drive the box's transform from Reanimated beside the page's padding.** Rejected: a transform and a layout change reach the screen on different paths, so the hand-over at rest could show the box one keyboard height off for a frame.
- **Lay the page out at rest for every field.** Rejected: a dialog or a top bar with a field does not ride, and it would jump when the keyboard comes to rest.

## Consequences

On the emulator the UI thread's work per frame of the keyboard's motion fell from 1.4–2.4 ms to 0.8 ms, and no frame shows the composer off the keyboard. A riding box has to end above the system's bar at the window's foot. On iPhone the rider (`Rider` in `Motion.swift`) sets the box's translation inside an animation with the keyboard's own duration and curve, and only when the field that raised the keyboard lies inside the box. UIKit posts the keyboard's notification inside an animation of its own, and a layout made there is moved by the system a second time; `Page.tsx` therefore gives the page its resting height one frame after the keyboard starts on iPhone.
