# Agent Note: Light taps while Æven's reply streams on a phone

Status: implemented

English | [中文](2026-12-10-reply-haptics.zh.md)

## Problem

The reader asked for a vibration while Æven writes its reply in the web client and the mobile app, behind a setting that is on by default. iPhone browsers have no Vibration API, and a page cannot reach the iPhone's haptic engine directly.

## Decision

`@aeven/client-ui-conversation` follows the event window of the chat on screen. Each appended `assistant/chunk` with non-blank `text-delta` plays a tap, at most one per 90 ms, while the page is visible. Settings › General's **Vibrate while Æven replies** switch turns it off; the switch is per device in local storage and on until the reader turns it off. The row shows only where a tap is possible:

- the mobile app, whose `haptics` capability plays the operating system's selection haptic through `expo-haptics` on a `haptic` bridge message;
- browsers with the Vibration API, Android among them, which pulse for 10 ms on a coarse pointer;
- WebKit on iPhone, which plays its selection haptic when an `<input type="checkbox" switch>` toggles, so a tap clicks a hidden switch.

## Alternatives considered

**A tap for each keystroke the reader types.** It answered the wrong moment: the reader wants to feel the reply arrive, and iOS already offers keyboard haptics as a system setting.

**One tap per text delta.** A reply streams many deltas a second; taps closer than 90 ms blur into a buzz.

**Native haptics only.** The app's native route needs no page tricks, but iPhone and Android browsers would get nothing.

## Consequences

- Android's Vibration API and WebKit's switch haptic may refuse a tap before the reader has interacted with the page; a reply follows a sent message, so the page has that interaction in practice.
- The simulator plays no haptics, so the taps are checked on a phone.
