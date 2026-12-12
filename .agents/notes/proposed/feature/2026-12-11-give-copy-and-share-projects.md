# Agent Note: Copy, transfer and share a project with another person

Status: proposed

English | [中文](2026-12-11-give-copy-and-share-projects.zh.md)

## Problem

A user can ask Æven to build an app, a site or a document for someone else, but the result stays in the builder's account. Every durable record has exactly one owner account: a workspace carries one `owner` ([`types.ts:262`](../../../../packages/workspace/workspace/src/types.ts)), a session header carries one `owner`, and reachability is the strict equality in `IdentityUsers.mayAccess` ([`index.ts:121`](../../../../packages/identity/user/src/index.ts)). On pink, an app site's name, published copy, Postgres database and functions belong to the one `userId` on its `AppSite` row in servers/node; `AppSiteInvite` lets an address open a site but not change it.

So the builder cannot give the project away, cannot give the other person their own copy, and cannot work on it with them. The [artifacts, sharing and apps proposal](2026-11-24-artifacts-sharing-and-apps.md) plans co-editing of one artifact in its last phase, and the [multi-participant sessions proposal](../architecture/2026-09-30-multi-participant-sessions.md) plans one chat with several people; neither covers a whole project, which is a folder plus an app site, its database and its functions.

## Proposal

A project (a folder workspace, with the app site it serves when it has one) gets three actions, all addressed to an email address:

- **Send a copy:** the other person gets an independent copy; the sender keeps theirs.
- **Transfer:** the other person becomes the owner; the sender loses access.
- **Work together:** both people are members of one shared project, with its files, its app and its chats.

The user decided on 2026-12-11 to build all three, in that order. Copy and transfer share one offer pipeline; working together adds membership. Every invitation and offer reaches the recipient as a notification in the avatar menu.

### What moves with a project

| Part | Copy | Transfer | Work together |
|---|---|---|---|
| Folder files | Snapshot at send time | Moved | Shared, synced to every member's devices |
| App address (`*.aeven.app`) | New name | Same name | Same name |
| App database | Same tables, no rows | Same tables and rows | Shared |
| Uploaded app files, signed-up app users | Not copied | Kept | Shared |
| Function code | Copied | Kept | Shared |
| Function secret values | Not copied | Cleared | Shared, write-only for every member |
| Chats | Not copied | Stay with the sender, then go to Trash | Shared chats of the project |
| Personal memory | Never | Never | Project memory; personal memory only through a switch, off by default |
| Credentials and connectors | Never | Never | Each member's own |

Chats and memory stay behind on a copy or transfer because they hold the sender's personal context. Instead, the bundle carries a short project brief file in the folder, written by the sender's Æven, which [`project-context`](../../../../packages/context/project-context/README.md) already quotes into a new session, so the recipient's Æven knows the project from its first turn. A copy starts with empty tables so that an app's sign-ups, bookings and orders never reach a second owner; the user chose this on 2026-12-11.

### Offers

servers/node holds one `ProjectOffer` record per pending copy or transfer: the sender's `userId`, the kind, the recipient's lowercase address, the source workspace id and site id, and the bundle's manifest. Like `AppSiteInvite`, an address with no account is accepted as it is, and the offer appears once someone registers and verifies it. Every route takes the caller's id from the authenticated session, never from a body.

An offer does not expire: it stays until the recipient accepts or declines it or the sender cancels it, as the user decided on 2026-12-11. Because bundles are kept for as long as offers live, the number of pending offers per sender is a validated servers/node setting, and the blobs of a cancelled or declined offer are removed by the blob sweep site publishing already runs.

The sender's Host builds the bundle on the sender's device: it encrypts every file of the folder with the offer's content key and uploads the ciphertext, stored content-addressed by the ciphertext's SHA-256 in a blob store beside the one site publishing uses. A bundle for an app also carries the database schema the sender's Host reads through its owner routes and the functions' code. The bundle is frozen at send time; later edits do not change an offer. On accept, the recipient's Host downloads and decrypts the bundle into their Æven folder and registers a folder workspace owned by the recipient; workspace and folder sync carry it to their other devices.

