---
description: "Syncthing Service Provider for file sync: one supervised Syncthing process configured through its loopback REST API."
kind: "package-reference"
---

# @aeven/file-sync-syncthing

English | [中文](README.zh.md)

## Summary

The `ctx.fileSync` provider. It runs one Syncthing process per Host through the subprocess capability, with its home under `$AVN_HOME/file-sync/syncthing`, a REST listener on a free loopback port, and a random API key; usage reporting, crash reporting, and automatic upgrades are off, and it runs at low priority. Every shared folder is a send-and-receive folder shared with this device and its account's listed peers, or the subset its `peers` names, with staggered versioning, the configured ignore patterns (by default `.git`, dependency directories, the `target`, `.next` and `.turbo` build directories, the `.cache`, `.npm`, and `.local` caches, and `.aeven-projects`, where a Host keeps its copies of folder workspaces; `dist` and `build` travel, so an app's last build shows on a device that cannot run the project), plus `.aeven-cli`, the hosted agent CLIs' homes with their sign-ins and sessions, which no folder syncs whatever the configured patterns say, a one-second watcher delay, at most two seconds (`watcherTimeoutS`) in which Syncthing holds back a file it just replaced while others change, no pull delay, and newest-first pulling, so files a conversation just wrote arrive before an older backlog that is still downloading. Devices a previous run configured that no current account lists are removed at start, so a device taken off the account while the Host was stopped is not trusted again. A folder a previous run configured is paused at start until its Consumer shares it again, because Syncthing forgets a removed folder's file versions and would turn every file either side changed meanwhile into a conflict copy; only a folder that was unshared, or whose directory is gone, is removed. A process that exits unexpectedly restarts with backoff. A pause, peer list, share, or unshare that Syncthing refuses stays wanted: the next configuration write, or one `restartMs` after the failure, applies every peer and folder again, and the same change asked for again is not skipped as already applied. Configuration: `binary`, `home`, `listenAddresses`, `discoveryServers`, `localDiscovery`, `relays`, `watcherDelayS`, `watcherTimeoutS`, `pullerDelayS`, `rescanIntervalS`, `unwatchedRescanIntervalS`, `versionRetentionDays`, `ignorePerms` (leave permission bits out of sync, so a peer's folder mode cannot narrow this Host's ACLs; the hosted bundle sets it), `ignores`, and the process budgets.

The provider reads this device's peer id from Syncthing's key without running it, and starts Syncthing only once an account has a peer and a folder to share with it, so a single-device account never runs it. A conflict is Syncthing's `<name>.sync-conflict-<date>-<time>-<device><ext>` copy beside the file; keeping the other version moves the copy over the file. A folder shared as `derived` is configured with `maxConflicts: 0`, so the newer change replaces the other, and sharing it removes the conflict copies already in it. A folder shared as `exact` gets an empty ignore list. Its Consumer scans it after each change, so it is not watched. Of a shared folder and another one inside it, only the outer one watches the files, and each change it reports inside the other is scanned there by name: on macOS Syncthing 2 stops noticing changes in both, without an error, once the inner one's watch ends. For the same reason a folder in a directory the outer one ignores is not watched on macOS but scanned every `unwatchedRescanIntervalS`. A folder whose outer folder is paused or unshared watches its own files. On macOS a configuration of an earlier version in which both watch is corrected at start, and Syncthing restarts once. Listing conflicts reads the folder's tree except Syncthing's `.stversions` and `.stfolder` and the directories a plain-name ignore pattern names (all of them when a pattern is negated), and a directory it cannot read fails the listing rather than reporting no conflicts. The folder summary's `pullErrors` becomes `failedFiles`. `connected` and `reachable` read `/rest/system/connections` and answer false while the process is not running; `reachable` counts the file cloud among a folder's devices. A `mark` scans the named paths, then lists the files Syncthing's `LocalIndexUpdated` events report since the given time, each with its version counters; above `markFiles` changed files it names only this device's sequence number in the folder, and `holds` then waits for that number and for an empty download queue.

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

**Runtime invariant:** No runtime invariant companion is published because Syncthing's own configuration is the only copy of the folders and devices the provider writes.
