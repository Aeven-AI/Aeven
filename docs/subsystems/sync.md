# Account Sync

English | [中文](sync.zh.md)

Account sync keeps one Aeven account's conversations, settings, and memory the same on every device signed in to it. Each device encrypts a change before it leaves and the relay stores and forwards the frames, which it can open while it creates and keeps the account's key; once the user protects the account with a passkey, only the account's devices hold the key and the relay keeps copies it cannot unwrap. Devices exchange changes within a second while both are online and catch up when one returns. [sync/](../../packages/sync/README.md) maps the packages; this page is the reference for the `ctx.sync` vocabulary and the events it emits.

The seam follows the [capability-seam](../glossary.md) roles: [@aeven/sync](../../packages/sync/sync/README.md) declares `ctx.sync` and its types, [@aeven/sync-yjs](../../packages/sync/sync-yjs/README.md) provides documents, the local store, and the relay connection, and each consumer publishes its own data through it — [@aeven/session-sync](../../packages/session/session-sync/README.md) for conversation history and [@aeven/settings-sync](../../packages/settings/settings-sync/README.md) for the settings namespaces that declare the account reach. [@aeven/api-sync-controller](../../packages/api/sync-controller/README.md) exposes status and device calls to the Client, and [@aeven/client-ui-settings-sync](../../packages/client/ui-settings-sync/README.md) renders Settings → Sync.

A session another device writes opens as a local replica: readable and forkable, never resumed or repaired here ([persistence.md](persistence.md)). The design and its trade-offs are in the [account sync Agent Note](../../.agents/notes/proposed/architecture/2026-10-27-account-sync-network.md).

Sync status reports `catchingUp` while relay history or received frames are being applied, and `error` identifies an upload or download that failed, or `sign-in` when the relay refused every credential the device holds for the account. `sync/devices` reports changes to the account’s device list independently of transfer progress.

<!-- BEGIN GENERATED cordis-surface (gen-cordis-catalog.ts) — do not edit between markers -->

<a id="cordis-surface"></a>

## Cordis API

