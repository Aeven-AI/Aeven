# Agent Note: A page is downloaded once

Status: implemented

English | [中文](2026-12-20-a-page-is-downloaded-once.zh.md)

## Problem

Opening an app's preview on Aeven Web downloaded its HTML file in full on every open, and twice each time. One game of 19 MB, 14 MB compressed, cost 28 MB per open. The Host stated an `ETag` with every page, but Cloudflare removes the `ETag` of every `text/html` answer it passes on, also of an uncompressed one, and leaves the tags of other types alone. The browser had nothing to ask with, and no page was ever answered `304`. The second download came from the Files pane: a file with shortened lines loaded whole for the source view while the page was shown running.

## Decision

The Host repeats the tag under a name of its own. [`app-preview`](../../../../packages/host/app-preview/README.md) states a page's tag as `X-Aeven-Preview-Tag`; the preview origin's service worker keeps the page and asks with that tag. [`workspace-files`](../../../../packages/api/workspace-files/README.md) states a file's tag as `X-Aeven-Entity-Tag`, which Aeven Web's file cache prefers to `ETag`. The Host checks the reader's credential before it answers `304`, so a kept page shows only to a reader who may still open it. The preview also accepts a tag in the weak form a compressing proxy gives it. The Files pane loads the whole source once the source shows.

## Alternatives considered

**`Cache-Control: no-transform`** was rejected: Cloudflare documents that it stops email obfuscation, not that it keeps the `ETag`, and it also switches off the Host's own gzip, which makes the first download larger.

**`Last-Modified`**, which Cloudflare passes on, was rejected: it counts whole seconds, and the filesystem service states an opaque version without a date.

**A Cloudflare cache rule that respects strong tags** was rejected: it is a setting outside the repository that other installations behind Cloudflare would lack.

## Consequences

The first open on each device still downloads the page. A browser keeps at most 20 pages of one site. An installed service worker keeps downloading until the browser has fetched the new one, which it checks for at each page load.
