# Post-mortem 0005: A shared project folder stopped the web Host from starting

English | [中文](0005-shared-project-folder-stopped-the-web-host.zh.md)

Status: resolved

## Executive summary

On 2026-12-12 the web Host at chat.aeven.io was down for about four minutes, for every account. An account had accepted a Work together invitation, which bound its workspace to the shared project's one folder on the Host, the folder the inviting account's workspace already named. The running Host allowed this, because its write path refuses a directory only within one account. Its startup check refused any directory named by two workspaces, so the next restart, a routine deploy, threw during startup and systemd restarted it every eight seconds. No test restarted the registry after two accounts shared a folder, and the deploy had no step that would have shown the failure before every account lost the Host. Directory uniqueness is now one rule keyed by account, used by the startup check, re-admission and the invariant companion, and a test restarts the registry after every kind of write two accounts sharing folders make.

## Summary

A workspace record names a directory in `path`. The workspace registry has two places that judge whether a set of records is consistent: the write operations (`bind`, `create`, `createHidden`, `createVirtual`), which refuse a directory another workspace of the same account already names, and `validateStoredState`, which runs at every start over the whole table and threw on any directory named twice. Before shared projects, one account's workspaces were the only ones that could name a directory in that account's folder, so the two rules agreed in practice.

Work together on the web Host binds every member's workspace of a project to `<managedRoot>/.projects/<projectId>`. The second member's bind passed the per-account check and was written. From then on the table held a state the next start would refuse.

## Impact

- 14:29:02 to 14:32:48 UTC: the web Host failed at startup and was restarted every eight seconds; chat.aeven.io was unreachable for every account. No data was lost; the stored records were valid.
- The same path-only keying in `reconcileMembership` meant that after a restart only one member's sessions in a shared folder could be re-admitted to their workspace; the other member's unfiled sessions would have stayed unfiled.

Separately, three of the last twenty restarts of the web Host took 30 s instead of about one, because the forced exit waited on a worker thread inside a native call; deploys showed that as downtime.

## Timeline

- Earlier on 2026-12-12 a member accepted a Work together invitation to a workspace; the member's workspace was bound to the project's folder while the Host ran.
- 14:28:58: a deploy restarted the Host. Startup threw `workspace domain is inconsistent: path '…/.projects/…' is claimed by both workspace '…' and workspace '…'` and the process exited 1.
- 14:29 to 14:32: systemd restarted the Host every eight seconds; each start failed the same way.
- 14:32:47: a build keying the startup check by account was deployed; the Host started and has stayed up.

## Root cause

Two checks of one invariant were written separately and drifted: the write path keyed directory uniqueness by account and path, the startup check by path alone. A state is safe only if every state the writes can produce passes the startup check; nothing compared the two, and the invariant companion that watches writes did not check directories at all.

The registry tests restarted after single-account writes only. The project-offer tests that cover Work together use a stand-in workspace registry, so the real registry never saw two accounts on one folder. The deploy restarted production directly, so the first start over the new state was production's.

## Guardrails added

- [`directoryClaim`](../../packages/workspace/workspace/src/spec.ts) is the one key for directory uniqueness; `validateStoredState`, `reconcileMembership` and the [invariant companion](../../packages/workspace/workspace/src/invariant.ts) use it, and the companion now fails a committed write that the next start would refuse.
- [`sync.spec.ts`](../../packages/workspace/workspace/tests/sync.spec.ts) restarts the registry after each kind of write two accounts sharing folders make, and checks that each account's sessions are re-admitted to its own workspace after a restart. The path-only rule fails both.
- [`exitNow`](../../apps/cli/src/process-shutdown.ts) bounds a forced exit with a watchdog, and [`forced-exit.spec.ts`](../../apps/cli/tests/forced-exit.spec.ts) proves a process with a worker inside a native call ends within the grace. The jail's [systemd drop-in](../../packages/sandbox/sandbox-jail/host/systemd-dropin.conf) sets `KillMode=mixed` so helpers are not killed and restarted during a stop.
- A follow-up audit closed the other ways one account's data could stop the Host: storage refuses a write its next open would refuse, sync, automations and the workspace registry skip one account's unreadable data instead of throwing, and the registry's background applies of synced marks log a failed write instead of leaving an unhandled rejection, which the hosted Host exits on ([Agent Note](../../.agents/notes/implemented/bug-fix/2026-12-12-one-account-cannot-stop-the-host.md)).
- [Agent Note](../../.agents/notes/implemented/bug-fix/2026-12-12-directory-claims-per-account-and-bounded-exit.md) records the decisions.

## Lessons

- A startup check over durable data is a second implementation of the write rules; it must share their code, and a test must restart after every kind of write.
- A feature that lets several accounts share durable state needs a test with the real registry and two accounts, not a stand-in that cannot hold the shared state.
- On a Host that serves every account, any startup failure is an outage for all of them; a deploy must restart onto state that a test has already started from.
- On that Host an unhandled rejection also exits the process, so every discarded promise must end in a handler.
