# Agent Note: The model reads and drives the Files sidebar beside its chat

Status: implemented

English | [中文](2026-12-01-model-reads-and-drives-the-files-sidebar.zh.md)

## Problem

`sidebar_files` could only open a path in the right sidebar's Files pane, and nothing told the model what that pane showed. When a reader opened a Motion film from an artifact link and asked "can you see the video in the sidebar", the model checked the sidebar browser with `preview_status`, found it empty, and answered no, although the film was open in the Files pane. The sidebar browser already sends its open page to each turn's first step; the Files pane sent nothing.

## Decision

`@aeven/api-workspace-files` replaces the one-way `workspace-files/show` waterfall with `workspace-files/explorer`, whose request carries a `WorkspaceExplorerAction` (`status`, `open`, `close`, `search`, `view`) and whose closed `WorkspaceExplorerResult` union reports `status` with the open panes, `done`, `not-previewable`, `not-open`, `no-player`, or `no-window`. `sidebar_files` takes a required `action`, matching `sidebar_terminal`, and its text lives in `src/explorer.ts`. Each turn's first step asks the window for its Files tabs, bounded by `statusTimeoutMs` (default 2000 ms) and running while the later pre-step listeners run, as `@aeven/tool-browser` does for its page; when at least one tab is open it appends a `sidebar-files` plugin snapshot message, so the session log records what the model was told.

Several windows can show one Session, such as the desktop app and a browser tab. Only a window displaying the Session answers, since a Session's Files pills mount only while its window displays it. Every window displaying it answers `status` with a per-load `WorkspaceExplorerWindowId` and the time the reader last pressed, typed in, or brought that window forward; `latestStatus` keeps the most recent, and the Host sends every other action with that window's id, so the other windows delegate it. The first answer alone is not used, because a window the reader left open elsewhere would otherwise answer for, and be changed instead of, the one in front of them.

In `@aeven/client-ui-sidebar-files`, each mounted Files pane registers an `ExplorerPaneControl`, and `answerExplorer` in `src/client/explorer.ts` routes an action to the pane showing the named file or to the pane on screen. A pane's status reads the view its `FileView` marks with `data-file-view` and the playhead of the `hyperframes-player`, `video`, or `audio` element inside it, so "the video in the sidebar" resolves to a file and a timestamp the model can render with `review_motion`. `preview_status`'s description names `sidebar_files` as the reader of the Files pane.

## Alternatives considered

**Grabbing the pane's pixels for the model.** A film plays in an opaque-origin frame and a page in a sandboxed one, so the window cannot draw either into a capture, and the Host already renders exact frames of a Motion film; the playhead is what the model needs to render the frame the reader sees.

**A separate tool per operation.** `sidebar_terminal` already sets the one-tool, `action`-parameter form for a sidebar pane, and one tool keeps the tool list shorter.

## Consequences

- Each turn with a Files tab open spends a few context lines on the tab list, and its first step waits at most `statusTimeoutMs` for the window's answer.
- With no window displaying the Session, as in a headless run, every `sidebar_files` action, `status` included, fails and asks the model to have the user open the chat.
