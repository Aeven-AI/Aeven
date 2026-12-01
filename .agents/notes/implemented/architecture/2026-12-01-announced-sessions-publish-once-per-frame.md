# Agent Note: a Host start kept the page busy for two seconds announcing every session

Status: implemented

English | [中文](2026-12-01-announced-sessions-publish-once-per-frame.zh.md)

## Problem

On a desktop account with 1,494 sessions, the loading cover lifted about 2.3 s after the page began loading against a Host that had just started, and about 0.7 s against a Host that was already running. CPU profiles of both sides of eleven cold starts showed the difference on the page, not the Host.

About 0.8 s after the page loads, the Host's first `session-handoff/catalog` event makes `api-session-controller` emit `api-session/added` for every catalog entry: 1,409 events, each its own WebSocket task. `SessionManager.handleSessionAdded` applied each one and published the session list in a microtask, so the list snapshot was rebuilt and the sidebar rendered once per event. The page's main thread was fully busy for about 1.9 s, and the `session/list` and `session/page` replies the cover waits for were handled only after the burst.

Two smaller costs grow with the same data. An announcement that changes nothing still replaced the list array and published it. The Host's listing resolved four services through the context once per session, and each lookup through the context proxy allocates an `Error`. `sync-yjs` `openDocument` applied each stored update in its own Yjs transaction.

## Decision

- `SessionManager` publishes an announced session with the next frame instead of in a microtask, so a burst rebuilds and renders the list once per frame. Any change published in a microtask still publishes at once, including the list reply.
- An upsert that changes no field returns the list it was given, and `recordMutation` publishes nothing for it.
- `ApiSessionList.list` resolves the identity, session, projection-cache, and handoff services once per listing.
- `openDocument` replays the stored updates in one Yjs transaction. The resulting state is byte-identical for all 2,603 stored documents of the measured account.
- `settleDocument` merges a closed document on the sync worker before it is opened once it stores more than `openCompactAfter` updates (32 by default). One `sessions/index` document of 241 KB in 197 updates took about 200 ms of the Host's thread to replay at every start and 5 ms once merged: each stored update of a large document costs about a millisecond to integrate, and `compactAfter` (200) left it unmerged.
- `client-modules` measures each bundle's script bytes once, with its prepared source, instead of on every composition.
- `SessionManager` reconciles completion reminders for an upsert by recording the first observation of the row it added, instead of scanning the whole list; a list reply observes its baseline once before it replays the mutations that arrived during the pull.
- The desktop shell reads the login shell's PATH from its first statement instead of after Electron is ready, and plans and starts the Host while the start screen loads instead of after it. The Host process starts about 45 ms sooner.

Across cold starts of the measured account, the cover began to lift 1.0 s after the page loaded instead of 2.3 s, the Host reported ready 2.4 s after launch instead of 2.65 s, and the cover was gone 3.7 s after launch instead of 5.5 s.

## Alternatives considered

- **Have the Host skip announcing catalog entries a listing already served.** Deferred: the Host cannot tell which clients listed before the catalog loaded, and a client that did depends on the events.
- **Send the catalog as one event.** Deferred: a wire change both SDKs project; the page-side change bounds every burst, a first sync included.

## Consequences

A session announced while the window is hidden appears in the list when the window is next shown or when anything else publishes the list, because a hidden window delivers no animation frames. The first open of a document that stores more than `openCompactAfter` updates waits for its merge on the sync worker.
