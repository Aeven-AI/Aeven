# Agent Note: Push notifications across desktop, web and the mobile app

Status: implemented

English | [中文](2026-12-10-push-notifications.zh.md)

## Problem

Æven had no notification outside its open window. A reader who started a long run, or a bot, had to keep the window in front to see that it finished, failed or waited for an answer. App Review also expects a mobile app that wraps a website to offer more than the website does, and notifications are one of the expected native features.

## Decision

Notifications have three parts.

**The Host reports moments.** `@aeven/push-notify` sends `POST /api/cloud/push/notify` to the Aeven API under the conversation owner's credential. It reports four moments:

- **finished**: the agent went idle after a turn that completed;
- **failed**: the agent went idle after a turn that failed, or a bot run failed;
- **needs-input**: an approval, question or location request stayed unanswered for a grace period, 3 s by default;
- **bot-finished**: a bot run settled with something to report.

Bot runs report from the new `automations/run/settled` event. While a run executes, `Automations.executesRun` keeps the conversation's own idle moment from reporting twice.

**The Aeven API decides delivery.** servers/node stores each device's registration (`/api/cloud/push/devices/<id>`), holds every notification back while any device of the owner reports presence on that chat (`/api/cloud/push/presence/<id>`, 70 s expiry), and sends to each channel:

- browsers: Web Push with VAPID keys;
- the iPhone app: APNs with a token-based key;
- the desktop app: a stream it holds open (`/api/cloud/push/stream`).

The API also words the line a notification shows in the account's language. A notification carries the chat title and that line, never message text.

**The client registers and reports presence.** `@aeven/client-ui-push` adds one **Notifications** switch per device in Settings › General. It reports the chat a visible page shows, follows the desktop stream, and opens a chat from a clicked notification. The service worker shows Web Push deliveries. The mobile shell answers the page's `push-register` message with the APNs token from `expo-notifications`, and opens a tapped chat.

**Notifications start on, or are asked for, after sign-in.** While the account has not chosen on a device, the device turns notifications on where the operating system already allows them, which the desktop app always does. Elsewhere a modal holding the same switch asks, after the passkey popup that follows a sign-in, until the reader closed it twice. The reader's choice and the dismissal count stay in the device's storage per account, beside the switch, because permission is granted per device.

## Alternatives considered

**Expo's push service.** One token API for iOS and Android, but every notification's title would pass through a third party, and it adds a dependency on Expo's servers for delivery.

**The client decides whether to notify.** A page can only notify while it is loaded. The Host and the API see every run, including runs of a closed browser or of a Host whose reader is on another device.

**Electron's main process holds the desktop stream.** It would notify with the window closed in background mode, but it would need the reader's bearer outside the page. Deferred until background delivery is asked for.

## Consequences

- Notifications need the Aeven API to have VAPID keys (web) and an APNs key (iPhone) configured; without them that channel is off and `GET /api/cloud/push/config` says so.
- iOS delivers Web Push only to a page added to the Home Screen; an iPhone browser tab shows no Notifications row.
- The desktop app notifies only while its window is open.
- Android registers through Firebase Cloud Messaging, as [Android push](2026-12-11-android-push-fcm.md) describes; an Android build without the Firebase app registers nothing.
