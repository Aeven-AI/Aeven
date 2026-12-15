---
description: "Saved Recorder recordings per account: transcripts mirrored through account sync, audio files kept in the account's Aeven folder."
kind: "package-reference"
---

# @aeven/recordings

English | [中文](README.zh.md)

## Summary

`ctx.recordings` keeps the Recorder's finished recordings for each account. An account's transcripts live in one JSON file under `dataRoot`, mirrored into the account's synced `recordings` document so they appear on all of its devices; the entry changed last wins, and a deletion leaves a tombstone that removes the recording and its audio everywhere. Audio is one file per recording in `.recordings` inside the account's Aeven folder, so it travels with that folder to the account's devices, the hosted app, and the file cloud, and counts against the account's storage. An account without an Aeven folder on this Host, such as one with no signed-in user, keeps its audio under `dataRoot`, and the first use of the account's Aeven folder moves that audio there.

## Table of Contents

- [Use this package](#use-this-package)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Compose it with an absolute `dataRoot`; `maxAudioBytes` bounds one recording's audio. Every method takes the account as `owner` (`LOCAL_OWNER`, also readable as the service's `localOwner`, without a signed-in user): `list` returns summaries newest first, `has` whether the account has any without touching audio files, `get` one recording, `save` stores a recording that holds transcribed speech, `rename` and `remove` change one, and `appendAudio`, `finishAudio`, and `readAudio` move its audio in chunks. `recordingId` refuses any id that is not a UUID before it names a file. The service opens the account's synced document on `sync/status` and merges it with the local entries; it reads the account's Aeven folder from `ctx.aevenFolder` when that service is composed. An upload in progress carries the `.tmp` suffix, which file sync ignores.

-----

<a id="further-exploration"></a>
## Further Exploration

- [api-speech-to-text](../api-speech-to-text/README.md) — the `speech` Remote methods that expose this store to the browser.
- [ui-sidebar-meeting](../../client/ui-sidebar-meeting/README.md) — the Recorder, which saves into it and lists it.
- [sync](../../sync/sync/README.md) and [aeven-folder-sync](../../sync/aeven-folder-sync/README.md) — the account sync and the synced Aeven folder this store rides on.

-----

<a id="model-experience"></a>
## Model Experience

None, as saved transcripts and audio stay in the account's own store; a transcript reaches a request only when the user adds it to the chat or the agent reads it through `tool-recordings`.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

- **No invariant companion** — No invariant companion is published because each account's entries have one owner, this service, which writes the local file and the synced document from the same commit, so no independent observation can diverge from them.
- **Audio follows the Aeven folder** — a Host without the Aeven folder service receives transcripts but not audio, and a recording's audio plays on another device only once that folder has carried it there.
- **Renaming has no Recorder control** — the agent renames through `recording_rename`, but the Recorder's modal offers no rename.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
