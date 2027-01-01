# Agent Note: A tree walk reads names, not metadata

Status: implemented

English | [中文](2027-01-01-a-tree-walk-reads-names-not-metadata.zh.md)

## Problem

The explorer's name search walks up to 5,000 directories through `ctx.fs.listDir`, which reads the metadata of every child to report its version and size. The search reads neither. In this repository one search read the metadata of 119,657 entries and took 1.1 to 1.9 seconds and 2 to 3 seconds of processor time.

The source view's change marks built a margin bar for every marked line on each view update. In a new file of 20,000 lines, where every line is marked, each caret move cost 2.7 ms against 0.02 ms without marks.

## Decision

- **`FileSystem.listNames`** returns what `listDir` returns without version and size. `avn-fs-local`, and `avn-fs-sandbox` through it, takes the type from the directory read and reads metadata only for symbolic links and entries without a reported type. Other backends inherit an answer from `listDir`. The search uses it: 0.45 seconds and 0.5 seconds of processor time for the same entries.
- **Change marks keep their value** when a transaction moves none, and the bars are a state field built again only when that value changes.

## Alternatives considered

**Read the directories directly in `workspace-files`.** The explorer and the model's file tools share one composed filesystem and so one access policy; a direct read would leave it.

**List several directories at once.** With metadata still read, eight at a time took three quarters of the time and as much processor time.

**Shift the bars through each edit.** A key press in the 20,000-line file still costs 3 ms, and a line break inside a mark needs a new bar, so the bars would be built again there anyway.

**Changes to other paths named by the same audit.** Measured on a home of 1,813 stored sessions, none needed one: viewing and validating the cached title of every session for the session list takes 0.8 ms; the 30-second `listSnapshots` scan takes 45 ms with no event-loop stall above 5 ms; the second JSON check of a forwarded event takes 0.7 µs, and 1.4 ms for one of 2,000 content items; `ToolRuntime.get` with 300 tools takes 57 µs and no caller repeats it over every tool.

## Consequences

`listNames` can name a child that was removed after the directory was read; the caller's next operation on it reports that. `list-names.spec.ts` compares both listings and counts metadata reads, and `change-marks-view.client.spec.ts` covers the bars in an editor.
