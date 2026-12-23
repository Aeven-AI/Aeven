# Æven mobile shell

English | [中文](README.zh.md)

An Expo app that presents the Æven web client (`https://chat.aeven.io`) in a full-screen native WebView on iOS and Android. It bundles no web assets, so a web deploy reaches the app without a store release.

This directory is a standalone npm project. It is outside the pnpm workspace and the repository gates; `npm run typecheck` and `npm run bundle` are its own checks.

## Run it on a phone

The shell needs a development build; Expo Go lacks its native configuration. With the phone connected by cable:

```sh
cd mobile
npm install
npm run ios        # needs Xcode and an Apple developer team that allows associated domains
npm run android    # needs Android Studio's SDK and USB debugging
```

For the iOS simulator, build without a signing team by leaving out the associated domains: `AEVEN_IOS_ASSOCIATED_DOMAINS=0 npx expo run:ios --device <simulator id>`.

`EXPO_PUBLIC_AEVEN_ORIGIN` points the shell at another deployment and `AEVEN_MOBILE_APP_ID` changes the bundle identifier and Android package (default `io.aeven.app`).

## How it works

- [src/App.tsx](src/App.tsx) is the one screen. The WebView loads only the configured origin; every other address opens in the system browser.
- [src/bridge.ts](src/bridge.ts) defines `window.avnMobile` (`protocolVersion`, `platform`, `capabilities`) before the page's scripts run, and the JSON messages the page and the shell exchange.
- [src/provider-sign-in.ts](src/provider-sign-in.ts) runs Google, Apple, X and passkey sign-in in the system browser, because providers refuse embedded WebViews. It uses the site's existing `/oauth/desktop/claim` route, as the desktop shell does, and the page then exchanges the result itself so the session cookie is stored in the WebView.
- `aeven://c/<conversation>` opens a conversation.
- The `haptics` capability plays the system's selection haptic through `expo-haptics` for each `haptic` message, which the page sends while a reply streams.
- [src/browser.tsx](src/browser.tsx) is the right sidebar's browser (the `browser` capability). The page reports where its browser pane sits, and the app lays a native web view exactly over it, taking it off screen while a menu or dialog of the page overlaps it. The page loads, steers, captures, and reads it through `browser` messages, and runs the agent's page actions in it as JavaScript; each load and each answer comes back as an `aeven:browser` window event. A browsed page gets none of the shell's bridge. A link with a scheme other than http(s), such as `mailto:` or `tel:`, opens where the phone handles it, and Android's back button steps back in the browser on screen first. Screenshots go through `react-native-view-shot` and the capture control copies to the clipboard through `expo-clipboard`.
- [assets/](assets/) holds the app icon (light and dark on iOS, adaptive on Android) and the splash mark, rendered from the web client's mark (`apps/web/public/favicon.svg`). The splash is white in light mode and uses the web preloader's dark background in dark mode, and the screen behind the page keeps that background until the page paints.
- [src/push.ts](src/push.ts) answers the page's `push-register` message: it asks for notification permission and tells the page the answer at once as the `aeven:push-permission` window event, then reads the device's push token through `expo-notifications` and hands it over with its kind as the `aeven:push-token` window event, which registers it with the Aeven API. The token is an APNs token on iOS and a Firebase Cloud Messaging token on Android, where the app first creates the `default` notification channel that Firebase notifications show in. A token that has not arrived within 20 seconds is reported as unavailable. Tapping a notification opens its conversation. The iOS simulator has no APNs token; real push needs an iPhone. An Android build needs the Firebase app's `google-services.json`, named by `AEVEN_ANDROID_GOOGLE_SERVICES_FILE`; without it Android reports push as unavailable.
- [src/native/store.ts](src/native/store.ts) sells plans and credit through the App Store and Google Play with `expo-iap`, and announces the store to the Account page as `window.avnStore`. A purchase is finished only after the Aeven API granted it; what stays open is handed over again when the app connects to the store and each time it returns to the foreground. A binary without the `ExpoIap` native module announces no store, so the Account page sells nothing there. The products have to exist in App Store Connect and Google Play before a price shows.

## Spike checklist

A development build logs a `WebView probe` report to the Metro console on every page load: service worker support and control, WebAuthn client capabilities (including PRF), media devices, and safe-area insets. Check on a real iPhone and a real Android phone:

1. **Passkey.** Sign in with a passkey, and unlock encrypted sync. Read `webAuthnCapabilities` in the probe.
2. **Provider sign-in.** Google, Apple and X each end signed in inside the app. On Android the browser tab does not close by itself.
3. **Session.** Still signed in after force-quitting and reopening the app.
4. **Streaming.** A running answer continues or recovers after the app is in the background for a minute.
5. **Composer.** The keyboard does not cover the input, and the page fills the screen under the status bar and home indicator.
6. **Service worker.** `serviceWorkerControlled` is true on the second load on Android; the iPhone app runs no service worker, because WKWebView runs one only inside app-bound domains, which block the sidebar browser's scripts.
7. **Media.** Voice dictation, camera capture, and attaching a file.
8. **Downloads.** Export a CV or a file from a conversation.
