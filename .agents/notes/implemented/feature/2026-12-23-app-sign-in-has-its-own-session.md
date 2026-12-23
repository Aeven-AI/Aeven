# Agent Note: Signing in to an app does not use the browser's Æven session

Status: implemented

English | [中文](2026-12-23-app-sign-in-has-its-own-session.zh.md)

## Problem

A person signed out of an app, pressed Continue with X, and was signed in again at once as the account their browser had open in Æven. X never opened. `/apps/authorize` took any Æven session as the answer, and the button's provider started only for a reader without one, so nobody could sign in to an app with another account.

## Decision

- **An app's sign-in starts with nobody signed in.** The gate begins one for each `client_id` and `state`, and the reader signs in or up on the usual screens. The button's provider always starts.
- **It is held by the tab.** `app-session.ts` moves the credential to `sessionStorage`, and its requests omit cookies, so the browser's Æven account is neither used nor replaced. The page ends the session at the API when it returns to the app; the app's own tokens stay.
- **Google shows its account chooser** (`prompt=select_account`), since it otherwise returns a person with one Google account at once.
- **X may finish in another tab.** The sign-in that last left for a provider is kept in `localStorage` for ten minutes, so the tab the X app returns to continues it. A later sign-in to Æven replaces it.

## Alternatives considered

- **Asking "Continue as …" on Æven's page.** It adds a step to every sign-in, and taking another account would change the browser's Æven session.

## Consequences

- Installed apps get this without a new build, since the page is Æven's. `servers/node` passes Google's `prompt` on; before it is deployed, the chooser is missing and the rest works.
- The question naming the app and what it receives still appears once for each account and app.
- X and Apple offer no account chooser to ask for; they sign in the account their own page has.
- A deployment with the `window` provider flow keeps the browser's session, because its provider window does not reach the tab's storage.
