# Agent Note: a file a background command made had no copy for other devices

Status: implemented

English | [中文](2026-12-05-file-made-by-background-command-had-no-copy.zh.md)

## Problem

On 2026-12-05 the owner opened a 720p film from the Created page on chat.aeven.io and it did not open; the 1080p film of the same conversation did. Both lie in a git-ignored `tmp/` folder of a repository workspace, which no folder sync and no Git sync carries. The 1080p file was renamed by a foreground `bash` call, whose result recorded it in `producedFiles` with a stored copy (`copyOutputFiles`). The 720p file was encoded by a `bash` call with `run_in_background: true`. A background command returns its job id at once and records no produced files, so the film was listed only because the closing reply named its path, with no copy; the cloud listed it from the desktop's record of present files and had nothing to open.

The same day the owner asked for the settings that `DROPPED_CONFIG_KEYS` recorded as not reviewed to be reviewed.

## Decision

- **The device that holds a listed file stores the copy the log lacks.** With `copyMaxBytes` set, `@aeven/host-artifacts` copies each listed file that is on the device, is not a page, lies outside the account's Aeven folder and has no stored copy of its current version, and appends a `tool/result-file` event that names the file's `path` and `version`. The collector attaches that copy to the artifact at the path. Session sync publishes every attachment id an event cites, so the copy reaches the cloud, which lists the file as missing with a copy that stands for it. The rule covers every way a file gets listed without a copy: a background or detached command, a reply that names a file, and a tool that records no copy.
- **A conversation the cloud wrote last is claimed for the change.** The reported film's conversation was a replica on the desktop: a message sent from the web had moved it to the cloud, which never held the file. A conversation running on the Host records its copies itself. Any other stored conversation is changed through `sessionController.changeLog`, the path a rename takes: it claims the conversation for this device, resumes its Session, and reports a turn running elsewhere, after which a later scan tries again. One scan changes at most `copySessionsPerScan` conversations, so a first scan over many conversations with uncopied files neither resumes them all at once nor moves them all in one pass.
- **`ToolResultFileEventData.callId` is optional and `path` and `version` are added.** A copy of a file a reply names belongs to no single call. Readers that pair the event with a call compare ids and ignore an event without one.
- **An address without `copy=` opens the copy stored since.** The client reads the copy from its kept list when an artifact link names none.
- **The dropped-key check follows the bundle stacks.** An override is compared only with rows of bundles applied beneath it in a profile of `PROFILE_TEMPLATES`, or beneath an app's patch file over the web profile. That removed ten recorded keys that were never dropped: `sdk-minimal` sits under no other bundle.
- **The remaining keys were reviewed.** web-app restates `system-prompt.persona` and the desktop restates `identity-user-aeven.brandUrl`. The hosted `memory-memos` warm-up keys, hosted `api-workspace-files.historyDir`, hosted `sandbox-policy.protectedRoots` and desktop `connection.trustedHosts` are deliberate and carry their reasons.

## Alternatives considered

- **Record produced files when a background job ends.** It covers one source and leaves files that only a reply names, and files made before the change, without a copy.
- **Copy only in conversations this device writes.** The first version did so and skipped the reported conversation, which the cloud had written last.
- **Carry the copy in the device's record of present files.** It needs no claim, but session sync publishes only attachments an event cites and the attachment route serves only those, so both would need a second path.
- **A new session event.** `tool/result-file` is already known to every build, cited by the attachment route, and followed by the live list.

## Consequences

`sandbox-policy.protectedRoots`, which base sets to the Host's stores, has never been in effect on the web, desktop or hosted compositions. On the web and desktop it stays off and is recorded as undecided: with the roots set, every full-access command on macOS runs inside Seatbelt, which stops commands that start a sandbox of their own. The cloud keeps no earlier file versions, because `historyDir` would be one folder outside every account's disk quota.

A copy is taken when the file is listed; a file a command is still writing is copied again once its version has changed and the conversation's list is derived again.

## Verification

`packages/host/artifacts/tests/copies.spec.ts` replays the reported case: a background command's film that only the reply names gains one copy on the device that holds it, a device without the file lists it with that copy, a changed file is copied again, and no copy is stored for a page, an oversized file, a file in the Aeven folder, or with copies turned off; a replica is claimed once no turn of it runs elsewhere, and a scan changes no more conversations than its limit. `scripts/verify-cordis-config.spec.ts` covers the stack rule.
