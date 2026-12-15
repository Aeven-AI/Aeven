# Agent Note: The Recorder on the web, with speaker labels in the browser

Status: implemented

English | [中文](2026-12-15-web-recorder-browser-diarization.zh.md)

## Problem

The hosted app had no Recorder: its sidebar entry opened the desktop hand-off dialog, because the hosted Host runs no native diarizer and the bundle comment said recording audio could not reach it. Recordings made on a desktop showed their transcripts on the web only through account sync, never their audio, and the file cloud kept no copy of the audio, since the audio folder's id was not the UUID form the cloud accepts.

## Decision

`@aeven/speaker-diarization-web` ports the Host diarizer's sherpa-onnx pyannote pipeline to TypeScript — Kaldi fbank, powerset decoding, complete-linkage clustering, count aggregation, and the shared `tileStretches` from `@aeven/speaker-diarization/stretches` — and runs both models in a Web Worker on WebGPU through ONNX Runtime Web. Float32 rounding follows sherpa-onnx exactly, so `tests/parity.e2e.ts` matches the native addon's stretches and embeddings on sherpa-onnx's four-speaker sample. Model pins live in `@aeven/speaker-diarization/assets`, shared by both diarizers; the embedding model is pinned to an immutable Hugging Face revision because sherpa-onnx replaced its GitHub release asset on 2026-12-07. The Recorder uses the browser diarizer only when the Host diarizer reports `unavailable`. A recognizer that times no sentences (`SpeechProviderInfo.timedSegments: false`, the hosted DeepSeek one) gets each voice's part of an utterance transcribed separately; the parts are cut from the same pause-free audio. The hosted bundle composes the Recorder, `recordings`, and the browser diarizer; the desktop hand-off's `meeting` launcher registers with `overPane` outside Chromium browsers, so Firefox, Safari and Chrome on iOS keep the dialog; Chrome on Android, which cannot share the computer's audio, records the microphone alone and loads no browser diarizer. Recording audio lives in `.recordings` inside the account's Aeven folder (`ctx.aevenFolder.folderOf`) instead of a separately shared folder, so it reaches every desktop, the hosted Host and the file cloud with that folder and counts against the account's storage quota; uploads in progress carry the `.tmp` suffix file sync ignores. Transcripts already travel through the `recordings` document, and the hosted Host is a device of both sync layers.

## Alternatives considered

- **sherpa-onnx's WebAssembly build.** Rejected: it is CPU-only and ships no speaker-embedding extractor.
- **WebAssembly on the CPU as a fallback.** Rejected: the embedding model ran 1–7 s per stretch in the browser, too slow to keep up with a meeting.
- **A separately shared recordings folder under a UUID id.** Rejected: on the hosted Host it sat outside each account's sandbox quota, and it added one more folder per account to every device's file sync.
- **A larger window shift to save compute.** Rejected: 0.5 merged two of the four speakers that 0.1, sherpa-onnx's default, keeps apart.

## Consequences

Each browser downloads 58 MB once (about 38 MB over the wire). Each device moves the audio it kept under `dataRoot` into the Aeven folder the first time it reads an account's audio, and the old `recordings-<hex>` file-sync folder leaves each device's file sync on its next start. Desktops pick up the re-pinned embedding model.
