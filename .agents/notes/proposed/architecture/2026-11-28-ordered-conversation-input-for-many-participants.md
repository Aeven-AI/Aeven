# Agent Note: One ordered input log per conversation, for many devices and many people

Status: proposed

English | [中文](2026-11-28-ordered-conversation-input-for-many-participants.zh.md)

## Problem

Conversations are to hold several people and the assistant, with input arriving from anywhere and every participant seeing the same thing. Input handling today was built for one person with a few devices: one device writes a session at a time under a relay lease; every other device posts input into the account's `sessions/inbox` document and the writer takes it by timing rules (grace, fallback, expiry); a device cut off from the relay may run turns anyway, and its history is later dropped and its messages asked again; each client reconciles its own optimistic echo with queue frames and the log. The [multi-device input](../../implemented/bug-fix/2026-11-28-multi-device-input-is-not-lost.md) fixes closed the losses found in that design one path at a time: what an edit, a Stop, or a rename had seen, which device took an input, what to report when nothing ran it. Each new kind of input needs the same work again.

Several people make the design's assumptions false. A session has one owner account, its documents are encrypted to that account, and a logged user message names no author.

## Proposal

A conversation has one append-only **input log**, and one **sequencer** that orders it. Every action is an input: a message, an edit, a Stop, a rename, a model change, a command, an answer to a question.

- **Identity.** An input carries a client-chosen id, its author (account, device, display name), its kind, its payload, and `basedOn`, the last log position its author had seen.
- **Order.** The sequencer assigns a position and appends. A repeated id is the same input. Nothing is refused for arriving while another runs; it is ordered behind it.
- **Status.** The log records what became of each input: queued, started in turn N, done, or not applied with a reason. Queues, the `Queued` label, and failure notices are views of these records, on every client alike.
- **Conditions.** An operation that discards or replaces something applies relative to `basedOn`: an edit keeps what its author had not seen, a Stop stops the turn its author saw.
- **Execution.** One device at a time runs turns, taking inputs from the log in order and recording their status. Handing over moves that role, not the queue.
- **No forked runs.** A device that cannot reach the sequencer keeps its input and sends it later; it does not run a turn on a shared conversation. Nothing then needs to be dropped and asked again, and no command or send repeats.
- **Fan-out.** Every participant follows the same stream of inputs, statuses, and session events from the position it last saw.
- **Membership.** A conversation has participants and its own key, wrapped to each participant, so it is not tied to one account's documents.

Phases, each shippable: (1) the input log and statuses within one account, replacing `sessions/inbox`, the timing rules, the live queue, and echo reconciliation; (2) authors on inputs and session events; (3) membership and per-conversation keys, which needs the relay in its own repository; (4) the multi-person interface.

## Plan

Each step ships on its own and keeps the conversation usable.

| Step | Work | Done when |
|---|---|---|
| 0 | A randomized simulation of several devices sending input while some go offline or restart | It runs in the package tests and names every input lost or applied twice |
| 1 | The log itself: input and status records and one pure fold over them | Any interleaving of the same records folds to the same state |
| 2 | Carry the log on a relay stream per conversation, `sessions/<id>/inputs`, whose sequence is the order | Every device of an account folds the same state, after being offline too |
| 3 | The running device takes inputs from the log and records their status; `sessions/inbox`, its marks, and its timing rules go | The simulation passes with no input lost or doubled |
| 4 | Clients show queue, status, and failures from the fold; the live queue, `claimed`, `waiting`, and echo rules go | One rendering path for local and remote conversations |
| 5 | Authors on inputs and on logged user messages | Every message shows who sent it |
| 6 | Membership and a key per conversation | Two accounts share one conversation |

Steps 0 to 5 stay inside one account and need no change outside this repository: the relay already orders a stream and an offline device queues its appends. Step 6 needs the relay, which lives in its own repository.

Installed builds cannot be made to upgrade, so `sessions/inbox` and its entry format stay as long as such builds are supported, and steps 2 and 3 wait. Steps 0 and 5 are done, and of step 4 the waiting messages and their senders show on every device, read from the inbox as it is. Replacing the carrier needs a design that older builds keep working with.

## Alternatives considered

- **Keep extending the inbox.** Rejected: delivery stays inferred from timing, and each operation carries its own repair.
- **Let every device run and merge histories.** Rejected: model turns do not merge, and their tool calls have already had effects.
- **A server that runs every turn.** Rejected as the only mode: desktop conversations use local files and tools. The sequencer orders input; where turns run stays a separate choice.

## Acceptance criteria

- A randomized simulation with several writers, disconnects, restarts, and sleeps shows that every input is applied exactly once or recorded as not applied, and that all participants end with the same log.
- No input is refused or delayed because another participant's input is running.
- Every client shows the same queue and statuses from the log alone.

## Risks

- A participant cut off from the sequencer can no longer run a shared conversation locally. A conversation only one person holds can keep today's offline behaviour.
- The sequencer is a point of failure for ordering; its role has to move when its holder stays away.
- Phase 1 replaces code that just stabilised, so it needs the simulation in place first.
