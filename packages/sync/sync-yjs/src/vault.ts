/**
 * One account's vault on this device: the account key, held by the relay or unwrapped from one of the user's
 * passkeys, open Yjs documents, and the exchange of sealed frames with the relay. Frames are applied in relay order;
 * the relay delivers each connection's frames in sequence order, which the per-sender counter check relies on.
 */
import { timingSafeEqual } from 'node:crypto'
import * as Y from 'yjs'
import { Deque } from '@aeven/deque'
import {
  documentNaming, fromBase64Url, generateVaultKey, keyIdOf, derivedSecretOf, openEnvelope, proveKey, sealEnvelope, toBase64Url,
  unwrapUnderPasskey, verifyKeyProof, wrapUnderPasskey,
  type DeviceId, type EnvelopeHeader, type EnvelopeKind, type KeyId, type OpaqueId,
} from '@aeven/sync-vault'
import { accountNow, SyncKeyHolderMismatch, type SyncDocument, type SyncKeyHolder, type SyncKeyMode, type SyncPasskey, type SyncPasskeyDevice, type SyncProtection, type SyncState, type SyncStatus } from '@aeven/sync'
import type { SyncOffload } from './offload.ts'
import { publishFrameLimit, publishRequestBytes, type PublishFrame, type RelayConnection, RelayError } from './relay.ts'
import { addsTo, collectable, missingClocks, prepareFrame } from './frames.ts'
import type { SyncStore } from './store.ts'

/** Logical name whose opaque id is the account's local-network tag. */
const LAN_TAG = 'lan/account'

/** Transaction origin of updates that arrived from other devices or local storage. */
const REMOTE = Symbol('sync-remote')

/** The most documents one relay `docs.get` request may name; a relay protocol limit. */
const RELAY_DOCS_LIMIT = 64
/**
 * Logical name of the account document through which a device that waits for a missing update asks the others for
 * it. Each entry names the document, the asking device, and each writer's first missing clock; a device that stores
 * the document answers by publishing what the relay's copy lacks.
 */
const REPAIR_DOCUMENT = 'sync/repair'
/** Most recently accepted sender counters remembered, so a frame received twice is not checked for new content. */
const ACCEPTED_MEMORY = 4096

/** One device's request for the updates its copy of a document waits for. */
interface RepairRequest {
  readonly doc: OpaqueId
  readonly device: DeviceId
  readonly missing: Array<[number, number]>
  /** When the request was written, in milliseconds since the Unix epoch; a changed time asks again. */
  readonly at: number
}

/** Thresholds the provider configures. */
export interface VaultTuning {
  /** Stored updates per document before they are merged into one. */
  compactAfter: number
  /**
   * Stored updates above which a closed document is merged on the sync worker before it is opened. Each stored update
   * of a large document costs about a millisecond of the opening thread to integrate, however small the update is,
   * so a document below {@link compactAfter} can still take hundreds of milliseconds to open.
   */
  openCompactAfter: number
  /**
   * Bytes of updates a document may accumulate since its last merge before they are merged into one, however few
   * they are. Opening a document replays every stored update on the Host's thread, so a few large updates cost
   * what many small ones do.
   */
  compactBytes: number
  /**
   * Frames per document since its last snapshot before the device whose own update crosses the count queues a new
   * one. A device that only receives the document queues one at {@link RECEIVER_SNAPSHOT_FACTOR} times the count.
   */
  snapshotAfter: number
  /** Updates one document may take within `churnWindowMs` before this device warns that it is being rewritten. */
  churnUpdates: number
  /** The period `churnUpdates` is counted over, in milliseconds. */
  churnWindowMs: number
  /** Received frames opened and stored per batch; opening runs on the sync worker, storing in one transaction. */
  applyFrames: number
  /** Pause between two slices while received frames wait, in milliseconds; it bounds the share of CPU and disk catch-up takes. */
  applyPauseMs: number
  /** Frames one catch-up page asks the relay for; the next page waits until the received ones are applied. */
  pageFrames: number
  /** Shortest interval between two status notifications, in milliseconds. */
  statusMs: number
  /** Most queued frames one publish request carries. */
  publishFrames: number
  /** Maximum complete publish request bytes, including base64url and JSON. */
  publishBytes: number
  /**
   * Logical names of documents fetched before the rest of the backlog when this device holds no state for them and
   * has not retired them, such as the conversation and workspace lists a client shows first.
   */
  firstDocuments: readonly string[]
}

/** One copy of the account key `key.get` answers: who holds it and the key wrapped under it. */
type WrappedHolder = SyncKeyHolder & { readonly wrapped: string }

/** The account key state `key.get` answers. */
type RelayKeyState =
  | { readonly mode: 'server'; readonly key: Uint8Array; readonly keyId: KeyId }
  | { readonly mode: 'passkey'; readonly keyId: KeyId; readonly passkeys: readonly WrappedHolder[] }
  | { readonly mode: 'project'; readonly keyId: KeyId }

const DEVICES: ReadonlySet<string> = new Set<SyncPasskeyDevice>(['mac', 'windows', 'linux', 'iphone', 'ipad', 'android', 'chromeos', 'external', 'other'])

/**
 * Validate one key holder the relay describes. A holder stored before the relay recorded kinds reads as a passkey,
 * and a provider, device, or date the relay did not send is left out.
 * @param entry - the relay's entry.
 * @returns the holder.
 * @throws {Error} when the entry names no id.
 */
function parseHolder(entry: unknown): SyncKeyHolder {
  const fields = entry as {
    id?: unknown
    kind?: unknown
    signIn?: unknown
    name?: unknown
    aaguid?: unknown
    device?: unknown
    addedAt?: unknown
  } | null
  if (typeof fields?.id !== 'string' || !BASE64URL.test(fields.id)) throw new Error('the relay sent a malformed key holder')
  return {
    id: fields.id,
    kind: fields.kind === 'recovery' ? 'recovery' : 'passkey',
    ...typeof fields.signIn === 'boolean' ? { signIn: fields.signIn } : {},
    ...typeof fields.name === 'string' && fields.name !== '' ? { name: fields.name } : {},
    ...typeof fields.aaguid === 'string' && /^[0-9a-f]{32}$/.test(fields.aaguid) ? { aaguid: fields.aaguid } : {},
    ...typeof fields.device === 'string' && DEVICES.has(fields.device) ? { device: fields.device as SyncPasskeyDevice } : {},
    ...typeof fields.addedAt === 'string' && !Number.isNaN(Date.parse(fields.addedAt)) ? { addedAt: fields.addedAt } : {},
  }
}

/**
 * The protection fields that follow from the key's holders.
 * @param holders - every copy of the key the relay stores.
 * @returns the passkeys' credential ids and the holders themselves.
 */
function holdersOf(holders: readonly SyncKeyHolder[]): Pick<SyncProtection, 'passkeys' | 'holders'> {
  return { passkeys: holders.filter(holder => holder.kind === 'passkey').map(holder => holder.id), holders }
}

const BASE64URL = /^[A-Za-z0-9_-]+$/

/**
 * Validate the relay's `key.get` answer.
 * @param answer - the answer fields.
 * @returns the key state.
 * @throws {Error} when the answer is malformed.
 */
function parseKeyState(answer: Record<string, unknown>): RelayKeyState {
  const { mode, keyId } = answer
  if (typeof keyId !== 'string' || !BASE64URL.test(keyId)) throw new Error('the relay named no key id')
  if (mode === 'server' || (mode === undefined && typeof answer.key === 'string')) {
    if (typeof answer.key !== 'string') throw new Error('the relay sent no key')
    const key = fromBase64Url(answer.key, 32)
    if (keyIdOf(key) !== keyId) throw new Error('the relay sent a key that does not match its id')
    return { mode: 'server', key, keyId: keyId as KeyId }
  }
  if (mode === 'project') return { mode: 'project', keyId: keyId as KeyId }
  const { passkeys } = answer
  if (mode !== 'passkey' || !Array.isArray(passkeys) || passkeys.length === 0) throw new Error('the relay sent an unknown key state')
  const holders = (passkeys as unknown[]).map((entry) => {
    const wrapped = (entry as { wrapped?: unknown } | null)?.wrapped
    if (typeof wrapped !== 'string') throw new Error('the relay sent a malformed passkey')
    return { ...parseHolder(entry), wrapped }
  })
  return { mode: 'passkey', keyId: keyId as KeyId, passkeys: holders }
}

