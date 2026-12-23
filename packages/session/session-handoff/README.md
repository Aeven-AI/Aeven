---
description: "Service Definition for conversation handoff (`ctx.sessionHandoff`): typing into, approving, and taking over a conversation another device writes."
kind: "package-reference"
---

# @aeven/session-handoff

English | [中文](README.zh.md)

## Summary

The `ctx.sessionHandoff` Service Definition. A conversation of a synced account has one device writing it at a time, and every other device that holds a copy still takes the user's input for it: `forward` sends a prompt, an approval decision, or a cancel to the writing device, which applies it as its own input through `session-handoff/input`, and `publishLive`/`liveOf` carry that device's running state and queue to the rest; `lapsedLiveOf` returns the state a device stopped confirming without clearing it, such as a desktop that fell asleep mid-turn. `catalog` lists the account's conversation metadata before bodies arrive, `fetch` downloads one on open, `runnerOf` names the writing device, `runElsewhere` returns every session it names one for, `turnElsewhere` also counts a device the shared index marks as running a turn (for stop and queue edits, which only a running turn applies, when the running build publishes no live runner), `homeOf` names the device a new turn's input is forwarded to: only a desktop the conversation was moved to, by the user's choice or because only that desktop serves its model, while that desktop is present. Input runs on the device it is typed on, a desktop also for a conversation Aeven Cloud ran last and Aeven Cloud also for one a desktop ran last, and a desktop runs an input it forwarded that no device took within `remoteFallbackMs`, `endChange` gives back the hold a rename or model change took so another device can take the next turn at once, `placementOf` reports the device's own id, whether it is always on, the conversation's home, and the account's desktops with whether each is present now (on an always-on device also for a conversation not yet synced, whose home is the desktop its first input would go to), `moveTo` makes any device of the account the conversation's home while no turn runs (on an always-on device a conversation not yet synced keeps the choice for its first input), and a move to another desktop pins the conversation there so every other device forwards its input to that desktop while it is present, the always-on device runs a conversation no device has run yet itself unless the user chose a desktop for it, and runs an input it forwarded itself when the desktop does not take it in time, a forwarded input may carry the sender's session `credentials` so the receiving device runs the turn with the sender's model access, `claim` makes this device the writer once no turn runs there, and taking it over publishes `session-handoff/released` on the device that stops writing. `publishesRoute` tells whether this device publishes a route only it serves, and an input marked `here` runs only on the device that forwarded it, which a shared project's chat uses for a member's turn on their own desktop. `publishJobs`/`jobsOf` carry each device's background jobs of a conversation to the account's other devices whichever device writes it, one share per device that lapses when the device shuts down or stops confirming it, `session-handoff/jobs` reports a change, and `requestJob` sends a request for one job, such as a stop, to the device running it, whose `session-handoff/job-request` listeners receive it once. `@aeven/session-sync` provides it. See the [account sync group](../../sync/README.md).

## Table of Contents

- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="model-experience"></a>
## Model Experience

None, as the handoff moves input between devices and adds nothing to a model request: a forwarded prompt becomes an ordinary `user/message` in the log of the device that writes the session.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Forwarded input waits for its writer** — input reaches the writing device when that device is online or directly linked on one local network; otherwise it waits in the account's inbox stream.
- **A claim needs a complete copy** — a device takes a session over only after importing every event its writer published, so a claim on a lagging copy answers `{ claimed: false }`.
- **Shared with the group** — the rest of account sync's limits are in the [group README](../../sync/README.md#known-limitations-and-deferred-work).

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

The input vocabulary belongs to the Consumer that forwards and applies it; this Service Definition carries it unchanged as an operation name and a JSON request, so a new control (a steer, a tool answer) needs no change here.

</details>

**Runtime invariant:** No runtime invariant companion is published because the handoff state is the durable conversation itself, and the seam adds no second copy to compare.
