---
description: "Speaker diarization in the browser: the Host diarizer's pyannote and WeSpeaker pipeline in a Web Worker on WebGPU, for Hosts without a native diarizer."
kind: "package-reference"
---

# @aeven/speaker-diarization-web

English | [中文](README.zh.md)

## Summary

`ctx.browserDiarization` labels the speakers of a meeting recording in the reader's browser, for a Host that cannot run [speaker-diarization](../speaker-diarization/README.md), such as the hosted app. It runs the same pipeline as the Host diarizer — pyannote segmentation 3.0, a WeSpeaker ResNet34 voice embedding, and the same clustering and stretch tiling — in a Web Worker on WebGPU, and its stretches match the Host's to the microsecond on the same audio. The two models and the ONNX Runtime WebAssembly binary, 58 MB together and about 38 MB over the wire, download once into Cache Storage when the Recorder opens and are checked by size and SHA-256 at every load. A browser without a WebGPU adapter reports `unavailable` and records without speaker labels.

## Table of Contents

- [Use this package](#use-this-package)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Compose `@aeven/speaker-diarization-web` on a Host whose web build ships the worker: the Host half states its settings in the served page, and the browser half provides `browserDiarization`. `start()` spawns the worker, which reports `unavailable`, `unprepared` (with the bytes to download), `checking`, `downloading`, `ready`, or `failed` through `state`; `prepare()` downloads the missing files and loads the models; `diarize(samples, signal)` takes 16 kHz mono samples in [-1, 1] and returns stretches that tile the recording, each with a unit-length embedding when long enough. The Recorder uses it only when the Host diarizer reports `unavailable`. `clusteringThreshold`, `minDurationOn`, `minDurationOff` and `minEmbeddingSeconds` mean what they mean on the Host diarizer; `segmentationBatch` sets how many 10-second windows go to the GPU at once, and `progressIntervalMs` how often a download reports progress.

-----

<a id="further-exploration"></a>
## Further Exploration

- [speaker-diarization](../speaker-diarization/README.md) — the Host diarizer whose pipeline and model pins this package shares.
- [ui-sidebar-meeting](../../client/ui-sidebar-meeting/README.md) — the Recorder, which picks the Host or browser diarizer.

-----

<a id="model-experience"></a>
## Model Experience

None, as it splits recordings by voice for the Recorder in the browser and registers no prompt, tool, or session event.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

- **No invariant companion** — No invariant companion is published because the worker owns the one state value and every observer reads it through `state`, so no second observation can diverge from it.
- **WebGPU only** — On the CPU a browser runs the embedding model too slowly to keep up with a meeting, so a browser without a WebGPU adapter labels no speakers.
- **One thread** — The served page is not cross-origin isolated, so ONNX Runtime's WebAssembly fallback paths run single-threaded.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

`apps/web`'s Vite configuration builds `src/worker.ts` as its own module script and emits the ONNX Runtime binary beside it under content-hashed names, named to the page by `<meta name="avn-diarization-worker">`. `tests/parity.e2e.ts` compares the engine with the sherpa-onnx Node addon on sherpa-onnx's four-speaker sample.

</details>
