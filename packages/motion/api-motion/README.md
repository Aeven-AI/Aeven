---
description: "Browser routes behind the Motion card: the live preview bundle of a composition folder, the user's MP4 export, and the exported film's bytes."
kind: "package-reference"
---

# @aeven/api-motion

English | [中文](README.zh.md)

## Summary

`avn-api-motion` registers the three authenticated Host routes the Motion card calls: `GET /api/motion/preview?dir=` returns a composition folder bundled into one HTML document, `POST /api/motion/export` renders the folder through `ctx.motion` into `renders/<folder>.mp4`, and `GET /api/motion/film?path=` streams that MP4 with byte ranges so the card can seek. A fourth route, `GET /api/motion/replay?sessionId=&callId=`, rebuilds the composition a `show_motion` call showed from the caller's own conversation log, the files its successful `write` and `edit` calls produced inside the folder, and bundles it, so a film shown on another of the account's devices plays where the folder is absent. The three folder routes register only while `ctx.motion` exists and `folderRoutes` is on, and the replay route only while `ctx.sessionController` exists. With `folderRoutes` off, as on hosted Web, the preview and export take the conversation instead: `GET /api/motion/preview?sessionId=&dir=` and `POST /api/motion/export` with `{ sessionId, dir }` resolve the folder's `index.html` under the read rule of `/api/workspace-file`, so a folder outside the caller's own conversations answers 404 with `FOLDER_ABSENT`; the export renders under that conversation's sandbox policy and answers with the MP4 bytes, and there is no film route. These register while `ctx.motion`, `ctx.workspaceFiles`, `ctx.sessionController`, and `ctx.fs` exist.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount it on a Host that provides `ctx.connection` and `ctx.motion`. `exportQuality` (`draft`, `standard`, or `high`; default `high`) sets the quality of a film the user exports. `folderRoutes` (default `true`) registers the preview, export, and film routes; a Host serving several accounts sets it to `false`, because those routes read any absolute Host path; the preview and export then take a conversation as described above, and a preview that names none answers 204. `exportWaitMs` (default 1500) bounds how long one export request waits before answering 202 with the render's progress. Each route reads an absolute path from the request, like `/api/file`; the connection service authenticates the request before the route runs, and the account cookie admits the two GET routes so the browser can load and download without a bearer. `filmVideos` (default `true`) registers `/api/motion/film-video`; a Host whose renderer drops part of a film, such as its sound, turns it off.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

The preview route returns `ctx.motion.bundle()`, so scene files, the runtime, images, and fonts arrive in one document. The card loads that document as `srcdoc` in a frame without `allow-same-origin`, where no relative URL could resolve. Every response carries `Content-Security-Policy: sandbox`, so a route opened directly in a tab runs nothing on the app's origin. Both export routes run one render per folder or call, which every request joins while it runs: a request that waits past `exportWaitMs` gets 202 with `{ pending, fraction, queued }`, the render's share done and whether it waits for another render, and asks again. A current film is used instead of a render: the last export, else the agent's last `review_motion` render, copied into place, each counting while the sidecar beside it (`renders/.<film>.mp4.json`) records the export quality and the film's modification time and no file of the folder outside `renders/` changed since. The export route answers with the film's path, size, duration, and dimensions as JSON, or a `{ message }` body with status 500 when the render fails. The film route accepts only `.mp4` paths and honours one `Range: bytes=` span. `POST /api/motion/export-call` with `{ sessionId, callId }`, or `{ sessionId, attachmentId }` naming the film a call stored, exports a film where the card cannot name a folder: it reads the folder the call recorded from the caller's own conversation, renders it to `renders/<folder>.mp4` under that conversation's sandbox policy, and answers with the MP4 bytes or 202 with its progress while the render runs. Where the folder is not on this Host, such as the hosted Host serving a conversation that ran on a desktop, it renders the call's stored film instead, passing the page to `ctx.motion` with the conversation's workspace root as the folder the render runs in, into `.cache/aeven-motion/<film>/<name>.mp4` there, which file sync skips; an MP4 whose sidecar records the export quality is reused, because a stored film never changes. It answers 404 with `FOLDER_ABSENT` when the call stored no film or no folder on this device stands for the conversation's workspace. It registers while `ctx.motion`, `ctx.sessionController`, and `ctx.fs` exist, independent of `folderRoutes`. `POST /api/motion/film-video` takes a conversation and a `show_motion` call whose film is stored only as a page: it renders that page, or the call's folder when the call stored none, stores the MP4 through `ctx.attachments.saveProducedFile`, and appends a `tool/result-file` event that adds the video to the call, once per call. The append goes through `ctx.sessionController.changeLog`, which claims a synced conversation for this device and gives the hold back. It answers 200 once the video is in the log, 202 with the render's progress while it runs, 409 while another device of the account runs a turn of the conversation, and 404 on a Host that lacks the folder a call without a page needs. Where this Host holds the call's folder, the page's render reads from its `assets/` the media the page names by relative path.

-----

<a id="model-experience"></a>
## Model Experience

None, as the routes serve the browser and nothing they return reaches a model request.

#### KV Cache effect

No tokens pass through these routes, so prefix reuse is unaffected.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Replays see only logged file writes** — a composition file written by a command, an image or font asset, or a file that existed before the conversation is absent from a replay, and a Windows folder path does not resolve on a POSIX Host.
- **No invariant companion** — No invariant companion is published: the routes hold no state.
- **Media past the renderer's budget plays only in the export** — the bundle embeds the audio and video files a composition names by relative path up to the renderer's `bundleMediaMaxBytes`; a file past it does not load in the preview, though the export renders it.
- **Preview scripts load from the network** — GSAP and any other library a composition names by URL load from their CDN inside the preview frame.

<a id="dev-note"></a>
### Dev Note

None.
