---
description: "Service Definition for file sync (`ctx.fileSync`): folders kept the same on every device of one account, peer to peer."
kind: "package-reference"
---

# @aeven/file-sync

English | [中文](README.zh.md)

## Summary

The `ctx.fileSync` Service Definition. A Consumer shares a folder under a random id with the account's peers, or with only some of them through the folder's `peers` (`share`, `unshare`), lists which devices those are (`setPeers`, with each device's `peerId`), asks whether one of them, or any device a folder travels to, is connected now (`connected`, `reachable`), and reads each folder's state and size (`status`); `file-sync/folder` tells listeners a folder's status changed. The provider owns the transport and its process, and the Consumer decides which folders travel and where they live. The design is in the [workspace file sync Agent Note](../../../.agents/notes/proposed/architecture/2026-11-03-workspace-file-sync.md).

`folderSettled(status)` tells whether a folder holds everything its peers announced, beyond files this device cannot store, and `missingFiles(status)` counts what is still to come; every Consumer asks these instead of comparing the counts itself.

Consumers also scan paths at once (`scan`), move one missing file to the front of the download queue (`prioritize`), and list and resolve files two devices changed differently (`conflicts`, `resolveConflict`). A folder shared as `derived` holds only files a Host makes again, so the newer change wins and no conflict copy is kept. A folder shared as `exact` on every device carries every file in it, also those the user's ignore patterns name. A folder status counts the files this device cannot store, such as names its filesystem rejects, as `failedFiles`. A Consumer that hands work to another device finds the shared folder around a path (`folderAt`), describes the state this device leaves it in (`mark`, a plain JSON value naming the changed files and their versions), and asks on the other device whether it holds that state (`holds`).

## Table of Contents

- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="model-experience"></a>
## Model Experience

None, as file sync moves files between devices and adds nothing to model requests.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **Shared with the group** — the limits of file sync are listed once in the [group README](../README.md#known-limitations-and-deferred-work).

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>

**Runtime invariant:** No runtime invariant companion is published because the Service Definition declares the seam, and the provider owns every value a listener could compare.
