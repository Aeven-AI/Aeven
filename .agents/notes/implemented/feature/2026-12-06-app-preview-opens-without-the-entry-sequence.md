# Agent Note: a page of a preview site opens without the entry sequence

Status: implemented

English | [中文](2026-12-06-app-preview-opens-without-the-entry-sequence.zh.md)

## Problem

On 2026-12-06 the owner reported that an artifact link such as `https://chat.aeven.io/c/<id>#!file=…/index.html` took seconds to show its app in the right sidebar. Measured in the browser that day with the app shell cached, one round trip to the Host cost about 200 ms, and the page reported ready about 3.7 s after the reload.

- **The frame started late.** The pane asked `POST /api/app-preview` only once the file's viewer had mounted, at about 1.5 s, after a round trip that asked whether the file can be previewed. The answer took 0.34 s to 0.84 s.
- **The frame always ran the entry sequence.** Its address was `/__aeven/enter?to=…`, so each visit loaded the entry document, exchanged a grant, registered the service worker and loaded the page again: three to four round trips, although the service worker of a browser that had opened the site kept a credential valid for `credentialTtlMs`.

The site design is recorded in [app preview on its own origin](2026-12-03-app-preview-on-its-own-origin.md).

## Decision

- **The Host answers the page's own address.** `url` of `POST /api/app-preview` is `<origin>/<page path>`. A browser whose service worker states a valid credential receives the page; any other navigation receives the entry document under `404`, which obtains a credential and loads the same address. A Host without the account directory answers a request that states no credential from the site's published copy, so there `url` of a published site stays the entry address.
- **The browser keeps each page's site.** `@aeven/client-ui-sidebar-files` stores the Host's last answer for a page without its grant, in `localStorage` under `aeven.preview-sites.<user id>`, at most 200 pages. The viewer frames a kept page at once and replaces it with the Host's answer when that arrives. A `404` from the Host, a publish, an unpublish and a film page drop the kept page.
- **The request leaves when the file is asked for.** The conversation's Files pane mounts about 1.5 s into a reload, so the plugin provides `sitePages.prepare` from its start; `@aeven/client-ui-artifacts` calls it for the page an artifact link names, and `sidebarFiles.open` calls it before the viewer mounts. The viewer takes that answer if it was asked for within the last 10 s. A page with a kept site skips the round trip that asks whether the file can be previewed.
- **The grant waits for the frame.** The viewer hands the frame's first request for a grant the one that came with the Host's answer, also when the frame started from a kept page and asks before the answer arrived.

## Alternatives considered

- **Send the credential in a cookie.** The site would load without a service worker, but a framed site of another origin gets no third-party cookie in current browsers, which is why the site reads through a service worker.
- **Keep the credential in the app and pass it in the frame address.** The address is visible to the page and to its history, and the credential would outlive the frame.
- **Preload the frame before the viewer mounts.** A frame moved in the document loads again, so the preloaded one would be discarded.

## Consequences

- A page opened again in the same browser needs one request for its document, which the browser may answer from its cache after an entity-tag check.
- A kept page frames a site before the Host has confirmed that the reader may still open it. The site admits only a browser that holds its credential, so a reader who lost access sees the entry document until the Host's `404` removes the frame.
- Where a site was published from another device on a Host without the account directory, a kept page address shows the published copy until the Host answers with the entry address.

## Verification

- `packages/host/app-preview/tests/site.spec.ts` covers the address the Host answers and the entry document under `404`.
- `packages/client/ui-sidebar-files/tests/files-pane.client.spec.tsx` covers the framed site and its grant.
