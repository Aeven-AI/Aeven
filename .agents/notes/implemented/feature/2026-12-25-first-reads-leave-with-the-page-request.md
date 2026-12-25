# Agent Note: A page's first reads leave with the page request

Status: implemented

English | [中文](2026-12-25-first-reads-leave-with-the-page-request.zh.md)

## Problem

Since [the first reads leave with the document](2026-12-24-first-reads-leave-with-the-document.md), a signed-in load of the hosted Web client sends its first three reads about 10 ms after its document arrives. The document itself arrives at about 0.18 s: the Host renders it in 2 ms, but it is not kept at the edge, so every load waits for one round trip between the reader's edge and the Host. The reads cannot leave before the page that carries the script that sends them.

## Decision

Aeven Web's service worker sees the page request when it is made. [`early-reads.ts`](../../../../apps/web/src/early-reads.ts) sends the kept reads at that moment and keeps each answer for the window the page loads into. The page's inline script still sends its requests when the document arrives, now marked with the `x-aeven-early` header; the worker answers a marked request with the one already under way when path, headers and body are the same, and rewrites the answer's request id to the script's. The Client takes the answers from the script as before, so nothing after the script changed.

The worker cannot read the page's storage. [`early-worker.ts`](../../../../packages/client/ui-auth-aeven/src/client/early-worker.ts) hands it the requests ready to send, with the bearer and the time until which it is sent, after each visit's first data and after each bearer renewal. The worker keeps them in the cache storage that already holds the signed-in account's id, and drops them when the page names another account or a sign-out. The request encoding stays in [`early-requests.ts`](../../../../packages/client/ui-auth-aeven/src/client/early-requests.ts); the worker handles a request as two strings around an id.

An answer goes only to the window its page request named, once, and only while it is younger than `EARLY_FRESH_MS` counted from the page request. A document slower than that sends its own requests.

## Alternatives considered

**Keeping the document at the edge** removes the whole round trip, but the document names the reader's country and the current plugin revisions, so it needs the country moved out and an edge purge on every deploy; a missed purge serves a page that names files the new build replaced. **Answering every matching request of the window**, marked or not, could hand a later refresh the answer of the page request. **Answering the page request from a kept document** shows a page the Host has not sent in this load. **Having the worker build the requests** from the bearer and the notes would repeat the request encoding in a second package.

## Consequences

The bearer is now also in the origin's cache storage, beside `localStorage` where the page keeps it; both are readable only by scripts of the origin, and a sign-out clears both. A browser without a service worker, a worker that names no window for a page request, and the cases the inline script already skips start as before. A page request whose script takes no answer, such as one made while the tab signs a reader in to an app, costs the Host the kept reads once. While a window has untaken answers, at most `EARLY_FRESH_MS`, the worker reads each of its POST requests before passing it on.
