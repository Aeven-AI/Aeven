# Agent Note: Input typed on several devices is not lost or held up

Status: implemented

English | [中文](2026-11-28-multi-device-input-is-not-lost.zh.md)

## Problem

Devices of one account can type into one conversation at once. Reading the paths a message takes between them showed it could disappear or wait without reason:

- A rewrite of a diverged log asked again only the messages that had reached a step; one still queued disappeared.
- A step refused because another device runs the conversation had already taken its messages off the queue, and nothing sent them on.
- Giving a conversation up disposed its agent, which cancelled the queue and logged each message as cancelled.
- The receiving device ignored a message sent again when its log held it as taken from the queue, although it never ran.
- A claim that had published nothing left no record once released, so its rewrite asked nothing again.
- Forwarded inputs queued in one millisecond were applied in random order.
- One loop applied every forwarded input of the account in turn, so a slow command held back every other message and Stop.
- An input left the queue before it was delivered, and one failed delivery parked it until the Host restarted.
- On an account without an always-on device, an input a device had tried and failed to apply was dropped as one nobody took.
- The typing device waited `remoteFallbackMs` for a chosen device that was known to be gone.
- A quit released the relay lease but left the live state naming a running turn, so others waited until it went stale.
- A Stop that arrived late stopped whatever turn ran by then.
- An edit sent from another device rewound past questions and queued messages its user had never seen.
- A dropped history was asked again without its rewinds: the edited message and its replacement both returned as new messages.
- A turn that ran on a device cut off from the relay ran again with no sign that its commands or sends had already happened.
- The web showed a message held by a busy device as sent rather than queued.
- A command that failed before starting was never tried again.
- A rename or a move was refused while another device ran a turn, and a move made while this device ran one was overwritten by that turn's publication.
- A message with an image or file that was sent again was rejected, because its stored reference is not an upload.
- A forwarded edit or rename that failed was never tried again, and one being applied when the app quit was lost.
- An edit made as a device took a conversation over rewound past turns its user had not seen.
- A machine going to sleep kept its lease, its running mark, and its presence, so other devices waited for each to go stale.

## Decision

A message stays somewhere durable until a step runs it or its user cancels it. The session mirror asks again whatever a dropped log ran or still queued, sends on the messages of a refused step, and keeps a prompt in the account's inbox until delivery succeeds, retrying a failed one. `AgentHandle.dispose` takes `keepInbox`, which the Session Controller passes when a conversation moves to another writer; a disposed agent starts nothing for the input it keeps. A message sent again counts as already admitted only when it ran or still waits in the queue. Delivery runs one line per conversation for messages, with the inputs of a running turn and commands on their own lines. A chosen device that is marked offline or has a stale presence stamp is not waited for. A closing mirror clears its live states, and a runner marked offline is ignored. The live state names the running turn, and a forwarded Stop carries the one the typing device showed. A move asked for while a turn runs is queued and applied once that turn is published, so it is neither refused nor overwritten. A prompt, edit, rename, model change, or retry stays queued until applied, marked as taken so a second device does not apply it while it waits on a slow delivery. A failed prompt, rename, or model change is tried again after a doubling wait, and only the newest waiting rename or model change applies, and one tried again is skipped once the setting differs from what its sender showed. A failed edit is not tried again, because applied later it would rewind past everything done since; its device receives `api-session/input-failed` and the composer shows the edited text. a message sent again with attachments keeps their stored references. A forwarded edit carries the ids of the messages its device showed; the running device asks the others again after the edit, and asks the text as a new message when the edited one is gone. A rename travels to the running device like a model change. Nothing here refuses or waits for input. The desktop shell sends its Host `suspend` and `resume` (protocol 8), which emit `sync/suspend` and `sync/resume`: session sync pauses the leases of running turns and takes down their live states, and the sync provider marks the device offline, all restored on waking.

Applying a prompt twice is harmless because admission compares request ids; other operations, such as a command, leave the queue before they run and are not retried.

A message asked again, after a dropped history or after another device's edit discarded its answer, carries the names of the tools that answer called, and the Session Controller precedes it with a plugin message saying so, so the model checks before repeating them. The prompt receipt says `queued` when the input went to a device running a turn, and the client moves its echo to the queue. Keyless snapshots cannot drive a two-device divergence, so the note's text is pinned in `commands-handoff.host.spec.ts`.

## Alternatives considered

- **Send queued messages on from the release itself.** Rejected: it would run before the rewrite asks the turns that precede them, reordering the conversation.
- **Give every resent message a new request id.** Rejected: the typing client matches its pending message by request id.
- **One delivery line per input.** Rejected: messages of one conversation must keep their order.
- **Shorten `runnerLease` so a sleeping device is taken over sooner.** Rejected: the lease is what stops two devices running one turn, and a short one hands over on a brief network stall.
- **Compare a Stop's time with the turn's start.** Rejected: device clocks differ.
- **Refuse an edit while another device has something unanswered.** Rejected: it locks the editing device out because of input elsewhere.

## Consequences

A message typed while another device runs the conversation is queued there or asked again; it is not dropped by a handover. A turn that ran on a device cut off from the relay still runs a second time after the rewrite, including its tool calls. A sleep the operating system reports hands the conversation over at once; the machine does not wait for the messages to leave, so a device that sleeps before they do, crashes, or loses its network still holds the conversation until its lease and presence stamp go stale. A turn interrupted by a sleep that another device took over meanwhile is dropped and asked again, as after an expired lease. `tests/session-sync.spec.ts` and `tests/lan-handover.spec.ts` in `@aeven/session-sync` cover the queue, the refused step, delivery lines, and retry; `cancel.spec.ts` in `@aeven/agent-loop` and `commands-handoff.host.spec.ts` in `@aeven/session-controller` cover disposal and admission.
