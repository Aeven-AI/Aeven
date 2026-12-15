---
description: "The speech package group: the ctx.speechToText recognizer registry, the speech Remote the browser calls, and the local Whisper provider."
kind: "package-group"
---

# speech/ — speech to text

English | [中文](README.zh.md)

## Summary

The speech group turns a recording made in the browser into text on the machine Aeven runs on, without sending the audio to a vendor. `ctx.speechToText` holds the named recognizers, resolves one before a call, and runs exactly that one, so no fallback sends audio elsewhere. Three packages split the family: the Service Definition that owns selection, readiness, and cancellation; the `speech` Remote that connects a browser recording to it; and the local Whisper provider that runs whisper.cpp in a managed worker. A transcription never activates or submits to an agent; the agent reaches saved recordings only through `tool-recordings`.

## Table of Contents

- [Packages](#packages)
- [Related documentation](#related-documentation)
- [Dev Note](#dev-note)

<a id="packages"></a>
## Packages

The Service Definition owns selection and cancellation; the Remote connects a browser recording to it, the providers register the recognizers that answer, and two services serve the Recorder: speaker diarization and saved recordings.

| Package | Role |
|---|---|
| [`speech-to-text/`](speech-to-text/README.md) | Owns `ctx.speechToText`: named recognizer registration, explicit resolve-then-transcribe, readiness, and cancellation |
| [`api-speech-to-text/`](api-speech-to-text/README.md) | Exposes the `speech` Remote to the browser: provider discovery, preparation, and one complete-recording transcription |
| [`speech-to-text-whisper/`](speech-to-text-whisper/README.md) | Registers the local Whisper recognizer: a managed whisper.cpp worker, models verified on demand, and the preparation state the surfaces show |
| [`speaker-diarization/`](speaker-diarization/README.md) | Owns `ctx.speakerDiarization`: splits a recording by voice and embeds each stretch, with models verified on demand |
| [`speaker-diarization-web/`](speaker-diarization-web/README.md) | Owns `ctx.browserDiarization`: the same diarization pipeline in the browser on WebGPU, for Hosts without a native diarizer |
| [`recordings/`](recordings/README.md) | Owns `ctx.recordings`: the Recorder's saved transcripts per account through account sync, and their audio through file sync |
| [`tool-recordings/`](tool-recordings/README.md) | Gives the agent `recording_list`, `recording_read`, and `recording_rename` over the account's saved recordings |

<a id="related-documentation"></a>
## Related documentation

- [Speech to text subsystem](../../docs/subsystems/speech.md) — the `ctx.speechToText` and `ctx.speechController` operations, provider readiness, and selection.
- [Generated configuration catalog](../../docs/config-catalog.md#aevenspeech-to-text-whisper) — the model origin, idle timeout, and pending bound the local provider accepts.
- [Capability seams](../../docs/glossary.md#capability-seam) — the Service Definition, Service Provider, and Consumer roles this group is built from.

<a id="dev-note"></a>
## Dev Note

None.