/**
 * The entry `key.protect` and `passkey.add` send for a passkey or recovery key: the key wrapped under it, with the
 * provider and device that let a locked device name it later.
 * @param holder - the passkey's or recovery key's id and secret, and what is known about it.
 * @param key - the account key.
 * @returns the request field.
 */
function holderRequest(holder: SyncPasskey, key: Uint8Array): Record<string, string> {
  return {
    id: holder.credentialId,
    wrapped: wrapUnderPasskey(holder.prf, holder.credentialId, key),
    kind: holder.kind ?? 'passkey',
    ...holder.aaguid === undefined ? {} : { aaguid: holder.aaguid },
    ...holder.device === undefined ? {} : { device: holder.device },
  }
}

/** Settles after a real timer, so I/O, HTTP, and the agent loop run before the next slice. */
function pause(ms: number): Promise<void> {
  return new Promise((resolve) => { setTimeout(resolve, ms) })
}

/**
 * How many times `snapshotAfter` frames a device that did not write the last one lets pass before it queues a
 * snapshot itself. Every device counts the same frames, so without the gap each would upload the whole document at
 * the same frame; with it the writer's snapshot arrives first and resets the receivers' counts, and a receiver
 * still bounds the relay's backlog when the writer cannot snapshot, as while its copy waits for a missing update.
 */
const RECEIVER_SNAPSHOT_FACTOR = 2

interface OpenDoc {
  doc: Y.Doc
  handles: number
}

/**
 * Diagnostics sink for frames that are dropped rather than applied and for documents rewritten at a high rate;
 * `error` is undefined when none caused the warning.
 */
export type VaultWarn = (message: string, error: unknown) => void

/** Delivers local update frames to the account's devices linked on the local network. */
export interface LanSender {
  /**
   * Whether any device is linked now; the vault prepares no frame while none is.
   * @returns whether a frame sent now reaches at least one device.
   */
  hasPeers(): boolean
  /**
   * Deliver a frame to every linked device.
   * @param frame - a prepared frame.
   */
  send(frame: Uint8Array): void
}

/** One account's vault on this device. */
export class AccountVault {
  private readonly device: DeviceId
  /** The connection exchanging frames: set once this device holds the key the relay names. */
  private relay: RelayConnection | undefined
  /** The open connection, including one that waits for the user to unlock or confirm the key. */
  private connection: RelayConnection | undefined
  /** The key state the relay last answered. */
  private relayKey: RelayKeyState | undefined
  private protection: SyncProtection | undefined
  private error: 'upload' | 'download' | 'sign-in' | undefined
  private state: SyncState
  private flushing: Promise<void> | undefined
  private lanSender: LanSender | undefined
  /** Counts {@link restart}s, so work begun under an earlier account key stores nothing when it ends. */
  private generation = 0
  private readonly streamWatchers = new Map<OpaqueId, Set<(payload: Uint8Array) => void>>()
  private readonly docs = new Map<OpaqueId, OpenDoc>()
  /** Documents with a snapshot queued that the sync worker has not sealed yet. */
  private readonly snapshotting = new Set<OpaqueId>()
  /** Updates each document took in its current churn window. */
  private readonly churn = new Map<OpaqueId, { since: number; updates: number; warned: boolean }>()
  /**
   * Ids already derived under {@link documentIdsKey}. Every derivation is a keyed hash, and status reads, routing,
   * and each account's documents ask for the same names thousands of times while a Host starts.
   */
  private readonly documentIds = new Map<string, OpaqueId>()
  /** The account key {@link documentIds} was derived under; another key empties the map. */
  private documentIdsKey: Uint8Array | undefined
  /** Names documents under {@link documentIdsKey}; set whenever that key is. */
  private naming: ((name: string) => OpaqueId) | undefined
  /** Frames the relay delivered that wait to be applied, in sequence order. */
  private readonly inbound = new Deque<{ seq: number; frame: Uint8Array }>()
  /** The highest sequence number received, applied or still waiting; the next page starts after it. */
  private received = 0
  private applying: Promise<void> | undefined
  private statusTimer: ReturnType<typeof setTimeout> | undefined
  private statusAt = 0
  /** Set when {@link dispose} starts; the owner closes the store right after disposal, so no status report may follow. */
  private disposed = false
  /** The background catch-up of the current connection. */
  private catchingUp: Promise<void> | undefined
  /** Whether the once-per-store comparison with the relay's copies is running. */
  private reconciling = false
  /** The most changes waiting since the outbox was last empty. */
  private queued = 0
  /** Each document's compaction and snapshot, one at a time. */
  private readonly maintenance = new Map<OpaqueId, Promise<void>>()
  /** The pass of each document that waits for the running one; what falls due meanwhile joins it. */
  private readonly waitingPasses = new Map<OpaqueId, {
    readonly due: { snapshot: boolean; compact: boolean }
    readonly settled: Promise<void>
  }>()
  /** Sender counters accepted recently, `device:document:counter`, oldest first. */
  private readonly accepted = new Set<string>()
  /** The repair document, open while this vault serves the account. */
  private repairDoc: SyncDocument | undefined
  /** Other devices' repair requests this device answered, `key@at`. */
  private readonly repairsAnswered = new Set<string>()

  /**
   * @param store - the account's local store.
   * @param tuning - compaction and snapshot thresholds.
   * @param statusChanged - called whenever {@link status} may have changed.
   * @param documentChanged - called after another device's change to a document was stored.
   * @param warn - receives dropped-frame diagnostics.
   * @param offload - the provider's sync worker for opening frames and compacting documents.
   * @param startedOver - called after the account's documents were dropped because its key changed.
   * @param projectKey - for a shared project's vault, the project key the member's device holds; the relay must
   * answer `key.get` with the project mode and that key's id.
   */
  constructor(
    private readonly store: SyncStore,
    private readonly tuning: VaultTuning,
    private readonly statusChanged: () => void,
    private readonly documentChanged: (id: OpaqueId) => void,
    private readonly warn: VaultWarn,
    private readonly offload: SyncOffload,
    private readonly startedOver: () => void,
    private readonly projectKey?: () => Uint8Array,
  ) {
    this.device = store.deviceId()
    this.received = store.relayCursor()
    this.state = !store.enabled() ? 'disabled' : store.accountKey() === undefined ? 'starting' : 'offline'
    const mode = store.keyMode()
    if (mode !== undefined) {
      this.protection = { mode, locked: mode === 'passkey' && store.accountKey() === undefined, downgraded: false, passkeys: [], holders: [] }
    }
  }

  /**
   * Record whether the relay refused every credential this device holds for the account, so the status asks for a
   * sign-in instead of reporting the account as merely offline.
   * @param needed - true after the last credential was refused, false once a connection opened.
   */
  setSignInNeeded(needed: boolean): void {
    if (needed === (this.error === 'sign-in')) return
    if (needed) this.error = 'sign-in'
    else if (this.error === 'sign-in') this.error = undefined
    this.changed()
  }

  /**
   * Report a possible status change at most every {@link VaultTuning.statusMs}: the first change at once and the
   * last one of a burst, such as an acknowledgement per published frame, after the interval. Nothing is reported
   * once disposal has started.
   */
  private changed(): void {
    if (this.disposed || this.statusTimer !== undefined) return
    const wait = this.statusAt + this.tuning.statusMs - Date.now()
    if (wait <= 0) {
      this.statusAt = Date.now()
      this.statusChanged()
      return
    }
    this.statusTimer = setTimeout(() => {
      this.statusTimer = undefined
      this.statusAt = Date.now()
      this.statusChanged()
    }, wait)
  }

  private key(): Uint8Array | undefined {
    return this.store.enabled() ? this.store.accountKey() : undefined
  }

