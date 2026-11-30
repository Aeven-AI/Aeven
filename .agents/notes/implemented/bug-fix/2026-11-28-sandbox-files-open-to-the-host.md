# Agent Note: Files a confined command created privately open to the Host when the turn ends

Status: implemented

English | [中文](2026-11-28-sandbox-files-open-to-the-host.zh.md)

## Problem

On the hosted Host, Syncthing logged `permission denied` for files inside account folders: about 800 scan failures in one run of its log. With `commandUser`, confined commands run as the sandbox user and the Host's user reaches their files through the account folders' ACLs. A named-user ACL entry is limited by the ACL mask, and the mask is the file's group permission bits. A program that creates a file with mode `0600`, or a folder with `0700` as `mkdtemp` does, clears the mask, so the Host's user holds no access. 46 such paths existed across accounts, the newest four days old: the CV and slides exporters' preview folders under `.aeven-previews`, a LibreOffice cache, and four pictures users had made, which therefore never reached their desktops. 54 folders with mode `0755` were readable but closed to the Host's writes, so synced changes could not land in them. The package README listed the limitation.

## Decision

`@aeven/sandbox-jail` records, for each session, the workspace roots its `workspace-write` commands could write. When that session's turn reaches `agent/turn-stopping`, the provider runs one jailed command per root as the sandbox user, in the background: `find` gives group read to that user's files that lack it and full group access to its folders that lack it. Only a file's owner may change its mode, which is why the Host cannot repair them itself. Folders named `.ssh` and `.gnupg` are skipped, because OpenSSH and GnuPG refuse keys other users can read. The turn does not wait for the repair, a root has one repair at a time, and a failure is logged.

The existing paths on the hosted Host were repaired once with the same rule, as root, on 2026-11-28; afterwards the Host's user could read every path under the accounts root.

## Alternatives considered

- **Repair after every command.** Rejected: it adds a jail start and a tree walk to each tool call, while sync, sharing, and previews of a finished file are needed after the turn's work.
- **Give the Host's process `CAP_DAC_READ_SEARCH`.** Rejected: the Host would read every file on the machine, which removes the separation `commandUser` exists for.
- **A root helper like the quota helper.** Rejected: it needs a new sudoers rule and installer step, and the sandbox user already owns the files.
- **Exclude `.aeven-previews` from sync and leave the rest.** Rejected: it hides the log lines and leaves users' own files unsynced.

## Consequences

A privately created file becomes readable to the Host when the turn that wrote it ends, not before; a preview read during the same turn goes through the jail as before. Each turn that ran a writing command costs one more jailed `find` over its workspace, off the turn path. Files written by commands without a session, such as repository sync, are not repaired. Files the Host's user wrote with a private mode stay closed to the sandbox user; that direction is unchanged. `tests/host-access.spec.ts` runs the repair on real modes and checks that it starts only after a writing turn.
