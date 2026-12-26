---
description: "Send a copy of a workspace folder to another person, transfer it with its apps, or share it to work on together: the projectOffer Remote encrypts the folder on this device, offers it through the Aeven API, and lists the account's notifications."
kind: "package-reference"
---

# @aeven/host-project-offer

English | [中文](README.zh.md)

## Summary

`@aeven/host-project-offer` sends a copy of one of the signed-in user's folder workspaces to an email address, and lets the person it is addressed to accept or decline it. The Host encrypts the folder on this device with a random content key and uploads only ciphertext to the Aeven API's `/api/offers` routes with the user's own `AEVEN_TOKEN`. The content key is kept in the sender's synced document `project-offer/keys`, and is sealed to the recipient's public key as soon as the recipient has one: at once when the recipient already uses Æven, otherwise by whichever of the sender's devices is on after the recipient signs up. Each account's X25519 key pair is derived from its account key, so every device of an account has the same pair, with or without a passkey. Accepting downloads and decrypts the copy into a new folder under the Aeven folder's `Projects` folder and registers it as a workspace. A transfer travels the same way and also moves the app sites and databases of the apps in the folder to the recipient's account when the recipient accepts; the sender's workspace then goes to the Trash. The same Remote lists the account's notifications: offers it received, and the answers to offers it sent. Working together shares a folder workspace as a project on the Aeven API's `/api/projects` routes, which keep its members and their roles (`owner`, `admin`, `member`), every member able to talk and work in the project; invitations travel as offers of kind `invite`, and the Aeven API mails both people. The project's documents sync under a random project key that the server stores only sealed to each member's public key, and each member's device joins the project's sync scope with it.

## Table of Contents