  /**
   * The account key this device holds, whether or not it syncs now: while the user has sync off, documents still open
   * and take changes, which are stored here and wait in the outbox.
   */
  private requireKey(): Uint8Array {
    const key = this.store.accountKey()
    if (key === undefined) throw new Error('this device does not sync the account')
    return key
  }

  /**
   * Report whether this device holds the account key, so documents can open.
   * @returns whether the key is present.
   */
  ready(): boolean {
    return this.key() !== undefined
  }

  /**
   * Report whether the user lets this device sync the account.
   * @returns the stored preference.
   */
  enabled(): boolean {
    return this.store.enabled()
  }

  /**
   * Turn syncing on or off for this device. Turning it off keeps the local copy, whose documents still open and take
   * changes; turning it on again resumes from where the device stopped and sends those changes.
   * @param enabled - whether this device syncs the account.
   */
  setEnabled(enabled: boolean): void {
    this.store.setEnabled(enabled)
    if (!enabled) {
      this.relay = undefined
      this.connection?.close()
      this.dropInbound()
    }
    this.setState(!enabled ? 'disabled' : this.store.accountKey() === undefined ? 'starting' : 'offline')
  }

  /**
   * Read the current sync status.
   * @returns the state, device, and outbox counters.
   */
  status(): SyncStatus {
    const pending = this.store.pending()
    this.queued = pending === 0 ? 0 : Math.max(this.queued, pending)
    return {
      state: this.state, device: this.device, pending, queued: this.queued,
      ...this.state === 'disabled' && this.store.accountKey() !== undefined ? { documents: true } : {},
      ...this.catchingUp !== undefined || this.applying !== undefined ? { catchingUp: true } : {},
      ...this.error === undefined ? {} : { error: this.error },
      ...this.protection === undefined ? {} : { protection: this.protection },
    }
  }

  /**
   * Whether nothing of the account is being stored, sent, or merged right now.
   * @returns true while no frame waits either way and no document's maintenance runs.
   */
  idle(): boolean {
    return this.applying === undefined && this.catchingUp === undefined && this.flushing === undefined && this.maintenance.size === 0
  }

  private setState(state: SyncState): void {
    if (this.state === state) return
    this.state = state
    this.changed()
  }

  /**
   * Read the account key state over a new connection. When this device holds the key the relay names it starts
   * sending queued frames and catches up in the background; otherwise it stays in `starting` until the user unlocks
   * the account with a passkey or confirms a key the relay took back.
   * @param relay - an open connection for the account.
   */
  async attach(relay: RelayConnection): Promise<void> {
    if (!this.store.enabled()) return
    this.connection = relay
    this.setState(this.ready() ? 'connecting' : 'starting')
    const state = parseKeyState(await relay.request('key.get'))
    if (this.connection !== relay) return
    this.relayKey = state
    if ((state.mode === 'project') !== (this.projectKey !== undefined)) throw new Error('the relay sent another scope\'s key state')
    if (state.mode === 'project') {
      const key = this.projectKey?.()
      if (key !== undefined && keyIdOf(key) === state.keyId) {
        this.protection = { mode: 'project', locked: false, downgraded: false, passkeys: [], holders: [] }
        this.useKey(relay, key, 'project')
        return
      }
      // The members moved to a key this device was not given yet; it syncs again once it joins with that key.
      if (this.store.dropAccountKey()) this.restart()
      this.protection = { mode: 'project', locked: true, downgraded: false, passkeys: [], holders: [] }
      this.setState('starting')
      this.changed()
      return
    }
    if (state.mode === 'server') {
      // A relay that held no key while this device last saw a passkey hold it took the key back, whether another
      // device turned protection off or the relay did it on its own; the user decides before anything is sent.
      if (this.store.keyMode() === 'passkey') {
        this.protection = { mode: 'server', locked: false, downgraded: true, passkeys: [], holders: [] }
        this.setState('starting')
        this.changed()
        return
      }
      this.protection = { mode: 'server', locked: false, downgraded: false, passkeys: [], holders: [] }
      this.useKey(relay, state.key, 'server')
      return
    }
    this.store.setKeyMode('passkey')
    const held = holdersOf(state.passkeys.map(({ wrapped: _wrapped, ...holder }) => holder))
    const local = this.store.accountKey()
    if (local !== undefined && keyIdOf(local) === state.keyId) {
      this.protection = { mode: 'passkey', locked: false, downgraded: false, ...held }
      this.goOnline(relay)
      return
    }
    // The key moved to one this device does not hold; nothing kept under the earlier one can reach the relay again.
    if (this.store.dropAccountKey()) this.restart()
    this.protection = { mode: 'passkey', locked: true, downgraded: false, ...held }
    this.setState('starting')
    this.changed()
  }

  /** Hold `key` and exchange frames under it over `relay`. */
  private useKey(relay: RelayConnection | undefined, key: Uint8Array, mode: SyncKeyMode): void {
    if (this.store.setAccountKey(key, mode)) this.restart()
    if (relay === undefined || this.connection !== relay) {
      this.setState('offline')
      return
    }
    this.goOnline(relay)
  }

  private goOnline(relay: RelayConnection): void {
    this.relay = relay
    const catchingUp = this.catchUp(relay).then(() => {
      if (this.relay === relay && this.error === 'download') this.error = undefined
      if (this.relay === relay) void this.reconcileOnce(relay)
      if (this.relay === relay) this.answerRepairsLogged()
    }, (error: unknown) => {
      if (this.relay !== relay) return
      this.error = 'download'
      this.warn('sync: catching up with the relay failed', error)
      relay.close()
    }).finally(() => {
      if (this.catchingUp !== catchingUp) return
      this.catchingUp = undefined
      this.changed()
    })
    this.catchingUp = catchingUp
    this.setState('online')
    this.changed()
    void this.flush()
  }

  /** The store started over under another key: drop what was received or open under the earlier one. */
  private restart(): void {
    this.generation += 1
    this.received = 0
    this.queued = 0
    this.inbound.clear()
    for (const open of this.docs.values()) open.doc.destroy()
    this.docs.clear()
    this.repairDoc = undefined
    this.repairsAnswered.clear()
    // Unthrottled: local-network links still announce and answer under the earlier key until the provider hears it.
    this.statusChanged()
    this.startedOver()
  }

  /**
   * Stop sending frames over the connection and wait for the publish in flight, so a key change requested next is
   * the last thing the relay sees under the earlier key.
   * @returns the open connection.
   */
  private async quiesce(): Promise<RelayConnection> {
    const relay = this.connection
    if (relay === undefined) throw new Error('changing the account key needs a connection to the relay')
    this.relay = undefined
    await this.flushing
    return relay
  }

  /**
   * Create a new account key held by a passkey and have the relay keep it only wrapped under that passkey.
   * @param passkey - the new passkey's credential id and PRF output.
   */
  async protect(passkey: SyncPasskey): Promise<void> {
    if (this.protection?.mode !== 'server' || this.protection.downgraded || !this.ready()) {
      throw new Error('only an account whose key the relay holds can move it to a passkey')
    }
    const relay = await this.quiesce()
    const key = generateVaultKey()
    let answer: Record<string, unknown>
    try {
      answer = await relay.request('key.protect', {
        keyId: keyIdOf(key),
        passkey: holderRequest(passkey, key),
        ...passkey.signIn === undefined ? {} : { signIn: passkey.signIn },
      })
    } catch (error) {
      if (this.connection === relay) this.goOnline(relay)
      throw error
    }
    const described = Array.isArray(answer.entries) ? (answer.entries as unknown[]).map(parseHolder) : [{ id: passkey.credentialId, kind: 'passkey' as const }]
    this.protection = { mode: 'passkey', locked: false, downgraded: false, ...holdersOf(described) }
    this.useKey(relay, key, 'passkey')
  }

