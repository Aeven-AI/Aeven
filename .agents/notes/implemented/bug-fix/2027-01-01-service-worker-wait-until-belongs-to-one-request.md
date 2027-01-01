# Agent Note: The service worker's `waitUntil` belongs to one request

Status: implemented

English | [中文](2027-01-01-service-worker-wait-until-belongs-to-one-request.zh.md)

## Problem

Aeven Web's service worker keeps one `FileCache` for an account, and that cache kept the `waitUntil` of the event that created it. The browser throws `InvalidStateError` from `waitUntil` once an event is over. Every later file that was not kept yet was therefore fetched, failed on that call, and was requested from the Host again for the reader.

The second request costs most for a video. With the desktop Host behind a counting proxy, a 63 MB film played once was sent twice, 126.5 MB in all. A picture cost one extra request that the Host answered with `304`, because the browser's HTTP cache still held its bytes.

## Decision

`waitUntil` belongs to one request (`apps/web`): `FileCache.respond` takes it as an argument, and the cache has no field to keep it in. In the same measurement the film, which has its index first and is read from start to end, is sent once, 63.3 MB, and each picture is requested once. Films whose player jumps are covered by [a later note](2027-01-01-a-clip-s-parts-share-one-download.md).

## Alternatives considered

**Ignore the error from `waitUntil`.** The reader gets the first answer, but nothing keeps the worker alive while the copy is stored, so a long film can be lost halfway.

**Create a `FileCache` for each request.** The cache also holds which files are being filled and the order of use, which requests share.

## Consequences

Only a page served over HTTPS registers the worker, so the desktop window was never affected. `service-worker-files.spec.ts` runs the worker's own fetch listener with events that end as a browser ends them, and fails when a file is fetched twice. It has no HTTP cache, so it counts the worker's requests and not the bytes sent.
