# Agent Note: Opening the Host's Chromium names no session

Status: implemented

English | [中文](2026-12-01-host-chromium-open-names-no-session.zh.md)

## Problem

On 2026-12-01, pressing Open in Chrome in the desktop app's sidebar browser address bar did nothing. The console logged `opening Chromium failed RemoteError: session "…" is replicated from another device; fork it to continue`. `browserChromium.open` in `packages/web/browser-chromium/src/index.ts` took an `Agent` as its first parameter, so the Typert gateway loaded the session before the call ran. Session sync marks every conversation this device is not continuing as a replica (701 of 750 local sessions on the reporting machine), and session persistence refuses to load a replica. The method never read the agent, because every session shares one browser profile.

## Decision

`browserChromium.open(url, signal)` takes no session. The Client's `openChromium`, the pane's `openInChrome`, `ChromeAccess.launch`, and the desktop link handler's system-browser route call it with the address alone. A link opened while no session is current now tries the Host's Chromium before the system browser, like a link opened from a session.

## Alternatives considered

Claiming the session before opening would make the browser button take a synced conversation over from the device running it. Falling back to the system browser on failure would open a browser the agent's DevTools tools cannot drive, which the Host's Chromium exists to avoid.

## Consequences

Open in Chrome, the sidebar Browser launcher, and Aeven's Chrome tab launch work in every conversation, synced or local. `@aeven/browser-chromium` no longer depends on `@aeven/agent`.

## Verification

`packages/web/browser-chromium/tests/open.spec.ts` drives `open` against a fake DevTools endpoint with only an address, and `host-chromium.client.spec.ts` asserts the launcher calls `open('')`. In the desktop app, Open in Chrome on a replica conversation's YouTube tab opened that page in the Host's Chrome on port 9333.
