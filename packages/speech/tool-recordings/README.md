---
description: "Model-facing tools that list, read, and rename the Recorder's saved recordings."
kind: "package-reference"
---

# @aeven/tool-recordings

English | [中文](README.zh.md)

## Summary

The tools let the agent work with meetings the Recorder saved, so a request such as "write notes from this morning's meeting" needs no copying: `recording_list` finds the recording, `recording_read` returns its timestamped transcript with speaker labels, and `recording_rename` gives it a title. They read the account's own store, `ctx.recordings`, and register only while that service is composed and the session's account has a saved recording.

## Table of Contents

- [Use this package](#use-this-package) - [Understand the implementation](#understand-the-implementation) - [Dev Note](#dev-note) - [Model Experience](#model-experience) - [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)

-----

<a id="use-this-package"></a>
## Use this package

Mount it per session from an agent preset, beside a Host composition that provides `ctx.recordings`:

```yaml
- id: tool-recordings
  name: '@aeven/tool-recordings'
```

Where the Host composes no `recordings` service, such as the hosted app, the entry loads and registers nothing. The package imports `@aeven/recordings` for types only and declares it an optional peer, so a runtime that ships the preset without the store, such as the Python runtime, does not install it.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

Before each step, the plugin asks `recordings.has(owner)` for the session's account — the signed-in owner, or the store's `localOwner` without one, the same key the Recorder saves under — and registers or removes the three tools to match. `recording_list` filters by `query` against titles and full transcripts and returns each recording's id, title, local start time with UTC offset, length, and opening words. `recording_read` writes one `[mm:ss] Speaker: text` line per phrase: `You` is the microphone, `Speaker N` a labelled voice from the computer's audio, and `Others` computer audio without a label. `recording_rename` refuses an unknown id or an empty title and stores the title through `recordings.rename`, which syncs it to the account's devices.

-----

<a id="dev-note"></a>
## Dev Note

None.

-----

<a id="model-experience"></a>
## Model Experience

### `recording_list`, `recording_read`, and `recording_rename` tools

#### What the model sees

The three descriptions and their parameters reach a request only while the account has a saved recording. Each call appends one `tool/call` and one `tool/result`; a read's result holds the whole transcript, and the deployment's spill policy handles one that exceeds the inline limit.

#### Token effect

A fixed schema cost on every request of an account that has recordings, plus the transcript a read returns, which grows with the meeting's length.

#### KV Cache effect

The tool set changes once, when an account's first recording is saved or its last one deleted, which invalidates the prefix after the tool schemas for the next request; calls append after it.

## Known Limitations and Deferred Work

- **Saved recordings only** — a recording reaches the tools once the Recorder saves it at the end; a meeting still in progress is not readable, and the agent cannot start or stop the Recorder.
- **No deletion** — the agent cannot delete a recording; the user deletes one in the Recorder's modal.
- **No invariant companion** — No invariant companion is published because the tools hold no state beyond the registration that mirrors `recordings.has`, so no independent observation can diverge from it.
