# Agent Note: The mobile app runs the web client as native views

Status: implemented

English | [中文](2026-12-24-the-mobile-app-runs-the-web-client-as-native-views.zh.md)

## Problem

The mobile app was a shell around a WebView that loaded the hosted web client. Motion ran in the page, so sidebars, sheets and scrolling were slower than on other apps of the phone, and whatever a browser page cannot do was missing: a terminal drawn by the system, a local dictation model, recording with the screen locked, and files kept on the phone. A first rebuild drew every screen again by hand in React Native; its look and functions drifted from the web client's with each screen.

## Decision

[`mobile/`](../../../../mobile/README.md) runs the web client's own TSX and CSS. Metro resolves the `@aeven/*` client packages from source; a JSX runtime of the app maps their elements to React Native views, a document of the app's own gives them `document`, `window`, events, selectors and focus, and their CSS is compiled at build time and matched at run time. The app loads the client plugins Æven Cloud composes, so a function or a rule added on the web reaches the app with the next build and needs no second implementation.

Motion runs on the compositor in a native module that JavaScript only starts. Native modules stand in where a browser would do the work or cannot: terminal, recorder, cookies. Speech is transcribed online, as on the web: a local Whisper model took too much of a phone and was removed. A web view remains for content that is itself a web page.

Shared packages changed where the phone needed a seam and the web gained from it too: a journal and the workspace list publish what a page kept from its last visit until the Host answers (`ctx.remote.$kept`), workspace files take an upload over HTTP, and several components moved state from JavaScript into CSS so the same rule serves a touch screen.

## Alternatives considered

**Keeping the WebView** leaves motion and input in a page and keeps every native function behind a message bridge. **Drawing the screens by hand** was tried and abandoned: two implementations of one design do not stay equal. **A full sync engine on the phone** for workspaces was rejected for its cost in battery and storage; the phone mirrors the open chat's workspace with the Host instead.

## Consequences

The app supports the CSS and DOM the client uses, not all of either; a client change that uses something new can need work under `mobile/src/dom`. `mobile/` stays outside the pnpm workspace and the repository gates, so a change to a shared client package is checked on the phone by building the app. `mobile/BUGS.md` records what is open.
