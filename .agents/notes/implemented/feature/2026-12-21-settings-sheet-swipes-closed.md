# Agent Note: The settings sheet swipes closed

Status: implemented

English | [中文](2026-12-21-settings-sheet-swipes-closed.zh.md)

## Problem

On a phone the Settings panel fills the screen, and its only way out was the close button in the top corner. An iOS reader expects a full-screen sheet to follow a finger down and close, and expects it to rise from the bottom edge when it opens. The conversation's top and bottom fades also only dimmed the transcript sliding under the bar and the composer, without the blur the rest of the interface uses.

## Decision

At 768px and below, [`ui-settings-general`](../../../../packages/client/ui-settings-general/README.md) moves the panel as a sheet. `sheetMotion.ts` samples a critically damped spring into a CSS `linear()` easing and sets it on the sheet as `--avn-settings-sheet-duration` and `--avn-settings-sheet-ease`, which the sheet's open and leave animations read. A finger moving down carries the sheet unless it starts in a region that is scrolled down. On release the sheet closes when the place a flick of that speed would come to rest, by UIScrollView's normal deceleration rate, lies past half its height; otherwise it springs back. Either motion starts at the finger's speed, and the leave starts from where the finger let go. A drag brought back up past rest stretches against a rubber band. Touch screens show a 48x5 grabber pill 10px below the safe area. The page behind the sheet does not move.

[`ui-conversation`](../../../../packages/client/ui-conversation/README.md) adds a backdrop blur under each fade band, masked so it is full at the outer edge and gone where the colour fade ends; `--avn-conversation-fade-blur` sets its strength.

## Alternatives considered

**The iOS page sheet's receding card**, where the page behind scales back under the status bar with black around it and a dim over it, was built and removed: the reader wants the screen behind Settings to stay still and the sheet to cover it from the top.

**A JavaScript animation loop for the release** was rejected: `useLeaveAnimation` keeps the panel mounted until its CSS leave animation ends, and a `linear()` easing carries the same spring with the compositor running it.

**Fading the sheet as it leaves** was dropped: an iOS sheet slides without fading.

## Consequences

Browsers without `linear()` (Safari before 17.2) run the fallback `cubic-bezier(0.32, 0.72, 0, 1)` at a fixed duration, so a flick does not carry its speed there. A downward drag that starts inside a scrolled section scrolls it and never takes the sheet in the same gesture.
