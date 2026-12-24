# Agent Note: Opening long chats and listing chats let other work run

Status: implemented

English | [中文](2026-12-23-long-chats-and-the-chat-list-let-other-work-run.zh.md)

## Problem

A recording of the hosted Host on 2026-12-23, while two chats of about 4 MB compressed were opened, showed what still held its event loop for every account:

- **Loading a chat.** Parsing the log held it for up to 505 ms, and checking, restoring and projecting the events for up to 887 ms, each in one piece.
- **Its pictures.** Every picture request searched the whole log for its own reference, up to three times: 549 ms for the requests of one chat.
- **The chat list.** One listing of about 1,600 chats took 150–260 ms. A third of it asked, chat by chat, which device runs it; another part summarized the account's whole catalog and dropped every chat already listed.

## Decision

- [`@aeven/concurrency`](../../../../packages/util/concurrency/README.md) runs a loop written as a generator either at once or in slices of about 8 ms. Parsing, the checks of stored events, `SessionStore.restoring`, and the projection folds of a stored Session use it. The synchronous entry points (`Session.fromRestore`, `restore`, `hydrate`) run the same generators to their end, so both give the same result.
- `prepareHydration` of the projection registry and its cache folds a prepared Session ahead of the synchronous `hydrate`, which then only views the states. When it fails, `hydrate` meets the same failure and reports it.
- [`citedAttachments`](../../../../packages/api/session-controller/src/cited-attachments.ts) reads a log once and keeps every file, image and produced copy it cites for as long as the log stays loaded. Later requests read only the events logged since.
- `SessionHandoff.runElsewhere(owner)` returns all sessions other devices run. Session sync takes them from the few entries of its live documents. A listing asks once per account and summarizes from the catalog only chats that are not stored here.
- The listing also pauses between rows. A chat that attaches during a pause is listed from its live state.
- `interruptedTurnClosers` starts at the last turn's start instead of the log's.

## Alternatives considered

- **Parse and restore on a worker thread.** Rejected: the events would be copied back to the main thread, which costs about as much as parsing them, and the restored Session must live there.
- **Store which attachments a log cites.** Rejected: one pass in slices takes about 0.1 s for the largest logs, and a stored index would need its own format and repair.
- **Keep a finished chat list and update it per event.** Rejected for now: a listing depends on the caller, live state, the cache and the account's catalog, and the remaining work is short once the repeated lookups are gone.

## Consequences

On a stored log of 897,121 events, opening the chat held the event loop for at most 16–47 ms instead of 431–459 ms, in the same total time. Ten picture lookups took about 130 ms in slices instead of 810–950 ms. The gain on the hosted Host is not measured yet.

Decoding one Zstandard frame, copying a full event array, and garbage collection are still single steps. Forking a long chat still copies its log at once.

Specs in the touched packages count the turns other work gets, with a clock that uses up every slice; they fail on the previous code.
