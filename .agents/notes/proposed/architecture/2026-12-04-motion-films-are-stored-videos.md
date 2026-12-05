# Agent Note: A motion film is a stored video

Status: proposed

English | [中文](2026-12-04-motion-films-are-stored-videos.zh.md)

## Problem

A generated video is one stored MP4: `generate_video` saves it as a file attachment, the conversation plays it in the shared `VideoPlayer`, and the Created page, the Files pane, device sync, the hosted reverse proxy's file cache, and the Web service worker all handle it as an ordinary immutable file. A motion film takes none of that path. `show_motion` stores the composition bundled into one HTML page, and every surface rebuilds the animation from that page with code of its own: the conversation card (`MotionToolView`), the Files pane (`MotionStage`), the Created card (`MotionPreview`), four `api-motion` routes (`preview`, `replay`, `export`, `export-call`), the stored-page export, and the page unpacker.

The consequences reach the user directly. A film card shows a compact loading row until the page has loaded and its player has built, then grows to full size. The newest card of a folder is chosen from the cards mounted on screen, so a card switches between the folder's files and its stored page as history pages in. A page stored before 2026-12-03 names its music by a relative path that no longer resolves. Export saves an HTML page wherever the Host cannot render: on 2026-12-04 the hosted Host answered 404 to `export-call` for a conversation another device owns, and the card saved the 15.7 MB page.

The MP4 usually exists already. In the reported conversation every `show_motion` call followed a `review_motion` call, which renders the film at the export quality into `renders/.review.mp4`; the 120 s film rendered in 67 s on the desktop. `show_motion` ignores that file.

Two limits stand in the way of treating a film as a video. The shared path does not hold large files: the attachment store caps a saved file at the upload limit (50 MiB by default) and takes its bytes as one array; `/api/attachment-file` reads and digests the whole object for every request, including each range a player asks for; session sync reads a whole attachment into memory on both devices, and the relay keeps it as 512 KiB frames in MongoDB. The desktop renderer wrote 215 MB for the 120 s film. And hosted Web renders with `render-motion`, a separate script that captures JPEG screenshots, carries no audio, extracts no video frames, and stops at 120 s.

## Proposal

A film is the MP4 its `show_motion` call stored. The composition folder is the film's source, kept for edits and later renders; no surface plays it.

The work lands as four pull requests, each usable on its own.

### 1. Stored videos of any size

- `ctx.attachments` gains `saveProducedFile(input)`, which copies a file from disk while digesting it, without holding it in memory; `readObjectRange(id, start, end)`, which streams a byte range of a stored object; and `objectBytes(id)` and `importObjectStream(id, chunks)`. `@aeven/attachment-local` implements them over its object files.
- A file a tool produced is bounded by a new `maxProducedFileBytes` limit, separate from `maxFileBytes`, which keeps bounding uploads.
- `/api/attachment-file` answers from `readObjectRange`, so a range costs its own bytes. Whole-object digest verification stays on `readFile`, `readObject`, and `importObject`.
- Session sync publishes an attachment chunk by chunk from the store and writes a downloaded one to a temporary file that the store imports, so neither device holds the whole object.

### 2. Films are videos

- `show_motion` stores the film as `video/mp4`: it brings `renders/<folder>.mp4` up to date from the current review render when one exists, else from a render it runs first, and stores that file. Its result cites the video as `generate_video` does, and `meta.film` is the video's reference. This part lands first, with the earlier films still on the live-page card; the removals and the earlier films follow in a second pull request.
- The conversation card is `VideoPlayer`. The Created page lists a film as a `video`, and a folder no `show_motion` call showed is not listed. The Files pane shows `renders/<folder>.mp4` for a composition's root `index.html`, and the page's source where the folder holds no film. Export downloads the stored file through `/api/attachment-file` on every device.
- Removed: the live-film card and its claim registry, `MotionStage`, `MotionPreview`, the `preview`, `replay`, `export`, `film`, and `export-call` routes, `Motion.bundle()` with the bundlers' media inlining, the film pictures drawn from a page, and the `motion` artifact kind. Kept for converting earlier films: `/api/motion/film-video` with `ExportJobs`, the stored-page render, the page unpacker, and `MotionRenderRequest.page`.
- Earlier films: a call that stored a page, or none, gains its video through a new session event, `tool/result-file`, that names a settled call and a file stored for it afterwards. The card reads the video from the call's result or from this event. A card whose film is still a page asks `/api/motion/film-video` once; the Host that writes the conversation's log renders the page the call stored, with relatively named media read from the folder when it holds it, stores the MP4, and appends the event, which reaches every device with the log. Until then the conversation card stays on its loader, and the Created page lists the film without a stored copy and asks the same route once.

### 3. One renderer

Hosted Web renders with HyperFrames inside the account's jail: the sandbox image gains `@hyperframes/producer`, and `render-motion`, the jailed command `motion-sandbox` runs in the composition folder, renders a composition with it and takes stills from the written film. The command's time limit rises to 30 minutes. Measured on the hosted machine on 2026-12-04 inside a jail with no network, the system-call filter, and a 2-CPU, 2 GiB control group: the 120 s, 1920×1080 composition with one audio track and 17 video clips rendered in 373 s to a 63 MB MP4 with audio; the same render outside the jail took 330 s and scored SSIM 0.995 against the desktop render.

### 4. Large attachments on the relay

The relay stores attachment streams outside MongoDB documents. This is a change to the relay's repository and is planned there.

## Alternatives considered

**Keep the live page and repair each surface.** Lazy loading, the claim registry, and the stored-page export were each a repair of this kind, and each added a path that differs from a video's. The page stays a second representation every surface must special-case.

**Store a small proxy video and keep the full render on the device.** Export would differ by device and the proxy would add an encode and a second object per film. One file serves playback and export; the file cache and the service worker already keep immutable files.

**Render every earlier film in the background at startup.** A sweep reads every stored log and renders films nobody opens, a minute of full CPU each. A card that asks for its own video renders what is looked at.

**Convert earlier films on each device from the stored page, with no session event.** Every device and the hosted Host would render the same film again, and a derived object outside the log would need its own sync and authorization. One event renders a film once and travels with the log.

**Rewrite the earlier results in place.** The log is append-only; an appended event leaves every recorded result as it was.

## Acceptance criteria

- A settled `show_motion` card shows the player frame at the film's size at once, plays and seeks without loading the whole file, and keeps its sound.
- Export from the conversation, the Created page, and the Files pane downloads an MP4 on the desktop, on hosted Web, and on a device that lacks the folder.
- A 250 MB stored video plays and seeks on the desktop and on hosted Web, and a range request reads only its range.
- A film shown before this change plays as a video with the same picture and sound, without a user action.
- A film rendered on hosted Web carries its audio and its video clips.
- No source file refers to the removed routes, components, or the `motion` artifact kind.

## Risks

- `show_motion` no longer returns at once when the folder changed after its last review; it then takes about as long as a render. The tool description says so.
- A hosted render of a 120 s film takes about six minutes on two CPUs.
- An earlier film's page that names media by a relative path renders with that media only where the folder still holds the files.
- Until the relay change lands, a large video still travels as MongoDB frames.
