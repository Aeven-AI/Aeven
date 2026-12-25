# Agent Note: Confined reads bind the artifacts Host

Status: implemented

English | [中文](2026-12-25-confined-reads-bind-the-artifacts-host.zh.md)

## Problem

On the hosted Host, the artifacts Host tried to store a copy of `/etc/usermin/miniserv.pem`, a file of the server itself. A conversation's log names its files by path, and the artifacts Host's locator resolved a path as written through `ctx.fs` before any other rule. `ctx.fs` applies no read limit of its own; the hosted profile limits the file tools, the shells and `workspace-files` (`confineReads: true`), and the locator passed all three by. A conversation that named an absolute path could so have a Host file the service may read stored as a copy in its account, and read by the search index and the page-title reader.

## Decision

`WorkspaceFilesService` states its setting as `confinesReads`. When it is true, the artifacts Host's locator is `workspaceFiles.locateFile` alone, which reads the conversation's workspace, the account's other workspaces and the account's Aeven folder, and refuses everything else. A Host that does not confine reads keeps the earlier order, starting with the path as written.

## Alternatives considered

- **A `confineReads` field on the artifacts Host's own Config.** Rejected: two switches for one decision can differ, and the difference is the leak.
- **Limit only the copy step.** Rejected: search text, page titles and missing-file checks use the same locator and read the same file.

## Consequences

Reading other workspaces of the account is unchanged: `locateFile` grants them. On a hosted Host, a file outside those places is listed as not on this device and keeps no copy; a jailed command's `/tmp` is private to the command, so no file a conversation made lies there. Other Host packages that resolve conversation-named paths were not audited in this change.
