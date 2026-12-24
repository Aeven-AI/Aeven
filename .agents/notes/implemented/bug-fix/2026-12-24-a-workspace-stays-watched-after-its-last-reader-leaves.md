# Agent Note: A workspace stays watched after its last reader leaves

Status: implemented

English | [中文](2026-12-24-a-workspace-stays-watched-after-its-last-reader-leaves.zh.md)

## Problem

[`@aeven/workspace-files`](../../../../packages/api/workspace-files/README.md) closed a workspace root's watch the moment its last change-stream subscriber left. On Linux the watch is opened folder by folder, which takes about four seconds on a workspace of a few thousand folders, and the stream reports nothing until that walk ends. A phone drops its connection each time the app goes to the background, and a page does so on every reload, so each return paid the whole walk again and the Files pane missed the changes made in those seconds.

## Decision

A root stays watched for `watchKeepMs` after its last subscriber left; the default is two minutes. A subscriber who comes within that time shares the open watch. While a root has no subscribers its events are dropped, so a kept watch holds no pending changes and no timer other than the one that closes it, and that timer does not keep the process alive. The plugin closes every kept watch when it is disposed. `0` closes a watch at once.

## Alternatives considered

**Keeping every watch until the Host stops** would hold file descriptors for workspaces nobody reads any more. **Replaying the changes gathered while nobody listened** to the next subscriber was rejected: the Files pane reads the listing again when it opens or reconnects, so the replay would only repeat what that listing already shows. **A faster walk** does not remove the cost, since each folder still needs its own watch on Linux.

## Consequences

A Host on Linux holds the folder watches of a workspace for up to two minutes longer than before; on macOS and Windows that is one recursive watch per root. A change made in the kept time reaches a returning reader through the listing it reads when it opens or reconnects, not through the stream.
