---
description: "Account sync Consumer for conversation history: every device of an account lists and replays the account's sessions."
kind: "package-reference"
---

# @aeven/session-sync

English | [中文](README.zh.md)

## Summary

Publishes each session from the device that created it as compressed, encrypted stream batches and lists it in the synced `sessions/index` document; other devices import the events through session persistence with their original `seq`, so imported sessions replay exactly and never run a model or a tool. A device that writes a session keeps input and batches flowing to the account's other devices over the relay and, where both are on one local network, directly between them; a device that holds the whole log continues the conversation when its writer is idle and the relay is unreachable, instead of copying it. Configuration: `publishMs`, `scanMs`, `batchBytes`, `backfillDays`, `importConcurrency`, and `runnerLease`. See the [account sync group](../../sync/README.md).

History publication reports every discovered conversation before preparing its events. `publishConcurrency` limits concurrent compression batches (4 by default), while only one conversation log is loaded at a time, and `compressionQuality` sets Brotli quality (4 by default); event order within each conversation and the outbox limit remain enforced. Unchanged revisions produce no new uploads. Initialization-only drafts stay local; execution settings and seed markers wait for conversation activity before publication.

A session this process writes publishes from its commit events: the mirror keeps up to `tailEvents` committed events per session (2,000 by default) until they are published, so publishing a running session does not read its stored log, and a session that commits more than that before a publication is published from the log. An import pass reads only the sessions whose index entries another device changed, so neither publication nor import reads every stored session. A scan of every stored session runs when the mirror starts, when the account reconnects, and every `scanMs` (30 s by default; `0` keeps only the first two) to find logs another process wrote into the shared session root; the mirrors of all accounts on one Host share a scan that is in flight. A publication that failed, or a session moved to another workspace here, publishes again after `publishMs` (3 s by default). Settling also repairs the index: it publishes from its start a stored copy of the account's conversation that the index does not list, publishes the tail of a copy whose stored log runs past its index entry when that tail holds a turn (a `turn/start` or a user message), and raises an index entry left behind the stream; a conversation this device writes that the index does not list publishes again even at a revision recorded as published. An import pass downloads up to `importConcurrency` conversations at once (4 by default), each conversation's batches still applied in order; one whose entry names no workspace downloads at once, since no workspace will hold it. An entry that names no workspace gains the one a device here files the conversation in, and a device that files it in no workspace keeps the workspace another device named.

An erased conversation (`session-persistence/erased`) is erased on every device of the account. An erasure asked for on this device writes a tombstone, session id → erasure time in milliseconds, to the `erased` map of the `sessions/index` document, removes the conversation's index entry, its waiting inbox inputs, and its live state, and drops this device's sync record for it; one asked for before the index opened waits in a device-local value until it does. A device that sees a tombstone, live or when its mirror starts, stops a live agent of the conversation as when another device takes it over, erases its stored copy with origin `synced` so its own plugins remove their records, and never lists, imports, files, adopts, or publishes the conversation again. An index entry a device publishes before it hears of the erasure is removed again by every device that holds the tombstone. Tombstones are never removed by an erasure; `withdrawErasures` lists erased session ids whose tombstones a device withdraws when the account's index opens, before any erasure applies there, to restore conversations erased by mistake: a conversation that device stores is listed in the index again from its log, as before the erasure, and every device imports its history from the relay stream again. A device handles each listed id once, so erasing the conversation again later stands. A conversation moved to another workspace (an erase whose `replacedBy` names the moved copy) is recorded the same way in the `moved` map instead, session id → the moved copy's id, and every device erases its copy with that `replacedBy`, so the source does not come back beside the moved copy and the records the moved copy uses stay; a build that does not read the `moved` map keeps its copy.

