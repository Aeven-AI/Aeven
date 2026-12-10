# Agent Note: The right sidebar's browser in the phone app

Status: implemented

English | [中文](2026-12-10-phone-sidebar-browser.zh.md)

## Problem

The right sidebar's browser works only in the desktop app, where an Electron `<webview>` guest shows the page and the agent drives it over the Chrome DevTools Protocol. The iOS and Android apps are a WebView of the hosted web client, so the Browser entry offered only the extension and desktop dialog, and the agent had no browser on a phone. The reader asked for the browser to work in the apps as it does on the desktop.

## Decision

The phone app lays a native web view over the pane, and the pane drives it as it drives the desktop guest:

- `@aeven/client-ui-sidebar-browser` renders an `<avn-mobile-browser>` placeholder where the `<webview>` goes. The placeholder implements the pane's guest interface, fires the `<webview>` events the pane listens for, and reports its rectangle to the app while the layout moves. The view leaves the screen while a menu, dialog, or suggestion list overlaps it.
- The app (`mobile/src/browser.tsx`, capability `browser`) loads, steers, screenshots, and captures the view on `browser` messages, runs the page's function bodies in it, and answers with `aeven:browser` window events. A browsed page gets none of the shell's bridge.
- The agent's page actions run the same `@aeven/browser-engine`. `mobile-cdp.ts` answers the engine's CDP commands with JavaScript run in the page: evaluation and calls with a per-document object table, DOM mouse, key, and text input with a keyboard's default actions, an accessibility tree computed from the DOM, and app screenshots in CSS pixels. The scripts run as the app's injected script, outside the page's Content-Security-Policy, and never call `eval`.
- The web build emits the engine as an ES module and the pointer overlay as a page script, each named in a `<meta>` of the page; only the phone imports them, so other clients' bundles do not grow.
- The three-dot menu keeps only Reload on the phone, the open-in control opens the app's browser sheet, and the "Use your Chrome" row is hidden.

## Alternatives considered

**A Chromium per account on Aeven Cloud, streamed to the app.** It keeps running while the phone is locked, but it costs server memory per open browser, sites challenge server traffic more, and sign-ins would live on the server instead of with the reader.

**Running the engine inside the app's JavaScript.** It saves a hop per command, but every engine change would wait for an app-store release; served from the web build, it ships with each web deploy.

**Inlining the engine in the sidebar bundle.** It added about 37 KB gzip to every desktop and web client for code only the phone uses.

## Consequences

- Input reaches pages as DOM events with `isTrusted` false. A page that reacts only to trusted input or only to touch events ignores the agent there.
- Frames, file uploads, and answering JavaScript dialogs are not available in the phone browser; the engine reports each.
- The agent drives the browser only while the app is in the foreground, since the phone suspends the app's web views otherwise.
- The browser's activity pill is drawn by the page under the native view, so it is hidden while the view shows.
- The iPhone app no longer declares app-bound domains (`WKAppBoundDomains`), because WKWebView then refuses injected script in every web view for any other site. The iPhone app therefore runs no service worker; Android is unaffected.
- The app binary must be rebuilt for the `browser` capability; older binaries keep the extension dialog.
