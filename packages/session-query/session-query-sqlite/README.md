---
description: "The SQLite FTS5 full-text search backend for session history, for deployments and maintainers choosing, configuring, or debugging full-text search over the query service."
kind: "package-reference"
---

# @aeven/session-query-sqlite

English | [中文](README.zh.md)

## Summary

`avn-session-query-sqlite` searches session history with a SQLite FTS5 index and returns ranked, cursor-paginated results grouped by session or within one session. Mount it together with `avn-session-query` and you get full-text search plus the whole query surface — exact reads, filters, and traces — at once. Live sessions are indexed from memory and persisted sessions from a dedicated derived-index database, so results always reflect the newest state without touching the session-persistence store. Shipped compositions enable search with `openAt: first-search`, which leaves SQLite unopened until content search is first used; `openAt` can instead open at startup or disable full-text search. Setup and usage come first; the implementation internals live in a collapsible developer section below.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Further Exploration](#further-exploration)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

Mount this package when a composition needs ranked full-text search over session history — for example the Web content search or `/resume` prior-work retrieval. The common path is explicit: mount the plugin, give it a dedicated database path, and call `ctx.sessionQuery.searchSessions` or `searchEvents` from code.

### When to choose it

Choose it when you want full-text recall over prior sessions with ranking and paging. Choose it together with `avn-session-query` and the session service; a persistence backend is optional but recommended so persisted history is searchable after restarts. Avoid pointing `path` at the session-persistence database — this package owns a separate derived index.

### Minimal configuration

```yaml
- name: '@aeven/session'
- name: '@aeven/session-query-sqlite'
  config:
    path: /absolute/path/to/session-search.db
```

| Field | Default | Meaning |
|---|---|---|
| `path` | required | Dedicated derived-index SQLite path, or `:memory:`; missing paths are created owner-only on POSIX |
| `openAt` | `startup` | `startup` opens at activation; `first-search` defers the SQLite module until the first search; `never` disables full-text search while inherited reads stay available |
| `warmAfter` | unset | Milliseconds after activation at which the index opens and reconciles in the background; unset leaves that work to the first search |
| `journalMode` | `wal` | `wal`, `delete`, `truncate`, or `persist`. The index always runs with `synchronous = NORMAL`, since it rebuilds from the session logs and need not fsync each commit |
| `busyTimeout` | `5000` | Milliseconds a statement waits for another process's write lock on a shared index file |
| `defaultLimit` | `20` | Page size when a request omits `limit` |
| `maxLimit` | `100` | Largest accepted request page size |
| `snippetChars` | `240` | Maximum snippet length in Unicode code points |
| `prefixMinChars` | `3` | Shortest final query token, in characters, that also matches as a prefix; `0` disables prefix matching |
| `readWindowMax` | `50` | Maximum `before`/`after` raw events for the inherited `readEvent()` |
| `persistedInspectConcurrency` | `4` | Concurrent persisted-log inspections for inherited batch reads |
| `compactAfterDeletedShare` | `0.25` | Share of indexed persisted documents deleted since the last compaction, session rewrites included, at which the index merges its full-text segments in the background; `0` disables compaction |

The generated [configuration catalog](../../../docs/config-catalog.md#aevensession-query-sqlite) is the exhaustive source for every accepted field and its JSDoc.

### Search behavior

`searchSessions` searches the whole corpus and groups results by each session's strongest matching event; `searchEvents` searches one logical session. A query matches documents that hold every one of its tokens, in any order; the final token also matches the longer tokens it begins once it reaches `prefixMinChars` characters, so `rele` finds `release` while the user types. Queries are trimmed and whitespace-normalized, and FTS5 syntax such as quotes, `OR`, `NEAR`, and `*` is treated as data, never as executable query syntax: each token is quoted on its own. Metadata filters (session id, cwd, created-at, parent, availability, event seq/time/type/surface) narrow results before ranking. All `current`, `shadowed`, and `log-only` events are searchable by default; pass a surface filter to narrow.

Ranking is deterministic and compares live and persisted documents on one scale: more exact-phrase spans (the tokens adjacent and in order) first, then more token hits, then shorter documents, with event time, session id, and seq breaking ties. FTS5 `bm25()` is not used because its scores depend on each table's own statistics and would not compare across the persisted and live tables. Results carry plain-text snippets bounded by `snippetChars` Unicode code points, with no provider-specific numeric score. Pages continue through an opaque `SessionSearchCursor` bound to the exact normalized request; a cursor becomes stale when its relevant corpus changes (`SESSION_QUERY_STALE_CURSOR`), and a within-session cursor survives changes to unrelated sessions while a cross-session cursor does not.

The `unicode61` tokenizer matches tokens and phrases, not arbitrary substrings: `AI` does not match the token `BRAID`. Han, kana, and Hangul characters are indexed one token per character, and each run of them in a query matches as a phrase, so `记忆` finds `长期记忆系统` but not a text where the two characters stand apart. Use `ctx.sessionQuery.filterEvents()` with a `text` clause when a literal whitespace-flexible substring scan is required.

### When to defer or disable search

With `openAt: first-search`, the service activates without importing `node:sqlite` or opening the index, deferring SQLite's experimental warning until the first actual search; an invalid database fails that first search instead of service activation. `warmAfter` moves that first open and reconciliation to a background pass the given milliseconds after activation; a search arriving meanwhile waits for the pass instead of repeating it, closing the service cancels it at its next step, and a failed pass is logged and left to the next search. With `openAt: never`, full-text search is off for the deployment: `searchSessions` and `searchEvents` fail with `SESSION_QUERY_SEARCH_DISABLED` before any request normalization, while every inherited exact read, filter, and trace keeps working. When the settings service is present, the provider registers `session-query-sqlite` and applies `openAt` changes live: `never` blocks new searches without closing an index that already opened, and `first-search` enables the next search. Requests that exceed the compiled-predicate budget (14 combined predicates across sessions, 13 within a session) or SQLite's portable 32,766-binding limit fail with `SESSION_QUERY_INVALID_FILTER` before statement preparation.

### Failures and recovery

Typed `SessionQueryError` failures carry stable codes: `SESSION_QUERY_SEARCH_DISABLED` when search is configured off; `SESSION_QUERY_INDEX_FAILED` when the index cannot open or reconcile; `SESSION_QUERY_SESSION_NOT_FOUND` when a search target is absent; `SESSION_QUERY_STALE_CURSOR` when the corpus changed between pages — retry the complete search call; and `SESSION_QUERY_INVALID_CURSOR` for a cursor that does not belong to this request. Cancellation is honored between index operations; an operation already running on the index thread runs to its end first. When that thread stops unexpectedly, the searches it held fail with `SESSION_QUERY_INDEX_FAILED` and the next search opens the index again.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

This section explains the design decisions behind the backend and points at the code that realizes them; the observable behavior is fully covered in [Use this package](#use-this-package).

### Design philosophy

The backend is built on one separation and four commitments:

- **Derived index, never the source store.** The FTS rows live in a dedicated disposable database; the session-persistence database is never opened here.
- **Live-preferred observation.** One serialized state machine compares persistence snapshot revisions, inspects only new or changed logs, and reconciles in one transaction, so a search reflects the newest stable state. When sessions keep changing through a retry, as on a Host serving many accounts, the search answers from the last attempt, which is correct as of its first listing, instead of failing.
- **One thread owns the database.** Every SQLite statement runs on a worker thread the service starts when it opens the index, so neither a search, nor indexing a long log, nor a compaction step holds the Host's event loop. Building documents and copying them to the thread happen on the Host in steps of a few milliseconds.
- **Generation-bound cursors.** Every corpus change bumps a generation; cursors carry the generation they were created under and fail stale rather than returning a shifted page.
- **Tokens as data.** Each caller query token, or each CJK run as one phrase, is quoted so query syntax stays inert, and the reserved highlight markers and CJK break are stripped from documents before indexing.

The design history lives in the [SQLite FTS5 session search note](../../../.agents/notes/implemented/feature/2026-07-10-sqlite-session-query-provider.md) and the [unified service decision](../../../.agents/notes/archived/architecture/2026-07-23-unified-session-query-service.md).

### Source map

| File | Role |
|---|---|
| [`src/index.ts`](src/index.ts) | Service: config, openAt lifecycle, serialized reconciliation, cursors |
| [`src/index-worker.ts`](src/index-worker.ts), [`src/worker.ts`](src/worker.ts) | Host side of the index thread, and the thread's entry with the messages between them |
| [`src/index-database.ts`](src/index-database.ts) | The database connection: index writes, match counting, ranking, highlighting, compaction steps |
| [`src/query.ts`](src/query.ts) | Request normalization, parameterized predicates, predicate and binding budgets |
| [`src/text.ts`](src/text.ts) | Reserved characters, CJK breaks, match expressions, snippets |
| [`src/schema.ts`](src/schema.ts) | Database schema, application-id ownership, in-place reset, owner-only file creation |
| — | No runtime invariant companion is published; reconciliation, cursor generations, and derived-index ownership are validated at each serialized query boundary. |

### Index lifecycle

Persisted FTS rows live in a dedicated derived database and survive restarts; live sessions use connection-local TEMP tables that shadow the durable base for the same session and reveal it again when the live owner detaches. Both tables retain the exact inherited cut in numeric `seed_length`; reconstructed headers expose only `isSeeded`. A live fingerprint is the header and that inherited cut, and the live row records the log length it indexed; persisted rows keep their source revision. An unchanged live session is not read again, and a grown one indexes only its appended events and rewrites the surface of earlier events the append reclassified. A persisted document's indexed text is stored deflated in `persisted_doc_texts`, about 2.3 times smaller than plain text; `persisted_docs` is an external-content FTS5 table that reads it through the `persisted_doc_content` view, which inflates with the connection's `session_query_inflate` function, only for the rows it highlights or deletes. Per-session deletes and filters address documents by rowid through the indexed metadata tables. FTS5 keeps a deleted document's entries until its segments merge, and a growing session is rewritten on each change, so once deletions since the last compaction reach `compactAfterDeletedShare` of the indexed documents the index merges its segments in bounded steps, each a serialized operation that lets waiting searches run after it, and resets the count when FTS5 reports nothing left to merge. Match counts are merged FTS5 highlight spans taken from token positions; a multi-token phrase reads each later token's positions once into a keyed TEMP table and probes it from the first token's positions, and `highlight()` runs only for the rows a page returns. Each search runs one serialized observation: list persistence snapshots, compare per-session revisions with the indexed rows, inspect only new or changed logs and commit each one in its own transaction as it is read, then commit live-session and deletion changes in one transaction before running the query. Repeated queries and unchanged reopens inspect nothing; switching stores or observing new, changed, deleted, or externally repaired sources reconciles on the next stable observation. A stored log that fails validation is left out of the index, with one warning per revision, so the other sessions stay searchable; it is read again once its revision changes. An aborted or failed search keeps every persisted log it already committed, and the next search continues from there.

### Schema ownership

The database carries an application id and schema version 13. Opening refuses a file owned by another application or a canonical database, rejects unknown user tables, and only a recognized incompatible derived schema resets in place — so an unrelated or session-persistence database is never touched. On POSIX filesystems, missing directories and database files are created owner-only (`0700` and `0600` before the process umask). Processes that index the same session store may share one derived-index path: rows are keyed by source revision, writers wait up to `busyTimeout` for each other, stored generations advance inside the write transaction, and cross-session cursors include the stored generation. TEMP shadow state is connection-owned.

</details>

-----

<a id="further-exploration"></a>
## Further Exploration

Read these pages when the package-level contract is not enough. They move from the shared query service to the type-level contract and the design evidence.

- [Session Query subsystem reference](../../../docs/subsystems/session-query.md) — the full type-level contract this backend implements.
- [avn-session-query](../session-query/README.md) — the service definition: exact reads, filters, and traces this backend inherits.
- [avn-tool-session-query](../tool-session-query/README.md) — the model-facing consumer that calls these search methods.
- [SQLite FTS5 session search](../../../.agents/notes/implemented/feature/2026-07-10-sqlite-session-query-provider.md) — search semantics, reconciliation, and the tokenizer decision.
- [JSONL session persistence](../../session/session-persistence-jsonl/README.md) — the authoritative Session store this disposable index observes; keep its root separate from this package's database path.

-----

<a id="model-experience"></a>
## Model Experience

None, as the search backend returns hits only to callers and registers nothing model-facing.

#### KV Cache effect

None; this package neither assembles nor sends a provider request.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>


These limits define when this package is a poor fit or needs special operational care. They are current package constraints, not a general SQLite comparison or a task backlog.

- **No caller authorization** — this is a trusted context-wide service; a model tool or UI must enforce its own access policy.
- **One operation at a time** — searches, indexing, and compaction steps share one thread and one connection, so a search waits for the operation before it, and a statement already running cannot be interrupted.
- **Token recall, not arbitrary substrings** — the `unicode61` tokenizer does not match substrings inside a larger token; use `filterEvents()` for literal scans. CJK text is the exception by construction: every character is a token.
- **Schema upgrades reset a shared index** — a build with a newer schema version resets the file in place, so an older process still sharing it fails searches until it restarts; processes sharing one path must also index the same session store.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

This Dev Note is working context for maintainers: open design questions and directions that are not decided. It is explicitly non-authoritative — shipped behavior, limits, and accepted rationale live in the sections above, the package code, and the linked Agent Notes.

#### Future: alternate tokenizers and search providers

The `unicode61` tokenizer choice trades substring recall for index size and two-character token support; the trigram alternative was measured and rejected. Switching tokenizers or adding another search backend would change indexed recall and require its own reconciliation and generation story.

</details>