  /**
   * Unwrap the account key with one of its passkeys.
   * @param passkey - the passkey's credential id and PRF output.
   * @throws {Error} when the passkey holds no copy of the key or its copy does not open.
   */
  unlock(passkey: SyncPasskey): void {
    const state = this.relayKey
    if (state?.mode !== 'passkey' || this.protection?.locked !== true) throw new Error('the account is not locked')
    const entry = state.passkeys.find(({ id }) => id === passkey.credentialId)
    if (entry === undefined) throw new SyncKeyHolderMismatch('this passkey does not hold the account key')
    const key = unwrapUnderPasskey(passkey.prf, entry.id, state.keyId, entry.wrapped)
    this.protection = { ...this.protection, locked: false }
    this.useKey(this.connection, key, 'passkey')
  }

  /**
   * Wrap the account key under one more passkey.
   * @param passkey - the passkey's credential id and PRF output.
   */
  async addPasskey(passkey: SyncPasskey): Promise<void> {
    const key = this.unlockedPasskeyKey()
    const relay = this.requireConnection()
    const answer = await relay.request('passkey.add', {
      passkey: holderRequest(passkey, key),
      ...passkey.signIn === undefined ? {} : { signIn: passkey.signIn },
    })
    this.setPasskeys(answer)
  }

  /**
   * Drop one passkey's copy of the account key.
   * @param credentialId - the passkey's credential id.
   */
  async removePasskey(credentialId: string): Promise<void> {
    this.unlockedPasskeyKey()
    const answer = await this.requireConnection().request('passkey.remove', { id: credentialId })
    this.setPasskeys(answer)
  }

  /**
   * Give one copy of the account key a name.
   * @param id - the passkey's credential id or the recovery key's id.
   * @param name - the name.
   */
  async renamePasskey(id: string, name: string): Promise<void> {
    this.unlockedPasskeyKey()
    const answer = await this.requireConnection().request('passkey.rename', { id, name })
    this.setPasskeys(answer)
  }

  /**
   * Hand the account key back to the relay, which creates a new one. A locked device holds no documents of the
   * passkey key, so after taking the new key it starts over and its Consumers publish their data again.
   */
  async unprotect(): Promise<void> {
    if (this.protection?.mode !== 'passkey') throw new Error('the account key is not held by a passkey')
    const locked = this.protection.locked
    if (!locked) this.unlockedPasskeyKey()
    const relay = await this.quiesce()
    let answer: Record<string, unknown>
    try {
      answer = await relay.request('key.unprotect')
    } catch (error) {
      if (this.connection === relay) this.goOnline(relay)
      throw error
    }
    const state = parseKeyState({ ...answer, mode: 'server' })
    if (state.mode !== 'server') throw new Error('the relay returned no key')
    this.relayKey = state
    this.protection = { mode: 'server', locked: false, downgraded: false, passkeys: [], holders: [] }
    const hadKey = this.store.accountKey() !== undefined
    this.useKey(relay, state.key, 'server')
    if (locked && !hadKey) this.restart()
  }

  /** Sync under the key the relay took back from the account's passkeys. */
  acceptServerKey(): void {
    const state = this.relayKey
    if (state?.mode !== 'server' || this.protection?.downgraded !== true) throw new Error('the relay did not take the key back')
    this.protection = { mode: 'server', locked: false, downgraded: false, passkeys: [], holders: [] }
    this.useKey(this.connection, state.key, 'server')
  }

  private unlockedPasskeyKey(): Uint8Array {
    const key = this.key()
    if (this.protection?.mode !== 'passkey' || this.protection.locked || key === undefined) {
      throw new Error('the account key is not held by a passkey on this device')
    }
    return key
  }

  private requireConnection(): RelayConnection {
    if (this.connection === undefined) throw new Error('changing the account passkeys needs a connection to the relay')
    return this.connection
  }

  private setPasskeys(answer: Record<string, unknown>): void {
    const { passkeys, entries } = answer
    if (!Array.isArray(passkeys) || passkeys.some(id => typeof id !== 'string')) throw new Error('the relay returned malformed passkeys')
    // A relay deployed before it described holders answers only ids; those read as passkeys.
    const holders = Array.isArray(entries) ? (entries as unknown[]).map(parseHolder) : (passkeys as string[]).map(id => ({ id, kind: 'passkey' as const }))
    if (this.protection !== undefined) this.protection = { ...this.protection, ...holdersOf(holders) }
    this.changed()
  }

  /**
   * Take the relay's backlog one page at a time: each page is requested only after the frames of the previous one
   * were applied, so a long history never sits in memory or on the event loop at once. The last page also
   * subscribes the connection to frames published from then on. A relay that ignores the page size pushes the
   * whole backlog and answers without `more`; its frames are applied the same way.
   * @param relay - the open connection.
   */
  private async catchUp(relay: RelayConnection): Promise<void> {
    await this.fetchFirst(relay)
    for (;;) {
      await this.applied()
      if (this.relay !== relay) return
      const answer = await relay.request('sync', { since: Math.max(this.received, this.store.relayCursor()), limit: this.tuning.pageFrames })
      if (answer.more !== true) break
    }
    await this.applied()
  }

  /**
   * Fetch the stored frames of the configured first documents this device holds no state for, and apply them
   * before the backlog. The relay cursor stays where it is: `sync` delivers the same frames again in order and the
   * replay check drops them. A relay without `docs.get` refuses the request, and catch-up proceeds as before.
   * @param relay - the open connection.
   */
  private async fetchFirst(relay: RelayConnection): Promise<void> {
    // A retired document stores nothing it receives, so fetching it would download it again on every connection.
    const ids = [...new Set(this.tuning.firstDocuments.map(name => this.documentId(name)))]
      .filter(id => this.store.docUpdateCount(id) === 0 && !this.store.isRetired(id))
    if (ids.length === 0) return
    let after = 0
    for (;;) {
      let answer: Record<string, unknown>
      try {
        answer = await relay.request('docs.get', { ids, after })
      } catch (error) {
        if (error instanceof RelayError && error.code === 'bad-request') return
        throw error
      }
      if (this.relay !== relay) return
      const frames = (answer.frames as Array<{ seq: number; frame: string }>)
        .map(({ seq, frame }) => ({ seq, frame: new Uint8Array(Buffer.from(frame, 'base64url')) }))
      if (frames.length > 0) await this.applyFrames(frames, false)
      const last = frames.at(-1)
      if (answer.more !== true || last === undefined) return
      after = last.seq
    }
  }

  /**
   * Once per store, compare every document this device wrote with the relay's copy and publish what the relay's copy
   * lacks. Updates the account's other devices refused, such as those sent while this device's counters had
   * restarted, reach them this way: the relay deletes them once a later snapshot of another device covers them, so
   * only this device still holds them. Runs after catch-up, one relay request of documents at a time; a dropped
   * connection or a failure leaves the pass to the next connection.
   * @param relay - the open connection.
   */
  private async reconcileOnce(relay: RelayConnection): Promise<void> {
    if (this.reconciling || this.store.reconciled()) return
    this.reconciling = true
    try {
      const key = this.key()
      if (key === undefined) return
      const generation = this.generation
      const current = (): boolean => this.relay === relay && this.generation === generation
      // Frames still queued reach the relay first, so they are not sent a second time as part of a difference.
      await this.flush()
      if (!current() || this.store.pending() > 0) return
      const ids = this.store.writtenDocuments()
      for (let start = 0; start < ids.length; start += RELAY_DOCS_LIMIT) {
        const batch = ids.slice(start, start + RELAY_DOCS_LIMIT)
        const held = await this.relayCopies(relay, batch, key)
        if (held === undefined || !current()) return
        let queued = false
        for (const id of batch) {
          if (!current()) return
          const sent = await this.offload.reconcile({
            path: this.store.path, doc: id, held: held.get(id) ?? [], accountKey: key, device: this.device,
          })
          queued ||= sent
        }
        if (queued) void this.flush()
        await pause(this.tuning.applyPauseMs)
        if (this.generation !== generation) return
      }
      this.store.markReconciled()
    } catch (error) {
      this.warn('sync: comparing documents with the relay failed; the next connection compares them again', error)
    } finally {
      this.reconciling = false
    }
  }

