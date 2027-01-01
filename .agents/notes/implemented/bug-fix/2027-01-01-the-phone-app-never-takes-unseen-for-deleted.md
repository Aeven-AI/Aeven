# Agent Note: The phone app never takes unseen for deleted

Status: implemented

English | [中文](2027-01-01-the-phone-app-never-takes-unseen-for-deleted.zh.md)

## Problem

Two audits of [`mobile/`](../../../../mobile/README.md) named defects found by reading its code. Each was fixed or disproved; [`mobile/BUGS.md`](../../../../mobile/BUGS.md) lists them with what was seen in the running app. Checking them found two more: the workspace mirror deleted the phone's copies of files in a folder with more than 2,000 entries, because the Host lists such a folder only in part, and the iPhone terminal ignored Paste. The defects that led to a decision are these:

- All accounts of one phone shared one folder of workspaces.
- Release APKs were signed with React Native's debug key, which is public, so anyone could sign an update that installs over them.
- `tsc --noEmit` reported 377 errors about modules only Metro resolves, so nobody read its result.
- A switch of the appearance restyled every mounted element at once, and each word of a streamed reply stayed a text run of its own.

## Decision

- **A listing that was cut off proves nothing.** The mirror records a folder whose listing is `truncated` as partial. What is missing from it is neither deleted nor overwritten on either side, and the pass reports it as failed. A file is deleted or replaced on the phone only while it still has the state the pass saw.
- **Workspaces belong to the signed-in account.** At sign-out they move, with their contents, from the Files app to a hidden folder of that account, and its next sign-in brings them back. Folders from before this change wait out of sight until an account that has their workspace signs in.
- **The release key stays outside the repository.** Gradle reads it through `AEVEN_ANDROID_SIGNING_FILE`, and a path that names no file stops the build. Without the variable a release build keeps the debug key, which measuring on one's own device needs. The app's data is left out of Android backups, because it contains the sign-in.
- **`npm run typecheck` gives the compiler the names Metro resolves** and fails on errors inside `mobile/` only. The repository's typecheck decides on the packages.
- **Work follows what is on screen.** An appearance switch restyles what is in the window first and the rest within half a second. A streamed word joins the text around it once its fade ends. Scroll to end travels the whole way: the rows it ends on mount first, then the ones next ahead of the reader, and it takes longer the more screens have to mount, up to four seconds.
- **One finger leads a pull.** A second finger does not take over, and with both sidebars open the direction of the finger chooses which one moves.

Reanimated is pinned to 4.7.1, the version the native modules were checked with.

## Alternatives considered

**Reading a long folder in pages** would mirror all of it, but needs a Host change, and phones also talk to older Hosts. **Deleting the folders at sign-out** loses files that were never copied to the cloud. **Failing every release build without a key** would stop measurements on test devices, which need release builds. **Keeping the debug key until Google Play** leaves every downloaded APK open to replacement.

## Consequences

A folder of more than 2,000 entries is not kept in step; its files are still read from the Host. Installed APKs carry the debug key, so they must be removed once before an APK with the new key installs, and losing that key ends updates for every installation. `mobile/` has no automated tests: the mirror's behavior was checked with a script outside the repository that fails on the former code, and the rest in the Android emulator and the iPhone simulator. Purchases, interrupted iPhone recordings, camera clips with sound, and two accounts on one phone have not been seen on a device.
