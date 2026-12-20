/**
 * Service Definition for account sync (`ctx.sync`): every device signed in to one account holds the same
 * documents. Consumers open a document by logical name in an owner's vault and edit its Yjs state; the
 * provider persists it locally, encrypts every change under the account key, and exchanges it with the
 * account's other devices. The account key is held either by the relay or, once the user protects the account,
 * only by the user's passkeys and devices.
 * @module @aeven/sync
 */
import { Context, Service } from '@deepseek-ai/cordis'
import type { Doc } from 'yjs'
import type { DeviceId } from '@aeven/sync-vault'

/** Where one account's sync stands on this device. */
export type SyncState =
  /** The user turned sync off on this device. */
  | 'disabled'
  /**
   * This device does not hold the account key yet: it has not connected once, the account's passkey has not
   * unlocked it here, or the relay took the key back and the user has not confirmed it (see {@link SyncProtection}).
   * Documents cannot open.
   */
  | 'starting'
  /** No connection to the relay; documents open and change locally and reach other devices later. */
  | 'offline'
  /** Connecting to the relay. */
  | 'connecting'
  /** Connected; the relay's backlog may still be arriving. */
  | 'online'

/** Who holds an account's key. */
export type SyncKeyMode =
  /** The relay creates and keeps the key, so it can open what it stores. */
  | 'server'
  /** A device created the key and the relay keeps it only wrapped under the user's passkeys. */
  | 'passkey'
  /**
   * A shared project's key, which one member's device created; the server keeps it only sealed to each member
   * account's public key, and the relay names only its id.
   */
  | 'project'

/** How an account's key is held, as this device last read it from the relay. */
export interface SyncProtection {
  /** Who holds the key. */
  mode: SyncKeyMode
  /** The key is held by passkeys and this device has not unlocked it; documents open after {@link Sync.unlock}. */
  locked: boolean
  /**
   * The relay holds the key although this device last saw it held by a passkey. It may have been turned off on
   * another device or by the relay itself; this device waits until the user confirms with
   * {@link Sync.acceptServerKey} or protects the account again.
   */
  downgraded: boolean
  /** Credential ids, base64url, of the passkeys the key is wrapped under; empty in `server` mode. */
  passkeys: readonly string[]
  /** Every copy of the key the relay stores, passkeys and recovery keys, in the order they were added. */
  holders: readonly SyncKeyHolder[]
}

/** The kind of device a passkey was created on; `external` for a phone reached by QR code or a security key. */
export type SyncPasskeyDevice = 'mac' | 'windows' | 'linux' | 'iphone' | 'ipad' | 'android' | 'chromeos' | 'external' | 'other'

/**
 * One copy of the account key the relay stores, without the wrapped key. Copies stored before the relay recorded
 * providers and dates carry only `id` and `kind`.
 */
export interface SyncKeyHolder {
  /** The passkey's credential id, or a recovery key's id, base64url. */
  id: string
  /** Whether a passkey or a recovery key the user saved holds this copy. */
  kind: 'passkey' | 'recovery'
  /** Whether this passkey also signs in to the account; absent when the relay did not say. */
  signIn?: boolean
  /** The name the user gave it. */
  name?: string
  /** The passkey provider's AAGUID as lowercase hex, when the browser stated it. */
  aaguid?: string
  /** The kind of device the passkey was created on. */
  device?: SyncPasskeyDevice
  /** When the relay stored the copy, as an ISO 8601 timestamp. */
  addedAt?: string
}

/**
 * One passkey ceremony's result: the credential and its PRF output for the account sync salt. A recovery key takes
 * the same form: its id and its 32-byte secret in place of the PRF output.
 */
export interface SyncPasskey {
  /** The credential id, base64url. */
  credentialId: string
  /** The 32-byte PRF output. */
  prf: Uint8Array
  /** What holds this copy; a passkey when absent. */
  kind?: 'passkey' | 'recovery'
  /** The passkey provider's AAGUID, recorded so a locked device can name it. */
  aaguid?: string
  /** The kind of device the passkey was created on. */
  device?: SyncPasskeyDevice
  /**
   * The passkey's public key, present for a passkey created by this step when the browser stated it. The relay
   * stores it so the account signs in with the same passkey that holds its key.
   */
  signIn?: SyncPasskeySignIn
}

/**
 * {@link Sync.unlock} was handed a passkey or recovery key that holds no copy of the account key: the user picked
 * another of their passkeys, or one the account no longer lists.
 */
export class SyncKeyHolderMismatch extends Error {
  override name = 'SyncKeyHolderMismatch'
}