  /**
   * Read what the account's other devices received of some documents: the updates and snapshots the relay holds,
   * without this device's frames they refused. A document another device snapshotted is that device's whole copy plus
   * the frames after it, so this device's frames do not count toward it. Otherwise this device's frames count while
   * their counters rise in relay order; from the first one whose counter does not exceed an earlier one, which the
   * other devices refused as a replay, none do.
   * @param relay - the open connection.
   * @param ids - the documents, at most {@link RELAY_DOCS_LIMIT}.
   * @param key - the account key.
   * @returns the payloads per document, or undefined when the relay does not answer `docs.get`.
   */
  private async relayCopies(
    relay: RelayConnection, ids: readonly OpaqueId[], key: Uint8Array,
  ): Promise<Map<OpaqueId, Uint8Array[]> | undefined> {
    const frames = new Map<OpaqueId, Array<{ own: boolean; snapshot: boolean; counter: number; payload: Uint8Array }>>()
    const parts = new Map<string, { pieces: Uint8Array[]; received: Set<number> }>()
    let after = 0
    for (;;) {
      let answer: Record<string, unknown>
      try {
        answer = await relay.request('docs.get', { ids, after })
      } catch (error) {
        if (error instanceof RelayError && error.code === 'bad-request') return undefined
        throw error
      }
      const page = (answer.frames as Array<{ seq: number; frame: string }>)
        .map(({ seq, frame }) => ({ seq, frame: new Uint8Array(Buffer.from(frame, 'base64url')) }))
      for (const opened of await this.offload.open(page, key)) {
        if ('error' in opened) continue
        const { header } = opened
        if (header.kind !== 'update' && header.kind !== 'snapshot') continue
        let payload: Uint8Array | undefined = opened.payload
        const fragment = header.fragment
        if (fragment !== undefined) {
          const transfer = `${header.device}:${String(header.counter)}:${fragment.id}`
          const transferParts = parts.get(transfer) ?? { pieces: [], received: new Set<number>() }
          transferParts.pieces[fragment.index] = opened.payload
          transferParts.received.add(fragment.index)
          parts.set(transfer, transferParts)
          payload = transferParts.received.size === fragment.count ? new Uint8Array(Buffer.concat(transferParts.pieces)) : undefined
          if (payload !== undefined) parts.delete(transfer)
        }
        if (payload === undefined) continue
        const list = frames.get(header.id) ?? []
        list.push({ own: header.device === this.device, snapshot: header.kind === 'snapshot', counter: header.counter, payload })
        frames.set(header.id, list)
      }
      const last = page.at(-1)
      if (answer.more !== true || last === undefined) break
      after = last.seq
    }
    const held = new Map<OpaqueId, Uint8Array[]>()
    for (const [id, list] of frames) {
      let ownCount = !list.some(frame => !frame.own && frame.snapshot)
      let highest = -1
      const payloads: Uint8Array[] = []
      for (const frame of list) {
        if (!frame.own) {
          payloads.push(frame.payload)
          continue
        }
        if (frame.counter <= highest) ownCount = false
        highest = Math.max(highest, frame.counter)
        if (ownCount) payloads.push(frame.payload)
      }
      held.set(id, payloads)
    }
    return held
  }

  /** @returns when every received frame is applied. */
  private async applied(): Promise<void> {
    while (this.applying !== undefined) await this.applying
  }

  /**
   * The relay connection closed. After {@link dispose} it only drops the connection: the socket's close event can
   * arrive after the owner closed the store, so the store is not read.
   */
  detach(): void {
    this.relay = undefined
    this.connection = undefined
    if (this.disposed) return
    if (this.store.enabled()) this.setState(this.store.accountKey() === undefined ? 'starting' : 'offline')
  }

  /**
   * Take one frame the relay delivered. It is applied in the background, in sequence order, so the socket
   * callback stays short however many frames a catch-up delivers. A frame arriving after {@link dispose} is dropped
   * unread; it stays on the relay after the stored cursor.
   * @param seq - its relay sequence number.
   * @param frame - the sealed frame.
   */
  receiveFrame(seq: number, frame: Uint8Array): void {
    if (this.disposed || !this.ready()) return
    // A replayed frame fails its counter check when applied; the highest number only resumes catch-up.
    this.received = Math.max(this.received, seq)
    this.inbound.pushBack({ seq, frame })
    this.applying ??= this.applyInbound().finally(() => {
      this.applying = undefined
      this.changed()
    })
    this.changed()
  }

  /** Drop the frames not applied yet; they stay on the relay after the stored cursor, where catch-up resumes. */
  private dropInbound(): void {
    this.inbound.clear()
    this.received = this.store.relayCursor()
  }

  private async applyInbound(): Promise<void> {
    while (this.inbound.size > 0) {
      try {
        await this.applyBatch()
      } catch (error) {
        // Frames taken from the queue were not stored; reconnecting replays them from the stored cursor.
        this.error = 'download'
        this.changed()
        this.warn('sync: applying received frames failed; catching up again', error)
        this.dropInbound()
        const relay = this.relay
        this.detach()
        relay?.close()
        return
      }
      // A single live frame applies at once; a backlog leaves the CPU and the disk to the rest of the Host between batches.
      if (this.inbound.size > 0) await pause(this.tuning.applyPauseMs)
    }
  }

  /** Open one batch of received frames on the sync worker and store what it opened in one transaction. */
  private async applyBatch(): Promise<void> {
    const key = this.key()
    if (key === undefined) {
      this.dropInbound()
      return
    }
    const frames: Array<{ seq: number; frame: Uint8Array }> = []
    for (let next = this.inbound.popFront(); next !== undefined; next = this.inbound.popFront()) {
      frames.push(next)
      if (frames.length >= this.tuning.applyFrames) break
    }
    await this.applyFrames(frames, true)
  }

  /**
   * Open received frames on the sync worker, store what they carry in one transaction, and update open documents.
   * @param frames - frames in relay sequence order.
   * @param advance - whether the frames are the relay's backlog in order, so the cursor moves past them.
   */
  private async applyFrames(frames: Array<{ seq: number; frame: Uint8Array }>, advance: boolean): Promise<void> {
    const key = this.key()
    if (key === undefined) return
    const generation = this.generation
    const opened = await this.offload.open(frames, key)
    // The store started over under another key while the worker opened the frames: they and their cursor belong to the
    // earlier key.
    if (this.generation !== generation) return
    const applied = new Map<OpaqueId, Uint8Array[]>()
    // Frames stored after the last snapshot another device sent in this batch, for the documents it sent one of.
    const sinceSnapshot = new Map<OpaqueId, number>()
    const stored = (header: EnvelopeHeader, payload: Uint8Array): void => {
      const updates = applied.get(header.id)
      if (updates === undefined) applied.set(header.id, [payload])
      else updates.push(payload)
      if (header.kind === 'snapshot') sinceSnapshot.set(header.id, 0)
      else if (sinceSnapshot.has(header.id)) sinceSnapshot.set(header.id, (sinceSnapshot.get(header.id) as number) + 1)
    }
    const held = new Map<OpaqueId, Map<number, number>>()
    this.store.transaction(() => {
      for (const result of opened) {
        if ('error' in result) {
          this.warn(`sync: dropped relay frame ${String(result.seq)}`, new Error(result.error))
          continue
        }
        const { header } = result
        const apply = header.device !== this.device && (header.kind === 'update' || header.kind === 'snapshot')
        if (!apply) continue
        const sent = `${header.device}:${header.id}:${String(header.counter)}`
        if (!this.store.isNewCounter(header.device, header.id, header.counter)) {
          // A frame that arrived after a later one of its sender is applied when it carries what this copy lacks.
          if (header.fragment !== undefined || this.accepted.has(sent) || this.store.isRetired(header.id)) continue
          const state = held.get(header.id) ?? this.stateOf(header.id)
          held.set(header.id, state)
          if (!addsTo(result.payload, state)) continue
          this.remember(sent)
          this.store.appendDocUpdate(header.id, result.payload)
          for (const [client, clock] of Y.decodeStateVector(Y.encodeStateVectorFromUpdate(result.payload))) {
            state.set(client, Math.max(state.get(client) ?? 0, clock))
          }
          stored(header, result.payload)
          continue
        }
        const payload = this.store.assemble(header, result.payload)
        if (payload === undefined || !this.store.acceptCounter(header.device, header.id, header.counter)) continue
        this.remember(sent)
        // A retired document's frames are counted, so they are not offered again, and not stored.
        if (this.store.isRetired(header.id)) continue
        this.store.appendDocUpdate(header.id, payload)
        stored(header, payload)
      }
      if (advance) this.store.setRelayCursor((frames.at(-1) as { seq: number }).seq)
    })
    for (const [id, updates] of applied) {
      const open = this.docs.get(id)
      if (open !== undefined) {
        // One transaction, so observers hear of the batch once, with every key it changed.
        open.doc.transact(() => { for (const update of updates) Y.applyUpdate(open.doc, update, REMOTE) }, REMOTE)
        this.noteMissing(id, missingClocks(open.doc))
      }
      const afterSnapshot = sinceSnapshot.get(id)
      // Another device's snapshot let the relay prune the document: one from this device would repeat it.
      if (afterSnapshot !== undefined) this.store.resetSinceSnapshot(id)
      this.afterAppend(id, afterSnapshot ?? updates.length, false)
      this.documentChanged(id)
    }
  }