Generated from source by `scripts/gen-cordis-catalog.ts` (verified fresh by `pnpm run verify-cordis-catalog` in doc-sync; regenerate with `pnpm run gen-cordis-catalog`) — the language sides differ only in locale-specific paired document paths. Signature blocks use a `ts cordis-catalog` fence and keep the original source JSDoc; dispatch modes are defined in the [primer](../cordis-primer.md#dispatch-modes), and the framework-inherited `ctx` API lives in [cordis-api/inherited.md](../cordis-api/inherited.md).

<a id="ctxaevenfolder--aevenfolder"></a>

### `ctx.aevenFolder` — `AevenFolder`

The account's Aeven folder on this device, shared through file sync while it runs.

```ts cordis-catalog
/**
 * The Aeven folder of an account on this device. Without `perAccount`, the first account to ask claims `path`.
 * @param owner - the account.
 * @returns its absolute directory, or undefined when another account of this device owns the folder.
 */
folderOf(owner: string): Promise<string | undefined>

/**
 * List the account's removable folders and its trash here, after deleting trash entries that have expired.
 * @param owner - the account.
 * @returns the folders and the trash; both empty when the account has no folder here.
 * @throws when this device manages no storage.
 */
storage(owner: string): Promise<AevenFolderStorage>

/**
 * Move removable folders to the account's trash. An id that no longer names a removable folder is skipped.
 * @param owner - the account.
 * @param ids - folders as {@link storage} lists them.
 * @returns the storage after the move.
 */
trashFolders(owner: string, ids: readonly string[]): Promise<AevenFolderStorage>

/**
 * Move trashed folders back to where they came from, numbered when that place is taken again.
 * @param owner - the account.
 * @param ids - trash entries as {@link storage} lists them; an unknown id is skipped.
 * @returns the storage after the restore.
 */
restoreTrashed(owner: string, ids: readonly string[]): Promise<AevenFolderStorage>

/**
 * Delete trashed folders for good; with no ids, empty the account's trash.
 * @param owner - the account.
 * @param ids - trash entries as {@link storage} lists them, or undefined for every entry.
 * @returns the storage after the deletion.
 */
deleteTrashed(owner: string, ids: readonly string[] | undefined): Promise<AevenFolderStorage>

/**
 * Where a file inside the account's Aeven folder on any of its devices lives on this device.
 * @param owner - the account.
 * @param path - an absolute path as a device of the account wrote it.
 * @returns the same file's absolute path here, or undefined for a path inside no device's Aeven folder. A file a
 * folderless workspace's chat wrote under `workspaces/<workspace id>/`, the layout before such chats moved to
 * `chats/`, is answered at its place in `chats/` when only that copy is here.
 */
async localPath(owner: string, path: string): Promise<string | undefined>
```

Source: [`packages/sync/aeven-folder-sync/src/index.ts`](../../packages/sync/aeven-folder-sync/src/index.ts)

<a id="ctxfilesync--filesync-abstract-seam"></a>

### `ctx.fileSync` — `FileSync` (abstract seam)

File sync capability.

```ts cordis-catalog
/**
 * This device's identity on the file transport, which the account's other devices pass to {@link setPeers}.
 * @returns the peer id, once the transport has started.
 */
abstract peerId(): Promise<FileSyncPeerId>

/**
 * Replace the devices an account's folders are shared with. A peer absent from the list stops receiving and
 * sending changes for every folder of the account; this device itself is ignored when listed.
 * @param owner - the account.
 * @param peers - the account's other devices' peer ids.
 * @returns when the transport applies the list.
 */
abstract setPeers(owner: string, peers: readonly FileSyncPeerId[]): Promise<void>

/**
 * Whether this device holds a transport connection to a peer now. A folder receives nothing from a peer that is not
 * connected, so a caller about to wait for that peer's files checks this first.
 * @param peer - a peer id another device read from {@link peerId}.
 * @returns whether the peer is connected; false while the transport is not running.
 */
abstract connected(peer: FileSyncPeerId): Promise<boolean>

/**
 * Whether a device a shared folder travels to is connected now, so the folder can receive files. A caller about to
 * wait for files of the folder checks this first.
 * @param id - a folder {@link share} started.
 * @returns whether any of the folder's devices is connected; false for a folder this device does not share and
 * while the transport is not running.
 */
abstract reachable(id: FileSyncFolderId): Promise<boolean>

/**
 * Keep a folder in sync with the account's peers. Sharing an id again with another path moves it to that path.
 * @param folder - the folder, its account, and its directory here.
 * @returns when the transport has started on the folder.
 */
abstract share(folder: FileSyncFolder): Promise<void>

/**
 * Stop syncing a folder on this device; its files stay on disk.
 * @param id - a folder {@link share} started.
 * @returns when the transport no longer serves the folder.
 */
abstract unshare(id: FileSyncFolderId): Promise<void>

/**
 * Read a shared folder's status.
 * @param id - the folder.
 * @returns its status, or undefined for a folder this device does not share or whose status is not known yet.
 */
abstract status(id: FileSyncFolderId): FileSyncFolderStatus | undefined

/**
 * Pause or resume every folder of an account on this device; a paused folder neither sends nor receives changes.
 * @param owner - the account.
 * @param paused - whether its folders pause.
 * @returns when the transport applies it.
 */
abstract setPaused(owner: string, paused: boolean): Promise<void>

/**
 * Look at these paths now instead of waiting for the filesystem watcher, so a change this device just made reaches
 * the peers at once.
 * @param id - a folder {@link share} started.
 * @param paths - `/`-separated paths relative to the folder.
 * @returns when the transport has queued the scan.
 */
abstract scan(id: FileSyncFolderId, paths: readonly string[]): Promise<void>

/**
 * The shared folder that contains a path on this device.
 * @param path - an absolute path.
 * @returns the folder and the path inside it, the innermost one when shared folders nest; undefined for a path in none.
 */
abstract folderAt(path: string): FileSyncPlace | undefined

/**
 * Look at these paths now and describe the state this device leaves the folder in, so another device can wait until
 * it holds the same.
 * @param id - a folder {@link share} started.
 * @param paths - `/`-separated paths relative to the folder; the empty path reads the whole folder.
 * @param since - when the changes the mark lists began, in milliseconds since the epoch.
 * @returns the mark, or undefined while the transport is not running or does not share the folder.
 */
abstract mark(id: FileSyncFolderId, paths: readonly string[], since: number): Promise<FileSyncMark | undefined>

/**
 * Whether this device holds at least the state another device's mark describes, whichever device it came through.
 * @param id - a folder {@link share} started.
 * @param mark - the mark {@link mark} returned on the other device.
 * @returns false while changes the mark covers are missing here; true also for a folder this device does not share.
 */
abstract holds(id: FileSyncFolderId, mark: FileSyncMark): Promise<boolean>

/**
 * Move one file to the front of the download queue when the account's devices hold it and this device does not yet.
 * @param id - a folder {@link share} started.
 * @param path - `/`-separated path relative to the folder.
 * @returns whether the file is on its way: false when it is already here or no device holds it.
 */
abstract prioritize(id: FileSyncFolderId, path: string): Promise<boolean>

/**
 * List the files of a shared folder that two devices changed differently.
 * @param id - a folder {@link share} started.
 * @param inside - `/`-separated directory in the folder whose files to list; every file when omitted.
 * @returns each conflicting file and the copy of its other version, relative to the folder.
 */
abstract conflicts(id: FileSyncFolderId, inside?: string): Promise<FileSyncConflict[]>

/**
 * Keep one version of a conflicting file: `file` keeps the version under its name and removes the copy, `copy`
 * moves the copy's content over the file.
 * @param id - a folder {@link share} started.
 * @param conflict - a conflict {@link conflicts} listed.
 * @param keep - which version stays.
 * @returns when the folder holds one version.
 */
abstract resolveConflict(id: FileSyncFolderId, conflict: FileSyncConflict, keep: 'file' | 'copy'): Promise<void>
```

Source: [`packages/sync/file-sync/src/index.ts`](../../packages/sync/file-sync/src/index.ts)

<a id="ctxmacexport--macexport"></a>

### `ctx.macExport` — `MacExport`

Pages and Keynote files that a Mac of the account makes for the account's other devices.

```ts cordis-catalog
/**
 * Have a present Mac of the account make a Pages or Keynote file from a page, and wait until the file is here.
 * @param owner - the account.
 * @param format - the format to make.
 * @param source - absolute path of the page on this device, inside the account's Aeven folder.
 * @param signal - ends the wait; the request is withdrawn.
 * @returns how it ended; the made file sits beside the page.
 * @throws when the page is not inside the account's Aeven folder or cannot be read.
 */
async make(owner: string, format: MacExportFormat, source: string, signal: AbortSignal): Promise<MacExportOutcome>
```

Source: [`packages/sync/mac-export/src/index.ts`](../../packages/sync/mac-export/src/index.ts)

<a id="ctxsync--sync-abstract-seam"></a>

### `ctx.sync` — `Sync` (abstract seam)

Account sync capability.

```ts cordis-catalog
/**
 * Read one account's status on this device.
 * @param owner - the account.
 * @returns the current status.
 */
abstract status(owner: string): SyncStatus

/**
 * Turn sync on or off for the account on this device. Syncing is on by default for every account signed in on
 * this Host; turning it off keeps the local copy and stops exchanging changes until it is turned on again.
 * @param owner - the account.
 * @param enabled - whether this device syncs the account.
 */
abstract setEnabled(owner: string, enabled: boolean): void

/**
 * List the devices of the account that have synced, by the names they gave themselves.
 * @param owner - an account whose documents this device can open.
 * @returns the devices, this one first.
 */
abstract devices(owner: string): Promise<SyncDevice[]>

/**
 * Take another device off the account's device list. It does not revoke the device: one that syncs again lists
 * itself again.
 * @param owner - an account whose documents this device can open.
 * @param device - a device {@link devices} lists, other than this one.
 * @returns when the list no longer names the device.
 */
abstract removeDevice(owner: string, device: DeviceId): Promise<void>

/**
 * The opaque id of a logical document name, the id `sync/document` reports.
 * @param owner - an account whose documents this device can open.
 * @param name - the logical name.
 * @returns the opaque id.
 */
abstract documentId(owner: string, name: string): string

/**
 * Derive a secret for one purpose from the account key, the same on every device that holds it, such as a file sync
 * folder's encryption password. A relay holding the account key can also derive it.
 * @param owner - an account whose key this device holds.
 * @param label - the purpose, such as `file-sync/folder/<id>`.
 * @returns the secret.
 */
abstract secret(owner: string, label: string): string

/**
 * Open a document of an account whose key this device holds, loading its local state first.
 * @param owner - the account.
 * @param name - logical name, such as `settings/account`; never sent to the relay.
 * @returns the open document.
 */
abstract openDocument(owner: string, name: string): Promise<SyncDocument>

/**
 * Read every value a document's stored state wrote under each key of some of its root maps, without opening it.
 * For a Consumer that moves its state to a new document because the old one became too costly to open.
 * @param owner - an account whose documents this device can open.
 * @param name - logical name of the document.
 * @param maps - names of the root maps to read.
 * @returns per map, per key, the values written under it, overwritten ones included; the Consumer picks the current one.
 */
abstract documentEntries(owner: string, name: string, maps: readonly string[]): Promise<Record<string, Record<string, unknown[]>>>

/**
 * Stop storing a document on this device: its stored state is deleted and later changes other devices make to it
 * are dropped. Other devices keep theirs until they retire it too.
 * @param owner - an account whose documents this device can open.
 * @param name - logical name of a document that is not open here.
 */
abstract retireDocument(owner: string, name: string): Promise<void>

/**
 * List the documents this device holds state for, so a Consumer that mirrors many documents opens only those, and
 * only those whose state changed since it last read them.
 * @param owner - an account whose documents this device can open.
 * @returns each document's version by opaque id, as {@link documentId} returns it; see {@link documentVersion}.
 */
abstract storedDocuments(owner: string): ReadonlyMap<string, string>

/**
 * The version of a document's local state on this device. It changes whenever that state changes, including a
 * change this device made or a rewrite that keeps the content, and is never reused for another state of the
 * document on this device; a Consumer that recorded one may skip the document while it is still current.
 * @param owner - an account whose documents this device can open.
 * @param id - the opaque id, as {@link documentId} returns it.
 * @returns the version, or undefined when this device holds no state for the document.
 */
abstract documentVersion(owner: string, id: string): string | undefined

/**
 * Read a value this device keeps for the account and never sends to another device, such as how far a Consumer
 * got with work that survives restarts.
 * @param owner - an account this device syncs.
 * @param key - the value's name, prefixed by the Consumer that owns it.
 * @returns the stored value, or undefined when none is stored.
 */
abstract localValue(owner: string, key: string): string | undefined

/**
 * Store a value this device keeps for the account and never sends to another device; see {@link localValue}.
 * @param owner - an account this device syncs.
 * @param key - the value's name, prefixed by the Consumer that owns it.
 * @param value - the value to keep.
 */
abstract setLocalValue(owner: string, key: string, value: string): void

/**
 * Queue one batch for a stream this device writes. Batches reach the relay in the order they were queued,
 * after every document change queued before them.
 * @param owner - an account whose documents this device can open.
 * @param name - the stream's logical name.
 * @param payload - the batch.
 */
abstract appendStream(owner: string, name: string, payload: Uint8Array): Promise<void>

/**
 * Read a stream's batches from the relay, oldest first, one page at a time. Requires a connection.
 * @param owner - an account whose documents this device can open.
 * @param name - the stream's logical name.
 * @param after - the last relay sequence number already read; 0 reads from the start.
 * @returns the next page of batches and whether more follow.
 */
abstract readStream(owner: string, name: string, after: number): Promise<{ batches: SyncStreamBatch[]; more: boolean }>

/**
 * Count the account's devices this device is linked to directly, outside the relay.
 * @param _owner - an account whose documents this device can open.
 * @returns the number of directly linked devices; 0 when this provider has no direct path.
 */
linked(_owner: string): Promise<number>

/**
 * Receive a stream's batches as another device of the account sends them, including over a local network while
 * the relay is unreachable. A provider without a direct path between devices yields nothing.
 * @param _owner - an account whose documents this device can open.
 * @param _name - the stream's logical name.
 * @param _listener - receives each batch payload once, in the order the writing device sent it.
 * @returns a disposer that stops the subscription.
 */
watchStream(_owner: string, _name: string, _listener: (payload: Uint8Array) => void): () => void

/**
 * Publish the local outbox and receive the relay's committed backlog before transferring exclusive work.
 * @param _owner - account whose vault must be online.
 * @returns when the outbox is acknowledged and the received documents are current.
 */
synchronize(_owner: string): Promise<void>

/**
 * Take everything the account's other devices had sent when this was called. A device learns that its change was
 * sent before the others received it, so a Consumer asks this before it does something an older state would spoil,
 * such as publishing files another device may just have changed. Documents change as usual meanwhile.
 * @param _owner - the account, or a shared project's scope.
 * @returns when the open documents hold it; at once while this device is not connected, or for a scope it does not
 * sync. It rejects when the connection ends first.
 */
receive(_owner: string): Promise<void>

/**
 * Move the account key from the relay to the user's passkey: this device creates a new key, the relay keeps it
 * only wrapped under the passkey, purges what it stored under the earlier key, and every device starts over. The
 * account's other devices unlock with the passkey before they sync again. Requires a connection.
 * @param _owner - an account whose key the relay holds.
 * @param _passkey - a newly created passkey's credential id and PRF output.
 * @returns when the relay holds only the wrapped key.
 */
protect(_owner: string, _passkey: SyncPasskey): Promise<void>

/**
 * Wrap the account key under one more passkey, so either of them unlocks a new device. Requires a connection and
 * an unlocked account.
 * @param _owner - an account whose key a passkey holds.
 * @param _passkey - the additional passkey's credential id and PRF output.
 * @returns when the relay stores the additional copy.
 */
addPasskey(_owner: string, _passkey: SyncPasskey): Promise<void>

/**
 * Drop one passkey's copy of the account key; the last one stays until {@link unprotect}. Requires a connection.
 * @param _owner - an account whose key passkeys hold.
 * @param _credentialId - a credential id {@link SyncProtection.passkeys} lists.
 * @returns when the relay no longer stores that copy.
 */
removePasskey(_owner: string, _credentialId: string): Promise<void>

/**
 * Give one of the account key's passkeys or recovery keys a name. Requires a connection and an unlocked account.
 * @param _owner - an account whose key passkeys hold.
 * @param _id - an id {@link SyncProtection.holders} lists.
 * @param _name - the name, 1 to 40 characters.
 * @returns when the relay stores the name.
 */
renamePasskey(_owner: string, _id: string, _name: string): Promise<void>

/**
 * Unlock the account on this device with one of its passkeys: the device unwraps the key the relay stores and
 * syncs from then on without asking again. Requires a connection.
 * @param _owner - an account whose status is locked.
 * @param _passkey - the passkey's credential id and PRF output.
 * @returns when the key is stored on this device.
 * @throws {Error} when the passkey does not open the account key.
 */
unlock(_owner: string, _passkey: SyncPasskey): Promise<void>

/**
 * Hand the account key back to the relay: it creates a new key it holds, purges what it stored, and every device
 * starts over. The account's other devices ask the user before syncing under it. On a locked device this is the
 * way back without any of the account's passkeys: the device publishes its own data again under the new key, and
 * what only the relay held under the passkey key is gone. Requires a connection.
 * @param _owner - an account whose key passkeys hold, unlocked or locked on this device.
 * @returns when this device holds the relay's new key.
 */
unprotect(_owner: string): Promise<void>

/**
 * Confirm syncing under the key the relay holds after it took the key back from the account's passkeys.
 * @param _owner - an account whose status is downgraded.
 * @returns when this device holds the relay's key.
 */
acceptServerKey(_owner: string): Promise<void>

/**
 * Acquire or renew exclusive work on this device. Requires an online account; an unreachable relay
 * rejects the request. Callers must stop work before renewal fails or its requested duration elapses.
 * @param owner - the account.
 * @param name - logical work name, hidden from the relay.
 * @param ttlMs - requested lifetime, bounded by the relay's deployment policy.
 * @returns the current holder and whether this device acquired the lease.
 */
abstract acquireLease(owner: string, name: string, ttlMs: number): Promise<SyncLease>

/**
 * Release work held by this device; another device's lease is unaffected. Requires a connection.
 * @param owner - the account.
 * @param name - logical work name.
 */
abstract releaseLease(owner: string, name: string): Promise<void>

/**
 * Pass on that the machine is about to sleep, or woke, to `sync/suspend` and `sync/resume` listeners.
 * @param state - `suspend` before sleep, `resume` after.
 */
power(state: 'suspend' | 'resume'): void

/**
 * Sync a shared project's documents on this device for a member account signed in here. The project syncs as its
 * own scope beside the member's account: every method that takes an `owner` takes the returned scope to read and
 * change the project's documents, which are encrypted under the project key, and the scope's changes are announced
 * by the `sync/project-*` events, never the account events. Joining again with another key replaces the key, and
 * the project's documents on this device start over under it.
 * @param _projectId - the project's id, 32 lowercase hex characters.
 * @param _member - a member account signed in here; the connection signs in as the first member that joined.
 * @param _key - the project key, 32 bytes.
 * @returns the project's sync scope.
 */
joinProject(_projectId: string, _member: string, _key: Uint8Array): string

/**
 * Stop syncing a shared project for one member account. Once no member account on this device syncs it, the
 * provider awaits `sync/project-left` listeners, then the connection closes and this device deletes its copy of the
 * project's documents.
 * @param _projectId - the project's id.
 * @param _member - the member account.
 */
leaveProject(_projectId: string, _member: string): Promise<void>

/**
 * The member accounts that sync a shared project on this device: they joined with the project key and have not
 * left. A Host serving many accounts admits an account to a project's files only while it is listed.
 * @param _projectId - the project's id.
 * @returns the members; empty for a provider without shared projects.
 */
projectMembers(_projectId: string): ReadonlySet<string>

/**
 * The shared project a sync scope belongs to, for a Consumer that hears of the scope through a `sync/project-*`
 * event and keys what it keeps by project.
 * @param _scope - a sync scope.
 * @returns the project's id while a member account on this device syncs the scope; undefined for an account and
 * for a provider without shared projects.
 */
projectOf(_scope: string): string | undefined
```

Source: [`packages/sync/sync/src/index.ts`](../../packages/sync/sync/src/index.ts)

<a id="ctxsynccontroller--synccontroller"></a>

### `ctx.syncController` — `SyncController`

The signed-in user's account sync.

```ts cordis-catalog
/**
 * Read the caller's sync status.
 * @returns the status.
 */
@Remote async status(): Promise<SyncView>

/**
 * Turn sync on or off for the caller's account on this device.
 * @param enabled - whether this device syncs the account.
 * @returns the status afterwards.
 */
@Remote async setEnabled(enabled: boolean): Promise<SyncView>

/**
 * Start a passkey step: the returned page creates a passkey (`protect`, `add`) or asks for one of the account's
 * passkeys (`unlock`) in the system browser, and this Host collects the result and applies it in the background.
 * The step shows in {@link status} until it succeeds; a new step replaces one in progress.
 * @param purpose - what the passkey is for.
 * @param account - the account's email as the page shows it, which names a created passkey in the password manager
 *   when this Host's identity carries none. It is only a label: the passkey's user handle and the key it holds do
 *   not depend on it.
 * @param replaces - for `upgrade`, the credential id of the account's passkey the new one replaces.
 * @returns the page to open.
 * @throws {Error} when an `upgrade` names no passkey the account holds.
 */
@Remote async startPasskey(purpose: SyncPasskeyPurpose, account?: string, replaces?: string): Promise<SyncPasskeyStart>

/**
 * Stop a passkey step, or dismiss one that did not finish.
 * @returns the status afterwards.
 */
@Remote async cancelPasskey(): Promise<SyncView>

/**
 * Unlock this device with the passkey the caller just signed in with. The sign-in page evaluated the passkey's
 * PRF in the same prompt and deposited it sealed to the caller's one-use key; this collects it once. An account
 * that is not locked, or a sign-in that deposited nothing, leaves everything as it was.
 * @param unlock - the verifier and key pair the sign-in page was opened with.
 * @returns the status afterwards.
 */
@Remote async unlockFromSignIn(unlock: SyncSignInUnlock): Promise<SyncView>

/**
 * Name one of the caller's passkeys.
 * @param id - a passkey id the status lists.
 * @param name - the name, 1 to 40 characters.
 * @returns the status afterwards.
 */
@Remote async renamePasskey(id: string, name: string): Promise<SyncView>

/**
 * Remove one of the caller's passkeys or their recovery key; the last passkey stays until protection is turned off.
 * @param id - an id the status lists.
 * @returns the status afterwards.
 */
@Remote async removePasskey(id: string): Promise<SyncView>

/**
 * Create a recovery key that also holds the account key, replacing an earlier one. Its secret is shown to the
 * caller once and kept nowhere: the relay stores only the account key wrapped under it. Requires an unlocked
 * account whose key passkeys hold.
 * @returns the key to save.
 */
@Remote async createRecoveryKey(): Promise<SyncRecoveryKey>

/**
 * Unlock this device with a recovery key the caller saved.
 * @param key - the key as the caller typed it; case, spaces, and dashes do not matter.
 * @returns the status afterwards.
 * @throws {RecoveryKeyUnreadable} when the text is no recovery key.
 * @throws {SyncKeyHolderMismatch} when it is not this account's current recovery key.
 */
@Remote async unlockWithRecoveryKey(key: string): Promise<SyncView>

/**
 * Hand the caller's account key back to the Aeven relay; every device starts over under the relay's new key. On a
 * locked device this starts over from the device's own data.
 * @returns the status afterwards.
 */
@Remote async unprotect(): Promise<SyncView>

/**
 * Keep syncing under the key the relay took back from the account's passkeys.
 * @returns the status afterwards.
 */
@Remote async acceptServerKey(): Promise<SyncView>

/**
 * List the caller's devices.
 * @returns the devices, this one first.
 */
@Remote async devices(): Promise<SyncDeviceView[]>

/**
 * Take another of the caller's devices off the device list.
 * @param id - a listed device other than this one.
 * @returns the devices afterwards, this one first.
 */
@Remote async removeDevice(id: string): Promise<SyncDeviceView[]>
```

Source: [`packages/api/sync-controller/src/index.ts`](../../packages/api/sync-controller/src/index.ts)

<a id="file-sync-events"></a>

### `file-sync/*` events

<a id="file-syncfolder--emit"></a>

#### `file-sync/folder` — emit

A shared folder's status changed; read it with FileSync.status.

```ts cordis-catalog
/**
 * A shared folder's status changed; read it with {@link FileSync.status}.
 * @mode emit
 * @param folder - the folder whose status changed.
 */
'file-sync/folder'(folder: FileSyncFolderId): void
```

Source: [`packages/sync/file-sync/src/index.ts`](../../packages/sync/file-sync/src/index.ts)

<a id="sync-events"></a>

### `sync/*` events

<a id="syncchanged--emit"></a>

#### `sync/changed` — emit

Something the account keeps the same on its devices was stored on this Host, written here or by another device; an open page showing it reads it again. Every Consumer that synchronizes what a page shows emits this after storing it, unless an event of its own already tells the page. Delivered to that account's pages only.

```ts cordis-catalog
/**
 * Something the account keeps the same on its devices was stored on this Host, written here or by another device;
 * an open page showing it reads it again. Every Consumer that synchronizes what a page shows emits this after
 * storing it, unless an event of its own already tells the page. Delivered to that account's pages only.
 * @mode emit
 * @param owner - the account whose data changed.
 * @param kind - what changed, as its Consumer names it: `personalization`, `memory`, `facts`, `recordings`, `feedback`.
 */
'sync/changed'(owner: string, kind: string): void
```

Source: [`packages/sync/sync/src/index.ts`](../../packages/sync/sync/src/index.ts)

<a id="syncdevices--emit"></a>

#### `sync/devices` — emit

The account's device list changed.

```ts cordis-catalog
/**
 * The account's device list changed.
 * @mode emit
 * @param owner - the account whose devices changed.
 */
'sync/devices'(owner: string): void
```

Source: [`packages/sync/sync/src/index.ts`](../../packages/sync/sync/src/index.ts)

<a id="syncdocument--emit"></a>

#### `sync/document` — emit

Another device's change to a document was stored on this device; open the document by name to read it.

```ts cordis-catalog
/**
 * Another device's change to a document was stored on this device; open the document by name to read it.
 * @mode emit
 * @param owner - the account.
 * @param id - the document's opaque id, as {@link Sync.documentId} returns it.
 */
'sync/document'(owner: string, id: string): void
```

Source: [`packages/sync/sync/src/index.ts`](../../packages/sync/sync/src/index.ts)

<a id="syncprogress--emit"></a>

#### `sync/progress` — emit

Collect an account's conversation publication progress without reading its logs.

```ts cordis-catalog
/**
 * Collect an account's conversation publication progress without reading its logs.
 * @mode emit
 * @param owner - the account whose progress is requested.
 * @param progress - publisher counters, initialized to zero by the caller.
 */
'sync/progress'(owner: string, progress: SyncProgress): void
```

Source: [`packages/sync/sync/src/index.ts`](../../packages/sync/sync/src/index.ts)

<a id="syncproject-document--emit"></a>

#### `sync/project-document` — emit

Another member's change to a shared project's document was stored on this device.

```ts cordis-catalog
/**
 * Another member's change to a shared project's document was stored on this device.
 * @mode emit
 * @param scope - the project's sync scope.
 * @param id - the document's opaque id, as {@link Sync.documentId} returns it for the scope.
 */
'sync/project-document'(scope: string, id: string): void
```

Source: [`packages/sync/sync/src/index.ts`](../../packages/sync/sync/src/index.ts)

<a id="syncproject-left--parallel"></a>

#### `sync/project-left` — parallel

The last member account on this device left a shared project: the scope stops syncing once every listener settled, and this device then deletes its copy of the project's documents. Listeners stop using the scope and remove what they keep of the project on this device.

```ts cordis-catalog
/**
 * The last member account on this device left a shared project: the scope stops syncing once every listener
 * settled, and this device then deletes its copy of the project's documents. Listeners stop using the scope and
 * remove what they keep of the project on this device.
 * @mode parallel
 * @param scope - the project's sync scope.
 */
'sync/project-left'(scope: string): Promise<void>
```

Source: [`packages/sync/sync/src/index.ts`](../../packages/sync/sync/src/index.ts)

<a id="syncproject-reset--emit"></a>

#### `sync/project-reset` — emit

A shared project's documents started over under a new project key, as `sync/reset` does for an account.

```ts cordis-catalog
/**
 * A shared project's documents started over under a new project key, as `sync/reset` does for an account.
 * @mode emit
 * @param scope - the project's sync scope.
 */
'sync/project-reset'(scope: string): void
```

Source: [`packages/sync/sync/src/index.ts`](../../packages/sync/sync/src/index.ts)

<a id="syncproject-status--emit"></a>

#### `sync/project-status` — emit

A shared project's sync status changed on this device.

```ts cordis-catalog
/**
 * A shared project's sync status changed on this device.
 * @mode emit
 * @param scope - the project's sync scope, as {@link Sync.joinProject} returns it.
 */
'sync/project-status'(scope: string): void
```

Source: [`packages/sync/sync/src/index.ts`](../../packages/sync/sync/src/index.ts)

<a id="syncprojects--emit"></a>

#### `sync/projects` — emit

The relay reports that the account's shared projects changed in a way its devices should act on now, as when a member who joined needs the project key sealed. Consumers read the projects again.

```ts cordis-catalog
/**
 * The relay reports that the account's shared projects changed in a way its devices should act on now, as when a
 * member who joined needs the project key sealed. Consumers read the projects again.
 * @mode emit
 * @param owner - the account.
 */
'sync/projects'(owner: string): void
```

Source: [`packages/sync/sync/src/index.ts`](../../packages/sync/sync/src/index.ts)

<a id="syncreset--emit"></a>

#### `sync/reset` — emit

An account's documents started over under a new key: this device dropped every document, its outbox, and the values it kept with Sync.setLocalValue, and the relay purged what it stored under the earlier key. Consumers close the documents they hold for the account and forget cached document ids; once the account syncs again they open the documents anew and publish their data again.

```ts cordis-catalog
/**
 * An account's documents started over under a new key: this device dropped every document, its outbox, and the
 * values it kept with {@link Sync.setLocalValue}, and the relay purged what it stored under the earlier key.
 * Consumers close the documents they hold for the account and forget cached document ids; once the account
 * syncs again they open the documents anew and publish their data again.
 * @mode emit
 * @param owner - the account.
 */
'sync/reset'(owner: string): void
```

Source: [`packages/sync/sync/src/index.ts`](../../packages/sync/sync/src/index.ts)

<a id="syncresume--emit"></a>

#### `sync/resume` — emit

The machine woke; listeners take back what they gave up for the sleep.

```ts cordis-catalog
/**
 * The machine woke; listeners take back what they gave up for the sleep.
 * @mode emit
 */
'sync/resume'(): void
```

Source: [`packages/sync/sync/src/index.ts`](../../packages/sync/sync/src/index.ts)

<a id="syncstatus--emit"></a>

#### `sync/status` — emit

An account's sync status changed.

```ts cordis-catalog
/**
 * An account's sync status changed.
 * @mode emit
 * @param owner - the account whose status changed.
 */
'sync/status'(owner: string): void
```

Source: [`packages/sync/sync/src/index.ts`](../../packages/sync/sync/src/index.ts)

<a id="syncsuspend--emit"></a>

#### `sync/suspend` — emit

The machine is about to sleep. Listeners give up what other devices would otherwise wait on, such as leases and the marks that this device is present or runs a turn; the machine does not wait for them.

```ts cordis-catalog
/**
 * The machine is about to sleep. Listeners give up what other devices would otherwise wait on, such as leases and
 * the marks that this device is present or runs a turn; the machine does not wait for them.
 * @mode emit
 */
'sync/suspend'(): void
```

Source: [`packages/sync/sync/src/index.ts`](../../packages/sync/sync/src/index.ts)
<!-- END GENERATED cordis-surface -->
