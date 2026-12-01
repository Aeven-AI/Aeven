# Agent Note: The agent reads and renames saved Recorder recordings

Status: implemented

English | [中文](2026-12-01-agent-reads-saved-recordings.zh.md)

## Problem

A meeting the Recorder saved reached the agent only after the user opened the recordings modal, pressed "Add to chat", and sent the pasted transcript. A request such as "write notes from this morning's meeting" could not be answered from the chat, and the agent could not find a recording by its content.

## Decision

`@aeven/tool-recordings` gives the agent `recording_list` (newest first, with a `query` over titles and transcripts), `recording_read` (one `[mm:ss] Speaker: text` line per phrase), and `recording_rename`. It mounts per session from the aeven preset, beside `tool-mail`, and follows the same rule: before each step it registers the tools only while `ctx.get('recordings')` exists and `recordings.has(owner)` is true. `has` is new on `ctx.recordings` so that check reads the in-memory entries without the audio-file `stat` calls `list` makes. The owner is the session's `header.owner`, or the store's `localOwner` without one, the key the speech Remote saves under. The package imports `@aeven/recordings` for types only, as an optional peer, because the Python runtime ships the aeven preset but not the store, whose peers include `@aeven/host-account-data` and its client and session dependencies. Results are ordinary `tool/result` events, so what the model read stays in the log.

## Alternatives considered

- **Register the tools whenever the preset loads.** Rejected: every account without recordings, and every session in compositions that replay the aeven preset, would carry three schemas for an empty store, and the shipped snapshots would change for no user-visible behavior.
- **A delete tool.** Rejected: deletion removes the recording and its audio on every device of the account with no undo; the modal stays the only place to delete.
- **Starting and stopping the Recorder from the chat.** Deferred: the recorder runs in the desktop renderer, so it needs a Host-to-Client command channel and a consent rule for capture, which are separate decisions.

## Consequences

An account's tool set changes once, when its first recording is saved or its last deleted, costing one KV-cache prefix after the tool schemas. A long meeting's transcript returns whole and relies on the deployment's spill policy. Recordings in progress remain invisible until the Recorder saves them.
