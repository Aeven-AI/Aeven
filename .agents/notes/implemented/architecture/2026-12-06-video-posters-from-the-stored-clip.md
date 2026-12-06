# Agent Note: a video card shows the stored clip's poster

Status: implemented

English | [中文](2026-12-06-video-posters-from-the-stored-clip.zh.md)

## Problem

On 2026-12-06 the owner opened a conversation with four Motion films on chat.aeven.io and asked why the film cards showed a spinner for minutes, then asked for a thumbnail that loads at once without the layout moving. Two facts were measured. Three films were stored as pages, so each card asked `/api/motion/film-video` for a render, which took about four minutes for the first on the hosted Host; that render happens once per film. A film already stored as a video drew a black frame until the reader pressed play, because `VideoPlayer` was given no poster.

## Decision

- **The Host draws a poster from the stored clip.** `/api/artifact-preview` with `copy=<attachmentId>&whole=1` and a video path answers the clip's representative frame uncropped, `posterWidth` (1280) wide, as WebP. The id is derived from the copy's content address, so the answer is `immutable` and the browser, the Web service worker and the hosted Host's proxy cache keep it. It records no by-file pointer, since the card picture of the same path is a different, cropped image.
- **`VideoToolView` passes that address as the player's poster.** The frame already takes the width and height the result recorded, so the poster and the clip fill the same box.
- **A `tool/result-file` event cites its copy.** A film's video added after its call is read by the preview route like one the result names.
- **An erased Session's posters are removed** by the attachment ids its log names, because no pointer leads to them.

## Alternatives considered

- **Store a poster with each `show_motion` result.** It needs a new field in the tool's output and metadata and covers no clip stored before the change; the on-demand frame covers every stored video with one drawing of about a quarter second.
- **Use the card picture.** It is cropped to the 4:5 card and 480 pixels wide, so it would not fill a 16:9 player.
- **A still for a film still stored as a page.** No video exists to take a frame from before the one-time render finishes; the card keeps its loader.

## Consequences

The first view of each stored video costs one ffmpeg run on the Host; later views read the kept picture. A video larger than `maxSourceBytes` (64 MiB) gets no poster and keeps the black frame. A film still stored as a page shows its loader until its one-time render finishes. The produced-files row's video player passes no poster.

## Verification

The route was run against a 1920x1080 clip with the system ffmpeg: the first answer was a 1280x720 WebP in 255 ms with `Cache-Control: private, max-age=31536000, immutable`, the second came from the stored picture in 3 ms, the card picture of the same copy stayed 480x600, and a copy the log does not name answered 204.