### Send a copy

The recipient's Host claims a new site name for the copy and replays the schema from the bundle, with no rows, into a new app database through the existing owner routes. The schema includes row policies and the `aeven.*` live and mail settings; the source's studio address is not copied, and owner mail goes to the new owner. Functions are redeployed from the bundle, and the secret names they use are listed on the accept screen as missing until the recipient sets their own values.

### Transfer

On accept, servers/node moves the app in one step: `AppSite.userId`, the app database row, its functions and its invites change to the recipient; the address, rows, uploads and app sign-ins stay as they are. Function secret values are cleared, because they are the sender's credentials, and the recipient sets their own. Cloud and database charges move to the recipient's credit from then on. The sender's workspace goes to the [Trash](../../implemented/feature/2026-12-09-trash-for-conversations-and-workspaces.md) once the transfer completes, so it can be restored for 14 days but no longer reaches the site. Transferring a shared project to one of its members is a role change, not an offer.

### Work together: a shared workspace with shared chats

The unit of sharing is the workspace, and the chats inside it are shared. Inviting someone to one chat would leave them out of the next chat and out of the files and app the chat works on; a shared workspace appears in every member's sidebar with all its chats, as the sidebar already groups chats under workspaces. One chat can also be shared on its own, as the next section describes; the two invitations are separate.

**Membership.** A shared project has one membership record: the owner and members, each with a role: `admin` or `member`. The owner invites, changes and removes admins and members; an admin does the same for members, as the user asked on 2026-12-11; servers/node enforces both. Every member can talk and work in the project: there is no read-only role, as the user decided on 2026-12-11. It is the same record type as the per-artifact membership in the artifacts proposal's Phase 7 and P1 of the multi-participant sessions proposal, with one fail-closed check: an empty or missing membership admits nobody, and a non-member gets the same answer as for a project that does not exist. The record lives in a project sync document on the relay that devices of every member account join, not on the workspace record, which travels in one account's document. Sessions in a shared project keep the creating account in their header's `owner`; reachability for them checks project membership instead of `owner === caller`.

**Files.** The folder travels as one `ctx.fileSync` folder shared with the devices of every member through the folder's `peers` list, using peer ids from the project sync document.

**App.** Owner checks in servers/node (`SiteService.owned`, the app database and function services) become membership checks with a role: every member can publish, migrate and deploy; secret values stay write-only for everyone and readable to nobody.

**Where turns run.** A turn in a shared chat runs in Aeven Cloud by default, in a jail rooted at the project's own folder on pink (`<accountsRoot>/../projects/<project id>`), never in a member's account jail. A member's command can then read the project's files and nothing else of any member's account.

**Model per turn.** Each member picks the model for the turns they start; the selection travels with their message instead of being one setting of the chat. The Host already snapshots a session's selection at the next prompt-assembly boundary, so a selection per message changes only where it is stored. A model only a desktop serves, such as a Claude or Copilot subscription, runs that turn on the starting member's own desktop: the session controller already moves a conversation's home to the desktop that publishes the route (`moveToModelDesktop` in [`commands.ts`](../../../../packages/api/session-controller/src/commands.ts)), and for a shared chat the home returns to Aeven Cloud when the turn ends. The starting member's desktop must be on, as for their own chats today, and it uses their subscription. Another member's turn never runs on that desktop.

**A desktop turn sees only the project.** On a member's own computer, `avn-sandbox-local` limits writes but leaves the whole disk readable. A shared chat's turn on a desktop therefore runs under a new sandbox mode that also limits reads to the project folder and the system paths commands need, so a request planted by another member earlier in the chat cannot read the rest of that computer. The mode is new work in each local sandbox profile: Seatbelt on macOS, bwrap on Linux and the Windows provider.

**Shared chats.** These answer P0 of the multi-participant sessions proposal for shared projects:

