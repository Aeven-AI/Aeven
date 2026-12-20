# Agent Note: App Versions Kept Per Turn

Status: implemented

English | [中文](2026-12-09-app-versions-kept-per-turn.zh.md)

## Problem

Earlier versions of a file were kept only just before the agent's file tools wrote or edited it and before an editor save. A hosted Host turns the file tools' writes off (`tool-fs` with `mutations: false`), so its agent changes every file through shell commands, and Earlier versions on Aeven Web stayed empty. On every Host, an app's Earlier versions listed only the open page's file, while a change to an app mostly touches its source files and its build.

## Decision

Versions are kept before each turn's first tool runs. The keeping starts in an `agent/pre-step` listener on the turn's first step, while the model answers, and a `tools/pre-execute` listener makes each tool call of that turn wait for it or for its own cancellation, so no command of the turn changes a file before its version is kept. A file whose freshness token is unchanged since it was last read is not read again.

`@aeven/host-app-preview` keeps each site of the conversation whole under `versionsDir`: the files a source download holds, plus the build outputs on a Host with `serveBuilds`, since the preview shows that build. Each content is stored once by its SHA-256, and a version equal to the newest is not kept. An app's page offers Earlier versions for the whole app; the dialog lists the versions apart from one equal to the app now, shows the changed text files, and Restore first keeps the app as it is, then writes the version back through the new `workspaceFiles.restoreFiles`, which applies the save's write rules and reports the restored source files to the agent's next turn through the existing `sidebar-files-edits` section.

`@aeven/api-workspace-files` keeps the newest `historyTurnFiles` files the conversation produced, read from the `turnDeliverables` projection, in the same way, through `FileHistory.keep`, which does not merge a new turn into the previous turn's burst. `fileHistory` leaves out versions equal to the file now.

One dialog shows the versions of a file and of an app, grouped by day beside the changes since the chosen one. The changes are one read-only text with the removed lines above the ones that took their place and long unchanged runs folded, drawn by `@codemirror/merge`, so the change marks of the source view serve only changes that arrive while a file is open. A restore the Host refuses opens the error dialog over the versions, which stay open to try again.

## Consequences

Each turn's first tool call can wait for the keeping when the model answers faster than the folders are read. Each turn stats every file of the conversation's sites and up to 200 produced files, and reads only the files that changed. A restore can be undone from the same list. A file the conversation never produced, changed by a command, still keeps no version; nor does a site folder past the publish caps.

## Alternatives considered

**Keep a copy of every file a command could change, before each command**: it reads many files before every command and slows the agent down.

**Turn the file tools' writes on for hosted Hosts**: it needs writes a swapped-in symbolic link cannot redirect, inside the sandbox, and leaves commands without versions.

**Keep the state after each turn instead**: it needs no wait, but loses the reader's own edits made between turns and labels each version with the end of the turn before.
