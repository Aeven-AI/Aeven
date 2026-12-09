# Agent Note: Static files state their length

Status: implemented

English | [中文](2026-12-09-static-files-state-their-length.zh.md)

## Problem

On chat.aeven.io the Inspiration clips neither played nor showed a first frame in iOS Safari and in the iOS app's WKWebView, while desktop browsers played them. The clips are H.264 and the cards set `autoplay muted playsinline`. iOS plays a video, or draws its first frame, only from `206 Partial Content` answers to its `Range` requests. `serveStatic` answered a `Range` with 206, and so did nginx on pink, but Cloudflare answered `200` with the whole file. `serveStatic` called `writeHead` before `end(buffer)`, so Node sent the body chunked with no `Content-Length`, and Cloudflare answers a `Range` from its cache only for a response whose length it knows.

## Decision

`serveStatic` states `content-length` on every file response: the file's size on a 200 and the span's size on a 206. Index responses are unchanged.

## Alternatives considered

**A Cloudflare rule or a separate media host.** It would fix only the clips behind it, and the Host would keep sending chunked bodies for every other file.

**Letting Node compute the length by not calling `writeHead`.** Setting headers through `setHeader` and `end` works the same, but the 206 path needs an explicit status and length either way; one form for both paths is simpler.

## Consequences

- After a deploy, files Cloudflare already holds keep their chunked copy until they are purged or expire (up to 4 h).
- The webserver's optional gzip middleware drops `Content-Length` itself when it compresses a response; it does not compress video or images.
