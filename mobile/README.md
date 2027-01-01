# Æven mobile app

English | [中文](README.zh.md)

An Expo app for iOS and Android that runs the Æven web client's own components and CSS as native views. It has no page in a WebView: Metro resolves the `@aeven/*` client packages from source, a JSX runtime of the app's own maps their elements to React Native views, and the app compiles their CSS at build time. The same client plugins Æven Cloud serves run here against the configured Host (`https://chat.aeven.io` by default).

This directory is a standalone npm project. It is outside the pnpm workspace and the repository gates; `npm run typecheck` and `npm run bundle` are its own checks. [BUGS.md](BUGS.md) lists what is reported, changed and seen right.

## Run it on a phone

The app needs a development build; Expo Go lacks its native modules. With the phone connected by cable:

```sh
cd mobile
npm install
npm run ios        # needs Xcode and an Apple developer team
npm run android    # needs Android Studio's SDK and USB debugging
```

The iOS simulator needs no signing team: `npx expo run:ios --device <simulator id>`. The iOS app runs on the iPhone and the iPad; above 1024 points wide both sidebars stand beside the conversation, as in the desktop app.

`EXPO_PUBLIC_AEVEN_ORIGIN` points the app at another deployment and `AEVEN_MOBILE_APP_ID` changes the bundle identifier and Android package (default `io.aeven.app`). `EXPO_PUBLIC_AEVEN_INSPECT=1` builds in the inspector of [src/dom/inspect.ts](src/dom/inspect.ts), which evaluates JavaScript sent as an `aeven://inspect/…` link; a build for a person's phone leaves it out.

An Android build to hand out is signed with Æven's own key. `AEVEN_ANDROID_SIGNING_FILE` is the absolute path of a properties file with `storeFile` (beside it), `storePassword`, `keyAlias` and `keyPassword`; set it when Gradle builds the release. Without it the release build carries React Native's public debug key, which is for measuring on one's own device only. Android installs an update only over an app signed with the same key, so the key must never be lost.

## How it works

- **The client's code is the app.** [src/roster.ts](src/roster.ts) lists the client plugins in the order the web app's Host serves them; [metro.config.js](metro.config.js) resolves them from `packages/` and replaces the few modules that need a browser with ones under [src/native/](src/native/).
- **Elements.** [src/dom/](src/dom/) is the document the client code runs in: `document`, `window`, events, selectors, focus and scrolling ([document.ts](src/dom/document.ts)), and the element-to-view mapping ([elements.tsx](src/dom/elements.tsx)). Files under `src/` import `document` and `window` from there; nothing is global.
- **CSS.** [metro/compile-css.js](metro/compile-css.js) compiles each CSS file once at build time; [src/dom/sheet.ts](src/dom/sheet.ts) and [computed.ts](src/dom/computed.ts) match and compute styles at run time. A file `src/native/styles/<name>.css` is appended to the web file of the same name, for the few rules the phone needs besides.
- **Motion.** Transitions, keyframe animations, the sidebars, sheets, folds, the word fade and blur run in [modules/motion](modules/motion/) on the compositor; JavaScript starts a movement and takes no part in it. A box with the app-only style `rides-keyboard` (the conversation's transcript and composer) stands on the keyboard frame for frame while it moves, and [src/native/Page.tsx](src/native/Page.tsx) gives the page its new height once, at rest; for a field outside such a box the page's foot follows the keyboard every frame.
- **Native parts where a browser would do the work.** The terminal screen ([modules/terminal](modules/terminal/)), the meeting recorder ([modules/recorder](modules/recorder/)), cookies for the sidebar browser ([modules/cookies](modules/cookies/)), and the system appearance ([modules/app-appearance](modules/app-appearance/)). A web view shows only what is itself a web page: the sidebar browser, app previews, and diagrams.
- **A workspace on the phone.** [src/native/phone-workspace.ts](src/native/phone-workspace.ts) keeps a copy of the open chat's folder workspace in the app's documents and mirrors it with the Host when the chat opens, the app returns, a reply ends, or a file changes ([workspace-mirror.ts](src/native/workspace-mirror.ts)). The Files tab reads that copy, so it opens at once and works offline; a call the copy cannot answer goes to the Host.
- **Sign-in.** [src/provider-sign-in.ts](src/provider-sign-in.ts) runs Google, Apple, X and passkey sign-in in the system browser, because providers refuse embedded web views, through the site's `/oauth/desktop/claim` route as the desktop app does.
- **Start.** [src/native/kept.ts](src/native/kept.ts) keeps the chat list, the workspaces and the open conversation of the last visit, so the app opens on them at once and brings them up to date when the Host answers.
- **Push.** [src/push.ts](src/push.ts) asks for notification permission, reads the device's APNs or Firebase Cloud Messaging token and registers it with the Aeven API. Tapping a notification opens its conversation; `aeven://c/<conversation>` does the same.
- **Store.** [src/native/store.ts](src/native/store.ts) sells plans and credit through the App Store and Google Play with `expo-iap` and announces the store to the Account page. A purchase is finished only after the Aeven API granted it. A binary without the `ExpoIap` module announces no store.
- **Report and block.** [`ui-safety`](../packages/client/ui-safety/README.md) is in this app's roster only and acts on iOS only, recognised by the user agent [src/native/shell.tsx](src/native/shell.tsx) states. The same name makes each prompt say it comes from the iPhone or iPad app, which turns on the content check of generated pictures and videos.
- [assets/](assets/) holds the app icon and the splash mark, rendered from the web client's mark (`apps/web/public/favicon.svg`).

## Checks

- [scripts/frames.py](scripts/frames.py) runs a fixed set of motions on a connected Android device and reports late frames from the system's frame statistics.
- The inspector's `__dom` object shows own samples of each surface (conversation, code view, Files pane, dialogs) without touching an account's data.
