# Agent Note: Inspiration Pictures Kept by the Service Worker

Status: implemented

English | [中文](2026-12-08-inspiration-pictures-kept-by-the-service-worker.zh.md)

## Problem

The Inspiration page shows about 800 example pictures from `public/imagine-prompts/`, `public/slide-templates/` and `public/cv-templates/`. The service worker kept only the shell's hashed files, plugin bundles and account files, and the Host sends no `cache-control` for these folders, so each visit after Cloudflare's four-hour browser lifetime fetched every picture again. On 2026-12-08 the owner asked that loaded pictures stay in the service worker.

The same day the pictures also stalled on chat.aeven.io: pink's nginx sent `Connection: close` to the Host, and Node v22.23.5 on that kernel closes a socket after a partial write for such a request, which cut every answer larger than its first write. That was fixed in pink's nginx configuration, not in this repository.

## Decision

`apps/web/src/gallery-cache.ts` keeps whole `200` answers for the three folders in one cache, `aeven-gallery-v1`, shared by every account of the browser profile. A kept copy is answered at once. The addresses carry no content hash, so a view of a copy older than a day also fetches the picture again behind the answer and replaces the copy; a `404` removes it. Up to 2000 copies are kept, oldest stored leaving first. A body cut off on the way fails to read and is never stored. Requests with a `Range` header go to the browser, so clips are not kept.

## Alternatives considered

**Add the folders to the account file cache.** It keys copies by account and Session file, deletes them when the account changes, and checks non-immutable answers with an `ETag` request on every view; the Host sends no `ETag` for public files, so every view would download the picture again.

**Serve the folders `immutable` from the Host.** The file names stay the same when a template's pictures are redrawn, so a browser would keep an old picture for a year.

**Keep clips by cutting ranges from a kept copy.** A player refuses a clip whose parts come partly from the worker and partly from the network; the file cache solves that with a whole-body fill, which is more code than four clips justify.

## Consequences

A replaced picture shows from the second view after the release, at most a day plus one view late. The gallery cache holds about 20 MB for a reader who opened every template. Clips still depend on the browser's HTTP cache.
