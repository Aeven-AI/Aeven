# Agent Note: A turn run on another device shows neither "Queued" nor "Stopped"

Status: implemented

English | [中文](2026-12-25-a-turn-run-on-another-device-shows-neither-queued-nor-stopped.zh.md)

## Problem

A chat on the hosted Host whose turn runs on a desktop (Choose desktop, or a model only a desktop serves) showed two wrong labels for one ordinary message. Frames captured on 2026-12-25 from a one-word turn show both.

- 1.1 s after the send the sender's message turned to "Queued" and stayed so until the answer arrived. The desktop had taken the message, marked it `taken` in the account's inbox, and started the turn with it; the inbox entry is deleted only once the message is applied. In between, the showing Host saw a running turn and a message still in the inbox, and listed it as waiting behind that turn. The client moves a waiting message's echo to the queue and never moves it back.
- When the turn ended the turn header read "Stopped" for 0.1 to 0.5 s. The desktop clears its running state at once; its events reached the showing Host about 2 s later. The client labels an open turn that nothing runs as stopped.

## Decision

- `SessionPendingInput.taken` is set while another device applies the input and still confirms that it does, by the rule that already keeps other devices from applying it. The session-sync provider fills it.
- The control stream leaves a taken input out of the waiting rows it adds to a running turn's queue. The device applying it lists the message in its own queue when the message does wait there.
- The control stream remembers the latest turn number another device published as running. When that device clears its running state, the Session keeps reporting `running` until this Host's copy of the log holds that turn's `turn/end`, checked at each import of the Session, or until `remoteTurnEndMs` (default 15 s) passes. The list's `running` flag follows the same state. A device that stopped confirming its turn mid-turn finished nothing and is reported as before.

## Alternatives considered

- **Have the running device clear its state only after publishing the turn's events.** The showing device still imports those events later than it receives the cleared state, so the gap remains, and desktops already installed would keep the old order.
- **Hold the state inside the session-sync provider.** The provider carries live state as the Consumer's opaque JSON; reading `running` and `turn` there would give it the Consumer's vocabulary.
- **Let the client ignore a short "stopped" state.** The client cannot tell a finished turn whose events are late from a device that died, which the Host can.

## Consequences

A stop requested from the showing device reads as running until the stopped turn's end arrives, about as long as the answer of a finished turn takes to arrive. Each awaited end reads the stored log once per import of that Session while the wait lasts.

A live state that names no turn, as builds before the turn number published, is not waited for and behaves as before. The time the events take to arrive is unchanged.
