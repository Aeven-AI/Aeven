# Agent Note: A Host that manages its folders takes no cwd from a caller

Status: implemented

English | [中文](2026-12-25-a-host-that-manages-its-folders-takes-no-cwd-from-a-caller.zh.md)

## Problem

`session.create` accepts a `cwd`. With no workspace named, `SessionCommandController.create` passed it on, the directory was created if missing, and it became the session's recorded directory. On hosted Aeven, where `working-directory` runs with `folders: false`, an unfiled session's recorded directory is its workspace root. A signed-in caller could therefore name any directory of the Host: `workspace-files` then confines reads to that root and serves what lies under it, and `sandbox-jail`, which picks the account by the workspace root's path, opens another account's folder to the session's commands. No client screen sends a `cwd`; the Remote took one from any caller. Found by reading the code; not tried against the live Host.

## Decision

`WorkingDirectoryService` states its setting as `folders`. `create` refuses a request that names a `cwd` with `gateway/bad-request` when the service says `false`, before anything is created. `workspace-controller` already refuses a folder a caller names on such a Host for the same reason.

## Alternatives considered

- **A second `folders` field on `session-controller`.** Rejected: two switches for one decision can differ.
- **Also refuse in `sandbox-jail` when the workspace root's account is not the session's own.** Not done here: a chat shared on its own may run a member's command in its owner's folder, and that was not traced. It stays a worthwhile second check once it is.

## Consequences

On hosted Aeven a session is created in a workspace or in the folder the Host manages for its account, never in a directory a caller names. Hosts with folders, such as the desktop, are unchanged. Sessions created this way before the change keep their recorded directory; whether any exist on the live Host was not checked.
