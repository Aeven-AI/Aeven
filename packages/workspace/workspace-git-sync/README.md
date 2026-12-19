---
description: "Git Consumer for workspaces: repository workspaces follow the account to its other devices."
kind: "package-reference"
---

# @aeven/workspace-git-sync

English | [中文](README.zh.md)

## Summary

A workspace whose directory is a Git work tree follows the account to its other devices as a repository, unless `file-sync/folders` describes it: [`@aeven/workspace-file-sync`](../workspace-file-sync/README.md) then carries it as a folder, and this device withdraws what it published of it here. Each device that holds one records itself as a holder in the account's `workspace-git/repository-holders` document, and one holder describes the repository there: the remote URL its Git configuration records, without credentials, query, or fragment, its checked-out branch, its location hint (the directory relative to the home directory), its size, and its own device id. Another holder describes the repository only when it has no description or the describing device no longer holds it, because the hint and the size differ on every device and holders that each wrote their own would replace each other's without end. A device that receives the workspace without a directory gets it without asking:

Uncommitted and unpushed work travels as a work-state checkpoint: the base commit and branch, a bundle of the commits no remote has, a binary diff of tracked changes, and copies of untracked files neither `.gitignore` nor `checkpointSkip` (folder names, such as tool caches) excludes, up to `checkpointMaxBytes` together: tracked changes over it write no checkpoint, and an untracked file too large for what the checkpoint has left stays on the device with a warning naming it while the rest travels. A checkpoint records whether it carries any of that work. A device's own checkpoint without work, such as one written after a pull or a commit, never outranks another device's work, and receiving one only moves a clean work tree forward to that device's commit. A device whose branch is ahead of a received checkpoint keeps its branch and applies the changes and files on top. Rewriting unchanged work, as after a restart, keeps the time it was done. A checkpoint is told apart from the last by the diff's bytes and the untracked files' contents, which Git hashes and the device reads again only for a file whose size, times, or inode changed; it reads the size of `checkpointFileConcurrency` untracked files at once, and reads no part of a diff over `checkpointMaxBytes`. A device writes one when another device takes over a session in the repository, `checkpointDebounceMs` after a turn, and on each pass, skipping an unchanged work tree, and serves it through a transfer folder, which it keeps across checkpoints and whose checkpoint entries alone it replaces. Before the first step of a turn, a device applies a newer checkpoint from another device, waiting up to `handoffWaitMs` while the device that published it is connected and giving up once the transfer folder's status has not changed for `handoffStallMs`; after a wait runs out, later turns check for that checkpoint without waiting, and stopping the turn ends the wait. A turn does not wait for a device that is not connected, and the turn after that device connects waits for its checkpoint. A turn applies nothing while a turn of another session of the repository runs on the device, whose work tree it would change, and waits for an apply already under way in the repository until it is stopped. Each checkpoint names the work of every device it holds, so a device brings in only what its copy lacks. Changes the checkpoint already holds are stashed before it applies; changes it does not hold are combined with it, and where both changed the same lines of a file, the later work's version of that file stays and the earlier one stays in a Git stash. A reader of the files combines nothing. Applying a checkpoint keeps a ref to commits it would leave behind, moves the branch, applies the diff, and copies the untracked files. The record of applied checkpoints is written through a file renamed into place, once per burst of records. A checkpoint counts as applied only once all of that succeeded: while its commit cannot be got nothing is stashed, a branch that cannot move gets the stash back, and a later turn tries again. After a clone, the lockfile's frozen install runs through the shell capability while the workspace reports `preparing`, and a first clone above `batteryDeferBytes` reports `paused` on battery. Git comes from [`@aeven/git-executable`](../../util/git-executable/README.md).

1. **Existing checkout.** A checkout whose remotes include the same repository is bound without downloading. The search compares remotes by host and path, so the SSH and HTTPS forms match; an HTTP(S) URL's explicit port names another server, and path case counts except on hosts whose paths ignore it (GitHub, GitLab, Bitbucket). It looks first at the hinted directory, then at the siblings of other workspaces' directories, then up to `discoveryDepth` levels under `discoveryRoots`, listing each place only once the ones before it held no checkout. It reads only each candidate's Git configuration and gives up after `discoveryTimeoutMs`.
2. **Clone.** Otherwise, when the download leaves `minFreeDiskRatio` of the disk free, a reserve capped at `maxFreeDiskBytes` (10 GiB by default), the device clones into a directory picked the same way folder workspaces are placed. The clone includes submodules and switches to the published branch. It uses this device's own Git credentials and never prompts. Git LFS objects are fetched when Git LFS is installed.
3. **Copy from a device.** When the clone fails, or the repository has no remote, the device copies it from another device that holds it. One holder, picked through a lease, writes a bundle of every ref into a transfer folder that `ctx.fileSync` shares with the requesting device alone; a holder that cannot write it removes the folder and hands the request back to the account's other holders at once, and a Host serving many accounts stops a copy only in its own account's pass. The requester clones from the bundle and sets `origin` to the published remote, or removes it. A clone or copy counts, and the workspace is bound, only once it stands on the published branch and its submodules are checked out; a clone that cannot take the branch gives way to a copy from a device that holds it, and a repository inside the work tree is tried again after `retryMs`.

