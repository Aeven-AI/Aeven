# Agent Note: A file swapped for a link after the listing is not read from outside its folder

Status: implemented

English | [中文](2026-12-26-a-file-swapped-for-a-link-after-the-listing-is-not-read-from-outside-its-folder.zh.md)

## Problem

The project copy (`@aeven/host-project-offer` `buildBundle`) and the account export (`@aeven/host-account-data`) list a folder, leaving out every symbolic link, and open each listed file later. Both run in the Host process, outside the per-account jail. A session of the folder's owner can replace a listed file, or one of its parent folders, with a link in between, and the Host then read whatever the link named, including another account's file, into the owner's copy or archive.

## Decision

`openInside(root, file)` in `@aeven/home-paths` opens the file first, without following a link in its last part, and then checks the opened file itself: on Linux the path the kernel holds for the descriptor (`/proc/self/fd`) must lie in the folder's real path; elsewhere the file's resolved path must lie there and name the same device and inode as the descriptor. The project copy refuses the send when a listed file fails the check. The account export writes an empty entry, as it does for a file removed since the walk, and checks each tree's files against that tree's root.

## Alternatives considered

- **Resolve the path again right before the open.** Rejected: the swap fits between any check of a path and the open that follows it.
- **`O_NOFOLLOW` alone.** Rejected: it covers the last part of the path, and a swapped parent folder leads out the same way.
- **Run both readers inside the account's jail.** Deferred: it is the stronger boundary, and a larger change to how Host-side account work is launched.

## Consequences

On macOS and Windows the check compares two path lookups and is weaker than on Linux; those Hosts serve one person. A project whose file is swapped during a copy fails that copy with an error naming the file.
