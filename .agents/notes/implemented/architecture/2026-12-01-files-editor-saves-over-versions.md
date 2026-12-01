# Agent Note: The Files editor autosaves over the version it opened

Status: implemented

English | [中文](2026-12-01-files-editor-saves-over-versions.zh.md)

## Problem

The Files pane showed source as a read-only highlighted block without line numbers, and the Host could create, rename and delete entries but not change a file's content. Readers wanted to edit the code beside the chat, while the agent and other devices may change the same file at any moment, so a save must never silently overwrite a change the reader has not seen.

## Decision

The source view is a CodeMirror 6 view (`CodeView.tsx`) set in the pane's existing code type and highlight palette. Left-aligned line numbers and line wrapping start off and switch from the view's right-click menu, kept in `localStorage`, which keeps the platform's edit actions: the desktop shell draws it natively and runs them through menu roles, and a browser gets the pane's own menu; an unwrapped line scrolls sideways under the margin with a fade at each edge that has text past it. The grammars for HTML, CSS, JavaScript and TypeScript, JSON, Markdown, Python, XML, YAML and shell are bundled (`grammar.ts`), because the client's module loader serves one file per plugin and cannot load a split-off chunk.

`@aeven/api-workspace-files` adds `open`, which returns a whole UTF-8 file up to `maxEditBytes` (64 MiB by default) with its version, the SHA-256 of its bytes, and whether a save may change it, and `write`, which saves only when the file's bytes still have the version the edit started from. Otherwise it refuses with `workspace-file/conflict` and the current version, null for a removed file. A save writes a hidden file beside the target and renames it over the target, keeping permissions and any byte-order mark, under the same rules as the explorer's other writes. A larger file shows its first page read-only.

The client's `createAutosave` (`autosave.ts`) saves a second after typing pauses, at ⌘S/Ctrl+S, and when the file closes. An edit made during a save follows in the next save. A disk change reported while nothing is unsaved loads into the editor outside its undo history; with unsaved edits it becomes a conflict that a dialog in the app's standard modal asks the reader to settle: use the new version or keep their edits. The pill's name carries a dot while anything is unsaved. The Host notes each save per Session, and the next turn's first step reports the saved files once in the `sidebar-files` context message, so the model reads them again before changing them; the log records it, keeping model-visible input reconstructable.

A change from disk loads as a line-level diff (`change-marks.ts`: each distinct line is encoded as one character and diffed with `@codemirror/merge`'s `diff`, with its `Chunk.build` as the fallback for very many distinct lines), so the reader keeps their place, and each changed run of lines gets a margin bar that opens the old lines with Keep and Revert. Revert is an ordinary edit, so autosave writes it. Marks live in the editor's state and end when the file closes.

On desktop the Host keeps earlier versions (`history.ts`): the content just before each agent file-tool write or edit, caught on `fs/write-intent` and `fs/edit-intent`, and before each editor save, one version per burst of one author, newest versions only. Earlier versions, in the open file's options menu beside Reload file and Download file, opens a dialog in the standard modal that lists the versions, previews the changes since the chosen one, and offers Restore; Review changes in a turn's file menu opens it on the version kept before the agent's latest change. A file with a line over `maxLineChars` or over `maxEditBytes` opens as a read-only view of every line with long lines shortened, because a code editor cannot draw a line of many megabytes.

A file outside the workspace, such as an app the agent wrote into the account's Aeven folder, docks a read-only tree of its own folder rather than the workspace. `list` and `search` reach a folder outside the workspace exactly where a `read` may, so `confineReads` bounds the tree as it bounds previews, and the explorer's tree writes stay inside the workspace. The editor also saves a file the account's Aeven folder holds outside the workspace, since that folder is the account's own and reads already reach it, under the same rule as a workspace save: a policy wider than read-only, on this Host's own disk.

## Alternatives considered

**Monaco.** Monaco is several megabytes, needs web workers, and conflicts with the app's sandboxing, while CodeMirror is modular, draws only the visible lines, and its merge view serves the planned change review.

**Saving without a base version.** A last-write-wins save would overwrite edits the agent made while the reader typed. Comparing content hashes, rather than modification times, also catches a change within the same clock tick.

**A save button only.** Explicit saving loses work when the reader closes the pane or switches files. Autosave keeps the flow, and the version check removes its risk.

## Consequences

- A save made while the agent writes the same file reaches the reader as a conflict dialog instead of a silent overwrite.
- Shell commands and other programs leave no earlier version; only agent file-tool writes and editor saves do, and hosted Hosts keep none.
- On a Host with `confineReads: false`, the docked tree can list any folder the file tools can read once a file there is open.
