# Agent Note: One account's data cannot stop the Host, and shared projects keep each member's chats apart

Status: implemented

English | [中文](2026-12-12-one-account-cannot-stop-the-host.zh.md)

## Problem

The hosted Host boots every plugin with plain `boot()`, so one plugin whose start rejects stops the Host for every account ([post-mortem 0005](../../../../docs/postmortem/0005-shared-project-folder-stopped-the-web-host.md)). An audit after that outage found more writes that a later start or read refuses, and more places where one account's data reaches another account's state on a Host that serves many accounts:

- [`storage-domain`](../../../../packages/storage/storage-domain/src/domain.ts) validates every stored record when it opens, and refuses the whole domain on one bad record, but it accepted a write of that same record.
- The workspace registry stored another device's synced workspace without checking its fields or its owner. It wrote a new one without the pending marker a create uses, and filed one session in two workspaces. `create` resuming a filed session filed it a second time.
- [`sync-yjs`](../../../../packages/sync/sync-yjs/src/index.ts) threw at start on one account's damaged `sync.db`. [`automations`](../../../../packages/core/automations/src/sync.ts) threw on one unreadable run request or result.
- In a shared project's folder, the jail admitted a terminal as the chat's current-turn actor instead of the caller, and put every member's `HOME` in the one shared folder.
- Deleting one member's workspace archived the project's chats for every member, because the archive set is one per Host. `rebuildEntities` replaced every entity object, so a caller still holding one wrote to the table while `list()` and `delete` read an older session list.
- A project chat was filed in the first member's linked workspace, not its creator's. A member's fork of another member's project chat became the creator's private chat. A member's own memory read in such a chat threw "workspace belongs to another account".

## Decision

- Storage refuses with `invalid-record` a write the next open would refuse, so a domain that opens keeps opening.
- The registry stores a synced workspace only as the account whose document lists it, skips an entry whose fields it cannot read, writes each new one behind the create marker, and refuses a second workspace for a filed session (`WorkspaceSessionHeldError`). `rebuildEntities` keeps and refreshes the objects of workspaces that stay listed.
- The registry logs a failed apply of the account's synced archive and Trash marks, and a failed close of its document, instead of leaving an unhandled rejection, on which the hosted Host's fail-loud handler exits.
- `sync-yjs` logs a store it cannot open and starts the other accounts. `automations` logs and skips an entry that does not match its schema.
- `SandboxPolicy.account` names the caller for a terminal, and a shared project's folder gets the jail's own `/tmp` as `HOME`.
- `delete` leaves a project chat out of the archive while another workspace here links its project. Session sync files a project chat in its creator's linked workspace first. A fork of a project chat belongs to the caller, in the caller's own linked workspace. `memoryWorkspaceOf` scopes a member's own memory to that member's linked workspace.

## Alternatives considered

**Boot the hosted Host with `bootTolerant`, as the desktop does.** One account's failure would no longer stop the others, but a plugin that failed to start would leave its service missing for every account without anyone seeing it. Making each failure stay inside the account it belongs to keeps every service running and logs what was left out.

**Skip unreadable records when storage opens.** It would hide the record and every session it lists. Refusing the write keeps the startup rule and the write rule the same.

## Consequences

Each change has a spec that fails on the code before it: storage `domain.spec.ts`, workspace `sync.spec.ts` (synced workspaces this device cannot trust, a create stopped halfway, a session's one workspace, a project chat kept out of the archive), `provider.spec.ts` in sync-yjs, `definitions-sync.spec.ts` in automations, `usage.spec.ts` and `git-env.spec.ts` in the jail, session-sync `project.spec.ts`, session-controller `commands-create-fork.host.spec.ts`, and memory-memos `workspace-identity.spec.ts`.