- Every member sees every shared chat of the project and can type in it.
- A member can also work on the project privately, as the user asked on 2026-12-11: a new chat in a shared project is either shared or private. A private chat is stored in that member's own account like any of their chats, and no other member sees it or its approvals. Its turns work on the project's files and recall from the project memory as well as the member's own, so its results reach the other members through the files, not the conversation; what it learns goes only into the member's personal memory. The files it writes sync to every member like any file in the folder, as the user confirmed on 2026-12-11, and on a desktop it gets a shared chat's ceiling and read limit, since it runs files other members wrote.
- A human message names its author through a new session event, so the transcript and the model show who said what.
- In the chat, another member's message shows that member's profile picture and name and sits on the left side, while the reader's own messages stay on the right, as the user asked on 2026-12-11.
- A shared chat is a group chat, as the user asked on 2026-12-11: Æven answers only a message that calls it with `@aeven`, `@Æven` or `@æven`, which then queues or steers as today. Any other message reaches every member at once, also while a turn runs, without changing that turn; Æven reads the members' messages in front of the next call. Its author edits or deletes such a message in place, and nothing reruns.
- Calls queue in arrival order on the existing Inbox; any member can stop a running turn; only a message's author can edit it.
- The owner and admins can remove any member's message from a chat; the removal is a session event naming who removed it, and the message leaves the transcript and later model requests for every member.
- The member whose message started a turn pays for it, as the user decided on 2026-12-11, answers its approvals, and lends it their connectors; their results are visible to every member.
- Æven reads and writes a project memory in every shared chat: one more SQLite scope beside the per-account files on pink.
- Personal memory stays out by default. A switch in Settings, Memory, off by default, lets a member's own memory join the turns that member starts in shared chats; what Æven recalls from it then shows in the shared chat, and nothing from a shared chat is learned into personal memory. The user asked for this switch on 2026-12-11.

**Shared chats on a member's desktop.** A member's desktop syncs a project's shared chats through one more session mirror per joined project scope, beside the account mirror: `@aeven/session-sync` starts it on `sync/project-status` and stops it on a `sync/project-left` event that `leaveProject` emits, erasing that desktop's copies of the project's chats. A session with `header.project` belongs to the project mirror and never to the account mirror, so each shared chat has one index entry, one stream and one lease holder; chats that creators' account mirrors already published move to the project index at their next publish. `SessionSync` routes every Host event and every `SessionHandoff` call by `header.project` before `header.owner`, so callers keep their `(owner, sessionId)` arguments, and a project chat's handoff events reach each member signed in on the device. A project index entry names no workspace: each device files a project chat into its own workspace linked to the project through `workspace/shared-project`, and holds it back while it has none. The project's devices document lists each device under the account device ids of the members signed in there, with whether it is always on; a member's model list is never published into a project. An input forwarded between devices names the member who sent it, the receiving Host runs it as that member and refuses it when that member is not signed in there, and Aeven Cloud takes every turn of a shared chat except the sending member's own desktop turn for a desktop-only model, which runs on that desktop (step 8). The member's session credentials that let the applying device make the turn's model requests never travel in the project's inbox, which every member's devices read: they wait in the sending member's own account scope under the entry's key, and the applying device, one that member is signed in on, attaches them when it applies the entry. A viewer's device only imports: it claims, publishes, adopts and records nothing. Deleting a shared chat is offered to the owner and admins only, and its tombstone in the project index erases every member's copy.

**History for members who join later.** Each shared chat has a setting, on by default, that lets a member who joins the project later read the chat's earlier history; the owner and admins switch it in the chat's ⋯ menu, as the user asked on 2026-12-11. The setting is a log-only `group/history` session event naming who changed it, so it never reaches a model request and Æven keeps the chat's whole history in its context. While it is off, `IdentityUsers.historyStart` gives a member their `joinedAt` from the project record, and `readableFrom` turns it into the first event logged at or after it; every Host read that returns chat content applies that bound in the operation itself: history pages and the follow snapshot, which report the hidden prefix as `hiddenThrough` so a reader with nothing readable yet still opens at the log's cursor; search, which ranks only readable matches; attachments, stored originals and images; the artifacts list, its per-member change push and preview pictures, including file texts rebuilt from the log; motion film reads; message shares and feedback; and saving a copy of a chat file. The chat's current state is not history and stays visible to every member, as a group's name is: its title, plan, reminders, token use and working folder, which the list and the follow snapshot fold from the whole log. The project's owner and the chat's creator always read the whole chat. A member who leaves and joins again gets the new join time. The bound holds in Host reads, not on disk: a member's desktop syncs the chat's whole log under the project key, because a desktop turn needs it, and its Host applies the same bound to every read it serves.