An input a device tried and could not apply no longer expires on an account without an always-on device. Input one device cannot run travels to the device that can through the synced `sessions/inbox`, delivered in the order it was queued, one line per conversation for messages and separate ones for commands and for the inputs of a running turn, so Stop, messages, and other conversations never wait behind a slow input. A prompt, edit, rename, model change, or retry stays queued until applied, marked with the device applying it so no other device applies it too. A prompt, rename, or model change that failed is tried again, first after `inputExpiryMs` and then after twice the last wait, and only the newest waiting rename or model change applies. One tried again does nothing once the setting changed since its user saw it. A forwarded edit that cannot be applied is not tried again. It, a command whose device stopped while running it, and input no device took within `inputExpiryMs` on an account without an always-on device are kept for the device they came from until its user has seen them, with the text typed. Messages another device took off its queue and has not logged stay visible meanwhile. A move asked for while a turn runs is queued and applied once that turn is published, by the device that ran it or the one that asked. Every device shows the messages waiting in the inbox, each with the device that sent it; a waiting message takes no queue edits. The stored inbox entries are the ones older builds read and write, so devices on different builds keep working together. A command stays queued until it starts to run, is tried again only when it failed before that, and is never applied after it. A Host that stopped without cleaning up releases the leases of the turns it was running when it starts again. A message asked again whose dropped answer had run tools names them, and the model is told before it answers so it checks their effects; a prompt queued while another device runs a turn is reported as queued, and one sent before that turn was known here moves to the queue once the running device lists it as waiting behind the turn. A steer names the turn the typing device showed running and joins that turn, as a steer typed on the running device does; one that names no turn, or arrives after that turn ended, waits for a turn of its own. A message is asked again, marked `resent`, when the device that held it cannot run it: a step refused because another device runs the conversation, or a dropped history in which the message ran or still waited in the queue. A message its user cancelled is not asked again. Giving a conversation up keeps its queued input pending rather than cancelling it. The device a message was typed on stops waiting for the chosen device at once when that device shut down or its presence stamp is older than `presenceWindowMs`. A device that shut down cleanly no longer reads as running a turn; A desktop whose machine is about to sleep (`sync/suspend`) releases the leases of its running turns, stops showing them as running, and marks itself away, then takes them back on waking unless another device has the conversation; one that crashed or lost its network holds the conversation until its `runnerLease` expires. A forwarded Stop names the turn the typing device showed and leaves any later turn running. A forwarded edit names the messages the editing device showed, and the ones it did not are asked again after the edit; an edit whose message is gone is asked as a new message. An edit in a dropped history is asked again as that edit, and the messages it replaced are not.

A desktop publishes the models of the routes `publishedRoutes` names (empty by default; the web application bundle names `claude-code` and `copilot-oauth`) in the account's `devices` document, again whenever its routes change, and `ctx.sessionHandoff` lists them on each of the account's desktops. An always-on device publishes none. The session controller of an always-on device offers the routes it does not serve itself, and a conversation on one of their models moves to the desktop that publishes it, where its turns run. Nothing is written when a device stops confirming its live state, such as a desktop that falls asleep mid-turn, so each device announces that state again through `session-handoff/live` once its runner lease lapses, and `lapsedLiveOf` returns it with the device that published it.

## Table of Contents

- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="model-experience"></a>
## Model Experience

None, as account sync moves stored data between devices and adds nothing to model requests. Imported conversations and memory reach a model only through the packages that already own them.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Shared with the group** — the limits of account sync are listed once in the [group README](../../sync/README.md#known-limitations-and-deferred-work).
- **Erasure leaves relay copies** — an erased conversation's stream batches stay on the relay, encrypted with the account's key, because the sync service offers no stream deletion; tombstones accumulate in `sessions/index` for the account's lifetime; an erasure asked for while the account's sync has not started in this process is lost if the process stops before it starts, so a device that still holds the conversation can publish it again.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>

**Runtime invariant:** No runtime invariant companion is published because download progress is derived from the session index and locally committed event positions; upload preparation and relay frames report their own pending work. Settings remains syncing until all three finish.
