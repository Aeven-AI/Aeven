# Agent Note: A sign-in in an iPhone Home Screen web app finishes in the app

Status: implemented

English | [中文](2026-12-21-home-screen-sign-in-finishes-in-the-app.zh.md)

## Problem

chat.aeven.io added to an iPhone Home Screen runs as a web app whose scope is its own origin. A passkey sign-in went to `aeven.io/oauth/passkey`, which iOS opens in an overlay, and the redirect back to `chat.aeven.io/oauth-result/…` loaded inside that overlay. The overlay signed in and asked about notifications, where iOS refuses every permission request, so Enable did nothing. The app behind it stayed on its passkey screen with the button spinning, until the reader closed the whole app. Google, Apple and X sign-ins took the same route.

## Decision

- **A Home Screen web app collects the sign-in itself.** In an iPhone or iPad Home Screen web app (`navigator.standalone`), every provider starts with `app=desktop` and the SHA-256 of a verifier, as the desktop and mobile apps do. The server stores the finished sign-in for the page, the overlay ends on the server's signed-in page, and the page claims the session from `/oauth/desktop/claim` and finishes it through `/oauth-result`. A reader who comes back without finishing gets the form back.
- **No notifications question outside a Home Screen web app on an iPhone or iPad.** Safari grants notifications only to a Home Screen web app, so a Safari tab or the overlay shows neither the question nor the Settings row.

## Alternatives considered

- **Passkey sign-in on the client's own page.** WebAuthn allows the `aeven.io` relying party from `chat.aeven.io`, but the server checks the assertion's origin, the passkey unlock runs on the server's page, and the Google, Apple and X sign-ins would still leave the app.
- **The `app=web` handoff X uses.** The server hands off only a sign-in finished in a browser without the start's session, and the overlay shares that session, so the result would still return into the overlay.

## Consequences

- The overlay stays open on "Signed in" until the reader closes it; the app is signed in behind it.
- The server needs no change: the `app=desktop` route and the claim's cross-origin answer to chat.aeven.io are already live.
