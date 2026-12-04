---
description: "The motion package group: the ctx.motion film-rendering seam, its HyperFrames renderer, and the render_motion tool with its motion skill."
kind: "package-group"
---

# motion/ — motion films

English | [中文](README.zh.md)

## Summary

The motion group turns an animation the model writes as HTML into an MP4 film. The model authors a [HyperFrames](https://github.com/heygen-com/hyperframes) composition in the session's workspace and `show_motion` shows it: the tool stores the folder's MP4 as a video attachment, the conversation plays that video under the product's clip controls, and the user downloads it from the player's own menu. Nothing here generates footage: every frame is drawn by the composition, so text, data, logos, and the user's images move exactly as written. The desktop Host mounts the HyperFrames renderer, which needs a local Chromium and the bundled ffmpeg; hosted Web mounts the sandbox renderer, which renders inside the calling account's jail.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

<a id="packages"></a>
## Packages

| Package | Role |
|---|---|
| [`motion`](motion/README.md) | Owns `ctx.motion`: resolves a render request and runs it on the one registered renderer |
| [`motion-hyperframes`](motion-hyperframes/README.md) | Renders compositions with HyperFrames in Chromium and encodes H.264 through the bundled ffmpeg |
| [`motion-sandbox`](motion-sandbox/README.md) | Bundles compositions for the live player and renders films inside the calling account's sandbox, for hosted Web |
| [`tool-motion`](tool-motion/README.md) | Registers `show_motion`, `render_motion`, and the `motion` skill while a renderer exists |
| [`api-motion`](api-motion/README.md) | Serves the Motion card's live preview, MP4 export, and film bytes |

<a id="related-documentation"></a>
## Related documentation

- [Motion Films subsystem](../../docs/subsystems/motion.md) — the generated `ctx.motion` API reference.
- [Capability seams](../../docs/glossary.md#capability-seam) — the Service Definition, Service Provider, and Consumer roles this group is built from.
- [Bundled ffmpeg](../../.agents/notes/implemented/architecture/2026-10-18-desktop-bundles-ffmpeg.md) — the LGPL-only executables the renderer encodes and probes with.
- [Motion films decision](../../.agents/notes/implemented/feature/2026-11-06-motion-films.md) — why HyperFrames, the encoder per platform, and the desktop-only scope.

<a id="dev-note"></a>
## Dev Note

None.
