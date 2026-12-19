# Agent Note: Account data states how it synchronizes

Status: implemented

English | [中文](2026-12-19-account-data-states-how-it-synchronizes.zh.md)

## Problem

An app published on a desktop stayed unpublished on Aeven Web. The site's record travelled as a file of a folder that was shared only when somebody opened a preview, and no event told an open page that the record had arrived.

The same two omissions were found in other features. Standing facts, imported skills and skill switches were never sent to another device. Personalization, recordings, memories and feedback reached the other Host, but a page open there showed the old state until a reload. The Created list announced only conversations running on its own Host. A conversation erased elsewhere stayed listed on a device that had never stored it.

Conflict copies had one further cause. The Syncthing provider removed, at every start, each folder no Consumer had shared yet. Syncthing then forgot the folder's file versions, so sharing it again turned files changed on either side into conflicts.

Each feature had built its own path, so each could leave a part of it out, and nothing in the repository noticed.

## Decision

`AccountRecords` in `@aeven/sync` is the shared path for small keyed records: one document per kind, last write wins, tombstones for removals, and seeding in both directions. Standing facts, skills and skill switches use it. Site records keep a document of their own, because a shared project has them too and two sites for one folder are settled by publish state rather than by time.

`sync/changed` names an account and a kind after either side stored a change. It reaches only that account's pages, which read the data again. Events about a Session that may not be in memory carry the account and project they concern.

Folders are shared as soon as account sync serves the account. A folder of an earlier run is paused at start instead of removed.

`scripts/account-stores.ts` states for every store of account data how it reaches other devices and open pages. `verify-account-sync` finds the stores in source and fails for one that is not described, and for a description whose document, forwarded event or listening page is missing.

## Alternatives considered

- **Fix each feature on its own:** it repairs today's gaps and leaves the next feature free to repeat them.
- **Move every existing mirror onto `AccountRecords`:** personalization merges per field, recordings carry audio, and capabilities compare revisions, so each would need options only it uses.
- **Send the changed value in the event:** a page would need a second way to apply data it already knows how to read.
- **Keep the version index of a page's copies in a synced document:** the device holding the conversation's lease is its only writer, and its conflict copies came from the folder removal, so it stays a file.

## Consequences

Connected services, credentials, appearance, language and the default model stay on the device, as before. The gate reads source text: it proves that a path is stated and its parts exist, not that they work, so each store also needs a spec with two devices. A device on an earlier version still shares its sites only as files. Conflict copies made before this change stay where they are, because some hold a person's own edits.
