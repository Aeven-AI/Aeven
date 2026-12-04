# Agent Note: The Files sidebar's image loads without a blank frame and shares the chat's stored-copy address

Status: implemented

English | [中文](2026-12-04-sidebar-image-shares-chat-copy.zh.md)

## Problem

On 2026-12-04 the owner opened an artifact link to a JPEG at `localhost:3080` (`/c/<uuid>#!file=…&copy=sha256:…`). The Files sidebar opened, showed an empty viewer for about 130 ms, then the image's placeholder and spinner. `FileView` drew image, video and audio only once the workspace root had loaded, although a stored copy needs no root, and the centred loader skipped the media kinds. The image then downloaded again although the turn's "Created" row already showed the same bytes: the row read the copy as `/api/attachment-image?sessionId&id&type&bytes&width&height&name` and the sidebar as `/api/attachment-file?sessionId&id`, two addresses the browser caches apart.

## Decision

- **Media wait only for what they read.** A media file plays as soon as it has a stored copy or the workspace root is known. Until then an image shows its placeholder well with the spinner, and video and audio show the centred loader.
- **A cached image skips the placeholder.** `PaneImage` marks itself loaded when its `<img>` is already complete at mount, before the first paint.
- **One address per stored copy under a session.** `durableImageUrl` names a session-authorized read `/api/attachment-file?sessionId=…&id=…`, the address the turn's file rows, artifact links and the Files sidebar already build, so the browser loads one request for all of them. The file route serves cited images too, under the same name and cache headers as the image route.
- **Desktop keeps its direct reads.** Without a session the image route still receives every fact it verifies against the stored bytes, so a synced conversation shows its images before this device holds the session (#761).

## Alternatives considered

- **Show the Artifacts page's card picture while the image loads.** The card picture is a 4:5 crop, so the pane would change framing and shape at the swap.
- **Hand the sidebar the chat's image address.** An artifact link opened by a reload reaches the sidebar before the chat renders its image, so no address exists to hand over.

## Consequences

On Aeven Web every conversation image read under a session uses the file route; the service worker and the hosted proxy already keep its immutable answers. On the desktop app the chat's direct image reads and the sidebar's session reads remain two addresses, so the sidebar still downloads an image the chat holds; matching them needs the image route to accept a read by id alone.
