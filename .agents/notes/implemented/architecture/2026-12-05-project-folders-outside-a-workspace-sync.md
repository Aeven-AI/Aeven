# Agent Note: reads across an account's workspaces, and build output travels

Status: implemented

English | [中文](2026-12-05-project-folders-outside-a-workspace-sync.zh.md)

## Problem

On 2026-12-05 the owner asked a desktop conversation filed in the Aeven workspace for a Vite site and told it to build in `~/Projects/Nodejs/Aeven/workspace/the-dutch-bakery`. The agent moved there with `working_directory`. On chat.aeven.io the conversation's link to that folder's `index.html` opened nothing: `/api/workspace-file` answered `404` for every file of the folder, while files of the conversation's own workspace answered `200`.

Two gaps were measured that day.

- **The folder reached no other device.** Files travel in the account's Aeven folder or in a registered workspace. `working_directory` changes where a session works and leaves it in its workspace, so a folder outside both was on one computer only. [Paths another device recorded](2026-11-25-device-paths-resolve-to-local-copies.md) resolved only under the roots the conversation's own log recorded and inside the Aeven folder.
- **An app showed nowhere but on the computer that made it.** A Host without the project's packages shows an app from its last build ([hosted builds](../../proposed/feature/2026-12-03-hosted-apps-build-in-the-jail.md)), and file sync ignored `dist` and `build`. The app `shopify-offline`, inside the synced Aeven folder, opened its pane on the web and never drew: `dist/index.html` was `404` there.

## Decision

- **The folder becomes a hidden workspace of the account.** When a session this device wrote works in a folder that no workspace of its account and no account folder holds, `@aeven/working-directory` registers a hidden workspace (`WorkspaceRegistry.createHidden`) at the nearest folder upward that holds a `package.json` or a `.git`, else at the working directory: after `change`, when such a session is loaded, and when a reader of an idle session's files resolves its directory. `@aeven/host-artifacts` names the folder of each app its scan confirms a session made through `adoptFolder`. A hidden workspace syncs and is read like any other, and `@aeven/api-workspace-controller` leaves it out of every list it sends a client. The account document keeps it in a `hidden` map that builds from before 2026-12-05 never read, so those builds neither list it nor publish it as listed. Registering its directory through `create` lists it. The first version, shipped and removed on 2026-12-05, registered listed workspaces: each appeared in the sidebar of every device, which the owner rejected. The session stays filed where it is. The home directory and folders above it, a filesystem root, the temporary folder, and a folder containing a workspace or the account folder are never registered.
- **Each device states where it keeps each workspace.** The account's `workspaces/2` document gains a `directories` map with one key per workspace and device, written only by that device. `WorkspaceRegistry.locateRecordedPath` reads a path any device recorded as a workspace and the segments inside it.
- **Reads resolve through the account's workspaces.** `@aeven/api-workspace-files` reads a path inside another workspace of the account from this device's directory of that workspace, also when reads are confined, because the workspace is the account's own. A read that finds nothing asks for that workspace through the new `workspace/files-wanted` event and then waits for the file through `fs/pre-read`, within `arrivalWaitMs`.
- **A managed Host takes small folders unasked.** `workspace-file-sync` downloads a folder workspace of at most `managedPrefetchBytes` (100 MiB) without a session or a reader asking, so the files are on the Host while the desktop is off.
- **Build output travels.** The default file sync ignores no longer list `dist` and `build`. The web-apps skill tells an agent on a person's computer to build after each change, as `aeven-build` already does on a hosted Host.

## Alternatives considered

- **Move the session into the new workspace.** A conversation names files of several folders, so one root per session maps the earlier ones wrongly, and `enter` would let the model widen its own write root.
- **Ask the desktop for each file.** It fails while the desktop is off, which the owner ruled out, and session handoff has no request-and-response channel.
- **Record the workspace in the session log.** It covers only paths the session declared with `working_directory`; a file written by an absolute path into a registered workspace would stay unmapped.
- **Put directories in each workspace's record.** A record is one value where the later write wins, so two devices binding a folder would overwrite each other.
- **Sync build output only for app projects.** Syncthing's ignore list is one list of name patterns per folder, and an app lies at any depth of the Aeven folder; a per-project exception would have to be recomputed on every folder change.

## Consequences

A folder a conversation works in outside its workspace travels to every device and appears in no sidebar. A device running a build from before hidden workspaces receives no such folder. Every folder workspace of at most 100 MiB is copied to the hosted Host, within the account's quota. `dist` and `build` folders of every synced folder now travel, and two desktops that both build one project produce two versions of the built files. A project made inside a repository workspace still travels through Git without its ignored build output, which remains open. A Host with dev servers shows the last build of a project whose folder holds no `node_modules`, such as an app another device made. A Start app that renders only on the server has no build a Host can show.

## Verification

`aeven-folder.spec.ts` covers a read from another workspace of the account, with and without confined reads, and a read that first brings that workspace.
