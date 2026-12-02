# Agent Note: Aeven Web keeps its code in the service worker's cache

Status: implemented

English | [中文](2026-12-02-web-code-cache-service-worker.zh.md)

## Problem

Aeven Web's code is the shell's files under `/assets/` and the plugin bundles at `/plugins/??…&rev=…`. Both already carry one-year `immutable` headers, but the browser's HTTP cache decides what stays: [the file cache note](2026-12-02-web-file-cache-service-worker.md) measured it holding 185 of 200 immutable pictures at one moment and none ninety minutes later. A start-up that finds no code in that cache downloads every bundle again across a 200 ms round trip before the page can draw.

## Decision

The service worker (`apps/web/src/sw.ts`) also answers same-origin `GET` requests without a `Range` header for `/assets/*` and for `/plugins/??…&rev=<hex>` from a cache of its own, `aeven-code-v1` (`apps/web/src/code-cache.ts`). A kept copy is served without the network; a missing one is fetched, sent on, and kept when the Host marks it `immutable`. Source maps are left to the browser. The cache holds no account data, so every account of a browser profile shares it, and signing out leaves it in place. Beyond 1500 kept answers, about two builds' worth, the oldest stored leave first.

A release never meets old code from this cache, because no address it serves can change its bytes: Vite names every file under `/assets/` after a hash of its content, and the Host's combo `rev` is a hash of the bundles' bytes. A new release names new addresses, and the page that names them, `index.html`, revalidates on every load and is not kept. For the same reason the worker leaves alone every address whose bytes can change under the same name: `index.html`, `/sw.js`, the favicon, manifest and other files at the site root.

When the code cache cannot be opened or read, the request goes to the Host as before.

## Alternatives considered

**Keep `index.html` too, for offline start.** The page is rendered per request behind authentication and carries the reader's country and the Host's current bundle revisions, so a kept copy could start an older release, or show one account's page to another account of the same profile. The app needs the Host to do anything, so an offline shell would only draw an empty frame.

**Precache the build's file list at install.** That would download every language grammar and diagram engine a reader may never open; caching what a page actually requests keeps only used code.

## Consequences

- A start-up after the browser dropped its HTTP cache reads the shell and plugin bundles from the worker's cache instead of the network.
- Requests for code now pass through the worker; the worker already received every request of the site because it handles `fetch`, so this adds no new hop.
- Removing this needs a deploy whose worker no longer answers code and deletes `aeven-code-v1`.
