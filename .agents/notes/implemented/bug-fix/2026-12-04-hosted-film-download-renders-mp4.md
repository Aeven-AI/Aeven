# Agent Note: Film downloads on hosted Web render an MP4

Status: implemented

English | [中文](2026-12-04-hosted-film-download-renders-mp4.zh.md)

## Problem

On chat.aeven.io, Download on a Motion film saved a 15.7 MB HTML file instead of an MP4. The conversation had run on a desktop, so the call recorded a composition folder under `/Users/...` that the hosted Host does not hold. `POST /api/motion/export-call` answered 404 `FOLDER_ABSENT`, and the card fell back to saving the film's stored copy, the self-contained page `show_motion` stores for devices without the folder. The Files pane's film viewer, opened from Created, did the same through `/api/motion/export`.

## Decision

- **A Host without the folder renders the stored film.** `export-call` (`avn-api-motion`) finds the `show_motion` call by its id or by the attachment id of the film it stored, renders the folder when this Host holds it, and otherwise reads the stored film and renders that page. The MP4 goes to `.cache/aeven-motion/<film>/<name>.mp4` under the conversation's workspace root, which file sync skips; its sidecar lets the next download reuse it, since a stored film never changes. A call without a stored film, or a conversation whose workspace has no folder on this device (`WorkingDirectoryUnavailableError`), still answers 404 `FOLDER_ABSENT`, and only then does the client save the page.
- **`ctx.motion` renders a bundled page.** `MotionRenderRequest.page` (`avn-motion`) carries a film already bundled into one document; `compositionDir` then names only the folder the render runs in. `avn-motion-sandbox` sends the page to `render-motion` unchanged, with its media inline; `avn-motion-hyperframes` unpacks each base64 `data:` URL into `assets/` of a private scratch folder first, because its producer refuses an `index.html` past 16 MiB.
- **The Files pane asks for the film it shows.** `MotionStage` exports a stored copy through `export-call` with the copy's attachment id, so it gets the same folder-or-stored-film render as the chat card.

## Alternatives considered

**Rebuild the composition from the log with the replay route.** The replay covers only files the conversation's own `write` and `edit` calls produced; images, audio, and footage fetched or generated another way are missing, while the stored film carries all of them.

**Unpack the stored film for every renderer.** The sandbox command reads its page from stdin into its own scratch folder, where relative asset paths do not resolve, so it needs the media inline; each renderer turns the page into the input it can read.

**Render into a temporary folder outside the workspace.** The sandboxed renderer requires its paths inside the policy's workspace root; `.cache` inside that root is skipped by file sync and keeps the MP4 for the next download.

## Consequences

A hosted download of a desktop conversation's film now waits for a cloud render, up to several minutes for a two-minute film, with the card's progress popup, and costs Host CPU once per film and quality. Hosted renders carry no audio, as for any hosted export. The rendered film is the version the call stored, not later edits to the desktop folder.

## Verification

`packages/motion/api-motion/tests/stored-film.spec.ts` finds a call by its id and by its film, renders the stored page under `.cache/aeven-motion` with the workspace root as the render folder, reuses a film recorded at the same quality, and fails without an attachment store. `packages/motion/motion-hyperframes/tests/unpack.spec.ts` moves data URLs into `assets/` and leaves an empty `data:` literal alone. `packages/client/ui-sidebar-files/tests/motion-stage.client.spec.tsx` sends a stored copy's export to `export-call` with its attachment id and saves the page only on a 404. The real 21.7 MB stored film from the reported conversation, shortened to one second, failed HyperFrames' render with `COMPOSITION_TOO_LARGE` as a single page and rendered at 1920×1080 with audio once unpacked through `unpackPage`.