  /** Remember one accepted sender counter, forgetting the oldest beyond {@link ACCEPTED_MEMORY}. */
  private remember(sent: string): void {
    this.accepted.add(sent)
    if (this.accepted.size <= ACCEPTED_MEMORY) return
    for (const oldest of this.accepted) {
      this.accepted.delete(oldest)
      break
    }
  }

  /**
   * The state vector of this device's copy of a document: the open document's, or one built from the stored updates.
   * @param id - the document.
   * @returns each writer's next clock the copy lacks.
   */
  private stateOf(id: OpaqueId): Map<number, number> {
    const open = this.docs.get(id)
    if (open !== undefined) return Y.decodeStateVector(Y.encodeStateVector(open.doc))
    const doc = new Y.Doc()
    try {
      for (const update of this.store.docUpdates(id)) Y.applyUpdate(doc, update)
      return Y.decodeStateVector(Y.encodeStateVector(doc))
    } finally {
      doc.destroy()
    }
  }

  /**
   * Keep this device's repair request for a document in step with what its copy waits for: write it while writer
   * clocks are missing, and remove it once none are.
   * @param id - the document.
   * @param missing - each writer's first missing clock, empty when the copy is complete.
   */
  private noteMissing(id: OpaqueId, missing: Array<[number, number]>): void {
    if (this.key() === undefined || id === this.documentId(REPAIR_DOCUMENT)) return
    const requests = this.repairRequests()
    const key = `${id}:${this.device}`
    const current = requests.get(key)
    if (missing.length === 0) {
      if (current !== undefined) requests.delete(key)
      return
    }
    if (current !== undefined && JSON.stringify(current.missing) === JSON.stringify(missing)) return
    this.warn(`sync: document ${id} waits for updates it never received; asking the account's other devices for them`, new Error(JSON.stringify(missing)))
    requests.set(key, { doc: id, device: this.device, missing, at: accountNow() })
  }

  /** The repair document's requests, opening it and answering other devices' requests as they arrive. */
  private repairRequests(): Y.Map<RepairRequest> {
    if (this.repairDoc === undefined) {
      const handle = this.openDocument(REPAIR_DOCUMENT)
      this.repairDoc = handle
      handle.doc.getMap<RepairRequest>('requests').observe((_event, transaction) => {
        if (transaction.origin === REMOTE) this.answerRepairsLogged()
      })
    }
    return this.repairDoc.doc.getMap<RepairRequest>('requests')
  }

  /** Answer repair requests; a failure is reported, never thrown to a caller that is not waiting. */
  private answerRepairsLogged(): void {
    try {
      this.answerRepairs()
    } catch (error) {
      this.warn('sync: answering repair requests failed; the next connection answers them', error)
    }
  }

  /**
   * Answer other devices' repair requests for documents this device stores: publish this device's whole copy of each,
   * once per request.
   */
  private answerRepairs(): void {
    if (this.relay === undefined || this.key() === undefined) return
    for (const [entry, request] of this.repairRequests().entries()) {
      const tag = `${entry}@${String(request.at)}`
      if (request.device === this.device || this.repairsAnswered.has(tag) || this.store.docUpdateCount(request.doc) === 0) continue
      this.repairsAnswered.add(tag)
      try {
        // The whole stored copy, as one new update: the relay's copy can hold a snapshot of the asking device that
        // already claims the clocks it waits for, and the updates it names can depend on earlier ones of other
        // writers, so neither a comparison with the relay nor only the named updates is sure to complete it. A new
        // counter makes every device accept it, whichever build it runs.
        const state = Y.mergeUpdates(this.store.docUpdates(request.doc))
        this.store.transaction(() => { this.store.enqueue(this.seal('update', request.doc, state)) })
        void this.flush()
      } catch (error) {
        this.repairsAnswered.delete(tag)
        this.warn(`sync: answering the repair request for ${request.doc} failed; the next connection answers it`, error)
      }
    }
  }

  /**
   * The opaque id of a logical document name.
   * @param name - the logical name.
   * @returns the id the relay and `sync/document` use.
   */
  documentId(name: string): OpaqueId {
    const key = this.requireKey()
    if (this.documentIdsKey === undefined || !timingSafeEqual(key, this.documentIdsKey)) {
      this.documentIds.clear()
      this.documentIdsKey = key
      this.naming = documentNaming(key)
    }
    let id = this.documentIds.get(name)
    if (id === undefined) {
      id = (this.naming as (name: string) => OpaqueId)(name)
      this.documentIds.set(name, id)
    }
    return id
  }

  /**
   * Derive a secret for one purpose from the account key.
   * @param label - the purpose.
   * @returns the secret, the same on every device that holds the key.
   */
  secret(label: string): string {
    return derivedSecretOf(this.requireKey(), label)
  }

  /**
   * Open a document by logical name.
   * @param name - the logical name.
   * @returns a handle on the live document.
   */
  openDocument(name: string): SyncDocument {
    const id = this.documentId(name)
    let open = this.docs.get(id)
    if (open === undefined) {
      const doc = new Y.Doc({ gcFilter: collectable })
      // One transaction for the whole replay: each update applied on its own pays a transaction's cleanup.
      doc.transact(() => {
        for (const update of this.store.docUpdates(id)) Y.applyUpdate(doc, update, REMOTE)
      }, REMOTE)
      doc.on('update', (update: Uint8Array, origin: unknown) => {
        if (origin !== REMOTE) this.localUpdate(id, update)
      })
      open = { doc, handles: 0 }
      this.docs.set(id, open)
      this.noteMissing(id, missingClocks(doc))
    }
    open.handles += 1
    const handle = open
    let closed = false
    return {
      doc: handle.doc,
      close: () => {
        if (closed) return
        closed = true
        handle.handles -= 1
        if (handle.handles > 0) return
        // A key change already dropped and destroyed the document.
        if (this.docs.get(id) === handle) this.docs.delete(id)
        handle.doc.destroy()
      },
    }
  }

  /**
   * Queue one stream batch behind every frame already queued.
   * @param name - the stream's logical name.
   * @param payload - the batch.
   */
  appendStream(name: string, payload: Uint8Array): void {
    const id = this.documentId(name)
    const frame = this.store.transaction(() => {
      const sealed = this.seal('stream', id, payload)
      this.store.enqueue(sealed)
      return sealed
    })
    this.sendLan(frame)
    this.changed()
    void this.flush()
  }

