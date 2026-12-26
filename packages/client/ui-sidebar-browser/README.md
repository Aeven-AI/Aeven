---
description: "Right sidebar browser: an Electron webview guest for HTTP(S) pages beside a session, its chrome, and the agent's browser automation."
kind: "package-reference"
---

# @aeven/client-ui-sidebar-browser

English | [中文](README.zh.md)

## Summary

The right sidebar's browser pane, for a session viewed in the Electron desktop shell. The pane embeds an Electron `<webview>` guest and drives it from its own chrome: an address bar that resolves what the reader types into an address or a search, Back and Forward in one glass pill, a reload control at the start of the glass address pill, a three-dot menu with the screenshot, open-DevTools and zoom, whose card takes the menu's opaque fill because it lies over a visited page, a search-engine row in Settings → Appearance, and a link menu that sends a clicked link to this pane, to the Host's Chromium, or to the operating system's browser. Sign-ins and site data are kept per Aeven account, so a site signed in to once stays signed in beside every session and after a restart. The agent's pointer is one arrow across the page and the pane's chrome: a page action draws it inside the page, as the Aeven extension draws it in its tabs, so it stays put when the page scrolls and fades 20 seconds after the last action; a navigation, back, forward, reload, or menu press glides it from where it stood onto the address field or the control, and each action runs once the arrow has arrived. While the agent acts in the pane, a pill along the bottom of the page names the current step ("Æven · Scrolling"), reads "Æven needs your input" during a handoff, and "Æven finished" for four seconds when the turn ends. The same guest answers the agent's `browser_*` tools through the `browser/automation` Remote Event, so the model drives the page the reader is looking at. A session the desktop window does not show, as when the reader drives it from Aeven Web on another device, has no pane that could mount, so its status answers that a navigation opens a new tab of the reader's browser through the extension, and a navigation opens that tab. Served over HTTP there is no webview and no shell bridge: the browser kind opens the Host's Chromium window instead, and a link opens in the tab itself.

On an Aeven web page the reader's own browser, reached through the Aeven extension, is the session's browser. A status answers that a navigation opens a new tab there, and a navigation without a current extension tab opens one at the address in the extension's Aeven tab group. A request that needs the extension while it is missing opens a modal that links the extension's Chrome Web Store page; the request waits while the modal is open and continues as soon as the extension greets, which happens without reloading the page. The wait ends 5 seconds before the tool's deadline: the model is told to end its turn, the modal stays open, and an install after that offers a Continue button that sends a message to the session. The modal also offers **Open in Æven Desktop**, which continues the conversation in the desktop app through an `aeven://` link, and **Download Æven Desktop**; once the desktop app takes the link the request fails and the model is told to end its turn, and when nothing opens the modal stays and suggests the download. Closing the modal fails the request. The sidebar's Browser launcher on a web page shows the same modal when the extension is missing. A browser that cannot install Chrome Web Store extensions, such as Firefox, Safari, or any phone browser, gets a modal that names the supported browsers and the desktop download, and the request fails at once. The extension row sits under Settings → Appearance → Advanced, above Developer mode; while the extension is not connected, it offers the store page. Every status answer from the page carries `surface: 'user-browser'`, and every history search reads the reader's browser through the extension.

On both the desktop shell and a web page, the session whose agent acted in an extension tab during the running turn tells that tab about its hand-offs and its end (`extension-attention.ts`), through the extension's `indicate` operation: a hand-off sends `input` with the agent's message, and the turn's end (`api-session/status` false) sends `done`, unless a hand-off is still waiting. The extension shows each in the tab and as a notification; an extension too old to know `indicate` refuses it, and the refusal is dropped.

In the Æven phone app (the shell's `browser` capability), the pane is the same as on the desktop: an `<avn-mobile-browser>` placeholder stands where the `<webview>` would, and the app lays a native web view exactly over it (`mobile-guest.ts`, mobile `src/browser.tsx`). The placeholder reports its rectangle while the layout moves, and the view leaves the screen while a menu, dialog, or the address bar's suggestions overlap it. The agent's page actions run the same `@aeven/browser-engine` against that view: `mobile-cdp.ts` answers the Chrome DevTools Protocol commands the engine sends with JavaScript the app runs in the page, outside the page's Content-Security-Policy. Mouse and key input are dispatched as DOM events, screenshots come from the app at CSS-pixel size, and the pointer is the same overlay script. The engine and the pointer script are served by the web build as separate files that the page names in `<meta name="avn-browser-engine">` and `<meta name="avn-browser-overlay">`, and only the phone imports them. The three-dot menu offers the hard reload, zoom, Clear cache and the screenshot there, and Clear cookies where the app can clear the web view's cookies while keeping its own sign-in (the shell's `browser-cookies` capability); a phone web view has no DevTools and no appearance override. The open-in control opens the page in the app's browser sheet, and the "Your Chrome" row is not shown.

On mobile layouts, each extension prompt action fills the dialog’s content width on its own row.

## Table of Contents

- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

## Model Experience

### Browser automation

#### What the model sees

The session's page through the `browser_*` tools: the address, title, and load state a status or navigate returns, and the JSON result of each action performed in the guest; the tool schema and its wording belong to `avn-tool-browser`.

#### Token effect

Only the tool results `avn-tool-browser` renders reach a request; the pane's chrome, menus, and pointer add no text.

#### KV Cache effect

None; the pane draws state the session already logged.

## Known Limitations and Deferred Work

- **The phone browser's input is not trusted input** — the agent's clicks and keys reach a page in the phone app as DOM events (`isTrusted` false), so a page that acts only on trusted input or only on touch events does not react; frames, file uploads, and answering JavaScript dialogs are not reachable there, and the native view is drawn over the page, so the activity pill under it is hidden while the view shows.
- **The embedded guest requires the desktop shell** — a web page has no `<webview>` and no shell bridge, so the sidebar's Browser launcher opens the Host's Chromium when the Host has one, and otherwise, as on Aeven Web, a new tab of the reader's own browser through the extension, showing the install modal or the unsupported-browser modal when needed; the pane's link menu is not installed.
- **A page whose browser cannot run the extension yields on a Host with its own Chromium** — the Host sends each browser request to every Client of the account and the first rejection fails it, so a Safari or Firefox page beside the desktop app passes the status, tab list, and requests that need the extension on to the desktop app's pane and the Host's Chromium instead of answering that no browser is available; on a Host without a Chromium, as on Aeven Web, it still answers that, so a second page there in a browser that can run the extension is overridden. A page served from a loopback address (`localhost`, `127.0.0.1`) on such a Host yields the same way while no extension is connected, because the Web Store extension refuses to connect to local pages and only a development install trusts them: the reader of a desktop Host's own web page is never asked to add an extension that could not answer.
- **A session with no mounted pane has no page** — the automation event passes on and the tool reports the browser closed, so the agent drives this pane only while the reader has it open.
- **Invariant omission** — No invariant companion is published because this package keeps no host-side state: the Host half registers one settings namespace and reads one Remote, while the guest, its link handling, and the automation replies exist only in the page and leave with it.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
