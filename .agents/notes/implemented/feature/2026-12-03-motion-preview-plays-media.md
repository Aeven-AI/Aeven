# Agent Note: The Motion preview plays a film's music and footage

Status: implemented

English | [中文](2026-12-03-motion-preview-plays-media.zh.md)

## Problem

A user asked for a marketing film set to "Dime donde estas". The agent copied the song into the composition's `assets/`, referenced it from an `<audio>` clip, and the exported MP4 carried it, but the user heard nothing in the Motion card or the Files pane and reported that the film "did not have the song". A `<video>` clip, such as stock footage downloaded from Pexels, was likewise blank in the preview. HyperFrames' `bundleToSingleHtml` inlines images and fonts and deliberately leaves `mp3`/`mp4`/`wav` references relative. The player loads the bundle as `srcdoc` in a sandboxed frame without `allow-same-origin`, where a relative URL resolves against the app page and the request runs from an opaque origin, so the Host's `SameSite=Strict` account cookie is not sent and no authenticated route could serve the file.

## Decision

- **The bundle carries the media.** [`avn-motion`](../../../../packages/motion/motion/README.md) exports `inlineMotionMedia(html, root, maxBytes)`: it replaces the relative `src` of each `<audio>`, `<video>`, and `<source>` start tag outside comments and raw-text elements with the file's bytes as a `data:` URL. Only files inside the composition folder, after symlink resolution, with an audio or video extension qualify; remote, absolute, and `data:` URLs stay as written.
- **Both renderers embed, each under its own budget.** [`avn-motion-hyperframes`](../../../../packages/motion/motion-hyperframes/README.md) and [`avn-motion-sandbox`](../../../../packages/motion/motion-sandbox/README.md) call it from `bundle()` with a new `bundleMediaMaxBytes` (default 24 MiB). A file past the budget keeps its path, is logged, and plays only in the export. The default keeps the base64 document under the attachment store's 50 MB default file limit, so the copy `show_motion` stores for other devices still fits and now plays the music there too.
- **Render paths stay unchanged.** The audit page and the document `motion-sandbox` pipes into `render-motion` bundle without media: the export reads media from the composition folder as before, and the audit measures layout only.
- **The skill names video clips** among the files `assets/` holds.

## Alternatives considered

**An authenticated media route referenced from the bundle** was rejected: the opaque-origin frame sends no account cookie, and the frame's own `<video>` must load the file, not only the player's parent-page audio copies. **A capability-token route outside authentication** was rejected as a new unauthenticated surface on the API origin for a preview. **Blob URLs made by the parent page** were rejected: blob URLs are bound to their origin, and the frame's origin is opaque. **Raising HyperFrames' 2 MiB per-asset ceiling** was not possible: media types are absent from its inline table by design.

## Consequences

A preview with a 3-minute song grows by about 6 MB of base64; one at the budget grows by about 32 MB. The preview route and the stored copy pay that once per load. Films whose media pass the budget play silently in the preview, as every film did before.
