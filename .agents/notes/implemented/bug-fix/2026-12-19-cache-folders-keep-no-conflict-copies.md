# Agent Note: Cache folders keep no conflict copies

Status: implemented

English | [中文](2026-12-19-cache-folders-keep-no-conflict-copies.zh.md)

## Problem

File sync carries three folders a Host fills by itself: card pictures, page copies, and app versions. Several devices wrote the same files in them. Two devices often name a file's picture differently, and each recorded its own name in one shared pointer, so every start of either replaced the other's. Each device also rewrote one `index.json` per app, and stored a version's file list in the order it read the folder. Syncthing kept the losing version of each as a `.sync-conflict-` copy. One account held 451 of them after seventeen days, and a lost index hid app versions.

Until [folders are paused instead of removed at start](../../../../packages/sync/file-sync-syncthing/README.md), each start also made Syncthing forget every folder's file versions, which turned files changed meanwhile into conflicts, in people's own folders too.

## Decision

- A picture pointer names its device, and a device writes only its own. Readers take the newest whose picture is here.
- An app version is listed by a file of its own whose name holds everything about it, and its file list is stored in place order. An earlier build's index and its conflict copies are read as more versions.
- `FileSyncFolder.derived` marks a folder whose files a Host makes again. The provider keeps the newer change there without a copy, and removes copies an earlier build left. Pictures and page copies are shared this way.

App versions are not `derived`: they are the only record of an app's earlier states.

## Alternatives considered

- **Only turn conflict copies off:** the devices would still replace each other's pointers, redraw pictures at every start, and lose app versions without a trace.
- **One device writes for the account:** that device may be off for weeks.

## Consequences

A device that runs an earlier build reads only `index.json`, so it does not list versions kept by this one until it is updated.
