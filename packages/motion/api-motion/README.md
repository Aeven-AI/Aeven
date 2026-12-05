---
description: "Host route that turns a Motion film an earlier call stored as a page into a stored video."
kind: "package-reference"
---

# @aeven/api-motion

English | [中文](README.zh.md)

## Summary

`avn-api-motion` registers one authenticated Host route, `POST /api/motion/film-video`. A film is the MP4 its `show_motion` call stored; a call made before films were videos stored the composition bundled into one HTML page, or nothing. The route takes `{ sessionId, callId }` of such a call in the caller's own conversation, renders the film through `ctx.motion`, stores the MP4, and appends a `tool/result-file` event that adds the video to the call, so every device of the account reads it with the log. The conversation card and the Created page ask once for a film that has no video yet. The route registers while `ctx.motion` and `ctx.sessionController` exist.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount it on a Host that provides `ctx.connection`, `ctx.motion`, and `ctx.sessionController`. `exportQuality` (`draft`, `standard`, or `high`; default `high`) sets the quality of the rendered video. `exportWaitMs` (default 1500) bounds how long one request waits before answering 202 with the render's progress. The connection service authenticates the request before the route runs.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

The route reads the call from the conversation's log, so another account's conversation and a missing one both answer 404. A call that already has its video answers 200 with `{ video }`. Otherwise it renders the page the call stored, passing the page to `ctx.motion` under the conversation's sandbox policy, into `.cache/aeven-motion/<film>/<name>.mp4` under the workspace root, which file sync skips; where this Host holds the call's folder, the render reads from it the media the page names by relative path. An MP4 whose sidecar (`.<film>.mp4.json` beside it) records the export quality is reused, because a stored page never changes. A call that stored no page renders its folder into `renders/<folder>.mp4`, or uses a current film there: the last render, else the agent's last `review_motion` render, copied into place, each counting while its sidecar records the quality and the film's modification time and no file of the folder outside `renders/` changed since. One conversion runs per call, and every request joins it while it runs: a request that waits past `exportWaitMs` gets 202 with `{ pending, fraction, queued }`, the render's share done and whether it waits for another render. The MP4 is stored through `ctx.attachments.saveProducedFile`, and the event is appended through `ctx.sessionController.changeLog`, which claims a synced conversation for this device and gives the hold back. The route answers 200 with `{ done }` once the video is in the log, 409 `SESSION_BUSY` while another device of the account runs a turn of the conversation, 404 `FOLDER_ABSENT` where no folder on this device stands for the conversation's workspace or a call without a page lacks its folder, and 500 with `{ message }` when the render fails. Every response carries `Content-Security-Policy: sandbox`.

-----

<a id="model-experience"></a>
## Model Experience

None, as the route serves the browser and nothing it returns reaches a model request.

#### KV Cache effect

No tokens pass through this route, so prefix reuse is unaffected.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **A page's relative media needs the folder** — a stored page that names media by a relative path renders with that media only where this Host still holds the call's composition folder.
- **No invariant companion** — No invariant companion is published: the route holds only its running renders.

<a id="dev-note"></a>
### Dev Note

None.
