# Agent Note: Aeven Web keeps files and pictures in a service worker's cache

Status: implemented

English | [中文](2026-12-02-web-file-cache-service-worker.zh.md)

## Problem

On Aeven Web every card picture, generated file and clip is read from the hosted Host across a 200 ms round trip, through a Host busy with the page's start-up calls. Measured on 2026-12-02: a first visit to the Created page fetched 20 pictures at about 1 second each, and a visit a minute later fetched 147 more at 0.4 to 5.5 seconds each. The browser's HTTP cache held 185 of 200 pictures at one moment and none of them ninety minutes later, although the Host marks them immutable: a browser may drop its cache at any time, and a hard reload bypasses it. File answers were sent `no-store`, so files were never kept at all.

## Decision

Aeven Web registers a service worker (`apps/web/src/sw.ts`, built to `/sw.js`) that answers same-origin `GET` requests of the file routes from a cache of its own: `/api/artifact-preview`, `/api/workspace-file`, `/api/attachment-file`, `/api/attachment-image`, `/api/file`, `/api/motion/preview` and `/api/motion/replay`. Every other request is left to the browser, so a faulty worker cannot break the app's code, calls or socket.

The Host says which answers never change. An answer marked `immutable`, a card picture addressed by its id or a stored copy addressed by its content, is served from the cache without the network. Any other answer is checked with its `ETag`: `/api/workspace-file` now sends the file's version as `ETag` and answers 304 for it, so an unchanged file costs one small request and a changed one replaces its copy. When the Host cannot be reached the copy is served as it is. A newer picture of a file removes the older one, a part of a clip is cut from the whole copy, and copies beyond 2 GB per account leave least recently used first. A first answer is sent on as it arrives while the same bytes are kept. The parts a player asks for before a clip is kept are read from one shared download ([Agent Note](../bug-fix/2027-01-01-a-clip-s-parts-share-one-download.md)). The worker's own whole-body requests are sent `no-store`, because a whole-body request in the browser's HTTP cache holds the address's entry until its last byte, and a player's request for a part of the same address waits behind it (measured 4.6 seconds for a 14 MB clip). Every answer the worker gives is a response it made, never the Host's response passed through, because Chrome's video player fails a clip whose parts come partly from the worker and partly from the network (`PIPELINE_ERROR_READ: data source error`).

The cache belongs to one account: the page names the signed-in account to the worker, a request made while the worker knows none is not kept, and another account's cache is deleted when the account changes or signs out. A page that only finds nobody signed in, such as one loaded while the Host restarts, tells the worker nothing, so the kept files survive it. The Created page hands the worker its card pictures, which it fetches three at a time, so a card scrolled into view paints from the cache.

The hosted deployment keeps a second copy in front of the Host, for an account's other browsers and devices. Its reverse proxy asks the Host which account a request's cookie belongs to (`/api/artifact-preview?account=1`, an answer it keeps 30 seconds in memory), then keeps the immutable answers of `/api/artifact-preview`, `/api/attachment-file` and `/api/attachment-image` under the account's id and the address. An answer the Host does not mark immutable is never kept, and a request the Host names no account for goes to the Host as before. The proxy's configuration lives on the deployment's machine, not in this repository.

Only a page served over HTTPS registers the worker. The desktop window reads the same files from its own machine.

## Alternatives considered

**The browser's HTTP cache alone.** It needs no code, and the Host's headers already allow it, but the browser decides what stays, and the measurements above show it not staying.

**A version in every file address.** It would make every file immutable and save the check, but every place that builds a file address would need the file's version first. The entity tag gives the same freshness for one small request.

**Keeping the copies in `localStorage` or IndexedDB from the page.** The page would have to intercept every image, video and download itself; a service worker sees them all, including `<img>` and `<video>` requests.

## Consequences

- A second visit reads kept pictures and stored copies without any request, and kept files with one 304 each.
- A reader's files are on the browser's disk until they sign out there, the account changes, or the limit evicts them.
- Removing the worker needs a deploy that registers none and unregisters it; no server switch turns it off.
- The first visit of a new browser reads pictures and stored copies from the proxy's copy when another browser of the account read them before; a file checked by its `ETag` still comes from the Host.
- A stored copy stays in the proxy's cache until 7 days after its last read, also when its Session was deleted meanwhile; only a request the Host names the same account for reads it.