Git comes from `PATH` or each platform's standard install locations. A device without Git never installs it on its own: the repository reports `git-needed`, the Client asks the user, and accepting emits `workspace/files-requested`, which runs the platform's installer once for every repository waiting for Git: Homebrew or Apple's Command Line Tools dialog on macOS, winget on Windows, and the distribution's package manager behind the system password prompt (`pkexec`) on Linux. The repositories are then tried again at once.

A repository inside the work tree, a folder Git does not track or a commit entry whose folder holds its own `.git`, travels as a repository of its own at the same place. The describing device lists each one's path, remote, branch, and size in the workspace's description, nested ones of nested ones included; a pass searches a work tree for them once, and lists the tracked files' sizes again only after the HEAD commit or the staged changes changed; a device holding the workspace clones one whose folder is missing or empty into that folder and leaves a folder holding other files alone with a warning. Each has its own checkpoints, keyed by the workspace id and its encoded path, written and applied with the workspace's own, the workspace's first. The record of the checkpoint a device applied names the copy it was applied to, so a copy made again receives the work once more; a record from an older build counts for the copy here on a desktop and not on a Host serving many accounts.

Environment files are files Git ignores whose names match `envFiles.patterns`, such as `.env`, outside ignored directories and within the size and count limits. They travel encrypted in the account's `workspace-git/env/<workspace id>` document; a device whose account paused file sync publishes none. A device writes one only where no file of that name exists, so a local value is never replaced, and writes only paths that match the patterns. A device publishes a file again when it changes locally.

A Git command whose standard output exceeds `outputMaxBytes` fails the attempt instead of acting on part of a listing. A failed attempt waits `retryMs`, and a pass every `passIntervalMs` publishes changed environment files and retries. Passes start `startDelayMs` after the Host does, and changes that arrive while a pass runs share one following pass, so a burst of workspace changes does not run Git once per change. The design is in the [workspace file sync Agent Note](../../../.agents/notes/proposed/architecture/2026-11-03-workspace-file-sync.md).

Each step sets the workspace's file status: `git-needed` while Git is missing, `installing` while the installer runs, `syncing` during a clone or copy, `waiting` when no device that holds the repository takes the copy request within `copyAnswerMs`, and `failed` with a short reason: `access` or `network` from the clone's error output, `disk` when the repository would not leave the free-disk share, `git-install` when installing Git failed, and `unknown` otherwise; binding clears it. The status stays at the last failure until the next try.

A Host serving many accounts sets `managedRoot`. Every repository workspace of the account then arrives unasked, whatever its size, so its files are on that Host while the account's other devices are off; a session's turn there, or a reader there that asks for a session's files through `workspace/session-files-wanted`, waits for the clone or copy of one that has not arrived yet, which lands in the account's `<managedRoot>/<owner>/.aeven-projects/<workspace id>`. A reader also gets newer work another device checkpointed applied to the repository, unless a turn of a session of that repository runs here. Existing checkouts are never searched, the clone uses the HTTPS form of the remote, and transfer folders live in the account's `.aeven-projects/.transfer`, which no session's jail mounts. Every Git command and every copy into or out of a work tree runs in the account's jail through the sandbox capability, seeing only the work tree and the one transfer folder it is handed, so a repository's configuration or hooks, or a link a command left in it, reach no other account. Environment files arrive through a staging folder and a confined copy that keeps existing files, and the Host publishes none. Checkpoints are written and applied as on any device, so work done there reaches the account's other devices before their next turn in the repository. Untracked files that are symbolic links do not travel on any device.

## Table of Contents

- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

<a id="model-experience"></a>
## Model Experience

None, as a repository reaches a model only through the file, shell, and version-control tools that already read the workspace directory.

#### KV Cache effect

None.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **A nested repository arrives only by clone.** One without a remote the receiving device reaches stays away until a device works in it there; the copy from a device covers the workspace's own repository only.
- **Nested repositories are found where Git lists their folder.** A repository inside a folder Git lists as untracked as a whole, such as `vendor/` holding only `vendor/lib/.git`, is not found.
- **No LFS objects through a copy.** A repository copied from another device carries no Git LFS objects; they are fetched from the remote once it is reachable.
- **Shared with the file sync group** — the other limits of file sync are listed once in the [account sync group README](../../sync/README.md#known-limitations-and-deferred-work).

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>

**Runtime invariant:** No runtime invariant companion is published because the synced documents and the local checkouts are reconciled on every change rather than observed independently.
