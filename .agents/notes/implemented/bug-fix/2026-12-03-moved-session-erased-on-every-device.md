# Agent Note: A moved session is erased on every device, so it does not come back beside its copy

Status: implemented

English | [中文](2026-12-03-moved-session-erased-on-every-device.zh.md)

## Problem

On 2026-12-03 the owner reported that moving a chat to another workspace sometimes left two identical threads. `session.move` writes the log into a new Session at the target workspace and removed the source with a plain `sessionPersistence.delete`, which tells no other plugin. Account sync therefore kept the source's entry in the `sessions/index` document, filed under the old workspace, and the account's other devices, Aeven Cloud included, kept their copies. The next import pass found the index entry ahead of the now-missing local log and downloaded the source again, so the old thread reappeared in its old workspace beside the moved copy. It happened only for accounts with sync on whose chat had been published.

## Decision

`sessionPersistence.erase(id, origin, replacedBy?)` and `session-persistence/erased` take an optional `replacedBy`, the Session a move wrote the log into, and `session.move` erases its source with it. Listeners that drop bookkeeping run as for a delete: the projection cache, the workspace registry, the controllers' `api-session/removed`, the artifacts cache and search index, and session sync. Listeners that delete content skip a replaced Session, because the moved copy's log still names the same files and the conversation lives on: memory-context keeps the memories learned in it, and working-directory, artifacts, artifact-previews, attachment-local, spill-local, and message-feedback keep their files and records.

Session sync records a move in a `moved` map of `sessions/index`, session id → replacement id, beside the `erased` tombstones, removes the index entry, and treats a moved id as erased everywhere it checks. A device that sees the entry erases its copy with origin `synced` and the same `replacedBy`. A move made before the index opens waits in a device-local value, as erasures do.

## Alternatives considered

- **Record moves as `erased` tombstones.** Rejected: a device would erase its copy with no replacement named, and memory-context would forget everything learned in the conversation on every device; an older build reading the tombstone would do so too.
- **Keep the source id and change its cwd.** Rejected: a Session header's cwd is fixed at creation, and the move would have to rewrite every device's stored header.

## Consequences

A build that does not read the `moved` map keeps its copy of a moved source and may publish it again, as every build did before. The moved source's memories and ratings stay attributed to its old id.

## Verification

With sync on, move a published chat to another workspace on the dev desktop: one thread shows in the target workspace on the desktop and on the web, the old workspace no longer lists it after a reload of both, and its memories stay in the memory list.
