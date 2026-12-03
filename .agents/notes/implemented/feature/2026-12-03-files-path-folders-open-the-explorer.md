# Agent Note: Folders in a file's path open the explorer

Status: implemented

English | [中文](2026-12-03-files-path-folders-open-the-explorer.zh.md)

## Problem

The file bar of the Files pane ([`@aeven/client-ui-sidebar-files`](../../../../packages/client/ui-sidebar-files/README.md)) showed the open file's path as crumbs, but pressing a folder only expanded it in the tree. With the tree not docked beside the file, the press changed nothing on screen. A file opened by its absolute path inside the workspace read the workspace's name, an empty crumb, and the whole disk path.

## Decision

- **A folder press opens the explorer.** Pressing a folder of the path, or the workspace's name, closes the file and shows the tree in the whole pane, open on that folder, as t3code's file preview does. The explorer memory's `browse` field (`CrumbTrail` in `memory.ts`) holds the folder on show and the file the path leads to; it is set only while no file is open, follows renames, and is forgotten with a deleted entry.
- **The path stays above the tree.** The `Crumbs` component in `FilesPane.tsx` draws the path in both places: the folder on show reads as plain text, the folders past it and the file name are dimmed (`.crumbPast`), and pressing the file name opens the file again. Pressing another folder of the kept path moves to it; opening any file drops the path.
- **The folder's row is selected.** The row takes the tree's existing selected state (opacity 0.3, no fill) and glides as far up the list as it scrolls; the workspace's name glides the list to its start. `glideTo` jumps to within one list height first, so a long distance stays a short glide.
- **Paths read from the workspace.** `inWorkspace` turns an absolute path inside the workspace root into a workspace-relative one before the crumbs draw it; a file outside the workspace reads its own absolute path without the workspace's name, and its folders still open in the docked tree.
- **Spacing and fade.** Each chevron has 6px on both sides and the crumbs carry no side padding; the tree's list fades 12px under the search field.

## Alternatives considered

**A contents menu on each chevron**, as t3code's breadcrumbs also offer, was rejected by the owner as unexpected next to the tree it duplicates. **A pill fill on the selected folder's row** was rejected for the tree's existing opacity selection, since no Aeven list paints a selection fill. **A 20px tree fade grown by a scroll timeline** was replaced by a fixed 12px fade, which leaves the first row clear at rest without a scroll animation.

## Consequences

A kept path lasts until a file opens or another surface reveals a folder, and resets on reload with the rest of the explorer's state. Folders of a file outside the workspace keep the earlier expand-in-place behavior, because the full-pane tree shows the workspace root.