/** What a passkey signs in with: the public half of its key pair. */
export interface SyncPasskeySignIn {
  /** The public key as SubjectPublicKeyInfo DER, base64url. */
  publicKey: string
  /** The COSE algorithm id the passkey signs with. */
  alg: number
}

/** One account's sync status on this device. */
export interface SyncStatus {
  /** Current state. */
  state: SyncState
  /**
   * True while the user has sync off and this device holds the account's key: documents open, and changes to them are
   * stored here and sent once sync is on again. Absent in every other state; see `opensDocuments`.
   */
  documents?: true
  /** True while relay history or received frames are still being applied; absent when no download is pending. */
  catchingUp?: boolean
  /**
   * The transfer that failed, absent after it succeeds; queued local changes remain stored. `sign-in` means the relay
   * refused every credential this device holds for the account, so sync waits until a client of it signs in again.
   */
  error?: 'upload' | 'download' | 'sign-in'
  /** How the account's key is held; absent until this device has read it from the relay once. */
  protection?: SyncProtection
  /** This device's id; absent for an account this device has never synced. */
  device?: DeviceId
  /** Local changes not yet acknowledged by the relay. */
  pending: number
  /** Changes queued since the outbox was last empty; `queued - pending` of them reached the relay. */
  queued: number
}

/** Conversation history discovered by publishers, including work not yet in the transport queue. */
export interface SyncProgress {
  /** Conversations whose current revision still needs publication. */
  sessionsPending: number
  /** Conversations in the current publication pass, retained after completion until another pass has work. */
  sessionsTotal: number
}

/** An open document. Changes made through {@link doc} replicate until {@link close}. */
export interface SyncDocument {
  /** The live Yjs document. Remote changes apply with the provider's own transaction origin. */
  readonly doc: Doc
  /** Stop observing; the document stays stored and keeps replicating while other handles are open. */
  close(): void
}

/** A device of the account as Settings lists it. */
export interface SyncDevice {
  /** The device id. */
  readonly id: DeviceId
  /** The name the device gave itself, such as its host name; empty until it has written one. */
  readonly name: string
  /** Whether this is the device answering. */
  readonly current: boolean
}

/** One batch of a stream as the relay stored it. */
export interface SyncStreamBatch {
  /** The relay's sequence number; pass the last one as `after` to read on. */
  readonly seq: number
  /** The decrypted payload. */
  readonly payload: Uint8Array
}

/** The relay's decision on one device's exclusive work. */
export interface SyncLease {
  /** Whether this device holds the lease. */
  granted: boolean
  /** The device that currently holds it. */
  holder: DeviceId
  /** Expiry according to the relay's clock, in milliseconds since the Unix epoch. */
  expiresAt: number
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    sync: Sync
  }

  interface Events {
    /**
     * An account's sync status changed.
     * @mode emit
     * @param owner - the account whose status changed.
     */
    'sync/status'(owner: string): void
    /**
     * The account's device list changed.
     * @mode emit
     * @param owner - the account whose devices changed.
     */
    'sync/devices'(owner: string): void
    /**
     * Something the account keeps the same on its devices was stored on this Host, written here or by another device;
     * an open page showing it reads it again. Every Consumer that synchronizes what a page shows emits this after
     * storing it, unless an event of its own already tells the page. Delivered to that account's pages only.
     * @mode emit
     * @param owner - the account whose data changed.
     * @param kind - what changed, as its Consumer names it: `personalization`, `memory`, `facts`, `recordings`, `feedback`.
     */
    'sync/changed'(owner: string, kind: string): void
    /**
     * The machine is about to sleep. Listeners give up what other devices would otherwise wait on, such as leases and
     * the marks that this device is present or runs a turn; the machine does not wait for them.
     * @mode emit
     */
    'sync/suspend'(): void
    /**
     * The machine woke; listeners take back what they gave up for the sleep.
     * @mode emit
     */
    'sync/resume'(): void
    /**
     * Collect an account's conversation publication progress without reading its logs.
     * @mode emit
     * @param owner - the account whose progress is requested.
     * @param progress - publisher counters, initialized to zero by the caller.
     */
    'sync/progress'(owner: string, progress: SyncProgress): void
    /**
     * Another device's change to a document was stored on this device; open the document by name to read it.
     * @mode emit
     * @param owner - the account.
     * @param id - the document's opaque id, as {@link Sync.documentId} returns it.
     */
    'sync/document'(owner: string, id: string): void
    /**
     * An account's documents started over under a new key: this device dropped every document, its outbox, and the
     * values it kept with {@link Sync.setLocalValue}, and the relay purged what it stored under the earlier key.
     * Consumers close the documents they hold for the account and forget cached document ids; once the account
     * syncs again they open the documents anew and publish their data again.
     * @mode emit
     * @param owner - the account.
     */
    'sync/reset'(owner: string): void
    /**
     * The relay reports that the account's shared projects changed in a way its devices should act on now, as when a
     * member who joined needs the project key sealed. Consumers read the projects again.
     * @mode emit
     * @param owner - the account.
     */
    'sync/projects'(owner: string): void
    /**
     * A shared project's sync status changed on this device.
     * @mode emit
     * @param scope - the project's sync scope, as {@link Sync.joinProject} returns it.
     */
    'sync/project-status'(scope: string): void
    /**
     * Another member's change to a shared project's document was stored on this device.
     * @mode emit
     * @param scope - the project's sync scope.
     * @param id - the document's opaque id, as {@link Sync.documentId} returns it for the scope.
     */
    'sync/project-document'(scope: string, id: string): void
    /**
     * A shared project's documents started over under a new project key, as `sync/reset` does for an account.
     * @mode emit
     * @param scope - the project's sync scope.
     */
    'sync/project-reset'(scope: string): void
    /**
     * The last member account on this device left a shared project: the scope stops syncing once every listener
     * settled, and this device then deletes its copy of the project's documents. Listeners stop using the scope and
     * remove what they keep of the project on this device.
     * @mode parallel
     * @param scope - the project's sync scope.
     */
    'sync/project-left'(scope: string): Promise<void>
  }
}

