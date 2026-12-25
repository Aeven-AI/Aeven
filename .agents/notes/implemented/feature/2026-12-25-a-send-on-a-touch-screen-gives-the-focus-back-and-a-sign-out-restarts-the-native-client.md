# Agent Note: A send on a touch screen gives the focus back, and a sign-out restarts the native client

Status: implemented

English | [中文](2026-12-25-a-send-on-a-touch-screen-gives-the-focus-back-and-a-sign-out-restarts-the-native-client.zh.md)

## Problem

After a send the composer kept the focus on every device, so on a phone the on-screen keyboard stayed over the reply; the product owner asked for it to leave, in the native client and on the web. In the native client the account menu's Sign out ended the session and then called `window.location.assign('/')`, which that client treated as a route change: the application stayed mounted with the old reader drawn, on a document that had left its session, so later requests went out without a credential.

## Decision

`InputBar` calls `leaveFieldOnTouch()` after `keyboard.submit` on both send paths, the key and the primary button: where `(pointer: coarse)` matches, the active element is blurred. `ui-auth-aeven` exports `pageIsLeaving`. The native client's `location.assign` loads the client anew when the document has left its session, and its `location.reload()` does the same: the boot loop ends the running client and starts again from the sign-in check.

## Alternatives considered

- **Blur in the native editor only.** The web on a phone has the same keyboard over the same reply, and the owner asked for both.
- **Blur on every device.** With a hardware keyboard the next message is typed at once; the focus stays there.
- **Make every same-origin `location.assign` a restart in the native client.** Opening a chat from a notification uses it as navigation; a restart there would be slower for no gain.

## Consequences

A tablet with a hardware keyboard and a coarse pointer loses the focus after a send as a phone does. In the native client `location.reload()` restarts the client, where it did nothing before.
