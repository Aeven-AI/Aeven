# Agent Note: Share a Git project to work on together

Status: proposed

English | [中文](2026-12-13-share-git-projects.zh.md)

## Problem

`share` refuses a Git work tree with `not-allowed`, because nothing would reach the members: file sync skips work trees, and `@aeven/workspace-git-sync` carries a repository only between the devices of its own account. Many projects worth working on together are Git repositories, so the refusal blocks a main use of Work together, and its message names the caller's role instead of the cause.

Git sync's work-state checkpoints cannot simply widen to members. Applying another device's checkpoint stashes the local uncommitted work first; that suits one person moving between devices, but two members working at once would stash each other's work on every turn.

## Proposal

**Files travel live; history travels through the remote.** A work tree linked to a shared project syncs through the project's file sync like any shared folder, on every member's devices and on the owner's other devices, leaving out `.git` and the names project offers leave out (`node_modules`, `.venv`, build caches and similar). Members see each other's edits as they happen, with the conflict copies and **Compare versions** a shared folder already has. Each device's `.git` stays its own: commits reach other devices by push and pull through the remote, with each person's own Git credentials.

**Git sync steps back for shared work trees.** For a workspace linked to a project, Git sync writes and applies no work-state checkpoints and publishes no environment files, since file sync now carries the files. It still gives a device the repository's history: on a device whose folder file sync fills, it fetches the published remote and branch into a `.git` beside the files with `git init`, `git fetch`, and `git reset --mixed`, which keeps the files as they are, using that device's own credentials, and leaves the folder a plain folder when the fetch fails.

**Members get Git where they can.** A member's device runs the same fetch; a member without access to the remote works on the files without history, and Æven in that member's chat says so when asked to commit. The owner, or any member with access, commits and pushes.

**Sharing is allowed again.** `share` accepts a work tree, and the `not-allowed` refusal goes away.

## Open points

- A branch switch, pull, or rebase on one device rewrites tracked files for everyone. Æven could check with the person before such a step in a shared project; that belongs in a plugin's tool guidance, not in the persona.
- Ignored files beyond the fixed list (for example a project's own build output named only in `.gitignore`) would sync. Reading `.gitignore` into the transport's ignore list keeps them local but needs an ignore format both sides agree on.
- A hosted Host binds every member to one copy of the project folder; that copy needs no `.git` unless a turn there commits.

## Alternatives considered

**Members share checkpoints.** Rejected above: applying a checkpoint stashes local work.

**Each member clones and collaborates only through the remote.** Members would not see each other's work until it is pushed, which is not working together, and a member without access to the remote would get nothing.

**Sync `.git` itself.** Concurrent Git commands on two devices corrupt a repository whose files a file transport replaces under them.

## Acceptance criteria

- Sharing a workspace that is a Git work tree creates the project, and each member's device receives every file except `.git` and the offer's excluded files, then each member's saved edits as they happen.
- On a member's device whose Git credentials reach the remote, `git log` and `git status` match the sharing device once its commits are pushed.
- A member whose credentials do not reach the remote still receives and works on every file.
- Git sync makes no work-state checkpoint for a linked work tree and never stashes a member's changes.
- The share refusal for work trees is gone, and a spec shares a work tree and syncs it to a second member.

## Risks

- A Git command that rewrites many tracked files on one device, such as a checkout or rebase, reaches every member as ordinary file changes; two members doing so at once produce file conflicts.
- Each device keeps its own index: until it fetches, a device sees another member's commits as uncommitted changes.
- A large ignored build tree outside the fixed exclude list travels to every member until `.gitignore` is read.

## Consequences

- Working together on a repository needs no Git knowledge from members, while people with access keep full Git.
- Uncommitted work is shared at once, which is the point of working together but also means a half-finished edit is visible to everyone.
