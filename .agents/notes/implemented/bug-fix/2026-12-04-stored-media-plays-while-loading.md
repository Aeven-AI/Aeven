# Agent Note: Videos and films opened from Created play while they load

Status: implemented

English | [中文](2026-12-04-stored-media-plays-while-loading.zh.md)

## Problem

A person reported that videos and films opened from the Created page into the right sidebar took very long to start, although the files were already stored. Two causes:

- **Generated MP4s kept their index at the end.** Aeven video clips arrived from the provider as `ftyp`, `mdat`, `moov`: the `moov` box a player needs before it can show a frame sat after 14.7 MB of media data, so the browser fetched the clip's end, or all of it, before the first frame.
- **Films re-bundled their folder.** `MotionStage` (`avn-client-ui-sidebar-files`) asked `/api/motion/preview` for a fresh bundle of the composition folder first and used the stored copy a Created link names only where the Host lacked the folder. The bundle is about 21 MB of HTML served `no-store`, so every open built and downloaded it again, while the stored copy is immutable and cached by the browser.

## Decision

- **`ctx.media.fetchVideo` returns MP4 clips moov-first.** `MediaService.fetchVideo` (`avn-media`) passes every `video/mp4` clip through `fastStartMp4`, which moves the `moov` box ahead of `mdat` and shifts the `stco` and `co64` chunk offsets by its length, as `qt-faststart` does; the media data is not touched. A clip that already leads with `moov`, a fragmented clip, bytes that are not an MP4 it can read, and a clip whose 32-bit offsets would overflow come back as the provider gave them. The rewrite sits in the service so every video provider is covered.
- **A film opened with its stored copy plays that copy.** `MotionStage` fetches the stored copy first and falls back to the folder's bundle when the copy does not load or none is named. Export MP4 of a stored copy asks `/api/motion/export-call` for the film it names, which renders the folder on a Host that holds it and the stored copy elsewhere ([hosted film downloads](2026-12-04-hosted-film-download-renders-mp4.md)); the copy saves as its page only on a 404.

## Alternatives considered

**Run ffmpeg with `-movflags +faststart` on every stored clip.** It produces the same layout, but adds a subprocess and a temporary file per clip and depends on ffmpeg on every Host; moving one box in memory took 1.7 ms on a 14.7 MB clip.

**Rewrite clips in `generate_video` (`avn-tool-media`) before it stores them.** Only that Consumer's clips would be covered; every Consumer of `ctx.media` receives its clip through the service.

**Keep playing the folder bundle and cache it.** The bundle reflects the folder's current files and has no stable identity to cache by, while the Created card already names the copy it shows.

## Consequences

New clips start playing from their first bytes. Clips stored before this change keep their layout, because stored copies are content-addressed and their ids cannot change. A film opened from Created shows the version that card names, even when its folder has changed since; the chat's newest film card still plays the folder's current files.

## Verification

`packages/media/media/tests/faststart.spec.ts` moves `moov` ahead of `mdat` with `stco` and `co64` offsets shifted onto the same media bytes, and leaves already fast-start, fragmented, non-MP4 and unreadable clips unchanged; `media.spec.ts` checks that `fetchVideo` rewrites only `video/mp4`. On a stored 14.7 MB Aeven clip the rewrite kept the byte length, ffprobe read 96 frames over 4.0 s, and the decoded frames matched the original frame for frame. `packages/client/ui-sidebar-files/tests/motion-stage.client.spec.tsx` plays a named copy without requesting `/api/motion/preview`, falls back to the folder when the copy fails, asks the Host to render the copy's film on export, and saves the stored page on a 404; without this change the copy and 404 cases fail.