  /**
   * Receive the batches another device of the account sends directly on the local network.
   * @param name - the stream's logical name.
   * @param listener - receives each batch payload once, in the order the writing device sent it.
   * @returns a disposer that stops the subscription.
   */
  watchStream(name: string, listener: (payload: Uint8Array) => void): () => void {
    const id = this.documentId(name)
    const listeners = this.streamWatchers.get(id) ?? new Set()
    this.streamWatchers.set(id, listeners)
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
      if (listeners.size === 0) this.streamWatchers.delete(id)
    }
  }

  /**
   * Fetch and open a page of a stream's batches.
   * @param name - the stream's logical name.
   * @param after - the last relay sequence number already read.
   * @returns the opened batches and whether more follow.
   */
  async readStream(name: string, after: number): Promise<{ batches: Array<{ seq: number; payload: Uint8Array }>; more: boolean }> {
    const relay = this.relay
    if (relay === undefined) throw new Error('reading a stream needs a connection to the relay')
    const key = this.requireKey()
    const batches: Array<{ seq: number; payload: Uint8Array }> = []
    const partials = new Map<string, number>()
    let cursor = after
    for (;;) {
      const { frames, more } = await relay.request('stream.get', { id: this.documentId(name), after: cursor }) as { frames: Array<{ seq: number; frame: string }>; more: boolean }
      this.store.transaction(() => {
        for (const { seq, frame } of frames) {
          const opened = openEnvelope(new Uint8Array(Buffer.from(frame, 'base64url')), key)
          cursor = seq
          if (this.store.duplicateStreamPart(opened.header, seq)) continue
          const fragment = opened.header.fragment
          const transfer = `${opened.header.device}:${String(opened.header.counter)}:${fragment?.id ?? ''}`
          if (fragment !== undefined && !partials.has(transfer)) partials.set(transfer, seq)
          const payload = this.store.assemble(opened.header, opened.payload, seq)
          if (payload !== undefined) {
            const logical = `${opened.header.device}:${String(opened.header.counter)}:`
            for (const pending of partials.keys()) if (pending.startsWith(logical)) partials.delete(pending)
            batches.push({ seq, payload })
          }
        }
      })
      // A partial logical batch cannot advance the caller's cursor; read its remaining transport pages here.
      if ((partials.size === 0 && batches.length > 0) || !more || frames.length === 0) {
        const firstPartial = Math.min(...partials.values())
        return { batches: batches.filter(batch => batch.seq < firstPartial), more: more && frames.length > 0 }
      }
    }
  }

  private seal(kind: EnvelopeKind, id: OpaqueId, payload: Uint8Array): Uint8Array {
    return sealEnvelope({ kind, id, accountKey: this.requireKey(), device: this.device, counter: this.store.nextCounter(id), payload })
  }

  private localUpdate(id: OpaqueId, update: Uint8Array): void {
    const frame = this.store.transaction(() => {
      const sealed = this.seal('update', id, update)
      this.store.appendDocUpdate(id, update)
      this.store.enqueue(sealed)
      return sealed
    })
    this.sendLan(frame)
    this.afterAppend(id, 1, true)
    this.changed()
    void this.flush()
  }

  /**
   * Also send every local update frame to the account's devices linked on the local network.
   * @param sender - delivers frames to the linked devices; undefined stops sending.
   */
  setLanSender(sender: LanSender | undefined): void {
    this.lanSender = sender
  }

  private sendLan(frame: Uint8Array): void {
    const sender = this.lanSender
    if (sender === undefined || !this.ready() || !sender.hasPeers()) return
    for (const part of prepareFrame(frame, this.requireKey(), publishFrameLimit(this.tuning.publishBytes))) sender.send(part)
  }

  /**
   * Read the account's opaque local-network tag.
   * @returns the tag, identical on every device of the account.
   */
  lanTag(): string {
    return this.documentId(LAN_TAG)
  }

  /**
   * Read this device's id.
   * @returns the device id.
   */
  deviceId(): DeviceId {
    return this.device
  }

  /**
   * Prove holding the account key over local-network handshake bytes.
   * @param data - the bytes.
   * @returns the proof.
   */
  signLan(data: Uint8Array): Uint8Array {
    return proveKey(this.requireKey(), data)
  }

  /**
   * Check a local-network handshake proof.
   * @param _device - the claimed device; any device holding the account key belongs to the account.
   * @param data - the proven bytes.
   * @param proof - the proof.
   * @returns whether the proof was made with the account key.
   */
  verifyLan(_device: string, data: Uint8Array, proof: Uint8Array): boolean {
    const key = this.key()
    return key !== undefined && verifyKeyProof(key, data, proof)
  }

  /**
   * Apply an update frame a device linked on the local network sent. It is stored like a relay frame but
   * leaves the sender's counter alone, so the relay's copy of the same frame still passes the counter check.
   * @param frame - the sealed frame.
   */
  receiveLanFrame(frame: Uint8Array): void {
    const key = this.key()
    if (key === undefined) return
    let opened: ReturnType<typeof openEnvelope>
    try {
      opened = openEnvelope(frame, key)
    } catch (error) {
      this.warn('sync: dropped a frame from a device on the local network', error)
      return
    }
    const { header } = opened
    if (header.device === this.device) return
    const payload = this.store.transaction(() => {
      const complete = this.store.assemble(header, opened.payload)
      if (complete !== undefined && header.kind === 'update' && !this.store.isRetired(header.id)) this.store.appendDocUpdate(header.id, complete)
      return complete
    })
    if (payload === undefined || (header.kind === 'update' && this.store.isRetired(header.id))) return
    if (header.kind === 'stream') {
      for (const listener of this.streamWatchers.get(header.id) ?? []) listener(payload)
      return
    }
    if (header.kind !== 'update') return
    const open = this.docs.get(header.id)
    if (open !== undefined) Y.applyUpdate(open.doc, payload, REMOTE)
    this.documentChanged(header.id)
  }

  /**
   * Compact a document's stored updates and queue a snapshot once enough frames arrived. Both read the stored
   * updates only when their threshold is crossed and merge them on the sync worker; a document's maintenance runs
   * one pass at a time.
   * @param id - the document.
   * @param added - how many updates were just stored.
   * @param own - whether this device made them.
   */
  private afterAppend(id: OpaqueId, added: number, own: boolean): void {
    this.noteChurn(id, added)
    const threshold = own ? this.tuning.snapshotAfter : this.tuning.snapshotAfter * RECEIVER_SNAPSHOT_FACTOR
    // The count resets only once the queued snapshot is sealed; updates stored until then must not queue another.
    const snapshotDue = this.store.countSinceSnapshot(id, added) > threshold && !this.snapshotting.has(id)
    if (!snapshotDue && !this.compactionDue(id)) return
    const pass = this.scheduleMaintenance(id, snapshotDue)
    if (!snapshotDue) return
    this.snapshotting.add(id)
    void pass.then(() => { this.snapshotting.delete(id) })
  }

  /**
   * Warn once per window when a document took more than `churnUpdates` updates within `churnWindowMs`: a writer that
   * rewrites a document in a loop is otherwise visible only as CPU, traffic, and a growing store.
   */
  private noteChurn(id: OpaqueId, added: number): void {
    const now = Date.now()
    let window = this.churn.get(id)
    if (window === undefined || now - window.since > this.tuning.churnWindowMs) {
      window = { since: now, updates: 0, warned: false }
      this.churn.set(id, window)
    }
    window.updates += added
    if (window.warned || window.updates <= this.tuning.churnUpdates) return
    window.warned = true
    const seconds = Math.max(1, Math.round((now - window.since) / 1000))
    // Only a document some Consumer named in this run has a readable name; any other shows its opaque id.
    const name = [...this.documentIds].find(([, known]) => known === id)?.[0] ?? id
    this.warn(`sync: document ${name} took ${String(window.updates)} updates in ${String(seconds)} s; a writer may be rewriting it in a loop`, undefined)
  }

  /** Whether a document's stored updates are due to be merged: too many of them, or too many bytes since the last merge. */
  private compactionDue(id: OpaqueId): boolean {
    return this.store.docUpdateCount(id) > this.tuning.compactAfter
      || this.store.docUpdatesSinceMerge(id).bytes > this.tuning.compactBytes
  }

  /** Queue one maintenance pass of a document behind the pass already running for it, or join the pass that waits. */
  private scheduleMaintenance(id: OpaqueId, snapshot: boolean, compact = false): Promise<void> {
    const waiting = this.waitingPasses.get(id)
    if (waiting !== undefined) {
      waiting.due.snapshot ||= snapshot
      waiting.due.compact ||= compact
      return waiting.settled
    }
    const due = { snapshot, compact }
    const run = (this.maintenance.get(id) ?? Promise.resolve()).then(async () => {
      this.waitingPasses.delete(id)
      // The pass before this one may have merged the updates this one was queued for.
      const merge = due.compact || this.compactionDue(id)
      if (merge || due.snapshot) await this.maintain(id, due.snapshot, merge)
    })
    const settled = run.catch((error: unknown) => { this.warn(`sync: compacting document ${id} failed`, error) })
    this.waitingPasses.set(id, { due, settled })
    this.maintenance.set(id, settled)
    void settled.then(() => { if (this.maintenance.get(id) === settled) this.maintenance.delete(id) })
    return settled
  }

  /**
   * Read every value a document's stored updates wrote under each key of some root maps, on the sync worker and
   * without integrating the updates, so a document too costly to open can still be read.
   * @param name - the logical name.
   * @param maps - names of the root maps to read.
   * @returns per map, per key, the values written under it, overwritten ones included.
   */
  documentEntries(name: string, maps: readonly string[]): Promise<Record<string, Record<string, unknown[]>>> {
    return this.offload.entries(this.store.path, this.documentId(name), maps)
  }

  /**
   * Stop storing a document on this device: its stored updates are deleted and later frames of it are dropped.
   * @param name - the logical name.
   * @throws when the document is open here.
   */
  retireDocument(name: string): void {
    const id = this.documentId(name)
    if (this.docs.has(id)) throw new Error('an open document cannot be retired')
    this.store.retireDocument(id)
  }

  /**
   * Merge a document's stored updates on the sync worker before it is opened, when they are due or number more than
   * {@link VaultTuning.openCompactAfter}. Opening replays every stored update on the calling thread, so a document
   * that outgrew its thresholds while closed is merged first. A document already open is left as it is.
   * @param name - the logical name.
   * @returns after the merge finished, or at once when none is due.
   */
  async settleDocument(name: string): Promise<void> {
    const id = this.documentId(name)
    if (this.docs.has(id)) return
    if (!this.compactionDue(id) && this.store.docUpdateCount(id) <= this.tuning.openCompactAfter) return
    await this.scheduleMaintenance(id, false, true)
  }

  private async maintain(id: OpaqueId, snapshotDue: boolean, compact: boolean): Promise<void> {
    const key = this.key()
    if (key === undefined) return
    const generation = this.generation
    const missing = await this.offload.maintain({
      path: this.store.path,
      doc: id,
      compact,
      accountKey: key,
      ...snapshotDue
        ? { snapshot: { device: this.device, covers: this.store.relayCursor() } }
        : {},
    })
    // The documents started over under another key meanwhile: the id names nothing kept now.
    if (this.generation !== generation) return
    this.noteMissing(id, missing)
    if (snapshotDue) void this.flush()
  }

  /**
   * Send queued frames in order until the outbox is empty or the connection drops.
   * @returns when this flush pass ends.
   */
  flush(): Promise<void> {
    this.flushing ??= this.drain().then((emptied) => {
      this.flushing = undefined
      // A frame queued after the pass found the outbox empty, but before this point, still needs sending.
      if (emptied && this.relay !== undefined && this.store.pending() > 0) void this.flush()
    }, (error: unknown) => {
      this.flushing = undefined
      this.error = 'upload'
      this.changed()
      this.warn('sync: preparing queued frames failed; they stay queued', error)
    })
    return this.flushing
  }

  /**
   * Send the outbox in batches, each one request the relay stores in order.
   * @returns whether the pass ended with an empty outbox rather than a missing or failing relay.
   */
  private async drain(): Promise<boolean> {
    for (;;) {
      const relay = this.relay
      const queued = this.store.outbox(this.tuning.publishFrames)
      if (queued.length === 0 && this.error === 'upload') {
        this.error = undefined
        this.changed()
      }
      if (relay === undefined || queued.length === 0) return queued.length === 0
      const batch: Array<{ seq: number; last: boolean; item: PublishFrame }> = []
      let bytes = publishRequestBytes([])
      const publish = async (): Promise<boolean> => {
        if (batch.length === 0) return true
        let stored = 0
        let complete = false
        try {
          const answer = await relay.request('publish', { frames: batch.map(part => part.item) }) as {
            seqs: number[]
            refused?: { code: string; message: string }
          }
          stored = answer.seqs.length
          if (answer.refused !== undefined) throw new RelayError(answer.refused.code, answer.refused.message)
          complete = stored === batch.length
          if (!complete) throw new RelayError('server-error', 'sync relay did not acknowledge every published frame')
        } catch (error) {
          this.error = 'upload'
          this.changed()
          this.warn('sync: publishing frames failed; they stay queued', error)
          if (error instanceof RelayError && (error.code === 'server-error' || error.code === 'closed')) relay.close()
        }
        // A logical frame stays durable until every part is acknowledged; reconnects may resend a prefix.
        const last = batch.slice(0, stored).findLast(part => part.last)
        if (last !== undefined) {
          this.store.acknowledge(last.seq)
          this.changed()
        }
        batch.length = 0
        bytes = publishRequestBytes([])
        return complete
      }
      for (const next of queued) {
        const limit = publishFrameLimit(this.tuning.publishBytes)
        const frames = next.frame.length <= limit ? [next.frame] : await this.offload.prepare(next.frame, this.requireKey(), limit)
        for (const [index, frame] of frames.entries()) {
          const last = index === frames.length - 1
          const item: PublishFrame = { frame: toBase64Url(frame),
            ...last && next.covers !== undefined ? { covers: next.covers } : {},
          }
          // `frame` is ASCII base64url and `covers` is an integer, so exact JSON byte length is O(1).
          const itemBytes = 12 + item.frame.length
            + (item.covers !== undefined ? 10 + String(item.covers).length : 0)
          if (batch.length > 0 && (batch.length >= this.tuning.publishFrames
            || bytes + 1 + itemBytes > this.tuning.publishBytes)) {
            if (!await publish()) return false
          }
          bytes += itemBytes + (batch.length > 0 ? 1 : 0)
          batch.push({ seq: next.seq, last, item })
        }
      }
      if (!await publish()) return false
    }
  }

  /** Wait for durable publication and a complete relay backlog before transferring a session writer. */
  async synchronize(): Promise<void> {
    const relay = this.relay
    if (relay === undefined || this.state !== 'online') throw new Error('session handover needs an online vault')
    // A frame queued as a pass ends leaves with the pass after it.
    do {
      await this.flush()
      if (this.error === 'upload' || this.relay !== relay) throw new Error('session handover has unpublished changes')
    } while (this.store.pending() > 0)
    await this.receive()
    if (this.relay !== relay) throw new Error('session handover lost its connection')
  }

  /**
   * Apply everything the relay had stored when this was called. The relay answers a writer before it has pushed the
   * change to the other devices, so what a writer knows to be sent can still be missing here.
   * @returns when it is applied; at once while this vault is not connected.
   */
  async receive(): Promise<void> {
    const relay = this.relay
    if (relay === undefined || this.state !== 'online') return
    await this.catchingUp
    if (this.relay === relay) await this.catchUp(relay)
  }

  /** Destroy open documents and wait for the active outbox pass to stop; no status report follows the call. */
  async dispose(): Promise<void> {
    this.disposed = true
    if (this.statusTimer !== undefined) clearTimeout(this.statusTimer)
    this.statusTimer = undefined
    this.detach()
    // Frames not applied yet stay on the relay after the stored cursor and arrive again on the next connection.
    this.inbound.clear()
    await this.applying
    await this.catchingUp
    await Promise.all(this.maintenance.values())
    for (const open of this.docs.values()) open.doc.destroy()
    this.docs.clear()
    await this.flushing
  }
}
