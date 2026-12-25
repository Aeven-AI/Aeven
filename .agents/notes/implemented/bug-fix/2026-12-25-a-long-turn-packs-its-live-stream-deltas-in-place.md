# Agent Note: A long turn packs its live stream deltas in place

Status: implemented

English | [中文](2026-12-25-a-long-turn-packs-its-live-stream-deltas-in-place.zh.md)

## Problem

A conversation whose turn wrote whole files step after step made the phone app slow: measured on the iPhone simulator while the turn ran, the process used 70 to 97 % of a core and grew from 830 MB to 1.2 GB in fifteen minutes. The turn was at step 108 and streamed 300 to 500 `assistant/chunk` events a second.

Every live delta stayed in the Client until the conversation was opened again: one window node and snapshot in `MutableSessionEventSource`, one input, one `contextsBySeq` set and one match per owning Context in `ConversationNodeAssembler`, and one coordinate and Location in the Location index. A history page carries the same events as a few packed rows, so the cost existed only for turns watched live.

## Decision

When an `assistant/message` ends a step and 512 or more live deltas have gathered, `MutableSessionEventSource` packs every run with `packChunkRuns`, the function history pages use, and publishes a `pack` change naming the new rows. `ConversationNodeAssembler.pack` swaps the members for their row in its inputs, in each owning Context's matches, and in the Location index. Context state, nodes, and view snapshots are untouched and nothing is published.

A reply below the threshold stays as it streamed.

## Alternatives considered

- **Publish the packed window as a `replace`.** Built first. A replace assembles the whole window again and replaces every view node at the end of each long step, which is work proportional to the conversation where the in-place swap is proportional to the step.
- **Pack while the step streams.** The assistant Context folds each delta into its state as it arrives; packing at the step's end needs no change to that path.

## Consequences

- A later replay of a packed Context reads rows, as it does after reopening the conversation.
- A consumer of `SessionEventChange` that does not hold window members ignores `pack`.
