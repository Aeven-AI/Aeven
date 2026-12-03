# Agent Note: Read before mutate, and a notice for outside changes

Status: implemented

English | [中文](2026-12-03-fs-outside-changes-read-before-mutate.zh.md)

## Problem

Users edit Markdown files in OneDrive and Google Drive folders with Æven while colleagues edit the same files. When the user continues an older session, text the colleagues removed or replaced reappears in the file. Reproductions through ACP `session/resume` show two paths. First, the policy's observed state lives in memory per session object and is gone after a reopen, a restart, or a handoff, and `edit` recorded the file as observed on first use instead of refusing it. A model working from the transcript then built `new_string` from its earlier view, so an anchor that still matched carried old paragraphs back in. Second, any windowed read authorized a full `write`, so a model that read the first 2,000 lines of a long file replaced the rest with what it remembered from before. Nothing told the agent that a file it had seen had changed outside the session.

## Decision

`edit` asks the `fs/edit-intent` decision like every other mutation and no longer observes an unread target itself, so the default policy refuses an unread edit with `FS_NOT_OBSERVED`. The tool prompt tells the model to read before editing and to take replaced text from that read.

`fs/observed` carries an `extent` on present observations: `whole` (a full read, an image read, a write, a `create`), `lines` with the shown line ranges and the file's line count (a windowed read; a line cut at the read length cap is left out), or `derived` (an edit). The policy keeps, per owner and target, whether the owner saw the whole version or which of its lines. Windows of one version merge, ranges that cover every line become `whole`, an edit keeps `whole` and otherwise leaves no lines known, and a new version starts over. `fs/write-intent` refuses replacing a present file the owner did not see whole with `FS_PARTIALLY_OBSERVED`; `tool-fs` reports `cannot replace "<path>": only part of it has been read — read the whole file, or use edit for a targeted change, then retry`. `edit` still needs only a read of the current version, because its literal `old_string` must match current text.

At step 1 of every turn, an `agent/pre-step` listener stats every file the session saw present, in parallel with the rest of the pre-step chain. When the chain enters the step and some files changed or disappeared, it appends one plugin `user/message` with `form: 'notice'` listing them, so the model re-reads before acting. Each disk version is reported once per target until the next observation. The notice is logged, so replay reconstructs it.

## Alternatives considered

**Persist observed state in the session log.** Restoring the record after a reopen would let edits go through on versions the model saw in an earlier process, but it changes nothing for the reported case: the file changed while the session was closed, so the restored version is stale and the model still needs to re-read. Strict read-before-edit gives the same safety without a new durable format.

**Keep observe-on-edit and rely on the CAS.** The compare-and-swap only checks that the file did not change between the edit's own read and write. It cannot see that `new_string` came from an older view, which is the defect.

**Refuse every mutation after an outside change until a read, with no notice.** The guards already do this when the agent touches the file; without the notice the agent learns of the change only after a failed tool call, or never when it answers from memory without editing.

**Inject the changed list into the runtime context section.** The context sections are assembled before `agent/pre-step` runs, so a list computed there arrives one step late; a logged notice message is visible in the same step and satisfies model-visible ⟺ logged.

**Watch the files instead of statting at turn start.** A watcher per seen file costs descriptors for the life of the session and still has to be summarized into a message at a step boundary; one batch of `stat` calls per turn is enough because the model acts only at steps.

**Lock or gate synced folders.** Rejected by the user: the folders are ordinary local OneDrive or Google Drive folders, and Æven should not change how they behave.

## Consequences

- An agent that resumes a session must read a file before its first edit or replacement; the refusal names the remedy, so the cost is one extra tool call.
- Large files can still be edited after a windowed read; replacing one requires reading it whole, which for a file past the read window means several windowed reads.
- Every turn start costs one `stat` per file the session has seen present. The stats overlap the rest of the pre-step chain; a session that saw thousands of files pays that many stats per turn.
- A change during a turn is not reported by the notice; the guarded mutation fails with `FS_STALE_VERSION` instead.
- Sync conflicts between workspace sync and OneDrive (whole-file reverts by modification time) are a separate defect and are not addressed here.
- The [fsspec seam note](../simplification/2026-06-26-fsspec-style-fs-seam.md)'s consequence that freshness permits a full `write` after a windowed read no longer holds.

## Testing

`fs-observation-policy` specs pin the partial-read refusal, window merging, clipped-line gaps, version resets, edit carry-over, and the notice text, source, once-only reporting, step-1-only checks, rejected steps, owner isolation, the missing-`fs` case, and disposal. `tool-fs` integration specs pin the unread-edit refusal after a reopen, the partial-read `write` refusal and its text, covering windows, and a clipped line through the real `read` tool and local backend.
