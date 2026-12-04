# Agent Note: A web page whose browser cannot run the extension yields the agent's browser on a Host with its own Chromium

Status: implemented

English | [中文](./2026-12-04-unsupported-web-page-yields-browser.zh.md)

## Problem

On 2026-12-04 the owner asked a session on the local Host to open LinkedIn while the same Host also served `localhost:3080` in a browser without Chromium client hints. `preview_status` returned the desktop app's answer that the sidebar browser opens on navigation, but `preview_navigate` failed with "The user's browser cannot run the Aeven extension", and the agent fell back to the Host's Chromium on port 9333. The gateway sends each forwarded `browser/automation` request to every Client of the account; the first result settles it and the first rejection fails it. The web page rejected at once, before the desktop app's pane finished opening the address, and its status and empty tab list answered as fast, so whichever Client answered first decided what the agent saw.

## Decision

- **The page yields only where its answer is false.** `installPageExtension` passes `status`, the `tabs` list, and every request that needs the extension on with `next()` when the page's browser cannot install the extension, no extension is connected, and the page carries `__AVN_HOST_CHROMIUM__`. That global is written only by a Host that loads `browser-chromium`, whose Chromium or desktop app can still serve the agent, so "no browser is available in this session" does not hold there.
- **Aeven Web keeps its answer.** The hosted bundle disables `browser-chromium`, so its pages carry no global and still reject with the unsupported explanation and the `offer_desktop` instruction, which is true when the page's browser is the only one.
- **The sidebar launcher never yields.** The reader pressed it on this page, so it still calls `ExtensionPrompt.require` and shows the unsupported-browser modal.

## Alternatives Considered

- **Let the gateway prefer a later result over an early rejection.** It fixes every Client combination, including two pages on Aeven Web, but changes settlement for all forwarded waterfalls; it was left for a separate change.
- **Delay the page's rejection.** A timing window would race the pane's load time and adds a tunable without an owner.

## Consequences

Beside the desktop app, a Safari or Firefox page on the local Host no longer overrides the sidebar browser; alone on that Host, the agent hears from the Host's fallback and `preview_status` points it at the Host's Chromium. On Aeven Web, a second page in an unsupported browser still overrides a page that can run the extension, and a Chromium page without the extension still answers `status` and the tab list beside the desktop app; both stay open until the gateway's settlement changes.
