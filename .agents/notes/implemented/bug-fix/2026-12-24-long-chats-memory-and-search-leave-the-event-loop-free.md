# Agent Note: Long chats, memory sync, and search leave the event loop free

Status: implemented

English | [中文](2026-12-24-long-chats-memory-and-search-leave-the-event-loop-free.zh.md)

## Problem

After the connector starts moved out of the Host, the hosted Host still logged `event loop held` for about 480 ms, many times a day and with nearly the same length each time. A recording of the live process, with source positions, found three separate causes.

- **Requested attachments.** When a device asks for an attachment another device should publish, the Host looks through the account's stored conversations for the one that cites it, and turned each whole conversation into one string to search it. The account's longest conversation always took the same 471 ms, and a device repeats an unanswered request every 30 seconds.
- **Memory sync.** MemOS writes skill candidates with an expiry and never removes them. One account's shared document held 16,457 candidates, 15,083 of them expired, and applying it took 345 to 506 ms in one transaction.
- **Conversation search.** `node:sqlite` runs statements on the calling thread. One search of the 1 GB index held the Host for 3.4 s.

## Decision

[`@aeven/session-sync`](../../../../packages/session/session-sync/README.md) serializes and searches a conversation event by event in slices of a few milliseconds, and stops at the event that cites the last attachment asked for.

[`@aeven/memory-memos`](../../../../packages/memory/memory-memos/README.md) applies a document in transactions of a few milliseconds. Expired candidates leave the local table and the shared document. Their removal records no forgotten mark, because the same candidate can be found again later.

[`@aeven/session-query-sqlite`](../../../../packages/session-query/session-query-sqlite/README.md) owns its database on a worker thread. The service keeps observation, cursors, and the queue; the thread runs whole operations, so a transaction never spans two messages. On 24,000 messages the longest hold fell from 872 to 28 ms while indexing and from 173 to under 5 ms while searching, and the searches took as long as before.

## Alternatives considered

**Slicing the search statements** was rejected: one `MATCH` or ranking statement is the long part, and SQLite cannot pause it. **Remembering which conversation cites which attachment** would avoid reading them, but adds an index that must stay correct through edits, imports, and deletions, for a request that is rare once the holding device answers. **Calling MemOS's own `prune`** removes local rows only; the next sync would bring them back from the shared document.

## Consequences

While a memory document is applied, other work sees part of its rows; each slice is consistent by itself, and a Host that stops halfway applies the document again. An index thread that stops fails the searches it held, and the next search opens the index again and indexes the live conversations anew. A deployment that opens search carries one more thread.
