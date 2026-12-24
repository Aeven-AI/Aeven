---
description: "The right sidebar's Recorder: transcribes a meeting from the microphone and the computer's audio, labels the speakers, and saves the recording."
kind: "package-reference"
---

# @aeven/client-ui-sidebar-meeting

English | [中文](README.zh.md)

## Summary

The Recorder pill records a meeting: the microphone as "You", with Chromium's system-wide echo cancellation, and the computer's audio as the others — the desktop shell answers an audio-only `getDisplayMedia` with system loopback on macOS, Windows, and Linux, and a desktop Chromium browser shares the audio of the tab or screen the reader picks; Chrome on Android shares none, so it records the microphone alone and loads no speaker labels. Each source becomes utterances of several sentences, transcribed whole through the speech Remote as dictation transcribes one recording. While a speaker diarizer is ready — the Host's, or on a Host without one the browser's from [speaker-diarization-web](../../speech/speaker-diarization-web/README.md) — each of Whisper's timed sentences takes the voice that spoke most of it, and the voices of one meeting are numbered Speaker 1, Speaker 2, and so on; with a recognizer that times no sentences, such as Aeven's hosted one, each voice's part of an utterance is transcribed on its own. A recording that ends with transcribed speech is saved, with its audio, through the speech Remote; the pane lists, plays, copies, adds to the chat, and deletes saved recordings in a modal.

## Table of Contents

- [Use this package](#use-this-package)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Compose it in a desktop web client. It needs `sidebarContent`, `remote`, and `remote.speech`, and registers the `meeting` pane, its dictionaries, and a close handler that stops the recording inside effects on the plugin fiber. One recorder serves every pane, so a recording continues across sessions. Opening a pane calls `speech.prepare` for the selected voice provider while voice input is on and its model is unprepared, and `speech.prepareDiarization` while the diarizer is unprepared; pressing record also calls `speech.prepare` when that model is unprepared, failed, or cancelled. A progress bar for each follows `speech.follow` and `speech.followDiarization`, with a status line while the speech model loads and a retry after a failure. The recorder transcribes with the reader's selected voice provider; under automatic language detection it settles on the language most of the meeting's speech was detected in and decodes the rest, including earlier phrases detected otherwise, in that language. "Add to chat" appends the transcript to the pane's session composer. An app the system can end while it records sets `window.avnRecordingKeep` before the client starts: the Recorder hands it every transcript of the recording under way, and at the next start saves what an earlier run left, with its sound; without it, as in a browser, a recording that is cut off is gone.

-----

<a id="further-exploration"></a>
## Further Exploration

- [api-speech-to-text](../../speech/api-speech-to-text/README.md) — the Remote the Recorder transcribes, diarizes, and saves through.
- [speaker-diarization](../../speech/speaker-diarization/README.md) and [recordings](../../speech/recordings/README.md) — the Host services behind those calls.
- [ui-sidebar-select](../ui-sidebar-select/README.md) — the content registry this pane registers into.

-----

<a id="model-experience"></a>
## Model Experience

Indirectly, through the conversation composer's draft: a transcript the Recorder adds to the chat becomes the user message the model reads, so a meeting reaches a request only once the user submits it.

#### KV Cache effect

None; this package neither assembles nor sends a provider request, and the transcript it inserts is ordinary user-message text.

## Known Limitations and Deferred Work

- **No invariant companion** — No invariant companion is published because the recorder is the only owner of the recording it shows: every pane renders that one recorder's snapshot, so the client keeps no second copy of the state an observer could compare against it.
- **Chromium browsers on the web** — in Firefox, Safari, and Chrome on iOS the hosted app's Recorder entry opens the desktop hand-off dialog; on Android, Chrome records the microphone only, with no speaker labels.
- **System audio is the whole computer** — the loopback captures everything the computer plays except Aeven itself, not only the meeting app.
- **Short interjections can take the wrong speaker** — a stretch under four seconds joins the closest known voice instead of founding a new one.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The capture worklet low-passes each source at 7.2 kHz before resampling to 16 kHz: without it, aliasing made different speakers' voice embeddings look alike and the meeting collapsed into one speaker.

</details>