/** Account sync capability. */
export abstract class Sync extends Service {
  constructor(ctx: Context) {
    super(ctx, 'sync')
  }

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
  linked(_owner: string): Promise<number> {
    return Promise.resolve(0)
  }

  /**
   * Receive a stream's batches as another device of the account sends them, including over a local network while
   * the relay is unreachable. A provider without a direct path between devices yields nothing.
   * @param _owner - an account whose documents this device can open.
   * @param _name - the stream's logical name.
   * @param _listener - receives each batch payload once, in the order the writing device sent it.
   * @returns a disposer that stops the subscription.
   */
  watchStream(_owner: string, _name: string, _listener: (payload: Uint8Array) => void): () => void {
    return () => {}
  }

  /**
   * Publish the local outbox and receive the relay's committed backlog before transferring exclusive work.
   * @param _owner - account whose vault must be online.
   * @returns when the outbox is acknowledged and the received documents are current.
   */
  synchronize(_owner: string): Promise<void> {
    return Promise.reject(new Error('this sync provider cannot synchronize an ownership transfer'))
  }

  /**
   * Take everything the account's other devices had sent when this was called. A device learns that its change was
   * sent before the others received it, so a Consumer asks this before it does something an older state would spoil,
   * such as publishing files another device may just have changed. Documents change as usual meanwhile.
   * @param _owner - the account, or a shared project's scope.
   * @returns when the open documents hold it; at once while this device is not connected, or for a scope it does not
   * sync. It rejects when the connection ends first.
   */
  receive(_owner: string): Promise<void> {
    return Promise.resolve()
  }

  /**
   * Move the account key from the relay to the user's passkey: this device creates a new key, the relay keeps it
   * only wrapped under the passkey, purges what it stored under the earlier key, and every device starts over. The
   * account's other devices unlock with the passkey before they sync again. Requires a connection.
   * @param _owner - an account whose key the relay holds.
   * @param _passkey - a newly created passkey's credential id and PRF output.
   * @returns when the relay holds only the wrapped key.
   */
  protect(_owner: string, _passkey: SyncPasskey): Promise<void> {
    return Promise.reject(new Error('this sync provider cannot hold the account key under a passkey'))
  }

  /**
   * Wrap the account key under one more passkey, so either of them unlocks a new device. Requires a connection and
   * an unlocked account.
   * @param _owner - an account whose key a passkey holds.
   * @param _passkey - the additional passkey's credential id and PRF output.
   * @returns when the relay stores the additional copy.
   */
  addPasskey(_owner: string, _passkey: SyncPasskey): Promise<void> {
    return Promise.reject(new Error('this sync provider cannot hold the account key under a passkey'))
  }

  /**
   * Drop one passkey's copy of the account key; the last one stays until {@link unprotect}. Requires a connection.
   * @param _owner - an account whose key passkeys hold.
   * @param _credentialId - a credential id {@link SyncProtection.passkeys} lists.
   * @returns when the relay no longer stores that copy.
   */
  removePasskey(_owner: string, _credentialId: string): Promise<void> {
    return Promise.reject(new Error('this sync provider cannot hold the account key under a passkey'))
  }

