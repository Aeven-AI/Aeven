---
description: "The show_motion, review_motion, and render_motion tools and the motion skill over ctx.motion: show a HyperFrames composition folder as an MP4 film, review it from stills only the model sees, and render it to another MP4 on request."
kind: "package-reference"
---

# @aeven/tool-motion

English | [中文](README.zh.md)

## Summary

`avn-tool-motion` registers `show_motion`, `review_motion`, `render_motion`, and the `motion` skill. The skill teaches the model to plan a film, write a [HyperFrames](https://github.com/heygen-com/hyperframes) composition in the workspace, review it, revise, and show each finished round. `show_motion` gives the user the film as a video: it brings `renders/<folder>.mp4` inside the folder up to date at `reviewQuality`, keeping it when no source file changed since it was rendered, copying the last review's render when that one is current, and rendering the folder otherwise, then stores that file as a `video/mp4` attachment through `ctx.attachments.saveProducedFile`, which reads it from disk without holding it in memory. Its result cites the video as a file block, which the Imagine video card plays, names it as `film` in the presentation metadata with the film's width and height, and records the MP4 with its stored copy in `producedFiles`, so the list of created files shows the film as that video. `review_motion` renders the film at `reviewQuality` (default `high`) to `renders/.review.mp4` inside the folder, replaced by each review and recorded so `show_motion` of the unchanged folder stores it without rendering again, and returns stills to the model alone, at given film times, spread through one scene's window, or spread through the whole film, optionally cropped to one `region` of the frame at full size; the user's film stays as it is. Every review also measures the whole film every `auditStepSeconds` and lists the problems `ctx.motion` found: text that is clipped, overlapping, off the frame, under the size floor, faint, or on screen too briefly, and fonts that did not load. Both read `index.html` first and refuse a composition that cannot render as written: no root length, a scene file that does not exist, or a scene running past the film. `show_motion` also refuses a film shorter than `shrinkRatio` of the length last shown from the same folder in the session, unless the call passes `force`. `render_motion` renders the folder to an MP4 at a path, frame rate, or quality the user asked for and stores it the same way. All wait for `ctx.motion`, so a composition without a renderer shows none of them.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount it per session beside a Host composition that provides `ctx.tools`, `ctx.attachments`, and `ctx.fs`. The tools and skill register only while `ctx.motion` exists, so a composition without a renderer activates the plugin with nothing registered; `ctx.skills` is optional and adds the skill, including `/motion`. `maxStills` (default 8, at most 16) caps the stills one `render_motion` call may request, `maxReviewStills` (default 12, at most 16) those of one review, and `shrinkRatio` (default 0.5) sets how much shorter than the last shown film a re-show may be before it needs `force`. `auditStepSeconds` (default 0.25) is the distance between the film times a review measures, and `maxAuditSamples` (default 120, at most 240) caps them, widening the step for a longer film. Every render carries the session's sandbox policy, which a renderer confined to the account's sandbox, such as [`avn-motion-sandbox`](../motion-sandbox/README.md), requires.

Both tools take a required `composition`. It resolves through `ctx.fs` the way the filesystem tools resolve paths: against the session's working directory, or, for a chat without one, against the sandbox policy's workspace root. `output` defaults to `renders/<folder>.mp4` inside the composition folder. `show_motion` takes an optional `force`; `review_motion` takes optional `times`, or `scene` and `stills`, and an optional `region` as `[x, y, width, height]` in frame pixels; `render_motion` takes optional `fps`, `quality`, and `stills`. Both paths must stay inside the session's workspace root, or the policy's when the session has none.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

The tool validates its arguments, resolves the request through `ctx.motion.resolve()`, and renders it. It stores the MP4 with `saveFile` and each still with `saveImage`. A store refusal, such as the attachment size limit, keeps the film on disk and reports the refusal instead of failing the call. The result reuses `fileBlockRef` and `imageBlockRef` from [`avn-tool-media`](../../media/tool-media/README.md) to restore attachment brands. The Imagine client lists `render_motion` with its video tools, so the same card plays the film.

-----

<a id="model-experience"></a>
## Model Experience

### Tool schema

#### What the model sees

The [`render_motion` schema](../../../docs/tool-catalog.md#aeventool-motion): a required `composition` folder and optional `output`, `fps`, `quality`, and `stills`. The description states the folder layout, that rendering takes about as long as the film plays, and that the film is shown to the user without restatement.

#### Token effect

Fixed schema cost on every request where the tool is visible.

#### KV Cache effect

Prefix-stable while the definition and visibility are unchanged.

### Skill

#### What the model sees

The skill catalog lists `motion` with its description. Loading it returns the planning, look, layout, composition, motion, and review instructions.

#### Token effect

The catalog line costs a few dozen tokens per request; the loaded body costs about 2,900 tokens once per load.

#### KV Cache effect

The catalog line is stable while the skill is registered. A loaded body appends to history.

### Tool-call history and result

#### What the model sees

One line names the relative MP4 path, the duration, and the size. The line says the film is already displayed, or why it could not be attached. A file block for the film and one image block per still follow. A `review_motion` result adds one text block before its stills: a line saying the measured checks found nothing, or one line per finding with its severity, rule, film time, element, text, and what to change.

#### Token effect

The film is a file block that the model reads as its stored text. Each still costs visual tokens in every later request that carries it, until compaction or request-image offloading replaces it.

#### KV Cache effect

Append-only; does not invalidate earlier prefix reuse.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **No invariant companion** — No invariant companion is published: the tool owns no durable state; storage and rendering are owned by `ctx.attachments` and `ctx.motion`.
- **A render holds the call** — the call stays open for the whole render, with no progress shown at the call.

<a id="dev-note"></a>
### Dev Note

None.