**Leaving and removal.** Removing a member takes effect at once on the server and relay; their devices stop syncing and delete their copy at the next sync. Messages they wrote stay in the project's chats, and so do the files their private chats wrote into the folder. Their private chats in the project's workspace move to their Chats. A copy they downloaded or exported earlier cannot be pulled back. The owner cannot leave without transferring ownership to a member first.

### A shared chat outside a shared workspace

A chat can be shared without sharing a workspace, as the user asked on 2026-12-11: the chat's ⋯ menu offers Share chat… to the chat's owner, and for a chat already shared to the project's owner and admins. It opens the Work together dialog titled Share chat. Inviting the first person makes a project of kind `chat`, named by the chat's title, with the same membership, roles, key, offers and mail as a workspace project; the mail and the Notifications entry say chat instead of workspace.

- The project gets its own folder, `Shared chats/<title>` under the owner's Aeven folder, in a hidden workspace linked to the project, so turns, files and the read-limited sandbox work as in a shared workspace without a new workspace in anyone's sidebar. Each member who accepts gets the same hidden workspace.
- The chat moves into that workspace with `session.move` and `shared: true`, which gives the copy the project in its header; the move gives the chat a new id, which the dialog opens. A failed share takes every step back: the link, the project on servers/node (`DELETE /api/projects/:id` while the owner is its only member), the workspace and its folder.
- Every member sees the chat under Chats, not under a workspace: the workspace feed folds the chats of projects linked to hidden workspaces into the built-in Chats workspace.
- A project's chat, in a shared workspace or on its own, moves to no other workspace: the Host refuses it (`shared-chat`), and the ⋯ menu omits Move to workspace for a chat the list marks `shared`.
- Removing a member, removing a message and history for members who join later work as in a shared workspace; a removed member's messages stay.

### End-to-end encryption

It works whether each person turned on zero-knowledge custody (the passkey) or not, and the two kinds of account work together without any difference in the flow. Every account already has a 32-byte account key, held by the relay or by the passkey ([`sync-vault`](../../../../packages/sync/sync-vault/README.md)). Each account gets an X25519 key pair derived from its account key and publishes the public half to servers/node.

- **Bundles.** A copy or transfer bundle is encrypted on the sender's device with a random content key, kept in the sender's account sync document. For a recipient with an account, the sender's Host seals the content key to their public key when it creates the offer. For an address with no account yet, the offer waits sealed to nobody; once someone registers the address and publishes a public key, the first of the sender's devices that is on, Aeven Cloud included for an account it holds the key of, seals the content key to it. Pink stores only ciphertext, and the offer mail carries no key.
- **Shared projects.** The project sync document and the project's file-sync folder use a project key, sealed to every member's public key. A member with relay-held custody and a member with a passkey read the same project the same way.
- **What stays readable.** Aeven Cloud holds the project key while it runs a shared chat's turn, as it holds an unlocked account's key for its cloud turns today; app databases and functions run on pink and are not end-to-end encrypted. A shared project's files are readable to the relay operator through any member whose key the relay holds; the share screen states this whenever a member without a passkey joins a project whose other members have one.

### Notifications in the avatar menu

The avatar menu ([`AccountMenu.tsx`](../../../../packages/client/ui-account-aeven/src/client/AccountMenu.tsx)) gets a Notifications item with an unread count, above Settings. It opens the list of the account's notifications: project invitations, copy and transfer offers, and the sender's answers (accepted, declined). An invitation or offer stays in the list until it is answered or cancelled, and is answered from the list. servers/node stores the notifications per `userId`, and devices with notifications turned on in Settings also get a push. All copy ships in Chinese, English and Spanish.

### Build order