  /**
   * Give one of the account key's passkeys or recovery keys a name. Requires a connection and an unlocked account.
   * @param _owner - an account whose key passkeys hold.
   * @param _id - an id {@link SyncProtection.holders} lists.
   * @param _name - the name, 1 to 40 characters.
   * @returns when the relay stores the name.
   */
  renamePasskey(_owner: string, _id: string, _name: string): Promise<void> {
    return Promise.reject(new Error('this sync provider cannot hold the account key under a passkey'))
  }

  /**
   * Unlock the account on this device with one of its passkeys: the device unwraps the key the relay stores and
   * syncs from then on without asking again. Requires a connection.
   * @param _owner - an account whose status is locked.
   * @param _passkey - the passkey's credential id and PRF output.
   * @returns when the key is stored on this device.
   * @throws {Error} when the passkey does not open the account key.
   */
  unlock(_owner: string, _passkey: SyncPasskey): Promise<void> {
    return Promise.reject(new Error('this sync provider cannot hold the account key under a passkey'))
  }

  /**
   * Hand the account key back to the relay: it creates a new key it holds, purges what it stored, and every device
   * starts over. The account's other devices ask the user before syncing under it. On a locked device this is the
   * way back without any of the account's passkeys: the device publishes its own data again under the new key, and
   * what only the relay held under the passkey key is gone. Requires a connection.
   * @param _owner - an account whose key passkeys hold, unlocked or locked on this device.
   * @returns when this device holds the relay's new key.
   */
  unprotect(_owner: string): Promise<void> {
    return Promise.reject(new Error('this sync provider cannot hold the account key under a passkey'))
  }

  /**
   * Confirm syncing under the key the relay holds after it took the key back from the account's passkeys.
   * @param _owner - an account whose status is downgraded.
   * @returns when this device holds the relay's key.
   */
  acceptServerKey(_owner: string): Promise<void> {
    return Promise.reject(new Error('this sync provider cannot hold the account key under a passkey'))
  }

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
  power(state: 'suspend' | 'resume'): void {
    if (state === 'suspend') this.ctx.emit('sync/suspend')
    else this.ctx.emit('sync/resume')
  }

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
  joinProject(_projectId: string, _member: string, _key: Uint8Array): string {
    throw new Error('this sync provider has no shared projects')
  }

  /**
   * Stop syncing a shared project for one member account. Once no member account on this device syncs it, the
   * provider awaits `sync/project-left` listeners, then the connection closes and this device deletes its copy of the
   * project's documents.
   * @param _projectId - the project's id.
   * @param _member - the member account.
   */
  leaveProject(_projectId: string, _member: string): Promise<void> {
    return Promise.reject(new Error('this sync provider has no shared projects'))
  }

  /**
   * The member accounts that sync a shared project on this device: they joined with the project key and have not
   * left. A Host serving many accounts admits an account to a project's files only while it is listed.
   * @param _projectId - the project's id.
   * @returns the members; empty for a provider without shared projects.
   */
  projectMembers(_projectId: string): ReadonlySet<string> {
    return new Set()
  }

  /**
   * The shared project a sync scope belongs to, for a Consumer that hears of the scope through a `sync/project-*`
   * event and keys what it keeps by project.
   * @param _scope - a sync scope.
   * @returns the project's id while a member account on this device syncs the scope; undefined for an account and
   * for a provider without shared projects.
   */
  projectOf(_scope: string): string | undefined {
    return undefined
  }

  /**
   * Publish a status change to `sync/status` listeners.
   * @param owner - the account whose status changed.
   */
  protected notifyStatus(owner: string): void {
    this.ctx.emit('sync/status', owner)
  }

  /**
   * Tell Consumers that an account's documents started over under a new key.
   * @param owner - the account.
   */
  protected notifyReset(owner: string): void {
    this.ctx.emit('sync/reset', owner)
  }

  /**
   * Publish a stored remote document change to `sync/document` listeners.
   * @param owner - the account.
   * @param id - the document's opaque id.
   */
  protected notifyDocument(owner: string, id: string): void {
    this.ctx.emit('sync/document', owner, id)
  }
}

export default Sync

export { caughtUp, deviceGone, devicePresent, opensDocuments, type DevicePresence } from './status.ts'
export { accountNow, stateServerTime } from './clock.ts'
export { laterThan } from './later.ts'
export { fieldTime, keepLaterFields, writeField, type FieldTimeKey } from './fields.ts'
export { WaitingKeys } from './waiting.ts'
export { AccountRecords, keepLaterEntries, keepLaterWrites } from './records.ts'
export type { AccountRecordsOptions } from './records.ts'
export { LeaseHolder } from './lease.ts'
export type { LeaseHolderOptions, LeaseHolderTiming } from './lease.ts'