- [Use this package](#use-this-package)
- [Understand the implementation](#understand-the-implementation)
- [Model Experience](#model-experience)
- [Known Limitations and Deferred Work](#known-limitations-and-deferred-work)
- [Dev Note](#dev-note)

-----

<a id="use-this-package"></a>
## Use this package

The `avn-web-app` bundle mounts it with `apiUrl` from `AEVEN_API_URL`. It needs `credentials`, `identityUsers`, `workspaceRegistry`, and `sync`; `aevenFolder` is read when present, and accepting a copy or an invitation is refused as `unavailable` without it; `fileSync`, when present, names the device's peer id that shared projects list. `sessionPersistence` and `llm` let a copy carry its project brief and chat transcripts, `attachments` their pictures, and `sessionController`, `agents` and `sessionTitle` start the first chat of an accepted copy; without them the copy goes without these.

### Configuration

| Field | Default | Effect |
| --- | --- | --- |
| `apiUrl` | required | Aeven API origin that stores offers; HTTPS, or HTTP on loopback. |
| `appUrl` | required | Address the offer mail links to; the API must list its origin in `offers.linkOrigins`. |
| `credentialRef` | `AEVEN_TOKEN` | Credential holding each user's Aeven access token. |
| `timeoutMs` | `60000` | Budget for one API call that carries no blob. |
| `blobTimeoutMs` | `600000` | Budget for one blob upload or download. |
| `excludes` | `.git`, `node_modules`, `.venv`, build caches, Syncthing's `.stfolder`, `.stversions` and `.stignore`, and similar | File and folder names a copy leaves out wherever they appear. File sync's conflict copies are always left out. |
| `chunkBytes` | `33554432` | Largest plaintext chunk of one blob; with its encryption overhead it must fit the API's `offers.maxBlobBytes`. |
| `maxBytes` | `2147483648` | Largest project a copy carries; at most the API's `offers.maxBundleBytes`. |
| `folder` | `Projects` | Folder under the recipient's Aeven folder that accepted copies are placed in. |
| `chatFolder` | `Shared chats` | Folder under each member's Aeven folder that holds the folder of every chat shared on its own. |
| `scratchPath` | `<avn home>/project-offer/scratch` | Folder the encrypted blobs are written to while a copy is sent. |
| `siteLinkIntervalMs` | `600000` | Shortest time between two scans of a shared project's folder for the account's app sites to link; sharing scans at once. |
| `projectConcurrency` | `4` | Most shared projects one read of an account's projects works on at once, and most members of one project its key is sealed to at once. |
| `knownPath` | `<avn home>/project-offer/projects` | Folder holding, per account, the members and roles of its shared projects as this Host last read them. |
| `briefInputBytes` | `60000` | Most UTF-8 bytes of chat text a project brief is written from; the newest chats and messages are kept. |
| `briefMaxTokens` | `2000` | Most tokens the model writes for one project brief. |
| `briefTimeoutMs` | `120000` | Budget for writing one project brief; past it the copy goes with the brief its folder holds. |
| `briefRoute` | none | `{ provider, model }` the brief is written with; absent, the route of the project's newest chat that made a model request. |

### Remote methods

| Method | Request | Value |
| --- | --- | --- |
| `sendCopy` | `{ workspaceId, email, chats? }`; `chats` names the workspace's chats whose transcripts the copy carries | `{ offerId, mailed }`; `mailed` is false when the API did not send the mail |
| `transfer` | `{ workspaceId, email, chats? }`, as `sendCopy`, for a workspace not shared (a shared one is refused with `not-allowed`), or `{ workspaceId, memberId }` for a shared workspace the caller owns | `{ offerId, mailed }`, as `sendCopy` |
| `notifications` | none | `{ items, unread }`: each item has `id`, `kind` (`offer`, `accepted`, `declined`, `mention`), `at`, `read`, `from` and `title`; an offer's item also has `offerId`, `offerKind` (`copy`, `transfer`, `invite`), and for an invitation `projectKind` (`workspace`, `chat`); a mention's item has the chat's `sessionId` and `projectId` |
| `markRead` | `{ ids }` | The notifications after marking |
| `accept` | `{ offerId }` | `{ workspaceId, sessionId? }` of the new workspace and the first chat started in it, or `{ projectId }` of the project an invitation joined or a transfer of a shared project handed over |
| `decline` | `{ offerId }` | `{ declined: true }` |
| `share` | `{ workspaceId }` | `{ projectId }`; a workspace shared before answers its project; a Git work tree is refused with `not-allowed`, since file sync leaves it to Git sync, which reaches only the account's own devices |
| `shareChat` | `{ sessionId, title }` | `{ projectId, sessionId }`: the chat's project and the id the chat has after moving into it; a chat shared before answers its project and its own id |
| `chatSharing` | `{ sessionId }` | `{ shareable, projectId }`: whether the caller may open Share chat for the chat, and its project once shared |
| `chatMembers` | `{ sessionId }` | `{ self, members }`: the members of the chat's shared project with their names, for the `@` menu; `self` is null and `members` empty for a chat of no project the caller is in |
| `invite` | `{ projectId, email, role }` | `{ offerId, mailed }`; `role` is `admin` or `member` |
| `projects` | none | `{ projects }`: each has `projectId`, `kind` (`workspace`, `chat`), `title`, `workspaceId`, the caller's `role` and member id `self`, `members` (`userId`, `name`, `role`), `invites` (`offerId`, `email`, `role`; pending invitations, listed to the owner and admins only), `sessionId` (a shared chat's session here, null until it arrived), and `syncing` |
| `setRole` | `{ projectId, userId, role }` | The projects after the change |
| `removeMember` | `{ projectId, userId }` | The projects after the change; naming the caller leaves the project |
| `cancelInvite` | `{ offerId }` | The projects after the invitation is cancelled; the server lets the project's owner cancel any of its invitations, an admin an invitation to be a member, and the sender its own |

Every method answers `{ ok: true, value }` or `{ ok: false, error: { code } }`, where `code` is `signed-out`, `locked`, `workspace-not-found`, `invalid-email`, `too-large`, `limit`, `offer-not-found`, `waiting-for-sender`, `database-limit`, `not-allowed`, `already-member`, `project-not-found`, `session-not-found`, `busy`, or `unavailable`. `session-not-found` means the chat is not one the caller may share; `busy` means the chat runs a turn, so it is shared once the turn ends; `locked` means this device cannot read the account key yet; `waiting-for-sender` means no device of the sender has sealed the content key to the recipient yet; `database-limit` means accepting a transfer would give the recipient more app databases than an account may hold; `not-allowed` means the caller's role does not allow the invitation or change, which the server decides: the owner manages admins and members, an admin manages members, and the owner cannot leave; it also refuses a `transfer` by email of a workspace linked to a shared project, whose folder and apps belong to all its members (a copy of it still goes), and a `transfer` to a member by anyone but the project's owner, to an account that is no longer a member, or accepted after the sender stopped owning the project.

-----

<a id="understand-the-implementation"></a>
## Understand the implementation

<details>
<summary>Implementation internals — click to expand</summary>

### The bundle

The folder is walked without following links and without the `excludes` names or the `.aeven-workspace` marker, which names the sender's workspace. Each listed file is opened with `openInside`, so one replaced by a link out of the folder since the listing refuses the copy. Every file is cut into chunks of at most `chunkBytes`; each chunk is sealed with AES-256-GCM under the content key and named by the SHA-256 of its ciphertext, so the API can check an upload without reading it. The manifest lists each file's path, size, executable bit, and chunk names, and is itself sealed as one more blob. A path that leaves the folder or holds a segment no system accepts is refused on both sides; the recipient writes each file with exclusive creation into a folder that did not exist.

### Apps in the folder

An `.env` (or `.env.<name>`) that holds a `VITE_AEVEN_` line, or an `EXPO_PUBLIC_AEVEN_` line with a value of its own, belongs to an app on Æven's cloud backend. The copy carries that file without those lines and leaves out the `dist` folder beside it, whose build holds the same database address, so the copied app never reaches the sender's database; the recipient's Æven builds the app again. When its `VITE_AEVEN_DB_KEY` names a database of the sender's, the Aeven API's `/api/app-databases/copies/<reference>` route answers the database's structure without rows, the names of its functions and secrets, and the times functions run by themselves, and the copy carries them as `.aeven/copy/structure.sql` and `.aeven/copy/app.json` in the app's folder ([`src/app-copy.ts`](src/app-copy.ts)). The functions' bundles already sit in the folder under `.aeven/functions/`. The recipient's Æven sets the copy up from these files as the web-apps skill's `database/backend.md` says: a new database, the structure, the functions, and the secrets the recipient gives; no function of a copy runs by itself until the recipient agrees. Policies and functions of the structure that name the sender's account name whoever runs it in the copy instead. A reference of another account's database gets no copy files, and while the API cannot answer for app databases the send fails as `unavailable`.

A transfer keeps an app's `.env` when its `VITE_AEVEN_DB_KEY` names a database of the sender's: `/api/app-databases/sites/<reference>` answers the site that holds it, the offer names that site, and the app's folder gets `.aeven/transfer/app.json` with the site's name and the secret names. Accepting first moves the named sites and their databases to the recipient, which clears the secrets' values, then registers the folder as a workspace; a refused accept, such as `database-limit`, removes the imported folder and leaves the offer pending. The recipient's Æven takes the site over with `app_database` action `adopt`, as the web-apps skill says. An `.env` naming any other database loses those lines and its `dist` folder, as in a copy. When the sender's Host next reads its notifications and finds the transfer accepted, it moves the workspace the offer was made from to the Trash and records the offer under `retired` in `project-offer/keys`, so a workspace the sender restores stays. A device that still receives the account's history waits for it first, since that record may be on its way.

The owner of a shared workspace transfers it to one of its members with `transfer` and a `memberId`. Nothing is uploaded, since every member's Host already holds the project. When the member accepts, the Aeven API moves the owner's app sites linked to the project, with their databases and their secret values, to the member, makes the member the owner and the former owner an admin; the member's workspace stays the one it syncs, and the former owner keeps its workspace, which the answer's notification names no workspace for. The former owner may then leave the project like any member, and keeps its folder, which it shared itself. Each project `projects` lists carries `linkedWorkspaceId`, the caller's own workspace on this Host that the project is linked to, which stays right after the project changes owners, while `workspaceId` keeps naming the workspace the project was made from; `share` answers a workspace already linked to a project with that project.

### Keys

The account's key pair comes from `ctx.sync.secret(owner, 'project-offer/x25519')`, which is readable on every device that holds the account key. The content key is sealed with an X25519 sealed box labelled `aeven-offer/content-key`, so a box sealed for another purpose never opens as an offer key. Reading notifications publishes the account's public key when the API lacks it and seals the account's own pending offers to recipients who published a key since; a seal the API refuses because the recipient's key changed is tried again on the next read.

### Working together

`share` creates a 32-byte project key, seals it to the owner's own public key under the label `aeven-project/key`, and records the project with the key's id (`keyIdOf`, the id the sync relay compares). `projects`, `setRole`, `removeMember`, `cancelInvite`, `accept` of an invitation, and every `notifications` read list the caller's projects; for each project whose sealed key opens with the caller's key pair and matches the project's key id, the Host seals the key to every member the server names in `unsealed` and calls `ctx.sync.joinProject(projectId, owner, key)`, and it calls `ctx.sync.leaveProject` for each project this Host joined for the caller that is no longer listed, which deletes the device's copy once no member on the Host syncs it. A new member therefore syncs once any device of a member holding the key has read the list after the new member published a public key. The owner's or an admin's Host also seals the key to each pending invitation whose invited account has a public key, so that account reads the project the moment it accepts; and a `sync/projects` event, which the relay sends when an account of a project still lacks the key, has every connected member's Host read the list.

The service registers the roles of every project's members, as the last list read of any member on this device gave them, with `IdentityUsers.registerProjectRoles`, and answers `workspace/shared-project` with the project each account's linked workspaces belong to, so sessions created there are the project's. It also registers each listed member's name and picture with `IdentityUsers.registerProfiles`, so a shared chat names who sent each message. Each list read is kept in `knownPath`, one file per account replaced whole, and before it serves any request, a starting Host takes the roles and profiles from these files, so members reach their project's chats from the first request after a restart. It takes the reads oldest first, as live reads would: the newest read listing a project names its members, and an account's read that no longer lists a project drops that account from it. The Host reads each account's projects again once its sync is online, and reads of one account run one at a time: a read asked for while one runs waits for it and shares the one read that follows. A member removed from a project loses its role at the next list read of any member on the device. Each account also keeps the role it held in each project at its own last read, which no other account's read changes and which a starting Host takes from that account's `knownPath` file, so the member's own next read finds the project it left even when an owner's read came first. The member's copy then goes: the project's chats are taken out of its workspace and stay the other members', its private chats there move to its Chats with `session.move` as that member on the device that writes them (archived with the workspace where the move is refused), and the workspace is deleted, with the folder accepting the invitation made under its Aeven folder.

For each joined project the Host lists this device's file-sync peer id (`ctx.fileSync.peerId()`, when the Host has file sync) with `PUT /api/projects/:id/peers`. It also writes the listed members' roles into the project's `project/members` document and the listed devices into its `file-sync/peers` document, dropping devices of members no longer listed; it does so after each list read and on `sync/project-status`, once the scope holds the key. A list read works on up to `projectConcurrency` projects at once, so one slow project does not hold up the others. The Host also scans the account's folder of each project for the `.env` files of its apps, at once on `share` and then at most once per `siteLinkIntervalMs`, and links each app site the account owns to the project with `PUT /api/projects/:id/sites/:siteId`; the Aeven API then lets the project's owner, admins and members work on the site and its database as the site's owner does, while the site's owner is a member. The account's `workspace/shared-projects` document links each project to a workspace: `share` links the owner's workspace with the project's scope, and accepting an invitation creates an empty folder workspace under the Aeven folder's `Projects` folder, in the first folder of the project's name (`name`, `name 2`, …) that is missing or empty and held by no workspace of the account, so a rejoin takes again the folder an earlier membership left, and links it with the project id only, before any device holds the key and before file sync sees the workspace, which would otherwise write a marker of the member's own into the project's folder; a later list read adds the scope a device joined and drops the links of projects the account is no longer in. The folder is created and linked before the Host answers the invitation, so no list read, of the new member or of another member, learns the membership before the folder that shows the project's chats; a failed answer removes the link, the workspace, and a folder it made. An account's list reads and an accept's link and answer run one at a time, so a read cannot drop the link of a project the Aeven API does not list for the account yet. Each change of a workspace's link or of its project's roles emits `workspace/sharing` with the accounts whose reach changed: every member of either project when the link changed, otherwise each member given, changed, or taken out of a role. Accepting an invitation is refused with `unavailable` and leaves it pending on a Host without an Aeven folder or while the account's documents are not ready.

`shareChat` shares one chat. A chat of the caller's in a shared workspace that is not the project's chat yet becomes one in place: `sessionController.move({ shared: true })` into its own workspace copies the whole log under a new id with the workspace's project. Any other chat of the caller's outside managed built-in workspaces is shared without a workspace, and a chat already shared answers its project. For a chat shared without a workspace it creates a hidden folder workspace under `chatFolder`, a project of kind `chat` named by the title, joins and links it as `share` does, and moves the chat into the workspace with `sessionController.move({ shared: true })`, so the copy carries the project and a new id. A failure at any step unlinks the workspace, leaves and discards the project (`DELETE /api/projects/:id`, which servers/node allows while the owner is its only member), and removes the workspace and its folder; a chat that runs a turn answers `busy`. Accepting an invitation to a chat project creates the same hidden workspace under the member's `chatFolder`, and the workspace feed shows the chats of projects linked to hidden workspaces under the built-in Chats workspace. `chatSharing` answers `shareable` for the chat's owner before sharing and for every member of the chat's project after it; the Members dialog leaves role changes and invitations to the owner and admins. Inviting a member of the project to one of its chats answers `already-member`, which the dialog takes as done, since a member reads every chat of the project.

When the device that writes a shared project's chat logs a message a member wrote, either a call to Æven or a message to the other members, the service finds the members it mentions: each whose name, as the project's member list gives it, follows an `@` as a word of its own, case ignored, other than the writer (`mentionedMembers`). It reports them with the chat's id and title to `POST /api/projects/:id/mentions` under the writer's credential, and the Aeven API stores a notification for each and pushes it to their devices. A replica of another device's chat and a resent message report nothing. Notifications are read with `include=mention`, which older Hosts do not send, so the API lists mentions only to a Host that knows the kind.

### Brief, chat transcripts, and the first chat

Before a copy or a transfer by email is bundled, the Host reads the workspace's chats that the sender may reach, newest first, and has the model write `PROJECT-BRIEF.md` into the sender's folder ([`src/brief.ts`](src/brief.ts)): what the project is, how it was built and is run, its decisions and open points, in the chats' language, from at most `briefInputBytes` of their newest messages. The call runs on `briefRoute`, else the newest chat's route, with purpose `project-brief` on the sender's credit; a failed or late call leaves the brief the folder holds, and the copy goes all the same. The brief replaces the file whole, so neither the copy nor the project's sync ever reads a partly written one. The sender keeps the file and may edit it; the next send writes it again. A send is refused with `unavailable` while the workspace's files sync, have conflicts, or are paused, or once it moved or changed owner, checked again before the bundle, the upload and the mail; a file that changes while the bundle reads it refuses the send too. Each chat named in `chats` travels as `Chats from <name>/<chat title>/transcript.md`, people's messages and Æven's replies without reasoning, tool calls or plugin context, with each picture beside it ([`src/chats.ts`](src/chats.ts)); a named chat that is not one of the workspace's refuses the send with `session-not-found`. Transcripts and the brief hold only what the sender reads in each chat: in a shared project's chat no history before the sender joined while earlier history is hidden, no message deleted or replaced by a removal notice, and each edited message as last edited. A picture the attachment store no longer holds is left out with its link, and the chat still travels. Accepting reads the sender's name from the notification, imports the files into a new folder, registers its workspace, and only then answers the offer, so a lost answer after a committed transfer keeps the files; an answer the API refuses removes the workspace and its folder. A second accept of the same offer while one runs waits for it. Accepting then creates a chat in the new workspace, appends `project-offer/received` with the copy's app pages and documents for Created, names the chat after the project, and sends a plugin notice from which Æven introduces the project on the recipient's credit and offers to set its app up; publishing stays the recipient's decision. A chat that cannot start leaves the accepted copy as it is.

### Source map

| File | Role |
| --- | --- |
| [`src/index.ts`](src/index.ts) | `ProjectOfferService`: config, the `projectOffer` Remote, keys and sealing |
| [`src/bundle.ts`](src/bundle.ts) | Builds the encrypted bundle from a folder, with replaced and added files, and imports one into a new folder |
| [`src/app-copy.ts`](src/app-copy.ts) | Finds an app's database reference in its `.env`, strips the database lines, and names the copy and transfer files |
| [`src/mentions.ts`](src/mentions.ts) | Finds the members a message of a shared chat mentions by `@` and their name |
| [`src/chats.ts`](src/chats.ts) | Reads the messages a person sees in a chat log, writes a chat's transcript, and the text a brief is written from |
| [`src/brief.ts`](src/brief.ts) | Writes `PROJECT-BRIEF.md` with one model call |
| [`src/api.ts`](src/api.ts) | `/api/offers`, `/api/projects`, `/api/account-key`, `/api/notifications`, and `/api/app-databases/copies` client and the mapping of API refusals to failure codes |
| [`src/types.ts`](src/types.ts) | Remote request, value, and failure types |
| — | No runtime invariant companion is published; offers live only on the Aeven API, so the Host holds no second observation to check. |

</details>

-----

<a id="model-experience"></a>
## Model Experience

### First chat of a received copy

#### What the model sees

One plugin notice opens the chat: who sent the copy of which project, that its files are the chat's folder, to read `PROJECT-BRIEF.md` first and where the chat transcripts are when the copy carries them, to introduce the project in a few sentences, and, when the copy holds an app, to offer to set up its database and preview while publishing stays the person's decision. `project-offer/received` is log-only and never reaches a request.

#### Token effect

One short user-role notice is retained in the new chat until ordinary compaction replaces or removes that history.

#### KV Cache effect

The notice begins a new chat, so it establishes rather than invalidates that chat's reusable request prefix.

### Project brief

#### What the model sees

A separate request outside any Session: a fixed system prompt asking for `PROJECT-BRIEF.md`, and one user message holding the project's chats, newest first, as `Author: text` lines under `## Chat: <title>` headings, at most `briefInputBytes`.

#### Token effect

Each send costs one request of up to `briefInputBytes` of chat text plus at most `briefMaxTokens` of output; no chat's history grows.

#### KV Cache effect

None; the request shares no prefix with any chat.

## Known Limitations and Deferred Work

<a id="known-limitations-and-deferred-work"></a>

- **A shared chat changes id once**: sharing a chat on its own moves it into its project, which gives it a new id, so an address of the chat from before it was shared no longer opens it ([project sharing note](../../../.agents/notes/proposed/feature/2026-12-11-give-copy-and-share-projects.md)).
- **Only apps with a database are co-owned**: a site is found by the database reference its app's `.env` holds, so a site without a database stays its owner's alone.
- **Removed while off**: a Host that was off when its member was removed keeps its copy of the project's documents on disk, because it never joined the scope again to leave it.
- **Folder and apps only**: a copy carries the workspace folder and each app's database structure and function list; a transfer also moves the apps' sites and databases. The workspace's conversations and secret values never move, and an app whose `.env` names no database keeps no site in a transfer.
- **Waiting for a member**: an account that joins before any member's Host sealed it the key sees the project only once one of those Hosts is online.

<a id="dev-note"></a>
### Dev Note

<details>
<summary>Working context for maintainers — click to expand</summary>

None.

</details>