1. servers/node: notifications per account, `ProjectOffer`, bundle upload and download, offer mail; account public keys.
2. Avatar menu Notifications, then Send a copy and accept for folders.
3. App copy: new name, schema without rows, redeployed functions, missing-secret list.
4. Transfer: the one-step move on pink, Trash on the sender's side.
5. Membership record, project key and the cross-account project sync document on the relay.
6. Shared workspace in every member's sidebar, file sync across members, app co-owners, project jail on pink.
7. Shared chats: authorship event, model selection per message, turn and approval rules, project memory and the personal-memory switch.
8. Desktop turns in shared chats: the read-limited sandbox mode on each operating system and the return of the chat's home to Aeven Cloud after the turn.

Steps 5–7 ship to users together, since a shared workspace without shared chats is not the decided experience; step 8 can follow, with desktop-only models refused in shared chats until it lands.

### Progress

Steps 1 and 2 are built for folders: servers/node PR #249 added the offer, account-key and notification routes, and [`@aeven/host-project-offer`](../../../../packages/host/project-offer/README.md) with the workspace menu's Send a copy and the avatar menu's Notifications covers sending, sealing and accepting. Two choices differ from the plan above. Notifications are derived from the offer records rather than stored per `userId`, so an offer to an address that registers later appears without a write at registration. Offer pushes are deferred, because the push payload names a conversation and the clients open nothing else from a push yet. The account key pair is derived from `ctx.sync.secret(owner, 'project-offer/x25519')`, which every device that holds the account key reads, with or without a passkey.

Step 3 is built as an app copy that the recipient's Æven sets up in a chat, as the user chose on 2026-12-11, rather than at accept: the sender's Host finds each app by the database reference in its folder's `.env`, the copy carries that `.env` without the sender's database lines plus `.aeven/copy/structure.sql` and `.aeven/copy/app.json` from servers/node's `/api/app-databases/copies/<reference>` route, and the web-apps skill tells the recipient's Æven to turn a database on, run the structure with `app_database`'s `sql` `file` argument, deploy the functions, and ask for the secrets. The app's new address is the one its preview gets in the recipient's conversation. Every offer also mails its sender a confirmation naming the recipient, as the user asked on 2026-12-11; transfers and invitations will mail both people the same way.

Step 4 is built: a transfer offer names the sender's app sites, found by the database reference in each app folder's `.env` through servers/node's `/api/app-databases/sites/<reference>`, keeps those `.env` files, and adds `.aeven/transfer/app.json` with the site's name and secret names. Accepting moves the sites and databases to the recipient before the offer is marked accepted, deletes the secrets' values and refuses with `database-limit` past the account's database cap; the recipient's Host imports first and removes the folder when the accept is refused. The recipient's Æven takes each site over with `app_database` action `adopt`, which looks the reference up again so only a site the account directory now gives the recipient can be adopted. The sender's Host moves the offered workspace to the Trash the first time it reads the accepted answer and records it as retired in the account's synced document, so a restore sticks. Both people get a mail, as for a copy.

Step 5 is built for the membership, the project key and the sync scope. servers/node keeps each shared project as a `Project` record with its members, their roles (`owner`, `admin`, `member`) and the project key sealed to each member's public key, rather than in a document on the relay: the relay needs the membership to admit a device before any document is open, so the record lives where both the API and the relay read it. Invitations are offers of kind `invite` that mail both people. A device opens the relay connection of a project with its member's credential and `x-aeven-sync-scope: project-<id>`, and the relay stores the project's frames under that scope as if it were an account; a removed member's project connections close at once. On the Host, `ctx.sync.joinProject` syncs the scope under the project key, with its own `sync/project-*` events so account Consumers never see it, and `@aeven/host-project-offer` shares a workspace, invites, lists and cancels pending invitations, changes roles, removes members and seals the key to members who lack it whenever a member's list is read. The workspace menu's Work together… opens the dialog for it, which lists the members, then the pending invitations with a cancel button, and asks before removing a member or leaving; Notifications word invitations. A project's files, sidebar entry and chats are steps 6 and 7.

