---
description: "Notifications on this device: the question after sign-in, the Settings › Appearance switch, the chat presence that holds notifications back, the desktop app's notification stream, and opening chats from notifications."
kind: "package-reference"
---
# @aeven/client-ui-push

English | [中文](README.zh.md)

## Summary

The device side of Æven's notifications. The Host reports moments through `@aeven/push-notify`, and the Aeven API delivers them to the reader's registered devices. This plugin covers five things:

- **The switch**: a **Notifications** row in Settings › Appearance, one per device and account. Turning it on asks the operating system's permission and registers the device under `/api/cloud/push/devices/<id>`. Each channel registers differently: a browser registers its push subscription for the service worker, the mobile app its operating system's push token, an APNs token on iOS and a Firebase Cloud Messaging token on Android (through `window.avnMobile`'s `push` capability), and the desktop app itself. Brave refuses web push while its "Use Google services for push messaging" setting is off; turning the switch on there opens a dialog that names the setting. Turning it off removes the registration. A registration renews on every start, so a rotated token reaches the API. A page notifications cannot reach shows no row, such as an iPhone or iPad page outside a Home Screen web app: a Safari tab, or the overlay a Home Screen web app shows another site in, where every permission request is refused.
- **The question after sign-in**: while the account has not set the switch on this device, each start of the signed-in page settles it. Where the operating system already allows notifications, the device turns them on without asking. The desktop app always allows them, and a browser does once the reader allowed the site. Otherwise a modal asks, once no other dialog has shown for three seconds, so it follows the passkey popup after a sign-in. Its **Enable** button closes the modal as soon as the operating system allows notifications; the registration finishes behind it, and one that cannot finish yet, such as an iPhone without a push token, runs again at the next start. Its **Close** button, or closing the modal otherwise, counts a dismissal; after two the question no longer opens for that account on that device. It also stays closed when the browser refuses notifications to the site, or when the deployment has no Web Push key for a browser to subscribe with.
- **Presence**: while the page is visible and its window has focus, it reports the chat it shows to `/api/cloud/push/presence/<id>`, every 30 seconds and whenever the chat changes. When hidden or unfocused, such as a desktop window behind another app, it removes the report. In the mobile app being visible is enough, since its web view need not report focus before a tap. The API holds back every notification about a chat the reader looks at on one of their devices, also for devices whose switch is off.
- **Desktop delivery**: the desktop app holds `/api/cloud/push/stream` open while the switch is on. It shows each delivery as a system notification through the page's `Notification` API.
- **Opening a chat or an invitation**: a clicked notification opens its chat, and one about an invitation to a shared workspace or chat asks whether to join (`invitation/open`). The click arrives as the service worker's `aeven-push/open` message, the mobile app's `aeven:push-open` event, or a desktop notification's own click.

## Table of Contents

- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="model-experience"></a>
## Model Experience

None, as this package is a browser-side notification setting and Aeven API registration that registers nothing model-facing.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **The desktop app notifies only while it runs**: delivery rides the page's stream, so a closed window in background mode shows none.
- **Android needs a Firebase build**: an Android app built without `AEVEN_ANDROID_GOOGLE_SERVICES_FILE` has no Firebase app and answers `unavailable`.
- **Browsers on plain http get no push**: the service worker registers over https only, so a page on a LAN address or a local development server shows the row but cannot subscribe.
- **Invariant omission** — No invariant companion is published because the switch, the presence and the stream are each one page's requests to the Aeven API, which owns the registrations and the delivery decision.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

Design: `.agents/notes/implemented/feature/2026-12-10-push-notifications.md`.

</details>
