# Agent Note: Android push through Firebase Cloud Messaging

Status: implemented

English | [中文](2026-12-11-android-push-fcm.zh.md)

## Problem

[Push notifications](2026-12-10-push-notifications.md) reached browsers, the iPhone app and the desktop app. The Android app answered `unavailable`, because it had no Firebase project and the Aeven API had no Android sender.

## Decision

Android devices register an FCM registration token as a fourth channel, `fcm`, beside `web`, `apns` and `desktop`.

- **The app** creates the `default` notification channel, asks for permission and reads the token through `expo-notifications`. It answers the page with the token and its kind (`apns` or `fcm`). Android 13 and later asks for the permission only once a channel exists. `app.config.ts` names `default` the default channel, so a Firebase notification that names none shows there. A build without `google-services.json` has no Firebase app, and the token request rejects; the app answers `unavailable`.
- **The page** registers `{ kind: "fcm", token }`. An iOS app built before this answers without `kind`, so a missing kind means an APNs token.
- **The Aeven API** (servers/node `FcmSender`) sends through the FCM HTTP v1 API. It signs an RS256 JWT with the Firebase service account named by `FCM_CREDENTIALS_PATH`, exchanges it for an access token and reuses that until five minutes before it expires. A message carries the title and line as `notification`, the event as string `data`, high priority, a one-hour TTL and the chat's collapse key as `collapse_key` and notification `tag`, the way APNs uses `apns-collapse-id`. FCM answering `UNREGISTERED` or `SENDER_ID_MISMATCH` removes the device.

The Firebase project is `aeven-app`, with Google Analytics and Gemini off. `google-services.json` stays out of git: the Android build reads it from `AEVEN_ANDROID_GOOGLE_SERVICES_FILE`.

## Alternatives considered

- **`firebase-admin` on the server.** It would replace about forty lines of token code with a large dependency tree for one HTTP call; the APNs sender already signs its own JWT the same way.
- **Expo's push service.** It would route every notification through Expo's servers and add an account the deployment depends on.

## Consequences

- An Android build needs the Firebase app's `google-services.json`; one built without it reports push as unavailable.
- The Aeven API delivers to Android only once `FCM_CREDENTIALS_PATH` names the service account key; until then `GET /config` reports `fcm: false` and `fcm` devices receive nothing.
- A registered Android token is reused across app starts; a rotated token reaches the API on the next start, as an APNs token does.