Step 6 is built. The account's synced `workspace/shared-projects` document links a workspace to its project: `share` links the owner's workspace, and accepting an invitation creates an empty folder workspace under the Aeven folder's `Projects` folder for the members' files to fill. [`@aeven/workspace-file-sync`](../../../../packages/workspace/workspace-file-sync/README.md) syncs a linked folder in the project's scope, under the folder id only the owner describes, with the devices of the members in the project's `project/members` document. servers/node also keeps each member's file-sync device ids on the `Project` record, and a member's device mirrors the listed roles and devices into the project's documents. App co-owners differ from the plan in one way: instead of every owner check becoming a membership check, the site's owner links its site to the project (`PUT /api/projects/:id/sites/:siteId`, which the owner's Host does for the apps it finds by their `.env` database reference), and the site and app-database routers act as the site's owner for a caller who is the project's owner, an admin or a member, while the site's owner is a member; giving up a site's name and removing its database stay with the site's owner, and a transfer unlinks the site. On pink, one file-sync instance holds a folder id at one path, so the Host keeps one copy of each project's folder at `<accountsRoot>/.projects/<project id>` and binds every hosted member's workspace there, copying the first workspace's files in; [`@aeven/sandbox-jail`](../../../../packages/sandbox/sandbox-jail/README.md) runs a session's commands there when `ctx.sync.projectMembers` lists the session's owner, in the owner's cgroup and egress identity. Project folders have no disk quota on pink. Step 7 replaces the session's owner with the account that started the turn.

Step 7 is built, the desktop sync above included. A human `user/message` carries its `sender`, and a project session's turn acts for the member whose message started it (`Session.actor()`): billing, credentials, connectors, approvals and the project jail use that member. Only a message's author can edit it; the owner and admins remove a message through `session.removeMessage`, which puts a removal notice in its place. Another member's message shows their picture and name on the left. A shared chat recalls and learns into the project memory (`project:<id>`), and the personal-memory switch is in Settings, General rather than Settings, Memory. A shared project's workspace menu offers New private chat. Members' messages that do not call Æven are log-only `group/message` events, and a step taking a member's call first takes copies of those its model history lacks. The model selection stays one setting of the chat, so a member's pick applies from the next turn on. A removed member's queued calls never run on their account: the Host that learns of the removal drops them and stops a turn the member started, and a step takes no queued message from a former member. A member mentions another by `@` and the name, which the `@` menu offers in a shared chat; the device that writes the chat reports the mention to the Aeven API, which lists it in that member's Notifications with Open and pushes it, as the user asked on 2026-12-11.

Step 8 is built. A shared project's chat resolves a sandbox policy capped at `workspace-write` with `readableRoots` of its workspace: bwrap hides the user-data roots under tmpfs, Landlock grants around them, Seatbelt denies reading them, the Windows runner fails closed, and git runs without the owner's global configuration; `read`, `read_image`, reply images and `str_replace_editor` refuse paths outside the folder. A member's call for a route only their desktop publishes (`publishesRoute`) runs on that desktop, typed there or moved there by Aeven Cloud through the desktop's account device id; a call made while Aeven Cloud runs another turn waits on that desktop (`here`), and when the desktop's turn ends an always-on device becomes the chat's writer again. The model selection stays one setting of the chat rather than travelling with each message.

Sharing one chat on its own is built as the section above describes. A `session.create` that names an id another device published but this device has not stored yet is refused with `session/conflict` instead of writing a second log under that id: a desktop that opened such an address before the chat arrived made an empty chat in its most recent workspace, which then shadowed the shared chat there.

## Alternatives considered

**Share a chat, not a workspace.** Make the shared object one session. Rejected as the only unit: a project has many chats over time, and the files and app they work on would still need sharing. Built beside workspace sharing on 2026-12-11 as a project of kind `chat` with a hidden workspace, so one chat reuses the project's membership, key and sync rather than a second sharing model.

**Each member keeps their own chats.** Share files and app only, with private chats per member, as first chosen on 2026-12-11. Replaced by shared chats on 2026-12-11: the user wants the shared project to feel like one shared conversation. It would have avoided the authorship format change, and remains the fallback if shared chats slip.

**Run shared turns in the owner's jail.** Rejected: another member's commands could then read the owner's whole account folder. A project jail limits every command to the project's files.

**Keep shared chats in Aeven Cloud only.** Refuse desktop-only models in shared chats. Rejected by the user on 2026-12-11: a member working on their desktop should use their own Claude subscription for the turns they start, and they pay for those turns either way.

**Personal memory always on or always off.** Rejected: always on would show one member's recollections to the others without asking, and always off loses what the member's Æven knows about the people and work involved; a switch, off by default, leaves the choice to each member.

**Offers that expire.** Delete an unanswered offer after a period. Rejected by the user on 2026-12-11: an offer stays until it is answered or cancelled; a per-sender limit bounds storage instead.

**Readable bundles.** Keep bundles as plain files on pink, as published sites are, and reuse the files folder sync already brought there. Rejected: account sync is end-to-end encrypted, and a project handed to someone deserves the same; the price is uploading every bundle file once.

**A key in the offer link.** Put the content key in the fragment of the mailed link for recipients without an account. Rejected: servers/node composes and sends that mail, so the key would pass through the server.

**Share through a public link.** Use message share or site publishing. Rejected: a link carries a published copy, not the folder, the database or the functions.

**Transfer the chats too.** Rejected: sessions hold the sender's personal context and memory references; the project brief file gives the recipient's Æven the project knowledge without them.

**Copy with data.** Rejected by the user on 2026-12-11: a copy would give a second owner the original app's users, bookings and orders.

**Membership on the workspace record.** Rejected: workspace records travel in one account's document, while a shared project must be readable by devices of several accounts.

## Acceptance criteria

- A sender sends a copy of a folder project with an app to an address without an account; after registering, the recipient sees it under Notifications, accepts, and gets the folder on all their devices and a working app at a new address with the same tables and no rows. The sender's project is unchanged, and pink never held the bundle in plain text.
- An offer left unanswered stays available until the sender cancels it, after which it disappears from the recipient's Notifications.
- A transfer moves the app address, rows, uploads and sign-ins to the recipient, clears secret values, moves charges, and leaves the sender with no route to the site, the database or the workspace except Trash restore.
- Two members, one with a passkey and one without, see the shared workspace and all its chats in their sidebars, see each other's messages with author names and file changes on every device, and each pays for the turns they start; a third account gets the answer for a project that does not exist.
- A command in a shared chat cannot read any file outside the project folder, in Aeven Cloud or on a member's desktop; removing a member stops their reads, messages, publishes and sync without a Host restart.
- In one shared chat, a member on a desktop sends a turn with their Claude subscription and another member then sends a turn with a cloud model: the first runs on the first member's desktop and is charged to them, the second runs in Aeven Cloud and is charged to the second member.
- With the personal-memory switch off, no shared-chat turn reads or writes any member's personal memory; with it on, only the turns of the member who turned it on read their memory.
- No personal memory, credential or secret value of one account is readable by another through any of the three actions.

## Risks

- **Shared chats change the session format.** The authorship event is required-on-read, so older builds refuse logs of shared chats; it is a durable-format decision.
- **A transfer breaks functions until secrets are set.** Clearing secret values is safe for the sender but stops payment or mail functions until the recipient enters their own; the accept screen lists them.
- **Cross-account sync widens the relay.** A project channel joins several accounts, so its membership check is a new place where access can regress.
- **A member's connector results and memory are visible to everyone.** A turn that reads one member's mail, calendar or, with the switch on, personal memory shows the result in the shared chat; the member chose it, but it is easy to forget the audience.
- **A desktop turn moves the chat's home.** While a member's desktop runs a turn, other members' messages queue behind it; if that desktop goes away mid-turn, the turn fails as a desktop chat's turn does today and the home returns to Aeven Cloud.
- **An offer to a new address waits for one of the sender's devices.** For a sender with a passkey whose devices are all off, a recipient who just registered sees the offer only once one of those devices is on again to seal the key.
- **File conflicts between members.** Two members' turns editing one file produce file-sync conflicts; live co-editing of documents through Yjs is the artifacts proposal's Phase 7.
