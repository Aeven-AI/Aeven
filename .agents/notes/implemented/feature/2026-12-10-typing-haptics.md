# Agent Note: A light tap for each keystroke on a phone

Status: implemented

English | [中文](2026-12-10-typing-haptics.zh.md)

## Problem

The reader asked for a vibration while typing in the web client, behind a setting that is on by default. iPhone browsers have no Vibration API, and iOS offers keyboard haptics only as a system setting the reader may not have turned on.

## Decision

`@aeven/client-ui-conversation` listens to the document's `input` events and plays one tap for each typed or deleted character in a text field or editable element. Settings › General's **Vibrate when typing** switch turns it off; the switch is per device in local storage and on until the reader turns it off. The row shows only on a coarse pointer with a route to a tap:

- browsers with the Vibration API, Android among them, pulse for 10 ms;
- WebKit on iPhone, Safari and the mobile app alike, plays its selection haptic when an `<input type="checkbox" switch>` toggles, so a keystroke clicks a hidden switch.

## Alternatives considered

**A native haptics module in the mobile app.** It would reach only the app, need a native rebuild and a bridge message per keystroke, and leave iPhone browsers without the tap.

**Leaving iPhone to the system keyboard setting.** It needs no code, but the reader asked for the setting in Æven, on by default.

## Consequences

- A reader who also has iOS keyboard haptics on feels both taps; the Æven switch turns its own off.
- The switch trick depends on WebKit's haptic for toggling a switch control. The simulator plays no haptics, so it is checked on a phone.
