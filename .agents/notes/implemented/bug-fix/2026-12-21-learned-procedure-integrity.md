# Agent Note: Learned Procedures Are Stored Whole and Kept When Replaced

Status: implemented

English | [中文](2026-12-21-learned-procedure-integrity.zh.md)

## Problem

Learned procedures lost knowledge while recall kept serving them. In one account's memory, 16 of 82 learned procedures held MemOS's `…[truncated]…` marker, 14 of them `active`. The LinkedIn posting procedure, 16,000 characters stored, had lost its video-upload steps from the middle, and its summary said media was only for images. The causes were in the storage path, not in retrieval:

- A procedure was stored through `remember`, which runs MemOS capture: its normalizer clips any text over `maxTextChars` (16,000) to its first 55% and last 45%. Merging procedures of one kind of task grew them past that, and the next rewrite read the clipped text as whole, so the loss became permanent.
- One store was three calls (`remember`, `edit` for the summary, `setProcedureStatus`) under a timeout started before the distillation's model calls. A timeout between them left a procedure without its summary or status, and one before the forget left two copies. The database held 3 procedures without a status and one duplicate.
- MemOS `updateTrace` changed the summary text and kept the vector of the old one, so every learned summary, revision, and edit was retrieved by text it no longer had.
- A replaced procedure was forgotten at once, so a bad rewrite had nothing to return to.
- The procedure scan kept the newest procedure of each name across all workspaces before filtering by workspace, let every workspace's project procedures through when the session had no working directory, and on a Host with `workspaceIdentity` compared directory hashes with account workspace ids. The scan also read the owner's whole trace table (2.4 s cold on 51k traces) against a 5 s recall budget.
- Recall delivers 950 characters of a procedure, and a candidate became `active` when the next turn called any tool and the person did not correct it, which shows neither that the procedure was followed nor that the work succeeded.

## Decision

- **One write, whole.** `MemoryProvider.rememberProcedure` stores the text, the summary, the domain, and the status in one MemOS `rememberFacts` transaction that embeds the summary (vendor modification 48: a per-fact `summary` and `dedupe: false`). Nothing clips it. The learner gives the write its own timeout.
- **A size limit that splits.** `@aeven/tool-capability` `procedureMaxChars` (12,000) bounds a procedure. A distillation over it is decided again with a `<refused>` note asking for the variant this work did as its own procedure (`linkedin-post-video` beside `linkedin-post`), and the result is not stored when still too long. A merge over it is not made. A saved procedure over it is refused with a request to split it, and an imported one is skipped. `@aeven/tool-memory` `memory_get` returns a procedure up to its own `procedureMaxChars` (24,000).
- **Revisions are kept.** A replaced procedure becomes `archived` with a `replaced:<id>` tag, reported as `replacedBy`, and the newest `keptRevisions` (3) of a name are kept. Older copies under one name are archived the same way instead of forgotten.
- **Clipped text is never a source.** A procedure holding the marker is never read as whole, so no update or merge starts from it. Maintenance rewrites it once per owner and workspace per process from what survived, under the same name and status, stating which steps must be worked out again, and archives the clipped revision.
- **Summaries follow their text.** Vendor `updateTrace` embeds a changed summary and writes it with the new vectors in one transaction; a failed embedding still writes the text.
- **One workspace answer.** `MemoryListRequest` and `LearnedProceduresRequest` take a session `scope` instead of `cwd`, and the provider resolves the workspace the way capture files the session's memory. The procedure scan filters by workspace before taking the newest of a name, and a session without a workspace sees no project procedure. Vendor modification 49 lists procedures through an `(owner_agent_kind, owner_profile_id, user_text)` index: about 2 ms on 51k traces.
- **Read before acting, promote on success.** The learning guidance tells the agent to read a recalled procedure's full steps with `memory_get` before doing that kind of task. A candidate becomes `active` only when the turn read it, completed, and ended its work with a successful call, and the next message did not correct that turn; a correction or negative rating demotes only procedures the turn read.
- **Instances stay placeholders.** The learning rules state that a choice made for one request (which file, video, or wording) is a placeholder unless the person said it applies every time, and summaries name the variants the full procedure holds.

## Alternatives considered

**Raise `maxTextChars` for every memory.** It moves the point of loss without removing it, and the learner and the merge would still grow procedures past any limit a model can read and rewrite whole. A bounded procedure that splits into variants keeps every stored procedure readable in one distillation.

**Keep one large procedure per platform and recall it whole.** Injecting 10,000-character bodies into every matching turn costs more than reading the one needed, and recall already identifies the task from the summary.

**Split every platform into many small procedures up front** (draft, publish text, publish image, publish video, reply). The learner splits only where a procedure would pass the limit, which keeps shared steps in one place until size forces a variant out.

**Recover the clipped middles from session logs.** A procedure was merged from many sessions and the full text existed only in a model reply that was never logged, so no record holds the lost steps. The repair keeps what survived and marks the gap, and the next real run fills it.

**Prune `api_logs` and keep learned work across restarts in this change.** Both are real: the audit table holds about 500 MB of the 1.3 GB database, and work held for the person's next message is dropped when the Host stops. Neither loses procedure text, so they stay separate changes.

## Consequences

Procedures stop losing steps, and a bad rewrite or merge can be undone from the archived revision. Storing a procedure no longer runs capture's summarizer, judge, and classifier calls. Archived revisions stay in the procedure listing, which reads up to 500 procedure traces per scan, so `keptRevisions` bounds their share. A candidate the agent follows without reading it in full stays a candidate and is archived after `candidateTtlDays`. The 16 procedures clipped before this change are repaired with their lost steps marked as unknown, not restored. On first open, each account's memory database gains the new index, about 6 MB on 51k traces.
