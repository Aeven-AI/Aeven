# Agent Note: The Hosted Host Watches and Checkpoints Workspaces Without Their Tool Caches

Status: implemented

English | [中文](2026-12-15-hosted-watch-and-checkpoint-skip-tool-caches.zh.md)

## Problem

On pink the hosted Host's event loop was held for 0.3–1.3 s in nearly every 10 s window, and for 6.6 s when a conversation was opened, so `POST /api/app-preview` took 12 s. Two causes:

- `watchRoot` in `@aeven/api-workspace-files` used `fs.watch(root, { recursive: true })`. On Linux, Node implements that in JavaScript: it walks the whole tree with `readdirSync` and `statSync` on the main thread when the watch starts, `node_modules` and `.git` included, and watches every file; removing files rescans every watched path per removal. `searchSkip` only filtered events afterwards. A cloud copy of a repository held 266,000 entries, and a 50,000-file tree took 412 ms to start watching on pink.
- A jailed command's `HOME` is its workspace, so pnpm put its store (70,112 files) under `.local/share` in a project copy. `git ls-files --others --exclude-standard` in each work-state checkpoint then printed 11.5 MB, past `outputMaxBytes`, and the checkpoint failed after every turn (1,208 failures in one day); that copy's work never reached other devices.

## Decision

`watchRoot` takes `native`, which `nativeRecursiveWatch(process.platform)` resolves: the platform's own recursive watch on macOS and Windows, and `chokidar` folder by folder elsewhere, with `ignored` built from `searchSkip` and `followSymlinks: false`, so neither an ignored folder nor a link's target, which may lie anywhere on the Host, is read. [One watch per folder](2026-12-23-files-and-sync-never-hold-the-host.md) has since replaced `chokidar` there. The hosted bundle adds `.npm`, `.local` and `.cache` to `searchSkip`, and `.aeven-projects` (project copies, each a workspace of its own) and `.stversions` (file sync's old versions) for conversations that work in the account folder.

`@aeven/workspace-git-sync` gains `checkpointSkip`, folder names whose untracked files no checkpoint lists or carries, passed to `git ls-files` as `--exclude=<name>/`. The default is empty; the hosted bundle sets `.npm`, `.local` and `.cache`.

## Alternatives considered

**Move tool caches out of the workspace in the jail.** Rejected for now: it needs another writable mount per account, and pnpm hard-links its store into `node_modules`, so the store costs little extra disk (removing a 2.7 GB `.local` freed 0.7 GB).

**`chokidar` on every platform.** Rejected because on macOS it watches folder by folder instead of through one FSEvents stream.

## Consequences

Opening a conversation no longer walks `node_modules`, `.git` or tool caches on Linux. Tool caches in a hosted project copy stay on pink. `tests/host.spec.ts` runs the watcher cases on both engines; `tests/checkpoint.spec.ts` (workspace-git-sync) fails on the earlier code.
