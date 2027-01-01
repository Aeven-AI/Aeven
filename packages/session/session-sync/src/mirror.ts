/**
 * One account's conversation history across its devices. No device owns a session. The relay stream
 * `sessions/<id>` is the session's history: a device appends batches under a claim, and every device folds the
 * relay's total order with one deterministic rule, so all devices agree on the same log without coordinating.
 *
 * A claim is one device's right to continue the log from a position it had fully seen. Its first batch starts at
 * that position (`first === base`); later batches continue it. The fold accepts a batch only when it starts at the
 * accepted head and either continues the current claim or starts a new one there. A claim past the log's start publishes
 * its first event as a batch of its own, which starts at the accepted head or is dropped whole, and the batches after it
 * are dropped with it: no part of a turn written on an older head joins the history. A batch from a device that fell
 * behind (it slept, or ran a turn while partitioned) therefore never lands: every device drops it, and the device
 * that wrote it rewrites its local log to the accepted history and submits the user's dropped prompts again, marked
 * `resent`, so they are answered on the accepted history. A stored log that differs from history accepted under this device's own
 * claim was changed on disk after it was published; it is put back to the accepted history and nothing is asked again.
 *
 * Input never waits for a handover: a device that cannot run the next turn itself, because another device is
 * running one, writes the input to the synced `sessions/inbox`, and the device that takes the next turn applies it.
 * The relay lease only keeps two devices from running a turn at once; correctness comes from the fold.
 *
 * An erased session leaves a tombstone in the index's {@link ERASED} map, and a session moved to another workspace one
 * in its {@link MOVED} map: every device erases its copy and never lists, imports, or publishes the session again.
 *
 * A mirror serves one sync scope and the sessions its {@link MirrorScope} claims: an account's own sessions, or a
 * shared project's chats in the project's scope, which every member's devices sync. A project's index entries name no
 * workspace; each device files a project chat into its own workspace linked to the project.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdtemp, open, rm, type FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { brotliCompress, brotliDecompress, constants } from 'node:zlib'
import type { Map as YMap, YMapEvent, Transaction } from 'yjs'
import { SessionLogOffset, type SessionEvent, type SessionHeader, type SessionId } from '@aeven/session'
import type { SessionEraseOrigin, SessionEventSuffix, SessionPersistence, SessionPersistenceRevision, SessionPersistenceSnapshot } from '@aeven/session-persistence'
import { accountNow, caughtUp, deviceGone, devicePresent, LeaseHolder, type Sync, type SyncDocument, type SyncProgress, type LeaseHolderTiming } from '@aeven/sync'
import { AttachmentError, AttachmentId, type AttachmentStore } from '@aeven/attachment'
import { Slices } from '@aeven/concurrency'
import type { DesktopModelGroup, HandoffDesktop, HandoffDevices, HandoffPlacement, SessionClaim, SessionHandoffInput, SessionPendingInput, SessionRunner, SharedDeviceJobs, SharedSession, SessionInputFailure } from '@aeven/session-handoff'
import { JOBS, SharedJobs } from './jobs.ts'

/** One session as the index records it: metadata only; the stream is the history. */
interface IndexEntry {
  /** The session header as the creating device stored it. */
  header: SessionHeader
  /** Events inherited from the fork parent, for a seeded session. */
  inherited: number
  /**
   * At least one past the last `seq` some device published, raised by every publication; a hint that the stream has
   * events to fold, never authority.
   */
  next: number
  /** The workspace the session belongs to, in the terms every device of the account shares. */
  workspace?: string
  title?: string
  updatedAt?: number
  running?: boolean
  /**
   * The device that ran the session's latest turn; a rename or model change from another device leaves it. Absent on
   * entries an older build wrote, and such a build rebuilds the entry without it when it publishes, which leaves the
   * session without a preferred device.
   */
  writer?: string
  /**
   * The writer is a desktop someone moved the session to: every other device forwards its input there while that
   * desktop's presence stamp is fresh. A turn run by any other device drops it; older builds drop it when they publish.
   */
  pinned?: boolean
}

/**
 * One device's entry in the synced device list: the sync provider writes it in an account's scope, and a project's
 * mirror writes its own device's entry in a shared project's scope.
 */
export interface DeviceEntry {
  name: string
  /** Set by a device that keeps its relay connection open while no client is attached, such as Aeven Cloud. */
  alwaysOn?: boolean
  /** When a device without `alwaysOn` last stamped its open relay connection, in milliseconds since the Unix epoch. */
  seenAt?: number
  /** Set by a device that shut down cleanly; it is away whatever its stamp says, until its next stamp removes the mark. */
  offline?: boolean
  /**
   * In a shared project's scope only: the member accounts signed in on the device, each with the device's id in that
   * member's account scope.
   */
  accounts?: Readonly<Record<string, string>>
}

/** Which sessions one mirror serves, and what a shared project's mirror reads from its Host. */
export interface MirrorScope {
  /**
   * @param header - a session's header.
   * @returns whether this mirror lists, imports, publishes, and erases the session.
   */
  belongs(header: SessionHeader): boolean
  /** Set on a shared project's mirror; absent on an account's. */
  readonly project?: ProjectScope
}

/** What a shared project's mirror reads from its Host at each use; the members signed in here change while it runs. */
export interface ProjectScope {
  /** The project's id, as session headers name it. */
  readonly id: string
  /**
   * @param member - an account.
   * @returns whether the account is a member that syncs the project on this device.
   */
  signedIn(member: string): boolean
  /**
   * @param owner - the account that created the chat being filed, which takes its own linked workspace first.
   * @returns the shared name of this device's workspace linked to the project, while there is one.
   */
  workspace(owner?: string): string | undefined
  /** @returns this device's entry for the project's devices document, while a member signed in here has a device id. */
  device(): DeviceEntry | undefined
  /**
   * Where a member's input keeps the member's session credentials: the member's own account scope, which only that
   * member's devices read, while every member's devices read the project's inbox.
   */
  readonly credentials: HeldCredentials
}

/** A member's session credentials, held in that member's account scope under the key of a project inbox entry. */
export interface HeldCredentials {
  /**
   * @param member - the sending member.
   * @param key - the project inbox entry's key.
   * @param credentials - the credentials by reference.
   * @returns whether they are held; false while the member's account scope is not open on this device.
   */
  keep(member: string, key: string, credentials: Readonly<Record<string, string>>): boolean
  /**
   * @param member - the sending member.
   * @param key - the project inbox entry's key.
   * @returns the credentials held for the entry, once the member's account scope on this device has them.
   */
  read(member: string, key: string): Readonly<Record<string, string>> | undefined
  /**
   * Drop, for every member signed in here, the credentials held for this project's entries that left the inbox more
   * than `inputExpiryMs` after they were held.
   * @param keys - the keys of the entries still in the project's inbox.
   */
  prune(keys: ReadonlySet<string>): void
}

/** Credentials an account's inbox document holds for one of its member's entries in a shared project's inbox. */
interface HeldEntry {
  /** The credentials by reference. */
  values: Record<string, string>
  /** When they were held, in milliseconds since the Unix epoch. */
  at: number
}

/**
 * The scope of an account's own mirror.
 * @param owner - an account.
 * @returns the scope of the account's own mirror: the account's sessions outside every shared project.
 */
export function accountScope(owner: string): MirrorScope {
  return { belongs: header => header.owner === owner && header.project === undefined }
}

/** One session for {@link SessionFiling.fileSessions} to file. */
export interface SessionFilingRequest {
  readonly sessionId: SessionId
  /** The shared workspace name. */
  readonly home: string
  /** The session's header as the index lists it. */
  readonly header?: SessionHeader
}

/** Where sessions are filed on this device; the workspace registry provides it. */
export interface SessionFiling {
  /**
   * @param sessionId - a session.
   * @returns the shared name of the workspace holding it, if any.
   */
  sessionHome(sessionId: SessionId): string | undefined
  /** @returns each filed session's shared workspace name, built in one pass. */
  sessionHomes(): ReadonlyMap<SessionId, string>
  /**
   * File stored sessions into their shared workspaces; the last given ends first in its workspace.
   * @param requests - each session, its shared workspace name, and its received header, oldest first.
   * @returns the sessions filed where their request names now.
   */
  fileSessions(requests: readonly SessionFilingRequest[]): Promise<ReadonlySet<SessionId>>
  /**
   * Observe sessions {@link fileSessions} could not file earlier joining their workspace once it arrived.
   * @param listener - called after such sessions were filed.
   * @returns the disposer.
   */
  onLateFiling(listener: () => void): () => void
}

/**
 * @param events - session events in log order.
 * @returns the title the last `session/title` event set, if any.
 */
function titleOf(events: readonly SessionEvent[]): string | undefined {
  const last = events.findLast(event => (event.type as string) === 'session/title')
  return last === undefined ? undefined : (last.data as unknown as { title: string }).title
}

/** Key prefix of the device-local {@link SessionRecord} values. */
const RECORD_PREFIX = 'session-sync/'

/**
 * Root map of the index document holding the account's erased sessions: session id → when a device erased it, in
 * milliseconds since the Unix epoch. An entry is never removed, so a device that was away when the session was erased
 * still erases its copy, and a device that publishes the session before it hears of the erasure cannot bring it back.
 */
const ERASED = 'erased'

/** Device-local key of the erasures this device asked for before the index document opened, as a JSON id array. */
const UNRECORDED_ERASURES = 'session-sync-erased'

/**
 * Root map of the index document holding the account's sessions moved to another workspace: session id → the id of
 * the session the move wrote its log into. Kept apart from {@link ERASED} because a device applies it as an erase that
 * keeps what the replacement still uses; a build that does not know this map leaves its copy in place rather than
 * erasing those records. Entries are never removed, for the reasons {@link ERASED} gives.
 */
const MOVED = 'moved'

/** Device-local key of the moves this device made before the index document opened, as a JSON id → replacement object. */
const UNRECORDED_MOVES = 'session-sync-moved'

/** Device-local key of the inbox entries queued here that never left this device, as a JSON key array. */
const UNSENT_INPUTS = 'session-sync-unsent-inputs'

/** Device-local key of the ids of {@link SessionSyncTuning.withdrawErasures} this device already handled, as a JSON array. */
const WITHDRAWN_ERASURES = 'session-sync-withdrawn'

/** What this device keeps about one session across restarts; it never syncs. */
interface SessionRecord {
  /** Relay sequence number of the last stream batch folded. */
  cursor?: number
  /** One past the last accepted `seq` after folding up to {@link cursor}. */
  head?: number
  /** The claim the last accepted batch belonged to; absent for batches written before claims existed. */
  claim?: string
  /**
   * A claim this device published and the fold has not yet superseded, with the position this device's unaccepted
   * writing starts at: a claim made while an earlier one was never accepted keeps the earlier start. `from` is where
   * the claim itself starts and `published` one past the last `seq` published under it; both are absent once the
   * fold rejected a batch of the claim, and for a claim no device published.
   */
  mine?: { claim: string; base: number; from?: number; published?: number }
  /** Log revision this device last published, for history publication of sessions it created. */
  revision?: string
  /** One past the last stored `seq`, valid while the log has revision {@link local}. */
  next?: number
  /** Log revision {@link next} was counted at. */
  local?: string
  /**
   * The index entry's `next` a complete fold read the stream for without reaching it: the rest of the stream is
   * history the fold rejects, such as batches of a device that wrote on a copy that diverged. The session is not
   * read again, and does not count as a pending download, until the index advertises a different `next`.
   */
  unreached?: number
}

/** One published batch. */
interface Batch {
  /** `seq` of the first event. */
  first: number
  events: SessionEvent[]
  /** The claim the batch belongs to; absent on batches published before claims existed. */
  claim?: string
  /** The position the claim started at; the claim's first batch has `first === base`. */
  base?: number
}

/** This device's right to continue a session's log. */
interface Claim {
  /** The claim id every batch of it carries. */
  id: string
  /** The accepted head it started at. */
  base: number
  /** One past the last `seq` published under it. */
  published: number
  /** The relay lease held while a turn runs here; absent while idle or without a relay. */
  holder?: LeaseHolder
}

/** What the relay held of a claim of this device at one moment. */
interface Delivered {
  readonly claim: string
  /** One past the last `seq` it held of the claim. */
  readonly published: number
}

/** The fold position of one session. */
interface Fold {
  cursor: number
  head: number
  claim?: string
}

/** Tuning the plugin configures. */
export interface SessionSyncTuning {
  /** Session runner lease lifetime and renewal interval. */
  runnerLease?: LeaseHolderTiming
  /**
   * Pause before a session whose publication failed, or whose workspace changed, is published, and between checks
   * of a full outbox, in milliseconds.
   */
  publishMs: number
  /**
   * Interval between scans of every stored session for changes this process committed no event for, such as a
   * session another process wrote into the shared session root, in milliseconds; `0` scans only when the mirror
   * starts and when the account reconnects. Sessions this process writes publish from their commit events.
   */
  scanMs: number
  /** Uncompressed JSON bytes per published batch before a new batch starts. */
  batchBytes: number
  /** Maximum history batches compressed concurrently; one conversation log is loaded at a time. */
  publishConcurrency: number
  /** Brotli quality for outgoing history, from 0 through 11. */
  compressionQuality: number
  /** Wait after a session's events commit before they are published, so a streaming reply travels in small batches. */
  liveMs: number
  /**
   * Committed events kept per session until they are published, so publishing a running session reads none of its
   * log. A session that commits more than this before a publication is published from its stored log instead.
   */
  tailEvents: number
  /**
   * Background import skips sessions this device does not store and that were created more than this many days
   * ago; they import when opened. `0` imports every session.
   */
  backfillDays: number
  /** Pause between two sessions of a background import or publication scan, in milliseconds. */
  pauseMs: number
  /**
   * Longest one session's publication may run before the attempt is reported and left to the next scan.
   * A publication that never settles would otherwise hold that session's publications forever.
   */
  publishTimeoutMs: number
  /** Queued frames above which publishing history waits for the account's outbox to drain; live turns never wait. */
  outboxLimit: number
  /** How long a forwarded input waits for the device it was typed on before any other device may run it. */
  inputGraceMs: number
  /**
   * How long the always-on device waits for a desktop to take an input forwarded to it before running the input
   * itself. Longer than `inputGraceMs`, so a desktop that reads the inbox by the older rule still takes it first.
   */
  remoteFallbackMs: number
  /** How recent a desktop's `seenAt` must be for the always-on device to send it a new conversation. */
  presenceWindowMs: number
  /** How long a cancel, queue change, or answer waits for a running turn before it is discarded. */
  inputExpiryMs: number
  /** How long a read of an attachment a synced conversation cites waits for another device to publish it. */
  attachmentWaitMs: number
  /** Pause between reads of an attachment's chunks that are not all on the relay yet, in milliseconds. */
  attachmentRetryMs: number
  /**
   * How long a request for an attachment no device has published stays in the account's index after the last read
   * that asked for it, in milliseconds; a device that holds the attachment and comes online within it publishes it.
   */
  attachmentRequestTtlMs: number
  /** How many conversations an import pass downloads at once. */
  importConcurrency: number
  /**
   * Erased sessions whose tombstones this device withdraws when the account's index opens, before erasures apply, to
   * restore sessions erased by mistake. A session this device stores is listed in the index again from its log, as
   * before the erasure, so every device imports its history from the relay stream. Each id is withdrawn once per
   * device, so erasing the session again later stands.
   */
  withdrawErasures: string[]
}

const compress = promisify(brotliCompress)
const decompress = promisify(brotliDecompress)

/** Which sessions are stored here, with their log revisions. */
interface StoredSessions {
  readonly local: ReadonlySet<string>
  readonly revisions: ReadonlyMap<string, string>
}

/** A session another device erased or moved, whose stored copy here goes. */
interface ErasedCopy {
  readonly id: string
  /** The session that took a moved one's place; absent for an erased one. */
  readonly replacedBy: string | undefined
  /** Where the turns this device ran, and the move did not include, start. */
  readonly unaccepted: number | undefined
}

/** @returns the stored sessions some snapshots name. */
function storedOf(snapshots: readonly SessionPersistenceSnapshot[]): StoredSessions {
  return {
    local: new Set(snapshots.map(({ header }) => header.id as string)),
    revisions: new Map(snapshots.map(({ header, revision }) => [header.id as string, String(revision)])),
  }
}

/** One listing of every stored session, shared by the mirrors of every account, and its sessions by scope. */
interface Listing {
  /** When the listing began, in milliseconds since the Unix epoch. */
  readonly startedAt: number
  /** Whether the listing has answered. */
  done: boolean
  /** The stored sessions by {@link scopeKey}, once the listing answered. */
  readonly scopes: Promise<ReadonlyMap<string, readonly SessionPersistenceSnapshot[]>>
}

/** The latest listing of every stored session, by persistence. */
const listings = new WeakMap<SessionPersistence, Listing>()

/**
 * The scope a stored session belongs to, as the scopes of {@link accountScope} and of a shared project's mirror divide
 * them: its project, otherwise its owner.
 * @param header - a session's header.
 * @returns the scope's key.
 */
function scopeKey(header: SessionHeader): string {
  return header.project === undefined ? `owner:${header.owner ?? ''}` : `project:${header.project}`
}

/**
 * List the stored sessions of one scope, joining a listing of every stored session that is in flight, or that began
 * at most `reuseMs` ago. Either loses no change: a session committed after that listing began reaches its mirror
 * through its commit event, and one a mirror creates while importing is in that mirror's own record of created
 * sessions. The listing is divided by scope once, so no mirror reads another scope's sessions.
 * @param persistence - this Host's session persistence.
 * @param key - the scope, as {@link scopeKey} names it.
 * @param reuseMs - how long after it began a finished listing still answers; `0` joins only a listing in flight.
 * @returns the scope's snapshots; callers only read them.
 */
async function listStored(persistence: SessionPersistence, key: string, reuseMs: number): Promise<readonly SessionPersistenceSnapshot[]> {
  const latest = listings.get(persistence)
  const usable = latest !== undefined && (!latest.done || (reuseMs > 0 && Date.now() - latest.startedAt < reuseMs))
  const listing = usable ? latest : startListing(persistence)
  return (await listing.scopes).get(key) ?? []
}

/**
 * Start a listing of every stored session and make it the latest; a failed listing is never reused.
 * @param persistence - this Host's session persistence.
 * @returns the listing.
 */
function startListing(persistence: SessionPersistence): Listing {
  const listing: Listing = {
    startedAt: Date.now(),
    done: false,
    scopes: persistence.listSnapshots().then((snapshots) => {
      const scopes = new Map<string, SessionPersistenceSnapshot[]>()
      for (const snapshot of snapshots) {
        const key = scopeKey(snapshot.header)
        const scope = scopes.get(key)
        if (scope === undefined) scopes.set(key, [snapshot])
        else scope.push(snapshot)
      }
      return scopes
    }, (error: unknown) => {
      if (listings.get(persistence) === listing) listings.delete(persistence)
      throw error
    }).finally(() => { listing.done = true }),
  }
  listings.set(persistence, listing)
  return listing
}

/** Yield the event loop with a real timer, so background history work never starves a turn or a request. */
function pause(ms: number): Promise<void> {
  return new Promise((resolve) => { setTimeout(resolve, ms) })
}

/** @returns a decompressed batch; the thread pool decompresses it off the event loop. */
async function readBatch(payload: Uint8Array): Promise<Batch> {
  return JSON.parse((await decompress(payload)).toString('utf8')) as Batch
}

/** Whether a batch is the first event of a claim past the log's start, which every build publishing one sends alone. */
function opensClaim(batch: Batch): boolean {
  return batch.claim !== undefined && batch.base === batch.first && batch.base > 0 && batch.events.length === 1
}

/**
 * Read the model routes another device published; the devices document crosses a durable boundary.
 * @param value - the device's entry in the published-models map.
 * @returns the well-formed routes, each with at least one model.
 */
function publishedModels(value: unknown): DesktopModelGroup[] {
  const groups = (value as { groups?: unknown } | null)?.groups
  if (!Array.isArray(groups)) return []
  const named = (item: unknown): item is { id: string; name: string } => typeof item === 'object' && item !== null
    && typeof (item as { id?: unknown }).id === 'string' && typeof (item as { name?: unknown }).name === 'string'
  return groups.flatMap((group: unknown) => {
    if (!named(group)) return []
    const models = (group as { models?: unknown }).models
    const listed = Array.isArray(models) ? models.filter(named).map(model => ({ id: model.id, name: model.name })) : []
    return listed.length === 0 ? [] : [{ id: group.id, name: group.name, models: listed }]
  })
}

const INDEX = 'sessions/index'
/** The account's inputs for sessions a turn runs on another device, until a device applies them. */
const INBOX = 'sessions/inbox'
/** The document each device names itself in, as the sync provider writes it. */
const DEVICES = 'devices'
/** The map of the devices document where each desktop publishes the model routes it serves for the other devices. */
const PUBLISHED_MODELS = 'models'
/** Local execution settings and seed markers wait for conversation activity before publication. */
const INITIALIZATION_EVENTS: ReadonlySet<string> = new Set([
  'permission/preset', 'sandbox/mode', 'approval/policy', 'session/end-seed',
])
/** The live state of each session, as the device running its turn publishes it. */
const LIVE = 'sessions/live'
/** Tells the device an input came from that it was never applied. */
const FAILED = 'failed'
/** A move to another device, which waits for the running turn to end. */
const MOVE = 'move'
/**
 * Inputs safe to apply twice, kept in the inbox until applied. A command is not one: a second run could repeat what
 * it did.
 */
const REPEATABLE_INPUTS: ReadonlySet<string> = new Set(['prompt', 'edit', 'rename', 'select-model', 'retry'])
/** Inputs tried again after applying failed. */
const RETRIED_INPUTS: ReadonlySet<string> = new Set(['prompt', 'rename', 'select-model'])
/** Settings of which only the newest waiting one applies. */
const SUPERSEDED_INPUTS: ReadonlySet<string> = new Set(['rename', 'select-model'])
/** Inputs that only mean something to a running turn. */
const TURN_INPUTS: ReadonlySet<string> = new Set(['cancel', 'queue', 'interaction'])

/** Inputs that start work two devices must not both do; a setting applied on both ends with one value. */
const ONCE_INPUTS: ReadonlySet<string> = new Set(['prompt', 'edit', 'retry', 'command'])
/** Once-only inputs the conversation's log does not name, or names only once their turn ran. */
const UNLOGGED_INPUTS: ReadonlySet<string> = new Set(['edit', 'command'])

/** What the user typed for an input, so a failure can show it. */
function inputText(input: SessionHandoffInput): string {
  const request = input.request as { readonly text?: unknown; readonly line?: unknown; readonly content?: unknown }
  if (typeof request.line === 'string') return request.line
  if (typeof request.text === 'string') return request.text
  const blocks = Array.isArray(request.content) ? request.content as readonly { readonly type?: unknown; readonly text?: unknown }[] : []
  return blocks.flatMap(block => block.type === 'text' && typeof block.text === 'string' ? [block.text] : []).join('')
}

/** Why an input nobody took is reported, by operation; others are dropped, having nothing a user typed. */
const UNSENT_REASONS: Readonly<Partial<Record<string, SessionInputFailure['reason']>>> = {
  prompt: 'unsent', edit: 'unsent', command: 'unsent',
}

/** The delivery lines of one session. */
type Lane = 'turn' | 'command' | 'next'

/** The delivery line an operation waits in. */
function laneOf(operation: string): Lane {
  if (TURN_INPUTS.has(operation)) return 'turn'
  return operation === 'command' ? 'command' : 'next'
}

/** One session's live state in the shared document. */
interface LiveEntry {
  /** The device that published it. */
  device: string
  /** The state, in the publishing Consumer's vocabulary. */
  live: unknown
  /** When the publishing device last confirmed it, in milliseconds since the Unix epoch. */
  at?: number
}

/** Receives the id of a session whose live state another device changed. */
export type SessionLiveChange = (sessionId: SessionId) => void

/** Receives what the account's other devices change about the background jobs they share. */
export interface SessionJobEvents {
  /** A session whose jobs another device shares changed, or whose share lapsed. */
  changed(sessionId: SessionId): void
  /** Another device asked this device to act on a job of a session; the request is the asking Consumer's JSON. */
  requested(sessionId: SessionId, request: unknown): void
}

/** One forwarded input waiting for the device that runs its session's next turn. */
interface InboxEntry {
  /** The session. */
  session: string
  /** The input, in the forwarding Consumer's vocabulary. */
  input: SessionHandoffInput
  /** The device that forwarded it. */
  from: string
  /** The device the input was forwarded to, when the forwarding device chose one; older builds ignore it. */
  to?: string
  /** When it was forwarded, in milliseconds since the Unix epoch; inputs apply in this order. */
  at: number
  /** The device applying it now, confirmed while it does; other devices leave the input to it until this goes stale. */
  taken?: { device: string; at: number }
  /** A device took it and could not apply it; it no longer expires as an input nobody took. */
  tried?: true
  /** The device that started running a command, which no device may run again. */
  ran?: string
  /**
   * In a shared project's inbox: the member account that sent the input, which the applying device runs it as. Only a
   * device that member is signed in on applies it.
   */
  member?: string
  /**
   * In a shared project's inbox: the sending member's session credentials wait under this entry's key in that member's
   * account scope, never in the project's inbox, which every member's devices read.
   */
  credentials?: true
  /** The session replaced the one the input was sent for, so a device may hold the input before it holds the session. */
  moved?: true
}

/**
 * Applies an input another device forwarded; rejects when this device cannot apply it.
 * @param member - in a shared project's mirror, the member account that sent the input.
 */
export type SessionInputDelivery = (sessionId: SessionId, input: SessionHandoffInput, member?: string) => Promise<void>
const DAY_MS = 86_400_000

const streamName = (id: string): string => `sessions/${id}`
const attachmentStream = (id: string): string => `attachments/${id}`

/** One chunk of a downloaded attachment in its spool file. */
export interface SpooledChunk {
  /** Where the chunk's attachment bytes start in the spool file. */
  readonly offset: number
  /** The length of the chunk's attachment bytes. */
  readonly bytes: number
  /** SHA-256 of the whole payload, which tells a repeated copy from a new chunk. */
  readonly digest: string
  /** The upload the chunk belongs to and its place in it, from its header; absent on a chunk without one. */
  readonly part?: { readonly upload: string; readonly index: number; readonly count: number }
}

/**
 * Starts an attachment chunk's header: then 8 bytes naming the upload, the chunk's index and the upload's chunk
 * count as unsigned 32-bit big-endian integers, then the attachment bytes.
 */
const CHUNK_MAGIC = Buffer.from('\u0000avnchk1', 'latin1')
const CHUNK_HEADER_BYTES = CHUNK_MAGIC.byteLength + 8 + 4 + 4

/**
 * One chunk of an attachment upload as its stream holds it.
 * @param upload - 8 random bytes naming the upload.
 * @param index - the chunk's place in the upload.
 * @param count - the upload's chunk count.
 * @param data - the chunk's attachment bytes.
 * @returns the payload.
 */
function chunkPayload(upload: Uint8Array, index: number, count: number, data: Uint8Array): Uint8Array {
  const header = Buffer.alloc(CHUNK_HEADER_BYTES)
  CHUNK_MAGIC.copy(header, 0)
  header.set(upload, CHUNK_MAGIC.byteLength)
  header.writeUInt32BE(index, CHUNK_MAGIC.byteLength + 8)
  header.writeUInt32BE(count, CHUNK_MAGIC.byteLength + 12)
  return new Uint8Array(Buffer.concat([header, data]))
}

/**
 * Read a chunk's header.
 * @param payload - a chunk as its stream holds it.
 * @returns the upload, index, and count; undefined for a chunk without a header.
 */
function chunkPart(payload: Uint8Array): SpooledChunk['part'] {
  if (payload.byteLength < CHUNK_HEADER_BYTES || !CHUNK_MAGIC.equals(payload.subarray(0, CHUNK_MAGIC.byteLength))) return undefined
  const view = Buffer.from(payload.buffer, payload.byteOffset, CHUNK_HEADER_BYTES)
  const index = view.readUInt32BE(CHUNK_MAGIC.byteLength + 8)
  const count = view.readUInt32BE(CHUNK_MAGIC.byteLength + 12)
  if (count === 0 || index >= count) return undefined
  return { upload: view.subarray(CHUNK_MAGIC.byteLength, CHUNK_MAGIC.byteLength + 8).toString('hex'), index, count }
}

/**
 * The complete uploads among a stream's chunks, each in index order, the last one to complete first.
 * @param chunks - the stream's chunks in relay order.
 * @returns the uploads that hold every chunk.
 */
function completeUploads(chunks: readonly SpooledChunk[]): (readonly SpooledChunk[])[] {
  const uploads = new Map<string, Map<number, SpooledChunk>>()
  const complete: (readonly SpooledChunk[])[] = []
  for (const chunk of chunks) {
    if (chunk.part === undefined) continue
    const parts = uploads.get(chunk.part.upload) ?? new Map<number, SpooledChunk>()
    uploads.set(chunk.part.upload, parts)
    if (parts.has(chunk.part.index)) continue
    parts.set(chunk.part.index, chunk)
    if (parts.size === chunk.part.count) {
      complete.unshift(Array.from({ length: chunk.part.count }, (_, index) => parts.get(index) as SpooledChunk))
    }
  }
  return complete
}

/**
 * The chunk orders an attachment may be rebuilt in, made one at a time so the caller stops at the first that matches.
 * Every complete upload comes first, in index order. A stream can also hold chunks without headers, which builds
 * before them published: devices that published the same attachment before either saw the other's index entry, or a
 * publish retried after some of its chunks reached the relay. For those, the plain sequence, the first `expected`
 * chunks, each later run of `expected` chunks, and the chunks at their first appearance are candidates. The store
 * keeps only a candidate whose SHA-256 matches the content address.
 * @param chunks - the stream's chunks in relay order.
 * @param expected - the chunk count the index records.
 * @returns the candidate orders, most likely first, each once.
 */
export function* attachmentCandidates(chunks: readonly SpooledChunk[], expected: number): Generator<readonly SpooledChunk[]> {
  // Every candidate holds chunks in relay order, so its first and last chunk and its length tell it apart.
  const tried = new Set<string>()
  const fresh = (candidate: readonly SpooledChunk[]): boolean => {
    const first = candidate[0]
    const last = candidate.at(-1)
    if (first === undefined || last === undefined) return false
    const key = `${String(first.offset)}:${String(last.offset)}:${String(candidate.length)}`
    if (tried.has(key)) return false
    tried.add(key)
    return true
  }
  for (const upload of completeUploads(chunks)) if (fresh(upload)) yield upload
  const legacy = chunks.filter(chunk => chunk.part === undefined)
  if (fresh(legacy)) yield legacy
  const head = legacy.slice(0, expected)
  if (fresh(head)) yield head
  // An interrupted publish leaves a prefix of its chunks; the retry that completed appends a whole run after it.
  for (let start = legacy.length - expected; start > 0; start--) {
    const run = legacy.slice(start, start + expected)
    if (fresh(run)) yield run
  }
  const seen = new Set<string>()
  const distinct = legacy.filter((chunk) => {
    if (seen.has(chunk.digest)) return false
    seen.add(chunk.digest)
    return true
  })
  if (fresh(distinct)) yield distinct
}

/**
 * Read chunks back from a spool file in the given order.
 * @param spool - the open spool file.
 * @param chunks - the chunks to read, in order.
 * @returns each chunk's bytes.
 */
async function* spooled(spool: FileHandle, chunks: readonly SpooledChunk[]): AsyncGenerator<Uint8Array> {
  for (const chunk of chunks) {
    const data = new Uint8Array(chunk.bytes)
    await spool.read(data, 0, chunk.bytes, chunk.offset)
    yield data
  }
}

const ATTACHMENT_ID = /sha256:[a-f0-9]{64}/g
/** One content address, as a key of the attachment request map holds it. */
const ONE_ATTACHMENT_ID = /^sha256:[a-f0-9]{64}$/

/** What a waiting input shows: the content of a message, or the text replacing an edited one. */
function pendingOf(entry: InboxEntry, name: string, taken: boolean): SessionPendingInput | undefined {
  const { operation, request } = entry.input
  if (operation !== 'prompt' && operation !== 'edit') return undefined
  const { requestId, content, text, resent, mode, turn } = request as {
    readonly requestId?: unknown
    readonly content?: unknown
    readonly text?: unknown
    readonly resent?: unknown
    readonly mode?: unknown
    readonly turn?: unknown
  }
  const blocks = operation === 'prompt' ? content : [{ type: 'text', text }]
  if (typeof requestId !== 'string' || !Array.isArray(blocks)) return undefined
  return {
    sessionId: entry.session as SessionId, requestId, content: blocks as SessionPendingInput['content'],
    author: { device: entry.from, name }, at: entry.at,
    ...resent === true ? { resent: true } : {},
    ...operation === 'prompt' && mode === 'steer' && typeof turn === 'number' ? { steer: true } : {},
    ...taken ? { taken: true } : {},
  }
}

/** Collect content addresses of attachments referenced inside one already-serialized JSON string. */
function collectAttachmentIds(json: string, ids: Set<string>): void {
  const matches = json.match(ATTACHMENT_ID)
  if (matches === null) return
  for (const id of matches) ids.add(id)
}

/**
 * Content addresses of the attachments some events or an input reference: images, files, and files' extracted text.
 * Events are read one at a time in slices, because an import can bring a whole conversation.
 */
async function attachmentIds(value: unknown): Promise<Set<string>> {
  const ids = new Set<string>()
  const slices = new Slices()
  for (const item of Array.isArray(value) ? value as readonly unknown[] : [value]) {
    collectAttachmentIds(typeof item === 'string' ? item : JSON.stringify(item), ids)
    if (slices.due) await slices.pause()
  }
  return ids
}

/** Serialize events one at a time in slices, so a long conversation does not keep the process from its other work. */
async function serialized(events: readonly SessionEvent[]): Promise<string[]> {
  const texts: string[] = []
  const slices = new Slices()
  for (const event of events) {
    texts.push(JSON.stringify(event))
    if (slices.due) await slices.pause()
  }
  return texts
}

/** @returns when a conversation was last active, for ordering imports newest first. */
function recency(entry: IndexEntry): number {
  return entry.updatedAt ?? entry.header.createdAt
}

/** One past the `seq` of the last event, or `fallback` for no events. */
function after(events: readonly SessionEvent[], fallback: number): number {
  return events.reduce((_next, event) => event.seq + 1, fallback)
}

/** Whether an event is a prompt the user typed, the activity the conversation list orders by. */
function humanPrompt(event: SessionEvent): boolean {
  return event.type === 'user/message' && (event.data as unknown as { source?: { kind?: unknown } }).source?.kind === 'user'
}

/** Whether two events at one `seq` are the same event. */
function sameEvent(left: SessionEvent, right: SessionEvent): boolean {
  return left.type === right.type && left.time === right.time && JSON.stringify(left.data) === JSON.stringify(right.data)
}

/** A message as an inbox splice or a `user/message` event holds it. */
interface LoggedMessage {
  readonly id?: unknown
  readonly content?: unknown
  readonly source?: {
    kind?: unknown
    rpcId?: unknown
    clientTimeZone?: unknown
    clientDisplayName?: unknown
    clientApp?: unknown
    /** The member who sent it, in a shared project's chat. */
    sender?: { account?: unknown }
  }
}

/** The member account that sent a message, when the message names one. */
function senderOf(message: LoggedMessage): string | undefined {
  const account = message.source?.sender?.account
  return typeof account === 'string' ? account : undefined
}

/** The input queued in a log, by the list it waits in. */
type PendingInput = Map<unknown, LoggedMessage[]>

/** The identity one message keeps through the queue and into its `user/message` event. */
function messageKey(message: LoggedMessage): unknown {
  return message.source?.rpcId ?? message.id ?? message
}

/** Whether a user typed this message. */
function typed(message: LoggedMessage): boolean {
  return message.source?.kind === 'user' && Array.isArray(message.content)
}

/**
 * Apply one event to the queued input when it splices the inbox.
 * @param pending - queued input, changed in place.
 * @param event - any log event.
 * @returns the messages it inserted, and the ones it removed as cancelled.
 */
function spliceInbox(
  pending: PendingInput, event: SessionEvent,
): { inserted: readonly LoggedMessage[]; canceled: readonly LoggedMessage[] } {
  if ((event.type as string) !== 'agent/inbox/spliced') return { inserted: [], canceled: [] }
  const splice = event.data as unknown as {
    target: string
    start: number
    removedCount?: number
    inserted: LoggedMessage[]
    outcome?: string
  }
  const list = pending.get(splice.target) ?? []
  pending.set(splice.target, list)
  const removed = list.splice(splice.start, splice.removedCount ?? 0, ...splice.inserted)
  return { inserted: splice.inserted, canceled: splice.outcome === 'canceled' ? removed : [] }
}

/** A user message as a `prompt` input marked `resent`, so the device that applies it can show it is sent a second time. */
function resentPrompt(message: LoggedMessage, ran: readonly string[] = []): SessionHandoffInput {
  const source = message.source
  return {
    operation: 'prompt',
    request: {
      requestId: typeof source?.rpcId === 'string' ? source.rpcId : randomUUID(),
      mode: 'queue',
      resent: true,
      content: message.content,
      ...ran.length === 0 ? {} : { ran },
      ...typeof source?.clientTimeZone === 'string' ? { clientTimeZone: source.clientTimeZone } : {},
      ...typeof source?.clientDisplayName === 'string' ? { clientDisplayName: source.clientDisplayName } : {},
      // A message another device sends a second time still belongs to the app it was written in.
      ...source?.clientApp === 'ios' ? { clientApp: source.clientApp } : {},
    },
  }
}

/**
 * A message a dropped tail holds; `replaces` is where in the kept history the edit that typed it rewound to, and
 * `ran` names the tools its answer called there.
 */
interface Dropped {
  readonly message: LoggedMessage
  readonly seq: number
  readonly replaces?: number | undefined
  readonly ran: Set<string>
}

/**
 * Read a session's record as {@link SessionMirror} stores it.
 * @param stored - the stored JSON, or undefined when none is stored.
 * @returns the record, empty when none is stored.
 */
function parseRecord(stored: string | undefined): SessionRecord {
  if (stored === undefined) return {}
  try {
    return JSON.parse(stored) as SessionRecord
  } catch {
    // A record this build cannot read costs one fold from the stream's start; nothing else depends on it.
    return {}
  }
}

/**
 * Record that this device continues its copy of an account's conversation while no mirror runs for the account here,
 * as it does while the account key is locked or sync is off. The record names a claim no device published, so once a
 * mirror runs and the account's history rejects the events written here because another device continued the
 * conversation meanwhile, the prompts in them are asked again on the accepted history, as for a claim of a running
 * mirror. A record of an earlier claim the history never accepted keeps that claim's start.
 * @param sync - the sync service holding the account's store.
 * @param persistence - session persistence holding the copy.
 * @param owner - the account.
 * @param sessionId - the conversation.
 */
export async function recordUnsyncedClaim(sync: Sync, persistence: SessionPersistence, owner: string, sessionId: SessionId): Promise<void> {
  const base = after((await persistence.readFrom(sessionId, SessionLogOffset(0))).events, 0)
  const key = `${RECORD_PREFIX}${sessionId}`
  const record = parseRecord(sync.localValue(owner, key))
  const start = Math.min(record.mine?.base ?? base, base)
  sync.setLocalValue(owner, key, JSON.stringify({ ...record, mine: { claim: randomUUID(), base: start } }))
}

/**
 * The messages a user typed in a dropped tail that the accepted history neither answered nor holds queued: the ones
 * a step ran there and the ones still waiting in its queue. A message its user cancelled, or that an edit there
 * replaced, is not among them. An edit of a message the kept history holds is asked again as that edit.
 * @param kept - events before the first difference.
 * @param accepted - accepted events from there.
 * @param dropped - the stored events from there.
 * @returns one input per message, in log order, with the member who sent the message when it names one.
 */
function droppedPrompts(
  kept: readonly SessionEvent[], accepted: readonly SessionEvent[], dropped: readonly SessionEvent[],
): { input: SessionHandoffInput; member: string | undefined }[] {
  const wanted = new Map<unknown, Dropped>()
  const local: PendingInput = new Map()
  const history: PendingInput = new Map()
  for (const event of kept) {
    spliceInbox(local, event)
    spliceInbox(history, event)
  }
  let editing: number | undefined
  let answering: Dropped | undefined
  for (const event of dropped) {
    if ((event.type as string) === 'tool/call') answering?.ran.add((event.data as unknown as { name: string }).name)
    if ((event.type as string) === 'session/rewind') {
      const cut = (event.data as unknown as { seq: number }).seq
      if (cut < kept.length) editing = Math.min(cut, editing ?? cut)
      for (const [key, entry] of wanted) {
        if (entry.seq < cut) continue
        // A second edit of an edited message still replaces what the first one did.
        editing ??= entry.replaces
        wanted.delete(key)
      }
      continue
    }
    const { inserted, canceled } = spliceInbox(local, event)
    for (const message of canceled) wanted.delete(messageKey(message))
    const ran = (event.type as string) === 'user/message' ? [event.data as unknown as LoggedMessage] : []
    for (const message of [...inserted, ...ran]) {
      if (!typed(message)) continue
      const previous = wanted.get(messageKey(message))
      const entry = { message, seq: event.seq, replaces: previous?.replaces ?? editing, ran: previous?.ran ?? new Set<string>() }
      wanted.set(messageKey(message), entry)
      editing = undefined
    }
    // Tool calls that follow a message which reached a step answer it.
    const step = ran.find(message => typed(message))
    if (step !== undefined) answering = wanted.get(messageKey(step))
  }
  for (const event of accepted) {
    spliceInbox(history, event)
    if ((event.type as string) === 'user/message') wanted.delete(messageKey(event.data as unknown as LoggedMessage))
  }
  for (const list of history.values()) for (const message of list) wanted.delete(messageKey(message))
  return [...wanted.values()].map(({ message, replaces, ran }) => {
    const original = replaces === undefined ? undefined : kept.slice(replaces).find(event => isTypedMessage(event))
    const input = original === undefined ? resentPrompt(message, [...ran]) : resentEdit(message, original, kept, [...ran])
    return { input, member: senderOf(message) }
  })
}

/**
 * The rename and model change a dropped tail ended with, as inputs that set them again on the accepted history. One the
 * accepted history changed later is left out, and so is one it already holds. Each input names the setting the accepted
 * history has, so it does nothing once that changed.
 * @param kept - events before the first difference.
 * @param accepted - accepted events from there.
 * @param dropped - the stored events from there.
 * @returns at most one input per setting.
 */
function droppedSettings(
  kept: readonly SessionEvent[], accepted: readonly SessionEvent[], dropped: readonly SessionEvent[],
): SessionHandoffInput[] {
  const last = (events: readonly SessionEvent[], type: string, chosen: (data: object) => boolean = () => true): SessionEvent | undefined =>
    events.findLast(event => (event.type as string) === type && chosen(event.data))
  const settings = [
    {
      operation: 'rename', type: 'session/title',
      // A generated title is not the user's choice, so it neither returns nor outranks one that is.
      chosen: (data: object) => (data as { source?: { kind?: unknown } }).source?.kind === 'user',
      shown: (data: object): unknown => (data as { title: unknown }).title,
      request: (data: object): object => ({ title: (data as { title: unknown }).title }),
    },
    {
      operation: 'select-model', type: 'model/selection', chosen: () => true,
      shown: (data: object): unknown => data, request: (data: object): object => data,
    },
  ]
  return settings.flatMap(({ operation, type, chosen, shown, request }) => {
    const change = last(dropped, type, chosen)
    if (change === undefined) return []
    const since = last(accepted, type, chosen)
    if (since !== undefined && since.time >= change.time) return []
    const current = last(accepted, type) ?? last(kept, type)
    const saw = current === undefined ? null : shown(current.data)
    const data: object = change.data
    return JSON.stringify(shown(data)) === JSON.stringify(saw) ? [] : [{ operation, request: { ...request(data), late: true, saw } }]
  })
}

/** Whether an event is a user message a user typed. */
function isTypedMessage(event: SessionEvent): boolean {
  return (event.type as string) === 'user/message' && typed(event.data as unknown as LoggedMessage)
}

/** An edit asked again on the accepted history, which keeps whatever this device had not seen after `original`. */
function resentEdit(
  message: LoggedMessage, original: SessionEvent, kept: readonly SessionEvent[], ran: readonly string[],
): SessionHandoffInput {
  const { requestId, clientTimeZone, clientApp } = resentPrompt(message).request as
    { requestId: string; clientTimeZone?: string; clientApp?: string }
  const replaced = (original.data as unknown as LoggedMessage).id
  const text = (message.content as readonly { type?: unknown; text?: unknown }[])
    .flatMap(block => block.type === 'text' && typeof block.text === 'string' ? [block.text] : [])
    .join('')
  return {
    operation: 'edit',
    request: {
      requestId,
      messageSeq: original.seq,
      // Keeps the edited message's attachments if another edit removed it from the accepted history.
      original: replaced,
      text,
      seen: kept.slice(original.seq).filter(isTypedMessage).map(event => (event.data as unknown as LoggedMessage).id),
      ...clientTimeZone === undefined ? {} : { clientTimeZone },
      ...clientApp === undefined ? {} : { clientApp },
      ...ran.length === 0 ? {} : { ran },
    },
  }
}

/** One account's, or one shared project's, session mirror on this device. */
export class SessionMirror {
  private docs: { index: SyncDocument; inbox: SyncDocument; names: SyncDocument; live: SyncDocument } | undefined
  /** The background jobs this device and the account's other devices share; set once the mirror started. */
  private sharedJobs: SharedJobs | undefined
  /** Per session and delivery line, the forward this device runs last; the next one on the line waits for it. */
  private readonly forwarding = new Map<string, Promise<void>>()
  private starting: Promise<void> | undefined
  private timer: ReturnType<typeof setInterval> | undefined
  private inputTimer: ReturnType<typeof setInterval> | undefined
  private liveTimer: ReturnType<typeof setInterval> | undefined
  private publishing: Promise<void> | undefined
  /** A publication pass over every stored session was requested. */
  private publishFull = false
  /**
   * Whether the requested full pass may read a listing another account's scan began within the last
   * {@link SessionSyncTuning.scanMs}: only the interval's own scans may; any other request reads the stored sessions anew.
   */
  private fullReuses = false
  /** Sessions waiting for a publication pass that reads only their own snapshots. */
  private readonly marked = new Set<string>()
  /** Starts the pass over {@link marked} once {@link SessionSyncTuning.publishMs} passed. */
  private markTimer: ReturnType<typeof setTimeout> | undefined
  /** The pass over {@link marked} is due. */
  private markedDue = false
  /** Repeats a full publication pass that could not read the stored sessions. */
  private fullRetryTimer: ReturnType<typeof setTimeout> | undefined
  /** Pending settle pass after a failed publication; see {@link settleLater}. */
  private settleTimer: ReturnType<typeof setTimeout> | undefined
  private readonly publicationProgress: SyncProgress = { sessionsPending: 0, sessionsTotal: 0 }
  private importing: Promise<void> | undefined
  /** An import pass over every session of the account was requested. */
  private importFull = false
  /** Sessions whose index entries another device changed since the last import pass. */
  private readonly importIds = new Set<string>()
  private closed = false
  /** Claims this device holds, by session. */
  private readonly claims = new Map<SessionId, Claim>()

  /**
   * The device a not yet published conversation's first input goes to, as the user chose it on this always-on device:
   * a desktop's id, or null for this device. A conversation stays unpublished until it has activity, so the choice
   * waits here and is dropped once the conversation reaches the index, whose writer then says where it runs.
   */
  private readonly chosenHome = new Map<SessionId, string | null>()
  private readonly releases = new Map<string, Promise<void>>()
  /** Direct local-network subscriptions to sessions this device holds. */
  private readonly watchers = new Map<string, () => void>()
  private readonly running = new Set<SessionId>()
  private readonly ownership = new Map<SessionId, Promise<unknown>>()
  /** Fold positions read this process, by session. */
  private readonly folds = new Map<string, Fold>()
  /** Inbox keys this device tried to apply and could not; another device applies them. */
  private readonly declined = new Map<string, { readonly until: number; readonly wait: number }>()
  /**
   * One delivery line per session for its messages, one for the inputs of its running turn, and one for commands, so
   * neither Stop nor a message waits behind a slow command.
   */
  private readonly lanes = new Map<string, Promise<void>>()
  /** How many inputs arrived in each delivery line, so a running line sorts its waiting inputs again only after one did. */
  private readonly arrivals = new Map<string, number>()
  /** Failures already reported to this process's clients; a client connecting later reads them all. */
  private readonly reported = new Set<string>()
  /**
   * Per session, when the account's other devices last heard that this one applies an input of it that they may have
   * too, by this computer's clock, and whether the input is done. Dropped once they heard that it is.
   */
  private readonly handed = new Map<SessionId, { readonly at: number; readonly done: boolean }>()
  /** Inbox entries being delivered now. */
  private readonly delivering = new Set<string>()
  /** Sessions this device was running when it last stopped without releasing their leases. */
  private readonly abandoned = new Set<SessionId>()
  /** The live states taken down for a sleep; set while the machine sleeps. */
  private asleep: Map<string, LiveEntry> | undefined
  /**
   * The claim each stored log's last events belong to, and one past the last event another device sent directly on the
   * local network, which the relay may not have yet.
   */
  private readonly lanClaims = new Map<string, { readonly claim: string | undefined; readonly end: number }>()
  /** The release each session's last finished turn started; a later release or claim of the session replaces it. */
  private readonly releasing = new Map<SessionId, symbol>()

  private own<T>(id: SessionId, work: () => Promise<T>): Promise<T> {
    const operation = (this.ownership.get(id) ?? Promise.resolve()).then(work)
    this.ownership.set(id, operation.catch(() => {}))
    return operation
  }

  /**
   * Take the next turn of a session on this device. With a relay, this device takes the session's lease, folds the
   * stream to its end, and claims the accepted head. Without one it claims what it holds; the fold decides later.
   * @param sessionId - session to continue on this device.
   * @returns whether this device may admit input locally; false only while another device runs a turn.
   */
  claim(sessionId: SessionId): Promise<SessionClaim> {
    // This device takes the next turn, so the release its last turn started must not give the session up.
    this.releasing.delete(sessionId)
    // A turn running here continues without waiting for an earlier operation on the session.
    // So does a claim whose lease is still held, such as the one the input that starts this turn just took.
    if (this.holdsClaim(sessionId)) return Promise.resolve({ claimed: true })
    return this.own(sessionId, async () => {
      // A claim that waited behind another one for the same session finds that claim in place: taking the lease again
      // would dispose the holder the first claim's turn renews, which gives the relay lease up mid-turn.
      if (this.holdsClaim(sessionId)) return { claimed: true }
      await this.starting
      // The device another one took the session from disposes its own Agent, and that disposal waits for a turn
      // running here. A turn that waited for the release would keep it open for good, so it starts nowhere
      // instead; a rewrite asks its prompts again on the accepted history.
      if (this.releases.has(sessionId)) return { claimed: false }
      const me = this.device()
      if (me === undefined || this.isClosed()) return { claimed: false }
      const entry = this.docs?.index.doc.getMap<IndexEntry>('sessions').get(sessionId)
      if (entry !== undefined && !this.scope.belongs(entry.header)) throw this.foreign()
      let holder: LeaseHolder | undefined
      const delivered = this.delivered(sessionId)
      let current = false
      if (this.sync.status(this.owner).state === 'online') {
        const timing = this.tuning.runnerLease
        if (timing === undefined) throw new Error('session runner lease timing is not configured')
        const lease: LeaseHolder = new LeaseHolder(this.sync, this.owner, streamName(sessionId), timing, {
          changed: (held) => {
            // The relay gave the lease to another device: a turn runs there now, so this device stops running one.
            if (!held && lease.refused() && this.claims.get(sessionId)?.holder === lease) {
              void this.releaseLocal(sessionId).catch((error: unknown) => {
                this.warn(`session sync: releasing a session failed: ${String(error)}`)
              })
            }
          },
        })
        await lease.renew()
        if (lease.refused()) {
          await lease.dispose()
          return { claimed: false }
        }
        // An unreachable relay leaves the lease unanswered; the claim proceeds without one and the fold decides.
        if (lease.held()) holder = lease
        else await lease.dispose()
      }
      try {
        if (entry !== undefined && holder !== undefined) {
          current = true
          await this.awaiting(sessionId, () => this.fold(sessionId, entry)).catch((error: unknown) => {
            current = false
            this.warn(`session sync: reading ${sessionId} before a turn failed; continuing on the local log: ${String(error)}`)
          })
        }
        const snapshot = await this.persistence.snapshot(sessionId)
        const stored = snapshot?.header
        if (stored !== undefined && !this.scope.belongs(stored)) throw this.foreign()
        const revision = snapshot === undefined ? undefined : new Map([[sessionId as string, String(snapshot.revision)]])
        const counted = revision === undefined ? 0 : await this.next(sessionId, new Set([sessionId]), revision)
        const localNext = revision !== undefined && this.outrun(sessionId, counted)
          ? await this.next(sessionId, new Set([sessionId]), revision)
          : counted
        const fold = this.folds.get(sessionId)
        const previous = this.claims.get(sessionId)
        const sent = entry === undefined ? undefined : this.sentClaim(sessionId, localNext, current ? delivered : undefined)
        // A claim continues when nothing was accepted after it, also while its batches are still on their way to the
        // relay; otherwise a new one starts at the accepted head.
        const continued = previous !== undefined && (entry === undefined || fold === undefined || previous.published === fold.head
          || sent?.id === previous.id || (sent !== undefined && previous.published === previous.base && previous.base >= sent.published))
          ? previous
          : sent
        // Without the relay, what another device sent directly counts as history; with it, only what the stream holds.
        const direct = current ? 0 : this.lanClaims.get(sessionId)?.end ?? 0
        const base = entry === undefined ? 0 : Math.min(localNext, fold === undefined ? localNext : Math.max(fold.head, direct))
        // A claim that continues stays the same object: a publication under way records on it what it sent, and reads
        // from it whether a turn took its lease meanwhile.
        const claim: Claim = continued ?? { id: randomUUID(), base, published: base }
        // The relay names a lease by device and session, so the replaced holder must not release the new one's.
        const replaced = previous?.holder
        if (holder === undefined) delete claim.holder
        else claim.holder = holder
        await replaced?.retire()
        this.claims.set(sessionId, claim)
        // Another device taking this session over reaches this one only on the local network, so it listens for it.
        this.watch(sessionId)
        if (stored?.replica === true) await this.persistence.setReplica(sessionId, false)
        this.localNext.delete(sessionId)
        return { claimed: true }
      } catch (error) {
        await holder?.dispose()
        throw error
      }
    })
  }

  /**
   * How far the relay holds what this device published of a session, read before a fold: a fold to the stream's end
   * then meets every one of those events. A publication still under way counts with what it had finished sending.
   * @param id - the session.
   * @returns the claim and one past its last such event, or undefined while a batch is on its way or none was published.
   */
  private delivered(id: string): Delivered | undefined {
    const status = this.sync.status(this.owner)
    const { mine } = this.recorded(id)
    if (status.state !== 'online' || status.pending > 0 || mine?.published === undefined) return undefined
    return { claim: mine.claim, published: mine.published }
  }

  /**
   * Forget a stored length shorter than what this device published of the session, which was counted too early.
   * @param id - the session.
   * @param localNext - the counted length.
   * @returns whether the log must be counted again.
   */
  private outrun(id: string, localNext: number): boolean {
    if ((this.recorded(id).mine?.published ?? 0) <= localNext) return false
    this.localNext.delete(id)
    this.record(id, { next: undefined, local: undefined })
    return true
  }

  /**
   * The claim this device last published a session under, while the history can still accept its batches: no other
   * device's claim was accepted after it started, and no fold rejected one of its batches. Events written next continue
   * it; a new claim at the accepted head would repeat the batches still on their way and be rejected once they land.
   * @param id - the session.
   * @param localNext - one past the last stored `seq`.
   * @param delivered - what the relay held of the claim before the last fold, so an event of it that the history lacks is lost.
   * @returns the claim without a lease, or undefined when the next events need a new one.
   */
  private sentClaim(id: string, localNext: number, delivered: Delivered | undefined): Claim | undefined {
    const recorded = this.recorded(id)
    const { mine } = recorded
    if (mine?.from === undefined || mine.published === undefined) return undefined
    const { head, claim } = this.folds.get(id) ?? recorded
    let { published } = mine
    if (head !== undefined) {
      if (claim !== mine.claim && head > mine.from) return undefined
      if (delivered?.claim === mine.claim && head < delivered.published) return undefined
      // A publication under way, or one that ended before it was recorded, has events in the history already.
      published = Math.max(published, head)
    }
    return published > localNext ? undefined : { id: mine.claim, base: mine.from, published }
  }

  /** Whether this device's claim on a session stands: a turn runs here, or the claim's lease is held and not refused. */
  private holdsClaim(sessionId: SessionId): boolean {
    const current = this.claims.get(sessionId)
    return current !== undefined && !this.isClosed() && current.holder?.refused() !== true
      && (this.running.has(sessionId) || current.holder?.held() === true)
  }

  /**
   * Report whether a locally running session has a running turn.
   * @param sessionId - session running locally.
   * @param running - whether it has a running turn.
   */
  holdRunner(sessionId: SessionId, running: boolean): Promise<void> {
    if (running) {
      this.running.add(sessionId)
      this.claims.get(sessionId)?.holder?.start()
      const entry = this.docs?.index.doc.getMap<IndexEntry>('sessions').get(sessionId)
      if (entry !== undefined && entry.running !== true) this.entries().set(sessionId, { ...entry, running: true })
      return Promise.resolve()
    }
    if (!this.running.delete(sessionId)) return Promise.resolve()
    const release = Symbol('release')
    this.releasing.set(sessionId, release)
    // A turn that started here, or a claim this device took since, ends this release: the session stays here.
    const replaced = (): boolean => this.running.has(sessionId) || this.releasing.get(sessionId) !== release
    return (async () => {
      const published = await this.own(sessionId, async () => {
        if (replaced() || this.claims.get(sessionId) === undefined) return false
        await this.serialize(sessionId, () => this.publishSession(sessionId)).catch((error: unknown) => {
          this.warn(`session sync: publishing a finished turn failed: ${String(error)}`)
          this.mark(sessionId)
        })
        return true
      })
      // The account's whole outbox publishes before another device may take the session, which can take as long as
      // everything else the account syncs. It runs outside the session's queue, so input for this device's next
      // turn claims the session at once instead of waiting for it.
      if (published && !replaced()) {
        await this.sync.synchronize(this.owner).catch((error: unknown) => {
          // Without a relay the batches already took the local network; the fold settles them later.
          this.warn(`session sync: publishing before a release did not finish: ${String(error)}`)
        })
      }
      await this.own(sessionId, async () => {
        if (replaced()) return
        this.releasing.delete(sessionId)
        const claim = this.claims.get(sessionId)
        const holder = claim?.holder
        if (claim !== undefined) delete claim.holder
        await holder?.dispose()
        const entry = this.entries().get(sessionId)
        if (entry !== undefined && entry.running === true) this.entries().set(sessionId, { ...entry, running: false })
        this.returnProjectChat(sessionId)
        // The fold confirms the turn landed, or rewrites it and asks its prompts again.
        if (entry !== undefined && this.sync.status(this.owner).state === 'online') {
          await this.awaiting(sessionId, () => this.fold(sessionId, entry)).catch((error: unknown) => {
            this.warn(`session sync: confirming a finished turn failed: ${String(error)}`)
          })
        }
        this.consumeInbox()
      })
    })()
  }

  /**
   * After a member's desktop ran a turn of a shared project's chat, make an always-on device the chat's writer again,
   * so the chat's next turn, whoever starts it, runs there at once instead of waiting for this desktop: a desktop takes
   * only its member's turns for a route only it serves. Nothing changes on an always-on device, in an account's mirror,
   * or while the project lists no always-on device.
   * @param sessionId - the chat whose turn ended here.
   */
  private returnProjectChat(sessionId: SessionId): void {
    const me = this.device()
    const devices = this.devices()
    if (this.scope.project === undefined || me === undefined || devices === undefined) return
    if (devices.get(me)?.alwaysOn === true) return
    const entry = this.entries().get(sessionId)
    if (entry === undefined || entry.writer !== me) return
    const alwaysOn = [...devices.entries()].find(([id, device]) => id !== me && device.alwaysOn === true)?.[0]
    if (alwaysOn === undefined) return
    const { pinned: _pinned, ...rest } = entry
    this.entries().set(sessionId, { ...rest, writer: alwaysOn })
  }

  /**
   * Give back the runner lease a claim for a change took while no turn runs here. The claim stays, so the change
   * publishes; the lease alone would keep every other device, including the session's always-on home, from taking
   * the next turn until it expired.
   * @param sessionId - the session.
   */
  async endChange(sessionId: SessionId): Promise<void> {
    if (await this.giveLeaseBack(sessionId)) this.consumeInbox()
  }

  /**
   * Release the runner lease of a session no turn runs of here.
   * @param sessionId - the session.
   * @returns whether a lease was held.
   */
  private giveLeaseBack(sessionId: SessionId): Promise<boolean> {
    if (this.running.has(sessionId) || this.claims.get(sessionId)?.holder === undefined) return Promise.resolve(false)
    return this.own(sessionId, async () => {
      const claim = this.claims.get(sessionId)
      const holder = claim?.holder
      if (this.running.has(sessionId) || claim === undefined || holder === undefined) return false
      delete claim.holder
      await holder.dispose()
      return true
    })
  }

  /**
   * Hear everything the account's other devices published so far. An account with no other device has nothing to hear.
   * @returns when the account's documents and streams here are current.
   * @throws when this device cannot reach the relay or has not caught up with it.
   */
  private async catchUp(): Promise<void> {
    const me = this.device()
    if (![...this.devices()?.keys() ?? []].some(device => device !== me)) return
    try {
      await this.sync.synchronize(this.owner)
    } catch (error) {
      // Another conversation's unpublished events fail the call too; those do not make this device behind.
      const status = this.sync.status(this.owner)
      if (!caughtUp(status)) throw error
    }
  }

  /**
   * Stop continuing a session on this device: stop and drain its local agent, and keep its log as a copy that
   * follows the stream.
   * @param sessionId - the session.
   * @returns when the local agent stopped and the log is a copy.
   */
  private releaseLocal(sessionId: SessionId): Promise<void> {
    const existing = this.releases.get(sessionId)
    if (existing !== undefined) return existing
    this.watch(sessionId)
    const release = (async () => {
      const claim = this.claims.get(sessionId)
      this.claims.delete(sessionId)
      this.running.delete(sessionId)
      await this.released?.(sessionId)
      await claim?.holder?.dispose()
      const stored = await this.persistence.snapshot(sessionId)
      if (stored !== undefined && stored.header.replica !== true) await this.persistence.setReplica(sessionId, true)
      this.localNext.delete(sessionId)
      this.appendedNext.delete(sessionId)
      this.tails.delete(sessionId)
    })().finally(() => {
      if (this.releases.get(sessionId) === release) this.releases.delete(sessionId)
    })
    this.releases.set(sessionId, release)
    return release
  }

  private readonly localNext = new Map<string, number>()
  /** One past the last `seq` this process saw committed, per session. */
  private readonly appendedNext = new Map<string, number>()
  /**
   * Events this process committed and has not published yet, per session, in commit order with the header they were
   * committed under. Absent when the session committed nothing since it was last published or overflowed
   * {@link SessionSyncTuning.tailEvents}.
   */
  private readonly tails = new Map<string, { header: SessionHeader; events: SessionEvent[] }>()
  private readonly revisions = new Map<string, string>()

  /**
   * What this device recorded about a session across restarts.
   * @param id - the session.
   * @returns the record, empty when none is stored.
   */
  private recorded(id: string): SessionRecord {
    return parseRecord(this.sync.localValue(this.owner, `${RECORD_PREFIX}${id}`))
  }

  /**
   * Update what this device records about a session across restarts.
   * @param id - the session.
   * @param change - the fields to replace; an undefined field is removed.
   */
  private record(id: string, change: { readonly [K in keyof SessionRecord]?: SessionRecord[K] | undefined }): void {
    // JSON drops the undefined fields, which removes them from the record.
    this.sync.setLocalValue(this.owner, `${RECORD_PREFIX}${id}`, JSON.stringify({ ...this.recorded(id), ...change }))
  }
  private readonly imports = new Map<string, Promise<void>>()
  private readonly created = new Set<string>()
  /** Imported sessions already filed into their workspace on this device. */
  private readonly filed = new Set<string>()
  /** Inbox passes, one at a time, so forwarded inputs apply in order. */
  private consuming: Promise<void> = Promise.resolve()
  /** Each session's publications, one at a time, so a scan and a live publication never send the same events twice. */
  private readonly publications = new Map<string, Promise<void>>()
  /** Stops observing late workspace filing. */
  private offLateFiling: (() => void) | undefined
  /** Aborted on disposal, so no wait for another device outlives this mirror. */
  private readonly closing = new AbortController()
  /** How many callers wait for a conversation's history: one opening it, taking its next turn, or ending one. */
  private readonly awaited = new Map<string, number>()
  /** Background imports waiting for {@link awaited} to change. */
  private readonly awaitedChanged: (() => void)[] = []
  /** Sessions whose committed events wait for their live publication. */
  private readonly live = new Map<string, ReturnType<typeof setTimeout>>()
  /** Another device's live state of a session, re-read once that device's confirmation of it lapses. */
  private readonly lapses = new Map<string, ReturnType<typeof setTimeout>>()

  /**
   * @param owner - the account.
   * @param sync - the account sync service.
   * @param persistence - this Host's session persistence.
   * @param tuning - scan interval, batch size, backfill window, and input timing.
   * @param warn - receives failures to publish or import.
   * @param attachmentSource - this Host's attachment store, or how to read the current one, when one is mounted.
   * @param filingSource - this Host's workspace registry, or how to read the current one, when one is mounted.
   * @param deliver - applies inputs other devices forwarded; rejects when this device cannot apply one.
   * @param liveChange - receives sessions whose live state another device changed.
   * @param released - stops and drains a local agent before its log becomes a copy.
   * @param catalogChanged - publishes received metadata before histories are downloaded.
   * @param progressChanged - reports discovery or completion of conversation uploads and downloads.
   * @param imported - receives a session once an import pass stored new events for it.
   * @param inputsChanged - receives a session whose waiting inputs changed.
   * @param eraseStored - stops a live session and erases this device's stored copy of a session another device
   * erased or moved; it calls {@link SessionPersistence.erase} with origin `synced` and, for a move, the replacement.
   * @param scope - the sessions this mirror serves; the account's own sessions by default.
   * @param jobEvents - receives changes of the background jobs other devices share, and their requests for this device's.
   */
  constructor(
    private readonly owner: string,
    private readonly sync: Sync,
    private readonly persistence: SessionPersistence,
    private readonly tuning: SessionSyncTuning,
    private readonly warn: (message: string) => void,
    private readonly attachmentSource?: AttachmentStore | (() => AttachmentStore | undefined),
    private readonly filingSource?: SessionFiling | (() => SessionFiling | undefined),
    private readonly deliver?: SessionInputDelivery,
    private readonly liveChange?: SessionLiveChange,
    private readonly released?: (sessionId: SessionId) => Promise<void>,
    private readonly catalogChanged?: () => void,
    private readonly progressChanged?: () => void,
    private readonly imported?: (sessionId: SessionId) => void,
    private readonly inputsChanged?: (sessionId: SessionId) => void,
    private readonly eraseStored?: (sessionId: SessionId, replacedBy?: SessionId) => Promise<void>,
    private readonly scope: MirrorScope = accountScope(owner),
    private readonly jobEvents?: SessionJobEvents,
  ) {}

  /** @returns the refusal for a session this mirror does not serve. */
  private foreign(): Error {
    return new Error(this.scope.project === undefined ? 'session does not belong to this account' : 'session does not belong to this project')
  }

  /**
   * The workspace a session is filed in on this device: the one its index entry names, or for a project chat this
   * device's workspace linked to the project, its creator's first.
   * @param entry - the session's index entry.
   * @returns the shared workspace name, or undefined when none is named or linked.
   */
  private workspaceOf(entry: IndexEntry): string | undefined {
    return this.scope.project === undefined ? entry.workspace : this.scope.project.workspace(entry.header.owner)
  }

  /**
   * The member a project inbox entry runs as: the one it names, else the account that created the session.
   * @param entry - an inbox entry.
   * @returns the member, or undefined in an account's inbox.
   */
  private memberOf(entry: InboxEntry): string | undefined {
    if (this.scope.project === undefined) return undefined
    return entry.member ?? this.entries().get(entry.session)?.header.owner
  }

  /**
   * Where sessions are filed now. Read at each use, because the workspace registry may be provided after this mirror
   * starts or replaced while it runs; a captured instance would file into, and answer from, one that is gone.
   * @returns the current filing, or undefined while the device files nothing.
   */
  private get filing(): SessionFiling | undefined {
    return typeof this.filingSource === 'function' ? this.filingSource() : this.filingSource
  }

  /**
   * The attachment store, read at each use for the reason {@link filing} is.
   * @returns the current store, or undefined while none is provided.
   */
  private get attachments(): AttachmentStore | undefined {
    return typeof this.attachmentSource === 'function' ? this.attachmentSource() : this.attachmentSource
  }

  /** The filing {@link offLateFiling} observes. */
  private lateFilingSource: SessionFiling | undefined

  /**
   * Observe late filing on the current filing, moving the observation when the filing changed.
   * @returns whether the filing changed since the last call.
   */
  private watchLateFiling(): boolean {
    const filing = this.filing
    if (filing === this.lateFilingSource) return false
    this.offLateFiling?.()
    this.lateFilingSource = filing
    this.offLateFiling = filing?.onLateFiling(() => {
      this.catalogChanged?.()
      this.scheduleImport()
      this.progressChanged?.()
    })
    return true
  }

  /** Content addresses of attachments the account's devices published, by id. */
  private published(): YMap<{ chunks: number }> {
    return this.started().index.doc.getMap<{ chunks: number }>('attachments')
  }

  /**
   * Attachments a device of the account read and found neither stored nor published, by id, with when it last asked.
   * A device that holds one a conversation of the account cites publishes it and removes the request.
   */
  private requested(): YMap<number> {
    return this.started().index.doc.getMap<number>('attachmentRequests')
  }

  /**
   * Publish the attachments some events reference that this device holds and no device published yet.
   * @param events - the events being published.
   */
  private async publishAttachments(events: unknown): Promise<void> {
    const store = this.attachments
    if (store === undefined) return
    const published = this.published()
    for (const id of await attachmentIds(events)) {
      // Two event batches citing one attachment publish it once, and the second waits until the first published it.
      const running = this.publishingAttachments.get(id)
      if (running !== undefined) {
        await running
        continue
      }
      if (published.has(id) || !await store.hasObject(AttachmentId(id))) continue
      // Another batch may have started publishing it while the store answered.
      const started = this.publishingAttachments.get(id)
      if (started !== undefined) {
        await started
        continue
      }
      if (published.has(id)) continue
      const publication = this.publishAttachment(store, id)
        .finally(() => { this.publishingAttachments.delete(id) })
      this.publishingAttachments.set(id, publication)
      await publication
    }
  }

  /**
   * Append one attachment to its stream, one chunk at a time so a large video is never held whole, each chunk naming
   * this upload and its place in it, then record it in the index.
   * @param store - this Host's attachment store.
   * @param id - the attachment's content address.
   * @returns when the index names it.
   */
  private async publishAttachment(store: AttachmentStore, id: string): Promise<void> {
    const bytes = await store.objectBytes(AttachmentId(id)) ?? 0
    const count = Math.max(1, Math.ceil(bytes / this.tuning.batchBytes))
    const upload = randomBytes(8)
    for (let index = 0; index < count; index++) {
      const offset = index * this.tuning.batchBytes
      const end = Math.min(bytes, offset + this.tuning.batchBytes) - 1
      const parts: Uint8Array[] = []
      if (end >= offset) for await (const part of store.readObjectRange(AttachmentId(id), offset, end)) parts.push(part)
      await this.sync.appendStream(this.owner, attachmentStream(id), chunkPayload(upload, index, count, Buffer.concat(parts)))
    }
    this.published().set(id, { chunks: count })
  }

  /** Attachments this device is appending to their streams right now, each until it is published. */
  private readonly publishingAttachments = new Map<string, Promise<void>>()

  /**
   * Fetch the attachments some imported events reference that are missing here and another device published. One
   * not published yet, because its events arrived before the index named it, is fetched once the index does.
   * @param events - the imported events.
   */
  private async importAttachments(events: unknown): Promise<void> {
    const store = this.attachments
    if (store === undefined) return
    const published = this.published()
    for (const id of await attachmentIds(events)) {
      if (await store.hasObject(AttachmentId(id))) continue
      if (!published.has(id)) {
        this.awaitedAttachments.add(id)
        continue
      }
      // One download that fails leaves the rest of the import in place; a read of the attachment fetches it again.
      await this.downloadAttachment(id).catch((error: unknown) => {
        this.warn(`session sync: fetching attachment ${id} failed: ${String(error)}`)
      })
    }
  }

  /** Attachments imported events reference that no device had published when the events arrived. */
  private readonly awaitedAttachments = new Set<string>()
  /** Attachment downloads in flight, so a route and an import never fetch the same object twice. */
  private readonly downloads = new Map<string, Promise<void>>()

  /**
   * Download one published attachment into this Host's store.
   * @param id - the attachment's content address.
   * @returns when the object is stored.
   */
  private downloadAttachment(id: string): Promise<void> {
    const store = this.attachments
    if (store === undefined) return Promise.resolve()
    const existing = this.downloads.get(id)
    if (existing !== undefined) return existing
    const download = (async () => {
      if (await store.hasObject(AttachmentId(id))) return
      // The index can name an attachment before every chunk is readable on the relay, such as when the index arrived
      // directly over a local network; the download waits for the chunks the index counts.
      const expected = this.published().get(id)?.chunks ?? 1
      const deadline = Date.now() + this.tuning.attachmentWaitMs
      // The chunks are spooled to a private file as they arrive, so a large video is never held whole.
      const folder = await mkdtemp(join(tmpdir(), 'avn-sync-attachment-'))
      try {
        const spool = await open(join(folder, 'chunks'), 'w+')
        try {
          const chunks: SpooledChunk[] = []
          let size = 0
          let cursor = 0
          for (;;) {
            const { batches, more } = await this.sync.readStream(this.owner, attachmentStream(id), cursor)
            for (const batch of batches) {
              await spool.write(batch.payload, 0, batch.payload.byteLength, size)
              const digest = createHash('sha256').update(batch.payload).digest('hex')
              const part = chunkPart(batch.payload)
              chunks.push(part === undefined
                ? { offset: size, bytes: batch.payload.byteLength, digest }
                : { offset: size + CHUNK_HEADER_BYTES, bytes: batch.payload.byteLength - CHUNK_HEADER_BYTES, digest, part })
              size += batch.payload.byteLength
              cursor = batch.seq
            }
            if (more) continue
            if (completeUploads(chunks).length > 0 || chunks.filter(chunk => chunk.part === undefined).length >= expected) break
            if (Date.now() >= deadline || this.isClosed()) {
              throw new Error(`attachment ${id} has ${String(chunks.length)} of ${String(expected)} chunks on the relay`)
            }
            await pause(this.tuning.attachmentRetryMs)
          }
          let refused: unknown
          let stored = false
          for (const candidate of attachmentCandidates(chunks, expected)) {
            try {
              await store.importObjectStream(AttachmentId(id), spooled(spool, candidate))
              stored = true
              break
            } catch (error) {
              // A candidate order whose bytes do not match the address is refused; the next order is tried.
              if (!(error instanceof AttachmentError) || error.code !== 'ATTACHMENT_CORRUPT') throw error
              refused = error
            }
          }
          if (!stored) throw refused
        } finally {
          await spool.close()
        }
      } finally {
        await rm(folder, { recursive: true, force: true })
      }
      this.awaitedAttachments.delete(id)
    })().finally(() => { this.downloads.delete(id) })
    this.downloads.set(id, download)
    return download
  }

  /**
   * Download an attachment another device published, such as one a conversation on screen cites.
   * @param id - the attachment's content address.
   * @param signal - ends the wait for a device to publish it; an aborted fetch downloads nothing.
   * @returns whether this Host holds the attachment now.
   */
  async fetchAttachment(id: string, signal?: AbortSignal): Promise<boolean> {
    await this.starting
    const store = this.attachments
    if (store === undefined || this.docs === undefined) return false
    if (await store.hasObject(AttachmentId(id))) return true
    // A conversation's events can arrive before the index names an attachment they cite, and a device whose upload
    // failed never names it: the read asks the account's devices for it and waits for one to publish it.
    if (!this.published().has(id)) {
      const asked = this.requested().get(id)
      const due = asked === undefined || accountNow() - asked >= this.tuning.attachmentWaitMs
      if (due) this.requested().set(id, accountNow())
      if (!await this.publication(id, signal)) return false
    }
    if (signal?.aborted === true) return false
    await this.downloadAttachment(id)
    if (this.requested().has(id)) this.requested().delete(id)
    return true
  }

  /** The pass answering the account's attachment requests, while one runs. */
  private answering: Promise<void> | undefined
  /** A request arrived while a pass ran, so another pass follows it. */
  private answerAgain = false

  /** Answer the account's attachment requests, one pass at a time. */
  private answerRequests(): void {
    if (this.docs === undefined || this.isClosed()) return
    if (this.answering !== undefined) {
      this.answerAgain = true
      return
    }
    this.answering = (async () => {
      do {
        this.answerAgain = false
        await this.answerPass()
      } while (this.repeatAnswer() && !this.isClosed())
    })().catch((error: unknown) => {
      this.warn(`session sync: answering attachment requests failed: ${String(error)}`)
    }).finally(() => { this.answering = undefined })
  }

  /** Opaque read of {@link answerAgain}, set by a request that arrives while a pass awaits. */
  private repeatAnswer(): boolean {
    return this.answerAgain
  }

  /**
   * Publish the requested attachments this device holds and a conversation of the account cites, then remove their
   * requests, and drop the requests older than {@link SessionSyncTuning.attachmentRequestTtlMs}. The store is shared
   * by every account of a Host, so an object no log or waiting input of this account cites is never published to it.
   */
  private async answerPass(): Promise<void> {
    const store = this.attachments
    if (store === undefined) return
    const held: string[] = []
    const now = accountNow()
    for (const [id, asked] of [...this.requested().entries()]) {
      // A request no device answered within its lifetime, such as for an attachment erased everywhere, is dropped.
      if (this.published().has(id) || now - asked >= this.tuning.attachmentRequestTtlMs) {
        this.requested().delete(id)
        continue
      }
      if (ONE_ATTACHMENT_ID.test(id) && await store.hasObject(AttachmentId(id))) held.push(id)
    }
    if (held.length === 0) return
    const cited = await this.citedByAccount(held)
    if (cited.length === 0) return
    await this.publishAttachments(cited)
    for (const id of cited) if (this.published().has(id) && this.requested().has(id)) this.requested().delete(id)
  }

  /**
   * The requested attachments each stored conversation was read for and does not cite, with the revision it had then.
   * A request lives for {@link SessionSyncTuning.attachmentRequestTtlMs} and its device repeats it, so without this
   * every repeat would read every conversation of the account again for an attachment none of them cites.
   */
  private readonly uncited = new Map<string, { revision: SessionPersistenceRevision; ids: Set<string> }>()

  /**
   * The attachments among `ids` that a stored conversation of this account or a waiting input of its inbox cites.
   * A conversation is read once per revision for an attachment it does not cite.
   * @param ids - content addresses.
   * @returns the cited ones.
   */
  private async citedByAccount(ids: readonly string[]): Promise<string[]> {
    const pending = new Set(ids)
    const cited: string[] = []
    const take = (text: string): void => {
      for (const id of pending) {
        if (!text.includes(id)) continue
        pending.delete(id)
        cited.push(id)
      }
    }
    take(JSON.stringify([...this.pending().values()]))
    const stored = await this.stored(0)
    const present = new Set(stored.map(({ header }) => header.id as string))
    for (const id of [...this.uncited.keys()]) if (!present.has(id)) this.uncited.delete(id)
    for (const { header, revision } of stored) {
      if (pending.size === 0 || this.isClosed()) break
      if (!this.scope.belongs(header) || this.isErased(header.id)) continue
      const before = this.uncited.get(header.id)
      const known = before?.revision === revision ? before.ids : new Set<string>()
      const asked = [...pending].filter(id => !known.has(id))
      if (asked.length === 0) continue
      const whole = await this.searchStored(header.id, take, () => pending.size === 0).catch((error: unknown) => {
        this.warn(`session sync: reading ${header.id} for a requested attachment failed: ${String(error)}`)
        return false
      })
      // Only a conversation read to its end is known not to cite what is still looked for.
      if (whole) {
        for (const id of asked) if (pending.has(id)) known.add(id)
        this.uncited.set(header.id, { revision, ids: known })
      }
      await pause(this.tuning.pauseMs)
    }
    return cited
  }

  /**
   * Hand one stored conversation's text to `take`. A backend with one verbatim artifact per Session gives its stored
   * text in one piece, which costs a file read; any other gives its events one at a time, because the text of a whole
   * long conversation takes hundreds of milliseconds to build from parsed events.
   * @param id - the stored conversation.
   * @param take - receives the text, in one or more pieces.
   * @param done - whether nothing is looked for any more, which ends the read early.
   * @returns whether the conversation was read to its end with something still looked for.
   */
  private async searchStored(id: SessionId, take: (text: string) => void, done: () => boolean): Promise<boolean> {
    if (this.persistence.supportsRawArtifacts) {
      const raw = await this.persistence.readRaw(id)
      if (raw === undefined) return false
      take(raw.content)
      return !done()
    }
    const read = await this.persistence.readFrom(id, SessionLogOffset(0))
    const slices = new Slices()
    for (const event of read.events) {
      take(JSON.stringify(event))
      if (done()) return false
      if (slices.due) await slices.pause()
    }
    return true
  }

  /**
   * Wait for the index to name an attachment as published.
   * @param id - the attachment's content address.
   * @param signal - ends the wait early with false, as this mirror's disposal does.
   * @returns whether it was published within {@link SessionSyncTuning.attachmentWaitMs}.
   */
  private publication(id: string, signal: AbortSignal | undefined): Promise<boolean> {
    const published = this.published()
    const ended = signal === undefined ? this.closing.signal : AbortSignal.any([signal, this.closing.signal])
    if (ended.aborted) return Promise.resolve(false)
    return new Promise<boolean>((resolve) => {
      const settle = (named: boolean): void => {
        clearTimeout(timer)
        published.unobserve(seen)
        ended.removeEventListener('abort', stop)
        resolve(named)
      }
      const seen = (): void => { if (published.has(id)) settle(true) }
      const stop = (): void => { settle(false) }
      const timer = setTimeout(stop, this.tuning.attachmentWaitMs)
      published.observe(seen)
      ended.addEventListener('abort', stop, { once: true })
    })
  }

  /**
   * The stored sessions of this mirror's scope.
   * @param reuseMs - how old a finished listing of every stored session may be to answer; `0` joins only one in flight.
   * @returns their snapshots, each of which the scope's `belongs` accepts.
   */
  private async stored(reuseMs: number): Promise<readonly SessionPersistenceSnapshot[]> {
    const key = this.scope.project === undefined ? `owner:${this.owner}` : `project:${this.scope.project.id}`
    return (await listStored(this.persistence, key, reuseMs)).filter(({ header }) => this.scope.belongs(header))
  }

  /** Opaque read of {@link closed}: control flow cannot narrow it across awaits. */
  private isClosed(): boolean {
    return this.closed
  }

  private started(): { index: SyncDocument; inbox: SyncDocument; names: SyncDocument; live: SyncDocument } {
    if (this.docs === undefined) throw new Error('the session mirror has not started')
    return this.docs
  }

  private entries(): YMap<IndexEntry> {
    return this.started().index.doc.getMap<IndexEntry>('sessions')
  }

  private device(): string | undefined {
    return this.sync.status(this.owner).device
  }

  private pending(): YMap<InboxEntry> {
    return this.started().inbox.doc.getMap<InboxEntry>('inputs')
  }

  private liveStates(): YMap<LiveEntry> {
    return this.started().live.doc.getMap<LiveEntry>('sessions')
  }

  private tombstones(): YMap<number> {
    return this.started().index.doc.getMap<number>(ERASED)
  }

  private moves(): YMap<string> {
    return this.started().index.doc.getMap<string>(MOVED)
  }

  /**
   * Whether the account's index holds a tombstone or a move for a session, so it is never listed, imported, or
   * published again.
   * @param id - a session.
   * @returns whether a device of the account erased it or moved it to another workspace; false until the index
   * document opened.
   */
  isErased(id: string): boolean {
    return this.docs !== undefined && (this.tombstones().has(id) || this.moves().has(id))
  }

  /**
   * The session a move wrote a session's log into, following a session that was moved again to its latest
   * replacement. Moves this device made before the index document opened count as well.
   * @param id - a session.
   * @returns the replacement, or undefined when the account's index records no move of the session.
   */
  movedTo(id: SessionId): SessionId | undefined {
    const waiting = this.unrecordedMoves()
    const recorded = this.docs === undefined ? undefined : this.moves()
    const seen = new Set<string>([id])
    let current: string = id
    for (;;) {
      const next = recorded?.get(current) ?? waiting[current]
      // A move back to an earlier id would never end; the replacement reached so far is the answer.
      if (next === undefined || seen.has(next)) break
      seen.add(next)
      current = next
    }
    return current === id ? undefined : current as SessionId
  }

  /**
   * A session of this account was erased on this device. Its sync state here is dropped; an erasure this device asked
   * for is recorded in the index document, which removes the session from every device of the account.
   * @param sessionId - the erased session.
   * @param origin - `local` when this device asked for it; `synced` when it applied another device's erasure.
   * @param replacedBy - the session a move wrote the log into; recorded as a move rather than an erasure.
   */
  erased(sessionId: SessionId, origin: SessionEraseOrigin, replacedBy?: SessionId): void {
    if (this.isClosed()) return
    this.forget(sessionId)
    this.catalogChanged?.()
    this.progressChanged?.()
    if (origin !== 'local') return
    if (this.docs === undefined) {
      // Kept on this device until the index opens, so a restart before then still records it.
      if (replacedBy !== undefined) {
        const waiting = { ...this.unrecordedMoves(), [sessionId]: replacedBy }
        this.sync.setLocalValue(this.owner, UNRECORDED_MOVES, JSON.stringify(waiting))
        return
      }
      const waiting = new Set(this.unrecordedErasures())
      waiting.add(sessionId)
      this.sync.setLocalValue(this.owner, UNRECORDED_ERASURES, JSON.stringify([...waiting]))
      return
    }
    this.recordErasure(sessionId, replacedBy)
  }

  /**
   * Withdraw the tombstones {@link SessionSyncTuning.withdrawErasures} names that this device has not handled yet, and
   * list each one this device stores in the index again, with the entry its log gives.
   */
  private async withdrawErasures(): Promise<void> {
    const stored = this.sync.localValue(this.owner, WITHDRAWN_ERASURES)
    const handled = new Set<string>(stored === undefined || stored === '' ? [] : JSON.parse(stored) as string[])
    const due = this.tuning.withdrawErasures.filter(id => !handled.has(id))
    if (due.length === 0) return
    const entries = new Map<string, IndexEntry>()
    for (const id of due) {
      if (!this.tombstones().has(id) || this.entries().has(id)) continue
      const snapshot = await this.persistence.snapshot(id as SessionId)
      if (snapshot === undefined || !this.scope.belongs(snapshot.header)) continue
      const log = await this.persistence.readFrom(id as SessionId, SessionLogOffset(0))
      if (this.isClosed()) return
      const { replica: _replica, ...header } = log.meta
      const title = titleOf(log.events)
      const updatedAt = log.events.filter(humanPrompt).at(-1)?.time
      const workspace = this.scope.project === undefined ? this.filing?.sessionHome(id as SessionId) : undefined
      entries.set(id, {
        header, inherited: log.inheritedEventCount, next: after(log.events, 0),
        ...workspace === undefined ? {} : { workspace },
        ...title === undefined ? {} : { title },
        ...updatedAt === undefined ? {} : { updatedAt },
      })
    }
    const withdrawn = due.filter(id => this.tombstones().has(id))
    this.started().index.doc.transact(() => {
      for (const id of withdrawn) this.tombstones().delete(id)
      for (const [id, entry] of entries) this.entries().set(id, entry)
    })
    this.sync.setLocalValue(this.owner, WITHDRAWN_ERASURES, JSON.stringify([...handled, ...due]))
    this.warn(`session sync: withdrew ${String(withdrawn.length)} erasures and listed ${String(entries.size)} stored sessions again`)
  }

  /** @returns the moves this device made before the index document opened: session id → replacement id. */
  private unrecordedMoves(): Record<string, string> {
    const stored = this.sync.localValue(this.owner, UNRECORDED_MOVES)
    if (stored === undefined || stored === '') return {}
    try {
      return JSON.parse(stored) as Record<string, string>
    } catch {
      // A value this build cannot read names no move it can record; the moved logs are already gone here.
      return {}
    }
  }

  /** @returns the erasures this device asked for before the index document opened. */
  private unrecordedErasures(): string[] {
    const stored = this.sync.localValue(this.owner, UNRECORDED_ERASURES)
    if (stored === undefined || stored === '') return []
    try {
      return JSON.parse(stored) as string[]
    } catch {
      // A value this build cannot read names no erasure it can record; the erased logs are already gone here.
      return []
    }
  }

  /**
   * Record an erasure or a move in the index document and remove what the account's documents hold for the session:
   * its index entry, the inputs waiting for it, and its live state.
   * @param id - the erased session.
   * @param replacedBy - the session a move wrote the log into; absent for an erasure.
   */
  private recordErasure(id: string, replacedBy?: string): void {
    this.started().index.doc.transact(() => {
      if (replacedBy === undefined) this.tombstones().set(id, accountNow())
      else this.moves().set(id, replacedBy)
      this.entries().delete(id)
    })
    this.settleErasedInputs()
    this.liveStates().delete(id)
  }

  /**
   * Remove the waiting inputs of erased sessions, and send those of a moved session on to the session that replaced
   * it. A moved session's inputs for a running turn, or a move to a device, have nothing left to change.
   */
  private settleErasedInputs(): void {
    const pending = this.pending()
    for (const [key, entry] of [...pending.entries()]) {
      if (!this.isErased(entry.session)) continue
      const replacedBy = this.replacementOf(entry.session)
      const { operation } = entry.input
      if (replacedBy === undefined || TURN_INPUTS.has(operation) || operation === MOVE) pending.delete(key)
      else pending.set(key, { ...entry, session: replacedBy, moved: true })
    }
  }

  /**
   * The session that now holds a moved session's conversation, following moves of the replacement itself.
   * @param id - an erased or moved session.
   * @returns the session, or undefined when it was erased.
   */
  private replacementOf(id: string): string | undefined {
    const seen = new Set<string>()
    let current = id
    for (;;) {
      const next = this.moves().get(current)
      if (next === undefined) return this.tombstones().has(current) ? undefined : current
      if (seen.has(current)) return undefined
      seen.add(current)
      current = next
    }
  }

  /**
   * Where this device's own writing of a session that no accepted history is known to hold starts.
   * @param id - the session.
   * @returns the position, or undefined when this device wrote none.
   */
  private unacceptedFrom(id: string): number | undefined {
    const record = this.recorded(id)
    const claim = this.claims.get(id as SessionId)
    const mine = claim === undefined ? record.mine : { claim: claim.id, base: Math.min(claim.base, record.mine?.base ?? claim.base) }
    if (mine === undefined) return undefined
    const fold = this.folds.get(id) ?? record
    return fold.claim === mine.claim && fold.head !== undefined ? fold.head : mine.base
  }

  /**
   * Apply erasures and moves other devices recorded: drop index entries a device published before it heard of them,
   * and erase this device's stored copies, a moved one with its replacement named.
   * @param ids - sessions whose tombstone, move, or index entry changed.
   * @param starting - whether the mirror is starting, with every erasure the account ever made in `ids` and no import
   * running: one listing then names the few still stored here, so no log is looked up for the others.
   */
  private applyErasures(ids: Iterable<string>, starting = false): void {
    if (this.isClosed()) return
    const erased = [...ids].filter(id => this.isErased(id))
    if (erased.length === 0) return
    this.started().index.doc.transact(() => {
      for (const id of erased) if (this.entries().has(id)) this.entries().delete(id)
    })
    this.settleErasedInputs()
    const erasing = erased.map((id) => {
      const replacedBy = this.moves().has(id) ? this.replacementOf(id) : undefined
      // Read before the record goes: the turns this device ran on a copy the move did not include.
      const unaccepted = replacedBy === undefined ? undefined : this.unacceptedFrom(id)
      this.forget(id)
      return { id, replacedBy, unaccepted }
    })
    this.catalogChanged?.()
    this.progressChanged?.()
    if (starting) void this.eraseListed(erasing)
    else for (const erasure of erasing) this.eraseCopy(erasure)
  }

  /**
   * Erase the copies a listing of the stored sessions still holds.
   * @param erasing - the erased sessions.
   */
  private async eraseListed(erasing: readonly ErasedCopy[]): Promise<void> {
    const stored = await this.stored(0).then(storedOf, (error: unknown) => {
      this.warn(`session sync: listing the stored sessions failed, so each erased one is looked up: ${String(error)}`)
      return undefined
    })
    for (const erasure of erasing) if (stored === undefined || stored.local.has(erasure.id)) this.eraseCopy(erasure)
  }

  /**
   * Erase this device's stored copy of a session another device erased or moved, if it holds one.
   * @param erasure - the erased session.
   */
  private eraseCopy({ id, replacedBy, unaccepted }: ErasedCopy): void {
    // After any import of the session still writing its log, so the erased copy is not written again behind it.
    void this.serialImport(id, async () => {
      const snapshot = await this.persistence.snapshot(id as SessionId)
      if (snapshot === undefined || !this.scope.belongs(snapshot.header) || this.isClosed()) return
      if (replacedBy !== undefined && unaccepted !== undefined) {
        const { events } = await this.persistence.readFrom(id as SessionId, SessionLogOffset(0))
        // A prompt the moved copy already holds is recognized there by its request id and not asked twice.
        this.askDropped(replacedBy as SessionId, events.slice(0, unaccepted), [], events.slice(unaccepted), true)
      }
      await this.eraseStored?.(id as SessionId, this.moves().get(id) as SessionId | undefined)
    }).catch((error: unknown) => {
      this.warn(`session sync: erasing ${id}, which another device erased, failed: ${String(error)}`)
    })
  }

  /**
   * Drop what this device keeps for syncing a session, in memory and in its device-local record.
   * The caller reports the changed catalog and progress, once for all the sessions it forgets.
   * @param id - the erased session.
   */
  private forget(id: string): void {
    this.watchers.get(id)?.()
    this.watchers.delete(id)
    for (const timers of [this.live, this.lapses]) {
      const timer = timers.get(id)
      if (timer !== undefined) clearTimeout(timer)
      timers.delete(id)
    }
    const claim = this.claims.get(id as SessionId)
    this.claims.delete(id as SessionId)
    void claim?.holder?.dispose().catch((error: unknown) => {
      this.warn(`session sync: giving back the lease of erased ${id} failed: ${String(error)}`)
    })
    for (const ids of [this.marked, this.filed, this.created, this.running, this.abandoned]) ids.delete(id)
    for (const values of [this.folds, this.lanClaims, this.chosenHome, this.releasing, this.tails, this.revisions,
      this.localNext, this.appendedNext]) values.delete(id as SessionId)
    if ((this.sync.localValue(this.owner, `${RECORD_PREFIX}${id}`) ?? '{}') !== '{}') {
      this.sync.setLocalValue(this.owner, `${RECORD_PREFIX}${id}`, '{}')
    }
  }

  /**
   * List the conversations this account mirrors without importing their logs.
   * @returns the conversation metadata.
   */
  catalog(): readonly SharedSession[] {
    if (this.docs === undefined) return []
    // A conversation is listed once it sits in a workspace here, never outside one while its workspace is on its way.
    const homes = this.filing?.sessionHomes()
    return [...this.entries().values()].filter(entry => this.scope.belongs(entry.header)
      && !this.isErased(entry.header.id) && (homes === undefined || homes.has(entry.header.id)))
      .map(entry => ({
        header: { ...entry.header, replica: true }, next: entry.next,
        updatedAt: entry.updatedAt ?? entry.header.createdAt,
        ...entry.title === undefined ? {} : { title: entry.title },
      }))
  }

  /**
   * Whether a stored log's events from a position hold a turn this device ran: a `turn/start` or a user message.
   * Of anything else only {@link tailSettings} reach the other devices.
   * @param id - the session.
   * @param from - the first position to look at.
   * @returns whether such an event is stored at or after `from`.
   */
  private async tailHoldsTurn(id: string, from: number): Promise<boolean> {
    const { events } = await this.persistence.readFrom(id as SessionId, SessionLogOffset(from))
    return events.some(event => event.seq >= from && (event.type === 'turn/start' || (event.type as string) === 'user/message'))
  }

  /**
   * Whether a stored log's events from a position hold a rename by the user or a model change, such as one made while
   * the account did not sync here, that the history before it does not have.
   * @param id - the session.
   * @param from - the first position to look at.
   * @returns whether such a setting waits there.
   */
  private async tailSettings(id: string, from: number): Promise<boolean> {
    const { events } = await this.persistence.readFrom(id as SessionId, SessionLogOffset(0))
    return droppedSettings(events.slice(0, from), [], events.slice(from)).length > 0
  }

  /**
   * Whether the last complete fold of a session read its stream for the `next` its index entry still advertises
   * without reaching it, so reading the stream again would accept nothing.
   * @param id - the session.
   * @param entry - its current index entry.
   * @returns whether the session waits for the index to change.
   */
  private unreachable(id: string, entry: IndexEntry): boolean {
    return this.recorded(id).unreached === entry.next
  }

  /**
   * The accepted head this device knows for a session: its fold position or recorded head, or its stored log before
   * any fold. Events a stored log holds past the accepted head are this device's own, unpublished; they do not make
   * the session current, or another device's continuation would never be imported here.
   * @param id - the session.
   * @param local - sessions stored here.
   * @param revisions - stored log revisions, by session.
   * @returns one past the last accepted `seq` known here.
   */
  private async knownHead(id: string, local: ReadonlySet<string>, revisions?: ReadonlyMap<string, string>): Promise<number> {
    const head = this.folds.get(id)?.head ?? this.recorded(id).head
    if (head !== undefined) return head
    return await this.next(id, local, revisions)
  }

  /**
   * Bring one conversation up to date when opened. A conversation this device already stores opens at once and
   * the stream folds in the background, unless `current` asks to wait for it; one this device has never stored waits
   * for its own events.
   * @param sessionId - shared conversation.
   * @param signal - cancellation while its publishing device uploads its first prefix.
   * @param current - wait for a stored copy to fold what other devices published since.
   * @returns when the conversation can open from its local log, or with `current` holds its published history.
   */
  async fetch(sessionId: SessionId, signal?: AbortSignal, current = false): Promise<void> {
    await this.starting
    signal?.throwIfAborted()
    if (current && this.shared(sessionId)) await this.catchUp()
    let entry = this.entries().get(sessionId)
    if (entry === undefined || this.isErased(sessionId)) return
    if (!this.scope.belongs(entry.header)) throw this.foreign()
    if (this.claims.has(sessionId) && this.running.has(sessionId)) return
    if (entry.next === 0) {
      // Nothing is published yet, so a copy stored here is the whole history: waiting would hang if its first
      // publication failed on this very device.
      if ((await this.storedAmong([sessionId])).local.has(sessionId) || this.created.has(sessionId)) return
      await new Promise<void>((resolve, reject) => {
        const entries = this.entries()
        const done = (): void => {
          entries.unobserve(changed)
          signal?.removeEventListener('abort', aborted)
        }
        const changed = (): void => {
          if ((entries.get(sessionId)?.next ?? 0) === 0) return
          done()
          resolve()
        }
        const aborted = (): void => { done(); reject(new Error('history opening cancelled', { cause: signal?.reason })) }
        entries.observe(changed)
        signal?.addEventListener('abort', aborted, { once: true })
        if (signal?.aborted) aborted()
        else changed()
      })
      entry = this.entries().get(sessionId)
      if (entry === undefined) throw new Error('session disappeared while opening history')
    }
    const { local, revisions } = await this.storedAmong([sessionId])
    const opened = entry
    const stored = local.has(sessionId) || this.created.has(sessionId)
    if (stored && (this.unreachable(sessionId, opened) || await this.knownHead(sessionId, local, revisions) >= opened.next)) return
    const importing = async (): Promise<void> => {
      await this.fold(sessionId, opened)
      await this.file(sessionId, opened)
    }
    if (stored && !current) {
      importing().catch((error: unknown) => { this.warn(`session sync: importing an opened session failed: ${String(error)}`) })
      return
    }
    await this.awaiting(sessionId, importing)
    signal?.throwIfAborted()
  }

  /**
   * Read a conversation's history for a caller that waits for it. Background import of other conversations waits
   * meanwhile. An import of this one that waits for others goes on at once, since the caller's read queues behind it.
   * @param id - the conversation.
   * @param work - the read.
   * @returns when the read ends.
   */
  private async awaiting(id: string, work: () => Promise<void>): Promise<void> {
    this.awaited.set(id, (this.awaited.get(id) ?? 0) + 1)
    this.resumeImports()
    try {
      await work()
    } finally {
      const others = (this.awaited.get(id) ?? 1) - 1
      if (others > 0) this.awaited.set(id, others)
      else this.awaited.delete(id)
      this.resumeImports()
    }
  }

  /** Let every waiting background import check again whether it may go on. */
  private resumeImports(): void {
    for (const resume of this.awaitedChanged.splice(0)) resume()
  }

  /**
   * Wait while callers wait for conversations other than `id`, so those get the connection first.
   * @param id - the conversation about to import.
   */
  private async yieldToAwaited(id: string): Promise<void> {
    while (this.awaited.size > 0 && !this.awaited.has(id) && !this.isClosed()) {
      await new Promise<void>((resolve) => { this.awaitedChanged.push(resolve) })
    }
  }

  /**
   * Report whether a conversation's workspace membership is shared across devices.
   * @param sessionId - conversation identity.
   * @returns whether the membership is shared.
   */
  shared(sessionId: SessionId): boolean {
    return this.docs?.index.doc.getMap<IndexEntry>('sessions').has(sessionId) ?? false
  }

  /**
   * Tell the model which of the account's devices runs this turn of a shared conversation, since its earlier turns
   * may have run on another device whose file paths do not exist here.
   * @param sessionId - the session.
   * @returns the runtime-context sentence, or empty for a conversation only this device holds.
   */
  deviceContext(sessionId: SessionId): string {
    const docs = this.docs
    const me = this.device()
    if (docs === undefined || me === undefined || !this.shared(sessionId)) return ''
    const name = docs.names.doc.getMap<{ name: string }>('names').get(me)?.name
    const system = process.platform === 'darwin' ? 'macOS' : process.platform === 'win32' ? 'Windows' : process.platform === 'linux' ? 'Linux' : process.platform
    const device = name === undefined || name === '' ? `a ${system} device` : `"${name}" (${system})`
    return `This conversation is shared across the user's devices, and this turn runs on ${device}. Earlier turns may have run on another device: file paths they used may not exist on this one.`
  }

  /**
   * Hand back what other devices would wait on before this machine sleeps: the leases of the turns running here and
   * the live states saying they run. Another device that takes a session meanwhile is found on waking.
   */
  suspend(): void {
    if (this.asleep !== undefined || this.docs === undefined || this.isClosed()) return
    const states = this.liveStates()
    this.asleep = new Map([...states.entries()].filter(([, state]) => state.device === this.device()))
    for (const id of this.asleep.keys()) states.delete(id)
    for (const id of this.running) {
      void this.claims.get(id)?.holder?.pause().catch((error: unknown) => {
        this.warn(`session sync: releasing a lease before sleep failed: ${String(error)}`)
      })
    }
  }

  /** Take back the leases and live states {@link suspend} gave up; a refused lease releases its session. */
  resume(): void {
    const asleep = this.asleep
    if (asleep === undefined || this.docs === undefined || this.isClosed()) return
    this.asleep = undefined
    for (const id of this.running) this.claims.get(id)?.holder?.start()
    const states = this.liveStates()
    for (const [id, state] of asleep) {
      if (this.running.has(id as SessionId) && !states.has(id)) states.set(id, { ...state, at: accountNow() })
    }
  }

  /**
   * The device running a turn of a session when it is another device of the account.
   * @param sessionId - the session.
   * @returns the device, or undefined when no other device runs a turn of it.
   */
  runnerOf(sessionId: SessionId): SessionRunner | undefined {
    const docs = this.docs
    if (docs === undefined) return undefined
    const state = docs.live.doc.getMap<LiveEntry>('sessions').get(sessionId)
    if (state === undefined || state.device === this.device()) return undefined
    // A device that shut down cleanly runs nothing, whatever it last published.
    if (this.devices()?.get(state.device)?.offline === true) return undefined
    // A device that stopped confirming its turn, such as one that fell asleep, no longer runs it.
    const ttl = this.tuning.runnerLease?.ttlMs ?? 0
    if (state.at !== undefined && state.at + ttl < accountNow()) return undefined
    const name = docs.names.doc.getMap<{ name: string }>('names').get(state.device)?.name ?? ''
    return { device: state.device, name }
  }

  /**
   * The sessions some device publishes live state for, the only ones {@link runnerOf} can name a device for.
   * @returns their ids, those of this device's own sessions included.
   */
  publishedLive(): SessionId[] {
    return [...this.docs?.live.doc.getMap<LiveEntry>('sessions').keys() ?? []] as SessionId[]
  }

  /**
   * The live state another device published for a session and stopped confirming without clearing it, such as a
   * desktop that fell asleep or lost its connection mid-turn.
   * @param sessionId - the session.
   * @returns that device and the state it last published, or undefined while it confirms the state or cleared it.
   */
  lapsedLiveOf(sessionId: SessionId): { readonly runner: SessionRunner; readonly live: unknown } | undefined {
    const docs = this.docs
    if (docs === undefined) return undefined
    const state = docs.live.doc.getMap<LiveEntry>('sessions').get(sessionId)
    if (state === undefined || state.device === this.device() || this.runnerOf(sessionId) !== undefined) return undefined
    const name = docs.names.doc.getMap<{ name: string }>('names').get(state.device)?.name ?? ''
    return { runner: { device: state.device, name }, live: state.live }
  }

  /**
   * Re-announce another device's live state of a session once its confirmation lapses: nothing is written when a
   * device stops confirming, so without this its last state would read as current.
   * @param sessionId - the session.
   */
  private watchLapse(sessionId: SessionId): void {
    clearTimeout(this.lapses.get(sessionId))
    this.lapses.delete(sessionId)
    // Other devices still report while this one stops, and a timer set then would keep its process running.
    if (this.isClosed()) return
    const state = this.docs?.live.doc.getMap<LiveEntry>('sessions').get(sessionId)
    const ttl = this.tuning.runnerLease?.ttlMs
    if (state === undefined || state.at === undefined || ttl === undefined || state.device === this.device()) return
    this.lapses.set(sessionId, setTimeout(() => {
      this.lapses.delete(sessionId)
      if (!this.isClosed()) this.liveChange?.(sessionId)
    }, Math.max(0, state.at + ttl - accountNow()) + 1))
  }

  /**
   * The device running a turn of a session when it is another device: the live runner, else the writer the index
   * marks as running. Builds that publish no live runner still mark the index entry.
   * @param sessionId - the session.
   * @returns the device, or undefined when no other device is known to run a turn of it.
   */
  turnElsewhere(sessionId: SessionId): SessionRunner | undefined {
    const live = this.runnerOf(sessionId)
    if (live !== undefined) return live
    const docs = this.docs
    const entry = docs?.index.doc.getMap<IndexEntry>('sessions').get(sessionId)
    if (docs === undefined || entry?.running !== true || entry.writer === undefined || entry.writer === this.device()) return undefined
    // A device that is gone clears its mark only when it returns, so the mark says nothing about a turn running now.
    if (this.away(entry.writer)) return undefined
    const name = docs.names.doc.getMap<{ name: string }>('names').get(entry.writer)?.name ?? ''
    return { device: entry.writer, name }
  }

  /**
   * The device a session's turn-starting input goes to, when it is another device: a desktop the session was moved to
   * while it is present, or, on an always-on device, the desktop chosen for a conversation no device has run yet. A
   * shared project's chat goes to an always-on device the sending member is signed in on.
   * @param sessionId - the session.
   * @param member - in a shared project's mirror, the member sending the input.
   * @returns that device, or undefined when this device takes the input.
   */
  homeOf(sessionId: SessionId, member?: string): SessionRunner | undefined {
    const me = this.device()
    const devices = this.devices()
    if (me === undefined || devices === undefined) return undefined
    if (this.scope.project !== undefined) return this.projectHome(sessionId, devices, me, member)
    const writer = this.docs?.index.doc.getMap<IndexEntry>('sessions').get(sessionId)?.writer
    let home: string | undefined
    if (writer !== undefined && writer !== me) {
      // A conversation runs on the device the user types into: a desktop takes over one Aeven Cloud ran, and the
      // always-on device runs one a desktop ran. Only a desktop the session was moved to, by the user's choice or for a
      // model only that desktop serves, keeps it while its stamp is fresh. Input for a turn running elsewhere goes to
      // its runner, which `runnerOf` names.
      const pinned = this.entries().get(sessionId)?.pinned === true
      if (pinned && devicePresent(devices.get(writer), this.tuning.presenceWindowMs)) home = writer
    } else if (writer === undefined && devices.get(me)?.alwaysOn === true) {
      // A conversation no device has run yet goes to the desktop the user chose for it, else stays here.
      home = this.firstHome(sessionId)
    }
    if (home === undefined) return undefined
    return { device: home, name: devices.get(home)?.name ?? '' }
  }

  /**
   * Where a shared project's chat sends a member's turn-starting input from this device: a desktop the chat was moved
   * to while it is present and the member is signed in there, else, from a desktop, an always-on device the member is
   * signed in on. A member's desktop never takes another member's turn, so an always-on device runs the chat for every
   * other member's turn.
   * @param sessionId - the chat.
   * @param devices - the project's devices.
   * @param me - this device's id in the project's scope.
   * @param member - the sending member.
   * @returns that device, or undefined when this device runs the input or no such device is listed.
   */
  private projectHome(
    sessionId: SessionId, devices: YMap<DeviceEntry>, me: string, member: string | undefined,
  ): SessionRunner | undefined {
    if (member === undefined) return undefined
    const serves = (entry: DeviceEntry | undefined): entry is DeviceEntry => entry?.accounts?.[member] !== undefined
    const entry = this.entries().get(sessionId)
    const pinned = entry?.pinned === true && entry.writer !== undefined && entry.writer !== me ? devices.get(entry.writer) : undefined
    // The always-on device too sends a member's turn to the desktop it moved the chat to for a route only that
    // desktop serves, rather than taking the chat back.
    if (entry?.writer !== undefined && serves(pinned) && !this.away(entry.writer)) return { device: entry.writer, name: pinned.name }
    if (devices.get(me)?.alwaysOn === true) return undefined
    for (const [id, device] of devices) {
      if (id !== me && device.alwaysOn === true && serves(device)) return { device: id, name: device.name }
    }
    return undefined
  }

  /**
   * Where a conversation no device has run yet sends its first input from this always-on device.
   * @param sessionId - the session.
   * @returns the desktop the user chose for it; undefined when none was chosen and this device runs it.
   */
  private firstHome(sessionId: SessionId): string | undefined {
    if (!this.chosenHome.has(sessionId)) return undefined
    const chosen = this.chosenHome.get(sessionId)
    return chosen === null || chosen === undefined || this.devices()?.has(chosen) !== true ? undefined : chosen
  }

  /**
   * The device that gets the first chance at a session's forwarded input: its last writer.
   * @param sessionId - the session.
   * @returns the device id, which may be this device, or undefined when no device has run the session.
   */
  private preferredDevice(sessionId: SessionId): string | undefined {
    const writer = this.docs?.index.doc.getMap<IndexEntry>('sessions').get(sessionId)?.writer
    return writer !== undefined && this.devices()?.has(writer) === true ? writer : undefined
  }

  /**
   * Where a session runs, as this device sees it. On an always-on device a conversation not yet published has one
   * too: its home is the desktop its first input would go to.
   * @param sessionId - the session.
   * @returns the placement, or undefined when sync has not started, or the session is not synced and this device is
   *   not always on.
   */
  placementOf(sessionId: SessionId): HandoffPlacement | undefined {
    const view = this.devicesView()
    const devices = this.devices()
    if (view === undefined || devices === undefined) return undefined
    if (!this.shared(sessionId)) {
      // An always-on device routes a conversation's first input, so it offers the choice before anything is published;
      // the conversation's home is where that input would go now.
      if (!view.alwaysOnHere) return undefined
      const next = this.firstHome(sessionId)
      return {
        ...view,
        ...next === undefined
          ? {}
          : { home: { device: next, name: devices.get(next)?.name ?? '', alwaysOn: false, pinned: false } },
      }
    }
    const me = view.device
    const writer = this.entries().get(sessionId)?.writer
    return {
      ...view,
      ...writer === undefined || writer === me
        ? {}
        : {
          home: {
            device: writer,
            name: devices.get(writer)?.name ?? '',
            alwaysOn: devices.get(writer)?.alwaysOn === true,
            pinned: this.entries().get(sessionId)?.pinned === true,
          },
        },
    }
  }

  /**
   * The account's devices, as this device sees them.
   * @returns this device and the account's desktops, or undefined when sync has not started.
   */
  devicesView(): HandoffDevices | undefined {
    const me = this.device()
    const devices = this.devices()
    if (me === undefined || devices === undefined) return undefined
    return {
      device: me,
      name: devices.get(me)?.name ?? '',
      alwaysOnHere: devices.get(me)?.alwaysOn === true,
      desktops: this.desktops(),
    }
  }

  /**
   * The account's devices without `alwaysOn`, other than this one. A reinstall registers a new device under the same
   * host name and the old entry stays in the list, so only the most recently stamped device of each name is listed.
   * @returns them with their presence, present ones first, then most recently stamped; never-stamped ones last.
   */
  private desktops(): HandoffDesktop[] {
    const me = this.device()
    const listed: HandoffDesktop[] = []
    const published = this.docs?.names.doc.getMap<unknown>(PUBLISHED_MODELS)
    for (const [id, entry] of this.devices()?.entries() ?? []) {
      if (id === me || entry.alwaysOn === true) continue
      const present = devicePresent(entry, this.tuning.presenceWindowMs)
      const models = publishedModels(published?.get(id))
      listed.push({
        device: id, name: entry.name, present,
        ...entry.seenAt === undefined ? {} : { seenAt: entry.seenAt },
        ...models.length === 0 ? {} : { models },
      })
    }
    listed.sort((a, b) => Number(b.present) - Number(a.present) || (b.seenAt ?? 0) - (a.seenAt ?? 0))
    // This device's own earlier installs share its name.
    const own = me === undefined ? undefined : this.devices()?.get(me)?.name
    const named = new Set<string>(own === undefined || own === '' ? [] : [own])
    return listed.filter((desktop) => {
      if (desktop.name === '') return true
      if (named.has(desktop.name)) return false
      named.add(desktop.name)
      return true
    })
  }

  /**
   * Publish the model routes this desktop serves for the account's other devices, replacing what it published before.
   * An always-on device publishes none: the other devices reach its models through its own catalog.
   * @param groups - the routes with their models; empty withdraws this device's entry.
   */
  async publishModels(groups: readonly DesktopModelGroup[]): Promise<void> {
    await this.starting
    const me = this.device()
    // A member's models are the member's own; a shared project's devices document lists none.
    if (me === undefined || this.docs === undefined || this.isClosed() || this.scope.project !== undefined
      || this.devices()?.get(me)?.alwaysOn === true) return
    const map = this.docs.names.doc.getMap<unknown>(PUBLISHED_MODELS)
    const next = groups.length === 0 ? undefined : { groups }
    if (JSON.stringify(map.get(me)) === JSON.stringify(next)) return
    if (next === undefined) map.delete(me)
    else map.set(me, next)
  }

  /**
   * Make this device or an always-on device the session's home. Only the index entry changes: the next turn-starting
   * input runs here, or is forwarded to that device. On an always-on device, a conversation not yet published keeps
   * the choice for its first input instead.
   * @param sessionId - the session.
   * @param device - the id of this device or another device of the account.
   * @param asked - whether the move pins the session, as the device that asked for it decided; a device applying a
   * move asked while a turn ran passes it, so every device applies the same decision.
   * @throws when another device runs a turn of the session, or the device is not one of the account's.
   */
  async moveTo(sessionId: SessionId, device: string, asked?: boolean): Promise<void> {
    await this.starting
    const me = this.device()
    if (me === undefined || this.docs === undefined) throw new Error('account sync has not started on this device')
    if (device !== me && this.devices()?.has(device) !== true) {
      throw new Error(`device ${device} is not a device of this account`)
    }
    // Moving to another desktop pins the session there; moving to this device or an always-on device unpins it.
    const pinned = asked ?? (device !== me && this.devices()?.get(device)?.alwaysOn !== true)
    // A running turn publishes its own device as the writer, so a move made meanwhile applies once it ends.
    if (this.running.has(sessionId) || this.runnerOf(sessionId) !== undefined) {
      this.enqueue(sessionId, { operation: MOVE, request: { device, pinned } }, me)
      return
    }
    const entry = this.entries().get(sessionId)
    if (entry === undefined) {
      // A conversation nothing was published for yet: an always-on device keeps the choice for its first input.
      if (this.devices()?.get(me)?.alwaysOn !== true) throw new Error('the session is not synced')
      this.chosenHome.set(sessionId, device === me ? null : device)
      return
    }
    if (entry.writer !== device || (entry.pinned === true) !== pinned) {
      const { pinned: _previous, ...rest } = entry
      this.entries().set(sessionId, { ...rest, writer: device, ...pinned ? { pinned: true } : {} })
    }
  }

  /**
   * The id in this mirror's scope of a device named by its id in a member's account, as the account's desktop list
   * names it; in an account's mirror, and for an id this scope already lists, the id itself.
   * @param device - a device id in either scope.
   * @param member - the member account whose device id `device` may be.
   * @returns the id this scope lists the device under, or `device` when no listed device matches.
   */
  scopedDevice(device: string, member: string): string {
    const devices = this.devices()
    if (this.scope.project === undefined || devices === undefined || devices.has(device)) return device
    for (const [id, entry] of devices) if (entry.accounts?.[member] === device) return id
    return device
  }

  private devices(): YMap<DeviceEntry> | undefined {
    return this.docs?.names.doc.getMap<DeviceEntry>('names')
  }

  /**
   * This device's entry in the account's device list, as the sync provider wrote it.
   * @returns the entry, or undefined before the list opened or names this device.
   */
  ownDevice(): DeviceEntry | undefined {
    const me = this.device()
    return me === undefined ? undefined : this.devices()?.get(me)
  }

  /**
   * Write this device's entry into a shared project's devices document as {@link ProjectScope.device} gives it, so the
   * project's other devices see its name, presence, and members. An account's mirror leaves its list to the sync
   * provider.
   */
  refreshDevice(): void {
    const project = this.scope.project
    const me = this.device()
    const names = this.devices()
    if (project === undefined || me === undefined || names === undefined || this.isClosed()) return
    const entry = project.device()
    if (entry === undefined) {
      if (names.has(me)) names.delete(me)
      return
    }
    if (JSON.stringify(names.get(me)) !== JSON.stringify(entry)) names.set(me, entry)
  }

  /**
   * Publish the live state of a session whose turn runs here; a turn running on another device is left to it.
   * @param sessionId - the session.
   * @param live - the state, or undefined to clear it.
   */
  publishLive(sessionId: SessionId, live: unknown): void {
    const me = this.device()
    if (this.docs === undefined || this.isClosed() || this.asleep !== undefined || me === undefined
      || this.runnerOf(sessionId) !== undefined) return
    const states = this.liveStates()
    if (live === undefined) {
      if (states.get(sessionId)?.device === me) states.delete(sessionId)
      return
    }
    states.set(sessionId, { device: me, live, at: accountNow() })
  }

  /**
   * Share this device's background jobs of a session with the account's other devices, or withdraw the share.
   * @param sessionId - the session.
   * @param jobs - the jobs, in the publishing Consumer's vocabulary, or undefined to withdraw them.
   */
  publishJobs(sessionId: SessionId, jobs: unknown): void {
    this.sharedJobs?.publish(sessionId, jobs)
  }

  /**
   * The background jobs the account's other devices share for a session.
   * @param sessionId - the session.
   * @returns one entry per sharing device; none before the mirror started.
   */
  jobsOf(sessionId: SessionId): readonly SharedDeviceJobs[] {
    return this.sharedJobs?.of(sessionId) ?? []
  }

  /**
   * Ask the device that runs a background job of a session to act on it.
   * @param sessionId - the session.
   * @param device - that device's id.
   * @param request - the request, in the asking Consumer's vocabulary.
   */
  requestJob(sessionId: SessionId, device: string, request: unknown): void {
    this.sharedJobs?.request(sessionId, device, request)
  }

  /**
   * The live state the device running a session's turn published for it.
   * @param sessionId - the session.
   * @returns the state, or undefined when no other device runs a turn of it.
   */
  liveOf(sessionId: SessionId): unknown {
    const runner = this.runnerOf(sessionId)
    const entry = this.docs?.live.doc.getMap<LiveEntry>('sessions').get(sessionId)
    return runner !== undefined && entry?.device === runner.device ? entry.live : undefined
  }

  /**
   * Hand one input to the account's devices; the device that runs the session's next turn applies it. The input
   * waits in the synced inbox while no device can take it, including while this device is offline.
   * @param sessionId - the session.
   * @param input - the input.
   * @param member - in a shared project's mirror, the member sending it, whom the applying device runs it as.
   */
  async forward(sessionId: SessionId, input: SessionHandoffInput, member?: string): Promise<void> {
    // Inputs of one line enter the inbox in the order they were sent, though an earlier one still uploads its
    // attachments; another line, such as a stop's, does not wait for them.
    const line = `${laneOf(input.operation)}:${sessionId}`
    const run = (this.forwarding.get(line) ?? Promise.resolve()).then(() => this.forwardNow(sessionId, input, member))
    const settled = run.then(() => {}, () => {})
    this.forwarding.set(line, settled)
    void settled.then(() => { if (this.forwarding.get(line) === settled) this.forwarding.delete(line) })
    await run
  }

  /**
   * {@link forward}, once the inputs sent before this one on its line are in the inbox.
   * @param sessionId - the session.
   * @param input - the input.
   * @param member - in a shared project's mirror, the member sending it.
   */
  private async forwardNow(sessionId: SessionId, input: SessionHandoffInput, member?: string): Promise<void> {
    await this.starting
    const me = this.device()
    if (me === undefined || this.docs === undefined) throw new Error('account sync has not started on this device')
    await this.publishAttachments(input.request).catch((error: unknown) => {
      // The input still travels; its attachments upload again with the events that reference them.
      this.warn(`session sync: publishing a forwarded input's attachments failed: ${String(error)}`)
    })
    // An input only this device can run waits here; any other goes where the session's next turn runs.
    const to = input.here === true ? me : this.homeOf(sessionId, member)?.device
    // A conversation no device has published is unknown to the device it is sent to until its events are, so they
    // are published before the input travels, whether or not this device has claimed it yet.
    if (to !== undefined && this.entries().get(sessionId) === undefined) {
      await this.serialize(sessionId, () => this.publishSession(sessionId, false, true)).catch((error: unknown) => {
        this.warn(`session sync: publishing ${sessionId} before forwarding its input failed: ${String(error)}`)
      })
    }
    this.enqueue(sessionId, input, me, { to, member })
    this.consumeInbox()
  }

  /**
   * The credentials of an account's member held for a shared project's inbox entry.
   * @returns the account inbox document's map of them; undefined in a project's mirror or before this one starts.
   */
  private held(): YMap<HeldEntry> | undefined {
    return this.scope.project === undefined ? this.docs?.inbox.doc.getMap<HeldEntry>('credentials') : undefined
  }

  /**
   * Hold this account's credentials for an entry of a shared project's inbox, in the account's own scope.
   * @param key - the entry's key, prefixed with its project.
   * @param credentials - the credentials by reference.
   * @returns whether they are held; false before this account's mirror starts.
   */
  holdCredentials(key: string, credentials: Readonly<Record<string, string>>): boolean {
    const held = this.held()
    if (held === undefined) return false
    held.set(key, { values: { ...credentials }, at: accountNow() })
    return true
  }

  /**
   * Reads the credentials another member handed this account for one shared project entry.
   *
   * @param key - a shared project's inbox entry key, prefixed with its project.
   * @returns the credentials this account holds for it, once they reached this device.
   */
  heldCredentials(key: string): Readonly<Record<string, string>> | undefined {
    return this.held()?.get(key)?.values
  }

  /**
   * Drop the credentials held for a project's entries that are no longer in its inbox and were held more than
   * `inputExpiryMs` ago; an entry can reach this device after its credentials do.
   * @param prefix - the project's key prefix.
   * @param keep - the prefixed keys of the entries still in the project's inbox.
   */
  pruneCredentials(prefix: string, keep: ReadonlySet<string>): void {
    const held = this.held()
    if (held === undefined) return
    const now = accountNow()
    for (const [key, entry] of [...held.entries()]) {
      if (key.startsWith(prefix) && !keep.has(key) && entry.at + this.tuning.inputExpiryMs < now) held.delete(key)
    }
  }

  /**
   * Send on the messages of a step this device may not run, to the device that runs the session.
   * @param sessionId - the session.
   * @param messages - the messages the step claimed; those no user typed are left out.
   */
  resend(sessionId: SessionId, messages: readonly unknown[]): void {
    const me = this.device()
    if (me === undefined || this.docs === undefined || this.isClosed()) return
    for (const message of messages as readonly LoggedMessage[]) {
      if (typed(message)) this.askAgain(sessionId, resentPrompt(message), me, senderOf(message))
    }
    this.consumeInbox()
  }

  /** Keep a failure for the device an input came from until its user has seen it. */
  private reportFailure(key: string, entry: InboxEntry, reason: SessionInputFailure['reason']): void {
    const me = this.device()
    if (me === undefined) return
    const id = `${key}:failed`
    this.pending().set(id, {
      session: entry.session, from: me, to: entry.from, at: entry.at,
      input: { operation: FAILED, request: { id, reason, text: inputText(entry.input) } },
      ...entry.member === undefined ? {} : { member: entry.member },
    })
    this.consumeInbox()
  }

  /**
   * The input sent from this device that was never applied and its user has not dismissed.
   * @param member - in a shared project's mirror, the member whose inputs are asked for.
   * @returns one entry per failure.
   */
  inputFailures(member?: string): readonly SessionInputFailure[] {
    const me = this.device()
    if (this.docs === undefined || me === undefined) return []
    return [...this.pending().values()].filter(entry => entry.input.operation === FAILED && entry.to === me
      && (this.scope.project === undefined || this.memberOf(entry) === member)).map((entry) => {
      const { id, reason, text } = entry.input.request as { id: string; reason: SessionInputFailure['reason']; text: string }
      return { id, sessionId: entry.session as SessionId, reason, text }
    })
  }

  /**
   * Forget a failure its user has seen.
   * @param id - as {@link inputFailures} returned it.
   */
  dismissInputFailure(id: string): void {
    if (this.docs === undefined) return
    const entry = this.pending().get(id)
    if (entry?.input.operation === FAILED && entry.to === this.device()) this.pending().delete(id)
  }

  /**
   * The messages waiting in the inbox for a device to apply, whoever sent them.
   * @param sessionId - one session, or every session when absent.
   * @returns them in the order they apply.
   */
  pendingInputs(sessionId?: SessionId): readonly SessionPendingInput[] {
    if (this.docs === undefined) return []
    return [...this.pending().entries()]
      .filter(([, entry]) => sessionId === undefined || entry.session === sessionId)
      .sort(([left], [right]) => left.localeCompare(right))
      .flatMap(([, entry]) => pendingOf(entry, this.devices()?.get(entry.from)?.name ?? '', this.takenElsewhere(entry)) ?? [])
  }

  /** Whether another device applies an input now and still confirms that it does. */
  private takenElsewhere(entry: InboxEntry): boolean {
    const { taken } = entry
    return taken !== undefined && taken.device !== this.device() && !this.away(taken.device)
      && accountNow() - taken.at < this.tuning.inputExpiryMs
  }

  /**
   * Ask again what a dropped tail of this device held: its last rename and model change, then its prompts.
   * @param sessionId - the session that takes them.
   * @param kept - events before the first difference.
   * @param accepted - accepted events from there.
   * @param dropped - the stored events from there.
   * @param moved - whether the session replaced the one that held the tail.
   */
  private askDropped(
    sessionId: SessionId, kept: readonly SessionEvent[], accepted: readonly SessionEvent[], dropped: readonly SessionEvent[], moved = false,
  ): void {
    const me = this.device()
    if (me === undefined) return
    // A project applies an input as the member who sent it; the log names no member for a setting, so the last one who
    // typed here stands in.
    const project = this.scope.project
    const member = project === undefined ? undefined : [...kept, ...dropped]
      .flatMap(event => isTypedMessage(event) ? senderOf(event.data as unknown as LoggedMessage) ?? [] : [])
      .findLast(sender => project.signedIn(sender))
    if (project === undefined || member !== undefined) {
      for (const input of droppedSettings(kept, accepted, dropped)) this.enqueue(sessionId, input, me, { member, moved })
    }
    for (const prompt of droppedPrompts(kept, accepted, dropped)) this.askAgain(sessionId, prompt.input, me, prompt.member, moved)
    this.consumeInbox()
  }

  /** Queue a message to be asked again, unless it already waits: a refused step and a rewrite can both name it. */
  private askAgain(sessionId: SessionId, input: SessionHandoffInput, from: string, member?: string, moved = false): void {
    const requestId = (value: SessionHandoffInput): unknown => (value.request as { requestId?: unknown }).requestId
    // An entry being delivered does not count: what it delivers now may be what this call asks again.
    const waiting = [...this.pending().entries()].some(([key, entry]) =>
      !this.delivering.has(key) && entry.session === sessionId && requestId(entry.input) === requestId(input))
    if (!waiting) this.enqueue(sessionId, input, from, { member, moved })
  }

  /** The `at` of the last input this device queued. */
  private queuedAt = 0

  private enqueue(
    sessionId: SessionId | string, input: SessionHandoffInput, from: string,
    { to, member, moved = false }: { to?: string | undefined; member?: string | undefined; moved?: boolean } = {},
  ): void {
    // Entries apply in the order of their keys, so two queued in one millisecond still keep this device's order.
    this.queuedAt = Math.max(accountNow(), this.queuedAt + 1)
    const key = `${String(this.queuedAt).padStart(16, '0')}:${randomUUID()}`
    const project = this.scope.project
    const { credentials, ...rest } = input
    // A project's inbox reaches every member's devices, so a member's credentials wait in that member's own scope.
    const held = project !== undefined && member !== undefined && credentials !== undefined
      && project.credentials.keep(member, key, credentials)
    const entry: InboxEntry = {
      session: sessionId, input: project === undefined ? input : rest, from, at: this.queuedAt,
      ...to === undefined ? {} : { to },
      ...member === undefined || project === undefined ? {} : { member },
      ...held ? { credentials: true } : {},
      ...moved ? { moved: true } : {},
    }
    if (this.sync.status(this.owner).state !== 'online') this.keepUnsent([...this.unsentInputs(), key])
    this.pending().set(key, entry)
  }

  /** @returns the keys of the inputs queued here that no other device can have received. */
  private unsentInputs(): string[] {
    const stored = this.sync.localValue(this.owner, UNSENT_INPUTS)
    if (stored === undefined || stored === '') return []
    try {
      return JSON.parse(stored) as string[]
    } catch {
      // A value this build cannot read names no input; those still waiting apply once this device is connected.
      return []
    }
  }

  private keepUnsent(keys: readonly string[]): void {
    this.sync.setLocalValue(this.owner, UNSENT_INPUTS, JSON.stringify(keys))
  }

  /**
   * Whether this device may apply an input now without another device applying it too: connected, the runner lease
   * lets one device at a time take it, which a turn started without a connection does not hold; on a local network the
   * devices see each other's marks; cut off from both, only an input that never left this device is safe. Any other
   * one waits in the inbox until a connected device takes it.
   * @param sessionId - the session.
   * @param key - the inbox entry's key.
   * @param operation - the input's operation.
   * @returns whether to apply it.
   */
  private async mayApply(sessionId: SessionId, key: string, operation: string): Promise<boolean> {
    if (!ONCE_INPUTS.has(operation)) return true
    if (this.sync.status(this.owner).state === 'online') {
      // A turn that started while this device was cut off can run beside another device's; its end revisits the inbox.
      return !this.running.has(sessionId) || this.claims.get(sessionId)?.holder?.held() === true
    }
    const unsent = this.unsentInputs()
    if (await this.sync.linked(this.owner) === 0) return unsent.includes(key)
    if (unsent.includes(key)) this.keepUnsent(unsent.filter(other => other !== key))
    return true
  }

  /**
   * Whether an input still waits once this device claimed its session: the device that held the lease before may have
   * taken it since, and for an input the log does not name its mark is waited for.
   * @param sessionId - the session.
   * @param key - the inbox entry's key.
   * @param operation - the input's operation.
   * @param me - this device.
   * @returns whether to apply it here.
   */
  private async stillWaits(sessionId: SessionId, key: string, operation: string, me: string): Promise<boolean> {
    if (UNLOGGED_INPUTS.has(operation) && this.sync.status(this.owner).state === 'online') {
      // Without the relay's answer another device can hold the lease and apply it now.
      if (!this.holdsClaim(sessionId)) return false
      try {
        await this.catchUp()
      } catch {
        // This device lost the relay meanwhile; the input is tried again once it is back.
        return false
      }
    }
    if (!await this.mayApply(sessionId, key, operation)) return false
    const entry = this.pending().get(key)
    if (entry === undefined || entry.ran !== undefined) return false
    const { taken } = entry
    return taken === undefined || taken.device === me || this.away(taken.device) || accountNow() - taken.at >= this.tuning.inputExpiryMs
  }

  /** Apply waiting inputs this device can take, outside the change that announced them. */
  private consumeInbox(): void {
    if (this.docs === undefined || this.isClosed()) return
    this.consuming = this.consuming.then(() => {
      if (this.isClosed()) return
      try {
        this.consumePass()
      } catch (error) {
        this.warn(`session sync: applying forwarded input failed: ${String(error)}`)
      }
    })
  }

  /**
   * Revisit the inbox every `inputGraceMs` while inputs wait, since they wait on timing (the typing device's first
   * chance, expiry); the timer stops once the inbox is empty and starts again with the next input.
   */
  private watchInputs(): void {
    if (this.inputTimer !== undefined || this.isClosed() || this.pending().size === 0) return
    this.inputTimer = setInterval(() => {
      if (this.pending().size > 0 && !this.isClosed()) {
        this.consumeInbox()
        return
      }
      clearInterval(this.inputTimer)
      this.inputTimer = undefined
    }, this.tuning.inputGraceMs)
  }

  /** Hand each session's waiting inputs to its delivery line; a busy line picks newer ones up itself. */
  private consumePass(): void {
    const me = this.device()
    const deliver = this.deliver
    // A device that had not heard of an erasure or a move can still queue input for the session.
    this.settleErasedInputs()
    if (me === undefined || deliver === undefined) return
    const inputs = this.pending()
    // What this device noted about an input goes once the input leaves the inbox, whichever device took it.
    for (const key of this.declined.keys()) if (!inputs.has(key)) this.declined.delete(key)
    for (const key of this.reported) if (!inputs.has(key)) this.reported.delete(key)
    const project = this.scope.project
    if (project !== undefined) {
      const waiting = [...inputs.entries()].filter(([, entry]) => entry.credentials === true)
      project.credentials.prune(new Set(waiting.map(([key]) => key)))
    }
    for (const entry of this.pending().values()) {
      const kind = laneOf(entry.input.operation)
      const lane = `${kind}:${entry.session}`
      if (this.lanes.has(lane)) continue
      const run = this.runLane(entry.session as SessionId, kind, me, deliver)
        .catch((error: unknown) => { this.warn(`session sync: applying forwarded input failed: ${String(error)}`) })
        .finally(() => { this.lanes.delete(lane) })
      this.lanes.set(lane, run)
    }
  }

  /**
   * Apply one line's waiting inputs oldest first, including those queued while it runs. The line sorts its inputs once,
   * and again only after another input arrived in it, which may sort before the ones still waiting.
   */
  private async runLane(
    sessionId: SessionId, kind: Lane, me: string, deliver: NonNullable<SessionMirror['deliver']>,
  ): Promise<void> {
    const lane = `${kind}:${sessionId}`
    const seen = new Set<string>()
    let order: string[] = []
    let sortedAt: number | undefined
    try {
      for (;;) {
        const arrived = this.arrivals.get(lane) ?? 0
        if (order.length === 0 || sortedAt !== arrived) {
          sortedAt = arrived
          order = [...this.pending().entries()]
            .filter(([key, entry]) => !seen.has(key) && entry.session === sessionId && laneOf(entry.input.operation) === kind)
            .map(([key]) => key)
            .sort((left, right) => left.localeCompare(right))
        }
        const key = order.shift()
        if (key === undefined || this.isClosed()) return
        seen.add(key)
        // The entry as it stands now: another device may have marked it taken since the line sorted it.
        const entry = this.pending().get(key)
        if (entry !== undefined) await this.consumeEntry(sessionId, key, entry, me, deliver)
      }
    } finally {
      this.arrivals.delete(lane)
    }
  }

  /** Whether a device is known to be gone; one that never stamped its presence is not. */
  private away(device: string): boolean {
    return deviceGone(this.devices()?.get(device), this.tuning.presenceWindowMs)
  }

  /** Apply one waiting input when this device may take it now. */
  private async consumeEntry(
    sessionId: SessionId, key: string, entry: InboxEntry, me: string, deliver: NonNullable<SessionMirror['deliver']>,
  ): Promise<void> {
    const inputs = this.pending()
    const now = accountNow()
    if (this.isClosed() || !inputs.has(key) || (this.declined.get(key)?.until ?? 0) > Date.now()) return
    const { taken } = entry
    if (taken !== undefined && taken.device !== me && !this.away(taken.device) && now - taken.at < this.tuning.inputExpiryMs) return
    const newer = SUPERSEDED_INPUTS.has(entry.input.operation) && [...inputs.entries()].some(([other, candidate]) =>
      other > key && candidate.session === entry.session && candidate.input.operation === entry.input.operation)
    if (newer) {
      inputs.delete(key)
      return
    }
    // A project's input runs as the member who sent it, so only a device that member is signed in on applies it: a
    // member's desktop never takes another member's turn.
    const member = this.memberOf(entry)
    if (this.scope.project !== undefined && entry.input.operation !== MOVE
      && (member === undefined || !this.scope.project.signedIn(member))) return
    if (entry.input.operation === FAILED) {
      // Kept until dismissed; a client connecting later reads it then.
      if (entry.to !== me || this.reported.has(key)) return
      this.reported.add(key)
      await deliver(sessionId, entry.input, member)
      return
    }
    if (entry.ran !== undefined) {
      // A command its device started and never finished: that device stopped, so it is reported rather than run again.
      const stopped = entry.ran === me ? !this.delivering.has(key) : entry.from === me && this.away(entry.ran)
      if (!stopped) return
      inputs.delete(key)
      this.reportFailure(key, entry, 'command')
      return
    }
    if (entry.input.operation === MOVE) {
      const writer = this.preferredDevice(sessionId)
      // The device that ran the turn applies the move, and so does the one that asked once that turn is published,
      // since a device on an older build leaves the move alone. Both set the same device.
      const gone = writer !== undefined && this.away(writer)
      const mine = writer === me || entry.from === me
      // The index keeps a turn running until it is published, and that publication names the writer.
      const unpublished = this.entries().get(sessionId)?.running === true && !gone
      if (!mine || unpublished || this.running.has(sessionId) || this.releasing.has(sessionId)
        || this.runnerOf(sessionId) !== undefined) return
      inputs.delete(key)
      const move = entry.input.request as { device: string; pinned?: unknown }
      // A move from an older build carries no decision; the applying device makes it.
      await this.moveTo(sessionId, move.device, typeof move.pinned === 'boolean' ? move.pinned : undefined)
      return
    }
    // A member's credentials sync with the member's account scope, apart from the project's inbox, so the input
    // waits for them a while.
    const credentials = entry.credentials === true && member !== undefined
      ? this.scope.project?.credentials.read(member, key)
      : undefined
    if (entry.credentials === true && credentials === undefined && entry.at + this.tuning.inputExpiryMs > now) return
    // An input only its own device can run, such as a member's turn for a route only that desktop serves, is never
    // taken by another device, not even into a turn running there.
    if (entry.input.here === true && entry.to !== me) return
    if (!await this.mayApply(sessionId, key, entry.input.operation)) return
    // Another device marked or removed it meanwhile; a later pass reads the entry as it stands then.
    if (inputs.get(key) !== entry) return
    const runsHere = this.running.has(sessionId) && this.claims.has(sessionId)
    if (TURN_INPUTS.has(entry.input.operation)) {
      if (!runsHere) {
        // An input for a turn that no device runs any more has nothing left to change.
        if (this.runnerOf(sessionId) === undefined && entry.at + this.tuning.inputExpiryMs < now) inputs.delete(key)
        return
      }
    } else if (!runsHere) {
      // The device the input was sent to, else the session's writer, else the device it was typed on, gets the
      // first chance to run it. The always-on device waits longer for a desktop, which may read by the older rule.
      // In a shared project a device the sending member is not signed in on never takes it, so nothing waits for one.
      const takes = (device: string): boolean => this.scope.project === undefined
        || (member !== undefined && this.devices()?.get(device)?.accounts?.[member] !== undefined)
      const writer = this.preferredDevice(sessionId)
      const first = entry.to ?? (writer !== undefined && takes(writer) ? writer : undefined) ?? entry.from
      const alwaysOnHere = this.devices()?.get(me)?.alwaysOn === true
      // An input sent to one device runs there or, after the fallback, on the device it was typed on or the always-on
      // device; never on a third desktop. The typing device's fallback covers a target that never takes it, such as
      // an always-on device that lost access to the account. An account without an always-on device, one never
      // signed in to Aeven Web, drops an input nobody took in `inputExpiryMs` rather than running it hours later when
      // its desktop returns.
      const noAlwaysOn = ![...this.devices()?.values() ?? []].some(device => device.alwaysOn === true)
      if (entry.to !== undefined && entry.tried !== true && noAlwaysOn && entry.at + this.tuning.inputExpiryMs < now) {
        // Running it hours later would surprise its user, so its device shows it as not sent instead.
        inputs.delete(key)
        const reason = UNSENT_REASONS[entry.input.operation]
        if (reason !== undefined) this.reportFailure(key, entry, reason)
        return
      }
      // A device known to be away is not waited for: it shut down, or stopped stamping its presence.
      if (entry.to !== undefined && entry.to !== me && !alwaysOnHere
        && (entry.from !== me || (!this.away(entry.to) && entry.at + this.tuning.remoteFallbackMs > now))) return
      const waitMs = alwaysOnHere && this.devices()?.get(first)?.alwaysOn !== true
        ? this.tuning.remoteFallbackMs
        : this.tuning.inputGraceMs
      if (first !== me && !this.away(first) && entry.at + waitMs > now) return
      // A conversation another device just created arrives in the index after its input may; this device waits
      // for it rather than declining an input it cannot open yet.
      if (this.entries().get(sessionId) === undefined && entry.from !== me) return
      if (this.runnerOf(sessionId) !== undefined) return
      const moved = entry.moved === true ? (await this.persistence.snapshot(sessionId))?.header : undefined
      // The session a move wrote the conversation into reaches this device after the move does.
      if (entry.moved === true && moved === undefined) return
      // One moved into a shared project belongs to that project's mirror, which the input's delivery reaches by itself.
      if (moved === undefined || this.scope.belongs(moved)) {
        const claimed = await this.claim(sessionId).catch((error: unknown) => {
          this.warn(`session sync: taking a session for forwarded input failed: ${String(error)}`)
          return { claimed: false }
        })
        if (!claimed.claimed) return
        if (!await this.stillWaits(sessionId, key, entry.input.operation, me)) {
          await this.giveLeaseBack(sessionId)
          return
        }
      }
      if (!inputs.has(key)) return
    }
    // A repeatable input stays queued until applied, so a device that stops meanwhile loses nothing. Other
    // operations leave first, because applying one twice is not harmless.
    const repeatable = REPEATABLE_INPUTS.has(entry.input.operation)
    // A command stays queued until it starts to run, then leaves for good: a second run could repeat what it did.
    const command = entry.input.operation === 'command'
    const run = { ran: false }
    const { taken: _previous, ...untaken } = entry
    // An input that stays queued while it is applied says so, or another device would apply it as well.
    const shared = repeatable && ONCE_INPUTS.has(entry.input.operation) && !this.unsentInputs().includes(key)
    const take = (): void => {
      if (!inputs.has(key)) return
      inputs.set(key, { ...untaken, taken: { device: me, at: accountNow() } })
      if (shared && this.sync.status(this.owner).state === 'online') this.handed.set(sessionId, { at: Date.now(), done: false })
    }
    let confirm: NodeJS.Timeout | undefined
    if (repeatable || command) {
      take()
      confirm = setInterval(take, Math.ceil(this.tuning.inputExpiryMs / 3))
    } else inputs.delete(key)
    const started = (): void => {
      run.ran = true
      clearInterval(confirm)
      // Kept, marked as started, so a stop before it finishes is reported rather than losing the command silently.
      inputs.set(key, { ...untaken, ran: me })
    }
    this.delivering.add(key)
    try {
      await this.importAttachments(entry.input.request).catch((error: unknown) => {
        this.warn(`session sync: fetching a forwarded input's attachments failed: ${String(error)}`)
      })
      // A setting applied after an earlier attempt must not undo a change made since.
      const late = SUPERSEDED_INPUTS.has(entry.input.operation) && (entry.tried === true || entry.taken !== undefined)
      const input = late ? { ...entry.input, request: { ...entry.input.request as object, late: true } } : entry.input
      const author = { device: entry.from, name: this.devices()?.get(entry.from)?.name ?? '' }
      const held = credentials === undefined ? {} : { credentials }
      await deliver(sessionId, { ...input, author, ...held, ...command ? { started } : {} }, member)
      if (repeatable || command) inputs.delete(key)
      this.declined.delete(key)
      const told = this.handed.get(sessionId)
      if (told !== undefined) {
        this.handed.set(sessionId, { ...told, done: true })
        void this.settleHanded(sessionId)
      }
    } catch (error) {
      this.handed.delete(sessionId)
      // An edit applied later would rewind past what happens meanwhile, so its device is told instead.
      if (entry.input.operation === 'edit') {
        clearInterval(confirm)
        inputs.delete(key)
        this.reportFailure(key, entry, 'edit')
        this.warn(`session sync: a forwarded edit of ${sessionId} was not applied: ${String(error)}`)
        return
      }
      // A command that failed after it started may have had effects, so it is not applied again anywhere.
      if (run.ran) {
        inputs.delete(key)
        this.reportFailure(key, entry, 'command')
        this.warn(`session sync: a forwarded command of ${sessionId} failed: ${String(error)}`)
        return
      }
      // Another device of the account may be able to apply it, such as one signed in to the session's model. Some
      // inputs are also tried here again, since a failure such as an expired sign-in passes; each wait is twice the
      // last, so one that never succeeds stops costing anything. A command that never started is retried too.
      const again = RETRIED_INPUTS.has(entry.input.operation) || command
      const previous = this.declined.get(key)
      const wait = previous === undefined ? this.tuning.inputExpiryMs : previous.wait * 2
      this.declined.set(key, { until: again ? Date.now() + wait : Infinity, wait })
      clearInterval(confirm)
      if (!(repeatable || command) || inputs.has(key)) inputs.set(key, { ...untaken, tried: true })
      this.warn(`session sync: forwarded input for ${sessionId} was left for another device: ${String(error)}`)
    } finally {
      clearInterval(confirm)
      this.delivering.delete(key)
    }
  }

  /** Forget that an input of a session was handed here once the account's other devices can hear that it is done. */
  private async settleHanded(sessionId: SessionId): Promise<void> {
    const told = this.handed.get(sessionId)
    try {
      await this.sync.synchronize(this.owner)
      // Another input of the session may have been handed here meanwhile.
      if (this.handed.get(sessionId) === told) this.handed.delete(sessionId)
    } catch {
      // Without the relay they go on waiting for this device's mark; `mayContinue` reads the time of the last one.
    }
  }

  /**
   * Wait before a step of a turn that answers an input the account's other devices have too, while this device cannot
   * tell them that it still works on it and they no longer wait for it: the turn continues once the relay answers, and
   * then only if no other device took the input meanwhile. Devices linked on a local network hear each other, so a turn
   * one of them can follow is not held up.
   * @param sessionId - the session whose turn starts a step.
   * @param signal - cancels the turn.
   * @returns when the step may ask for the session.
   */
  async mayContinue(sessionId: SessionId, signal: AbortSignal): Promise<void> {
    for (;;) {
      const told = this.handed.get(sessionId)
      if (told === undefined || signal.aborted || this.isClosed() || this.releases.has(sessionId)) return
      if (this.sync.status(this.owner).state === 'online') {
        if (told.done) void this.settleHanded(sessionId)
        return
      }
      if (Date.now() - told.at < this.tuning.inputExpiryMs || await this.sync.linked(this.owner) > 0) return
      await new Promise<void>((resolve) => {
        const done = (): void => {
          clearTimeout(timer)
          signal.removeEventListener('abort', done)
          this.closing.signal.removeEventListener('abort', done)
          resolve()
        }
        const timer = setTimeout(done, this.tuning.inputGraceMs)
        signal.addEventListener('abort', done, { once: true })
        this.closing.signal.addEventListener('abort', done, { once: true })
      })
    }
  }

  /**
   * Open the index, fold what other devices published, and start publishing this device's sessions.
   * @returns when it started; after a rejection the mirror never starts, and its owner disposes it and starts another.
   */
  start(): Promise<void> {
    this.starting ??= this.startCore()
    return this.starting
  }

  private async startCore(): Promise<void> {
    const opened: SyncDocument[] = []
    const keep = (handle: SyncDocument): SyncDocument => {
      opened.push(handle)
      return handle
    }
    let documents: readonly [SyncDocument, SyncDocument, SyncDocument, SyncDocument, SyncDocument]
    try {
      documents = [
        keep(await this.sync.openDocument(this.owner, INDEX)),
        keep(await this.sync.openDocument(this.owner, INBOX)),
        keep(await this.sync.openDocument(this.owner, DEVICES)),
        keep(await this.sync.openDocument(this.owner, LIVE)),
        keep(await this.sync.openDocument(this.owner, JOBS)),
      ]
    } catch (error) {
      for (const handle of opened) handle.close()
      throw error
    }
    if (this.isClosed()) {
      for (const handle of opened) handle.close()
      return
    }
    const [index, inbox, names, live, jobs] = documents
    this.docs = { index, inbox, names, live }
    this.sharedJobs = new SharedJobs(jobs, {
      device: () => this.device(),
      deviceEntry: device => this.devices()?.get(device),
      ttlMs: this.tuning.runnerLease?.ttlMs ?? Infinity,
      changed: (sessionId) => { this.jobEvents?.changed(sessionId) },
      requested: (sessionId, request) => { this.jobEvents?.requested(sessionId, request) },
    })
    this.sharedJobs.start()
    this.watchLateFiling()
    // Withdrawn before any erasure applies here, so a stored copy of a restored session is never erased.
    await this.withdrawErasures()
    if (this.isClosed()) return
    // Erasures asked for before the index opened are recorded first, so nothing below publishes or imports them.
    const unrecorded = this.unrecordedErasures()
    for (const id of unrecorded) this.recordErasure(id)
    if (unrecorded.length > 0) this.sync.setLocalValue(this.owner, UNRECORDED_ERASURES, '[]')
    const unrecordedMoves = Object.entries(this.unrecordedMoves())
    for (const [id, replacedBy] of unrecordedMoves) this.recordErasure(id, replacedBy)
    if (unrecordedMoves.length > 0) this.sync.setLocalValue(this.owner, UNRECORDED_MOVES, '{}')
    // Sessions erased or moved while this device was away are erased here too.
    this.applyErasures([...this.tombstones().keys(), ...this.moves().keys()], true)
    this.tombstones().observe((event: YMapEvent<number>, transaction: Transaction) => {
      if (!transaction.local) this.applyErasures(event.keysChanged)
    })
    this.moves().observe((event: YMapEvent<string>, transaction: Transaction) => {
      if (!transaction.local) this.applyErasures(event.keysChanged)
    })
    this.catalogChanged?.()
    const me = this.device()
    // A turn this device ran before it restarted is not running any more.
    for (const [id, state] of [...this.liveStates().entries()]) {
      if (state.device !== me) continue
      // A clean stop clears these, so what is left belongs to a turn whose lease was never given back.
      this.abandoned.add(id as SessionId)
      this.liveStates().delete(id)
    }
    live.doc.getMap<LiveEntry>('sessions').observe((event: YMapEvent<LiveEntry>, transaction: Transaction) => {
      if (transaction.local) return
      for (const key of event.keysChanged) {
        this.watchLapse(key as SessionId)
        this.liveChange?.(key as SessionId)
      }
      this.consumeInbox()
    })
    // A device that starts while another device runs a turn reads the state already published, not
    // only later changes, so the turn shows as running here from the first frame.
    for (const id of live.doc.getMap<LiveEntry>('sessions').keys()) {
      this.watchLapse(id as SessionId)
      this.liveChange?.(id as SessionId)
    }
    this.entries().observe((event: YMapEvent<IndexEntry>, transaction: Transaction) => {
      if (transaction.local) return
      // A device that had not heard of an erasure published the session again; its entry goes once more.
      this.applyErasures(event.keysChanged)
      this.keepPublished(event)
      this.catalogChanged?.()
      // Only the sessions another device changed can have new history to fold.
      this.scheduleImport(event.keysChanged)
      this.progressChanged?.()
    })
    this.pending().observe((event: YMapEvent<InboxEntry>, transaction: Transaction) => {
      for (const [key, change] of event.changes.keys) {
        const added = change.action === 'add' ? this.pending().get(key) : undefined
        if (added === undefined) continue
        const lane = `${laneOf(added.input.operation)}:${added.session}`
        if (this.lanes.has(lane)) this.arrivals.set(lane, (this.arrivals.get(lane) ?? 0) + 1)
      }
      // A removed entry is gone from the map, so its session comes from the change's old value.
      const sessions = new Set([...event.changes.keys].map(([key, change]) =>
        (this.pending().get(key) ?? change.oldValue as InboxEntry | undefined)?.session))
      for (const session of sessions) if (session !== undefined) this.inputsChanged?.(session as SessionId)
      this.watchInputs()
      if (!transaction.local) this.consumeInbox()
    })
    // A request another device makes is answered as it arrives, and the ones made while this device was away at start.
    this.requested().observe((event: YMapEvent<number>, transaction: Transaction) => {
      if (!transaction.local && [...event.changes.keys.values()].some(change => change.action !== 'delete')) this.answerRequests()
    })
    this.answerRequests()
    // An attachment whose events arrived before its publication is fetched as soon as the index names it.
    this.published().observe((event: YMapEvent<{ chunks: number }>, transaction: Transaction) => {
      if (transaction.local) return
      for (const id of event.keysChanged as Set<string>) {
        if (!this.awaitedAttachments.has(id)) continue
        void this.downloadAttachment(id).catch((error: unknown) => {
          this.warn(`session sync: fetching attachment ${id} failed: ${String(error)}`)
        })
      }
    })
    // Settling folds every stored conversation once, so it runs behind startup rather than holding opening and input.
    this.scheduleSettle()
    if (this.sync.status(this.owner).state === 'online' && this.unsentInputs().length > 0) this.keepUnsent([])
    this.consumeInbox()
    this.scheduleImport()
    this.releaseAbandoned()
    this.clearStoppedMarks()
    this.progressChanged?.()
    // Sessions this process writes publish from their commit events; the scan finds what another process wrote.
    if (this.tuning.scanMs > 0) this.timer = setInterval(() => { this.scan() }, this.tuning.scanMs)
    // Sessions committed while the mirror started publish in their own pass after the first full one.
    if (this.marked.size > 0) this.markedDue = true
    this.refreshDevice()
    // A project's device entry follows its members' account entries through `sync/devices`, presence stamps included.
    this.watchInputs()
    // A running turn keeps confirming its live state, so a device that sleeps mid-turn stops reading as running.
    const renew = this.tuning.runnerLease?.renewMs
    if (renew !== undefined) {
      this.liveTimer = setInterval(() => {
        const states = this.liveStates()
        for (const id of this.running) {
          const state = states.get(id)
          if (state !== undefined && state.device === this.device()) states.set(id, { ...state, at: accountNow() })
        }
        // Background jobs outlive their turns, so their shares are confirmed whether or not a turn runs.
        this.sharedJobs?.renew()
      }, renew)
    }
    void this.publish()
  }

  /**
   * Put back the published history an index entry lost to one written at the same time on another device, such as by a
   * move. The index keeps one of two such entries by writer id, so the one kept can name an older `next`, at which every
   * device takes the conversation as complete. What the log gives comes from the entry that names more of it; where the
   * conversation runs and is filed stays as the kept entry says. Every device that saw both writes the same entry.
   * @param event - another device's change of the index.
   */
  private keepPublished(event: YMapEvent<IndexEntry>): void {
    const entries = this.entries()
    const restored = new Map<string, IndexEntry>()
    for (const [id, change] of event.changes.keys) {
      const kept = entries.get(id)
      if (change.action !== 'update' || kept === undefined) continue
      const { header, inherited, next, title, updatedAt } = change.oldValue as IndexEntry
      if (next <= kept.next) continue
      restored.set(id, {
        ...kept, header, inherited, next,
        ...title === undefined ? {} : { title },
        ...updatedAt === undefined ? {} : { updatedAt },
      })
    }
    if (restored.size === 0) return
    this.started().index.doc.transact(() => { for (const [id, entry] of restored) entries.set(id, entry) })
  }

  /** The account's connection came back: fold what was published meanwhile and settle what this device wrote. */
  reconnected(): void {
    if (this.unsentInputs().length > 0) this.keepUnsent([])
    this.releaseAbandoned()
    this.clearStoppedMarks()
    this.scheduleSettle()
    this.scheduleImport()
    if (this.docs !== undefined) {
      this.consumeInbox()
      void this.publish()
    }
  }

  /**
   * Clear the index's running mark of sessions this device wrote last and runs no turn of, which a stop without
   * cleanup leaves behind. It waits for the account to be caught up, so it never replaces an entry another device
   * wrote meanwhile with an older one.
   */
  private clearStoppedMarks(): void {
    const status = this.sync.status(this.owner)
    const me = this.device()
    if (this.docs === undefined || me === undefined || !caughtUp(status)) return
    for (const [id, entry] of [...this.entries().entries()]) {
      const sessionId = id as SessionId
      if (entry.running !== true || entry.writer !== me || this.running.has(sessionId) || this.claims.has(sessionId)
        || this.releasing.has(sessionId)) continue
      this.entries().set(id, { ...entry, running: false })
    }
  }

  /** Give back the leases a stop without cleanup left held, so other devices need not wait for them to expire. */
  private releaseAbandoned(): void {
    if (this.sync.status(this.owner).state !== 'online') return
    for (const id of [...this.abandoned]) {
      this.abandoned.delete(id)
      // This device took the session again since it started, so its lease is in use.
      if (this.running.has(id) || this.claims.has(id)) continue
      void this.sync.releaseLease(this.owner, streamName(id)).catch(() => {
        // The relay lets an unreleased lease expire on its own.
      })
    }
  }

  /** The running settle pass, if any. */
  private settling: Promise<void> | undefined
  /** A settle pass was requested while one ran. */
  private settleAgain = false

  /** Run {@link settleStored} once at a time; a request during a pass runs one more pass after it. */
  private scheduleSettle(): void {
    if (this.docs === undefined || this.isClosed()) return
    if (this.settling !== undefined) {
      this.settleAgain = true
      return
    }
    this.settling = (async () => {
      do {
        this.settleAgain = false
        await this.settleStored()
      } while (this.repeatSettle() && !this.isClosed())
    })().catch((error: unknown) => {
      this.warn(`session sync: settling stored sessions failed: ${String(error)}`)
    }).finally(() => { this.settling = undefined })
  }

  /** Opaque read of {@link settleAgain}, set by a concurrent request while a pass awaits. */
  private repeatSettle(): boolean {
    return this.settleAgain
  }

  /**
   * Turn every stored shared session that no turn here continues into a copy that follows the stream. A log that
   * holds events past the accepted head, such as a turn's last events when the device slept before publishing them,
   * publishes them first as a new claim; the fold keeps them only when no other device continued meanwhile. A tail
   * that only renames the conversation or changes its model is published as such a change made now is, under the
   * runner lease, so it never takes the head from a turn running elsewhere.
   */
  private async settleStored(): Promise<void> {
    const me = this.device()
    if (me === undefined || this.isClosed()) return
    const online = this.sync.status(this.owner).state === 'online'
    const snapshots = await this.stored(0)
    const { local, revisions } = storedOf(snapshots)
    // The most recently active conversations of this scope settle first; the loop checks the scope again, since a
    // project's members change while a pass awaits.
    const entries = this.entries()
    const ordered = snapshots
      .filter(({ header }) => this.scope.belongs(header))
      .map((snapshot) => {
        const entry = entries.get(snapshot.header.id)
        return { snapshot, recency: entry === undefined ? 0 : recency(entry) }
      })
      .sort((left, right) => right.recency - left.recency)
      .map(({ snapshot }) => snapshot)
    const status = this.sync.status(this.owner)
    // Only an index caught up with the relay tells that no device listed a conversation.
    const indexComplete = online && caughtUp(status)
    for (const { header } of ordered) {
      if (this.isClosed()) return
      if (!this.scope.belongs(header)) continue
      const id = header.id
      if (this.isErased(id)) continue
      const listed = this.entries().get(id)
      // An entry that names no workspace while a workspace here holds the conversation gains it, so the other devices
      // file it in the same workspace. A project's entries name no workspace: each device files a project chat into its
      // own linked workspace.
      if (online && listed !== undefined && listed.workspace === undefined && this.scope.project === undefined) {
        const home = this.filing?.sessionHome(id)
        if (home !== undefined) this.entries().set(id, { ...listed, workspace: home })
      }
      if (listed === undefined) {
        // A conversation this device writes is listed by history publication; a copy is listed only here.
        if (header.replica === true && indexComplete && !this.claims.has(id) && !this.running.has(id)) await this.adopt(id)
        continue
      }
      // A copy is settled once it is compared; one this device published to and never compared may have diverged. A
      // copy whose stored log runs past its index entry holds events no other device can see: a tail this device
      // wrote and never published, or a tail the stream holds while the entry lags.
      const unsettled = this.recorded(id).head === undefined && this.recorded(id).revision !== undefined
      const end = await this.next(id, local, revisions)
      const ahead = end > listed.next || this.rejected(id, end)
      if (header.replica === true && !unsettled && !ahead) continue
      await pause(this.tuning.pauseMs)
      const entry = this.entries().get(id)
      if (entry === undefined || this.claims.has(id) || this.running.has(id)) continue
      const settings = await this.own(id, async () => {
        if (this.claims.has(id) || this.running.has(id)) return false
        let delivered = this.delivered(id)
        const localNext = await this.next(id, local, revisions)
        if (this.recorded(id).head === undefined) {
          // A log the old rules already prove consistent records its position without reading the stream again.
          const trusted = this.trustedStart(id, entry, localNext, header.replica === true)
          if (trusted !== undefined) this.record(id, { head: trusted.head, cursor: trusted.cursor })
        }
        const recorded = this.recorded(id)
        const behind = entry.next > localNext && !this.unreachable(id, entry)
        if (online && (recorded.head === undefined || localNext !== recorded.head || behind)) {
          await this.fold(id, entry).catch((error: unknown) => {
            delivered = undefined
            this.warn(`session sync: reading ${id} while settling failed: ${String(error)}`)
          })
        }
        const head = this.folds.get(id)?.head ?? recorded.head ?? entry.next
        const stored = await this.next(id, local, revisions)
        const current = this.entries().get(id)
        // The stream holds the history up to the head; an entry behind it, left by a publication that ended before
        // writing the entry, makes the other devices take the conversation as complete there.
        if (online && current !== undefined && head > current.next) this.entries().set(id, { ...current, next: head })
        // Events already on their way to the relay are not published again; what follows them continues their claim.
        const claim = this.sentClaim(id, stored, delivered) ?? { id: randomUUID(), base: head, published: head }
        // Only a tail that holds a turn of this device's own travels as it is: housekeeping a copy appended while it
        // showed the conversation, such as a seed marker, a regenerated title, or closing a turn another device was
        // running, would otherwise take the head from the device writing the conversation and reject its turn.
        const unpublished = stored > claim.published
        const turn = unpublished && await this.tailHoldsTurn(id, claim.published)
        if (turn) {
          this.claims.set(id, claim)
          await this.serialize(id, () => this.publishSession(id)).catch((error: unknown) => {
            this.warn(`session sync: publishing ${id}'s unpublished events failed: ${String(error)}`)
            this.settleLater()
          })
          this.claims.delete(id)
        }
        if (header.replica !== true) {
          await this.persistence.setReplica(id, true).catch((error: unknown) => {
            this.warn(`session sync: marking ${id} a copy failed: ${String(error)}`)
          })
        }
        this.watch(id)
        if (!online || !unpublished || turn || !await this.tailSettings(id, claim.published)) return false
        // Until it is published, a history that moves on without the change asks for it again.
        if (this.recorded(id).mine === undefined) this.record(id, { mine: { claim: claim.id, base: claim.base } })
        return true
      })
      if (settings) await this.publishSettings(id)
    }
  }

  /**
   * Publish the rename or model change a stored log ends with, unless another device runs a turn: the history that turn
   * extends drops the change here, which asks for it again.
   * @param id - the session.
   */
  private async publishSettings(id: SessionId): Promise<void> {
    try {
      if (!(await this.claim(id)).claimed) return
      await this.own(id, () => this.serialize(id, () => this.publishSession(id)))
    } catch (error) {
      this.warn(`session sync: publishing a change of ${id} made while it did not sync failed: ${String(error)}`)
      this.mark(id)
    } finally {
      await this.endChange(id)
    }
  }

  /**
   * Whether the fold rejected a batch of this device whose events are still stored past the accepted history, so no
   * device has them.
   * @param id - the session.
   * @param localNext - one past the last stored `seq`.
   * @returns whether the events need a new claim.
   */
  private rejected(id: string, localNext: number): boolean {
    const { mine, head } = this.recorded(id)
    return mine !== undefined && mine.published === undefined && head !== undefined && localNext > head
  }

  /**
   * Publish a stored copy of a conversation of this account that the account's index does not list, from its start, so every
   * device lists and imports it. Its index entry was lost, or the device that published it never wrote one; this
   * device's copy is then the only one the other devices can get. A conversation holding only initialization events
   * stays local, as an unwritten draft does.
   * @param id - the session.
   */
  private async adopt(id: SessionId): Promise<void> {
    await pause(this.tuning.pauseMs)
    await this.own(id, async () => {
      if (this.entries().get(id) !== undefined || this.claims.has(id) || this.running.has(id) || this.isErased(id)) return
      try {
        await this.serialize(id, () => this.publishSession(id))
        // The stored log is the published history, so progress does not count it as a download.
        const published = this.entries().get(id)?.next
        if (published !== undefined) this.localNext.set(id, published)
      } catch (error) {
        this.warn(`session sync: publishing ${id}, which the account's index did not list, failed: ${String(error)}`)
        this.settleLater()
      } finally {
        this.claims.delete(id)
      }
      if (this.entries().get(id) !== undefined) this.watch(id)
      this.progressChanged?.()
    })
  }

  /** Settle again after {@link SessionSyncTuning.publishMs}, so a publication that failed is retried without a restart. */
  private settleLater(): void {
    if (this.settleTimer !== undefined || this.isClosed()) return
    this.settleTimer = setTimeout(() => {
      this.settleTimer = undefined
      this.scheduleSettle()
    }, this.tuning.publishMs)
  }

  /**
   * Request an import pass, one at a time.
   * @param ids - the sessions whose index entries another device changed; omitted, every session of the account.
   */
  private scheduleImport(ids?: Iterable<string>): void {
    if (this.docs === undefined || this.isClosed()) return
    if (ids === undefined) this.importFull = true
    else for (const id of ids) this.importIds.add(id)
    this.pumpImport()
  }

  /** Run requested import passes until none is left; a full request covers the sessions requested with it. */
  private pumpImport(): void {
    if (this.importing !== undefined) return
    this.importing = (async () => {
      while (!this.isClosed() && (this.importFull || this.importIds.size > 0)) {
        const ids = this.importFull ? undefined : new Set(this.importIds)
        this.importFull = false
        this.importIds.clear()
        await this.importAll(ids)
      }
    })().catch((error: unknown) => {
      // Importing runs in the background, so a failed pass is reported here instead of becoming an unhandled rejection.
      this.warn(`session sync: importing sessions failed: ${String(error)}`)
    }).finally(() => {
      this.importing = undefined
      // A request that arrived after the loop's last check but before this point still needs its pass.
      if (!this.isClosed() && (this.importFull || this.importIds.size > 0)) this.pumpImport()
    })
  }

  /**
   * Read which of some sessions are stored here, one session at a time.
   * @param ids - the sessions.
   * @returns the stored ones and their log revisions.
   */
  private async storedAmong(ids: Iterable<string>): Promise<StoredSessions> {
    return storedOf(await this.snapshotsOf(ids))
  }

  /**
   * Read the snapshots of some sessions one session at a time, so no lookup reads every stored session.
   * @param ids - the sessions.
   * @returns the snapshots of those stored here.
   */
  private async snapshotsOf(ids: Iterable<string>): Promise<SessionPersistenceSnapshot[]> {
    const snapshots: SessionPersistenceSnapshot[] = []
    for (const id of ids) {
      const snapshot = await this.persistence.snapshot(id as SessionId)
      if (snapshot !== undefined) snapshots.push(snapshot)
    }
    return snapshots
  }

  private async next(id: string, local: ReadonlySet<string>, revisions?: ReadonlyMap<string, string>): Promise<number> {
    const cached = this.localNext.get(id)
    if (cached !== undefined) return cached
    if (!local.has(id) && !this.created.has(id)) return 0
    // A log unchanged since its count was recorded is not read again, so a restart reads only what changed.
    const revision = revisions?.get(id)
    const recorded = revision === undefined ? undefined : this.recorded(id)
    if (recorded?.next !== undefined && recorded.local === revision) {
      this.localNext.set(id, recorded.next)
      return recorded.next
    }
    const { events } = await this.persistence.readFrom(id as SessionId, SessionLogOffset(0))
    const next = after(events, 0)
    this.localNext.set(id, next)
    if (revision !== undefined) this.record(id, { next, local: revision })
    return next
  }

  /**
   * Subscribe once to the batches devices send directly on the local network.
   * @param id - a session this device holds.
   */
  private watch(id: string): void {
    if (this.watchers.has(id)) return
    this.watchers.set(id, this.sync.watchStream(this.owner, streamName(id), (payload) => {
      void this.ingestLan(id, payload).catch((error: unknown) => {
        this.warn(`session sync: importing a batch from the local network failed: ${String(error)}`)
      })
    }))
  }

  /**
   * Apply one batch a device sent directly, under the fold's rule against the local log. The relay's order
   * settles it: the next fold keeps it or rewrites it.
   * @param id - the session.
   * @param payload - the batch.
   * @returns when the batch is durable locally.
   */
  private ingestLan(id: string, payload: Uint8Array): Promise<void> {
    return this.own(id as SessionId, async () => {
      await this.starting
      await this.releases.get(id)
      if (this.isClosed() || this.running.has(id as SessionId)) return
      const batch = await readBatch(payload)
      await this.serialImport(id, async () => {
        if (this.isErased(id)) return
        const next = await this.next(id, new Set([id]))
        // A batch that starts before this log's end may have been written on another history; the relay settles it.
        if (batch.first !== next) return
        const own = this.claims.get(id as SessionId)
        if (batch.claim !== undefined) {
          const current = own !== undefined && next > own.base ? own.id : this.lanClaims.get(id)?.claim ?? this.folds.get(id)?.claim
          if (batch.claim !== current && batch.first !== batch.base) return
        }
        if (own !== undefined) await this.releaseLocal(id as SessionId)
        await this.persistence.append(id as SessionId, batch.events)
        await this.importAttachments(batch.events)
        this.localNext.set(id, after(batch.events, next))
        this.lanClaims.set(id, { claim: batch.claim, end: after(batch.events, next) })
        this.imported?.(id as SessionId)
      })
    })
  }

  /**
   * Fold the account's sessions that another device continued, and file imported sessions into their workspaces.
   * @param only - the sessions to consider; omitted, every session of the account.
   */
  private async importAll(only?: ReadonlySet<string>): Promise<void> {
    const me = this.device()
    if (me === undefined || this.isClosed()) return
    // A filing provided since the last pass files every session the earlier passes could not.
    const ids = this.watchLateFiling() ? undefined : only
    const candidates: [string, IndexEntry][] = (ids === undefined
      ? [...this.entries()]
      : [...ids].flatMap((id) => {
        const entry = this.entries().get(id)
        return entry === undefined ? [] : [[id, entry] as [string, IndexEntry]]
      })).filter(([id]) => !this.isErased(id))
    const { local, revisions } = ids === undefined
      ? storedOf(await this.stored(0))
      : await this.storedAmong(candidates.filter(([, entry]) => this.scope.belongs(entry.header)).map(([id]) => id))
    // The most recently active conversations arrive first; older history follows.
    const owned = candidates
      .filter(([, entry]) => this.scope.belongs(entry.header))
      .sort(([, left], [, right]) => recency(right) - recency(left))
    const ordered: [string, IndexEntry][] = []
    for (const [id, entry] of owned) {
      if (this.running.has(id as SessionId)) continue
      if (!this.unreachable(id, entry) && entry.next > await this.knownHead(id, local, revisions)) ordered.push([id, entry])
    }
    // Every conversation joins its workspace before any body downloads, so the list shows the account's structure first.
    const unfiled = this.filed.size
    // Filing puts a conversation first in its workspace, so the oldest goes first and the most recent ends on top. Every
    // unfiled conversation is filed, not only those behind: one that ran elsewhere while its copy here kept up is
    // never behind afterwards, and filing only those would leave it out of every workspace.
    await this.fileAll(owned.filter(([id]) => !this.filed.has(id)).reverse()).catch((error: unknown) => {
      this.warn(`session sync: filing sessions into their workspaces failed: ${String(error)}`)
    })
    if (this.isClosed()) return
    if (this.filed.size !== unfiled) this.catalogChanged?.()
    // A session filed later in this pass schedules another pass through the late-filing observer.
    const homes = this.filing?.sessionHomes()
    const importOne = async ([id, entry]: [string, IndexEntry]): Promise<void> => {
      await pause(this.tuning.pauseMs)
      if (local.has(id) || this.created.has(id)) this.watch(id)
      // A body imports once its workspace holds it here; opening the conversation imports it regardless. One whose
      // entry names no workspace imports at once, since no workspace will hold it; a project chat waits for this
      // device's workspace linked to the project.
      const expected = this.workspaceOf(entry)
      if (homes !== undefined && !local.has(id)
        && (expected === undefined ? this.scope.project !== undefined : !homes.has(id as SessionId))) return
      if (this.tuning.backfillDays > 0 && entry.header.createdAt < accountNow() - this.tuning.backfillDays * DAY_MS
        && !local.has(id)) return
      try {
        await this.releases.get(id)
        await this.fold(id, entry, revisions)
        if (local.has(id) || this.created.has(id)) await this.file(id, entry)
      } catch (error) {
        this.warn(`session sync: importing a session failed: ${String(error)}`)
      }
    }
    // Several conversations import at once, so a device catching up waits on the relay for more than one stream at a
    // time; each conversation's batches still apply in order, and the most recent conversations start first.
    const queue = [...ordered]
    await Promise.all(Array.from({ length: Math.min(this.tuning.importConcurrency, queue.length) }, async () => {
      for (let next = queue.shift(); next !== undefined && !this.isClosed(); next = queue.shift()) await importOne(next)
    }))
    if (this.isClosed()) return
    // A device whose turn this one no longer runs keeps its claim until the stream says another device's won; the
    // fold compares the two, so a claim the accepted history superseded ends here rather than at the next turn.
    const imported = new Set(ordered.map(([id]) => id))
    for (const id of [...this.claims.keys()]) {
      if (ids !== undefined && !ids.has(id)) continue
      const entry = this.entries().get(id)
      if (entry === undefined || imported.has(id) || !local.has(id) || this.running.has(id)) continue
      await this.releases.get(id)
      await this.fold(id, entry, revisions).catch((error: unknown) => {
        this.warn(`session sync: confirming this device still writes ${id} failed: ${String(error)}`)
      })
    }
  }

  /** File a stored imported session into its workspace once that workspace is on this device too. */
  private async file(id: string, entry: IndexEntry): Promise<void> {
    await this.fileAll([[id, entry]])
  }

  /**
   * File stored imported sessions into their workspaces, those already on this device, in one request.
   * @param sessions - the sessions and their index entries, oldest first, so the most recent ends on top.
   */
  private async fileAll(sessions: ReadonlyArray<readonly [string, IndexEntry]>): Promise<void> {
    const filing = this.filing
    if (filing === undefined) return
    const requests: SessionFilingRequest[] = []
    for (const [id, entry] of sessions) {
      const home = this.workspaceOf(entry)
      if (home === undefined || this.filed.has(id)) continue
      requests.push({ sessionId: id as SessionId, home, header: { ...entry.header, replica: true } })
    }
    if (requests.length === 0) return
    for (const id of await filing.fileSessions(requests)) this.filed.add(id)
  }

  /** Run one change to a session's stored log after every earlier one, whether it came from the relay or the local network. */
  private serialImport(id: string, work: () => Promise<void>): Promise<void> {
    const run = (this.imports.get(id) ?? Promise.resolve()).then(async () => {
      // Only this session's download state can change here, so comparing it alone tells whether progress moved.
      const before = this.downloadPendingOf(id)
      try {
        await work()
      } finally {
        if (this.downloadPendingOf(id) !== before) this.progressChanged?.()
      }
    })
    this.imports.set(id, run.catch(() => {}))
    return run
  }

  /**
   * The fold position to continue from. A record without a head predates claims; its stored log may have diverged
   * from the stream, so the fold starts over and {@link applyAccepted} compares every stored event.
   */
  private async foldStart(
    id: string,
    entry: IndexEntry,
    local: ReadonlySet<string>,
    replica: boolean,
    revisions?: ReadonlyMap<string, string>,
  ): Promise<Fold> {
    const known = this.folds.get(id)
    if (known !== undefined) return known
    const recorded = this.recorded(id)
    if (recorded.head !== undefined) {
      return {
        cursor: recorded.cursor ?? 0,
        head: recorded.head,
        ...recorded.claim === undefined ? {} : { claim: recorded.claim },
      }
    }
    if (local.has(id)) {
      const trusted = this.trustedStart(id, entry, await this.next(id, local, revisions), replica)
      if (trusted !== undefined) return trusted
    }
    return { cursor: 0, head: 0 }
  }

  /**
   * The fold position of a stored log whose record predates claims, when the old rules prove it consistent with the
   * stream: an imported copy only ever appended the stream's events up to its recorded cursor, and a log the index
   * still names this device the writer of, at exactly the published length, is the history itself. Any other log may
   * have diverged and is compared from the stream's start.
   * @param id - the session.
   * @param entry - its index entry.
   * @param localNext - one past the last stored `seq`.
   * @param replica - whether the stored log is an imported copy.
   * @returns the position to continue from, or undefined when the log must be compared.
   */
  private trustedStart(id: string, entry: IndexEntry, localNext: number, replica: boolean): Fold | undefined {
    const recorded = this.recorded(id)
    // A copy this device ever published to may hold its own events where the stream holds another device's.
    if (replica && recorded.cursor !== undefined && recorded.revision === undefined) return { cursor: recorded.cursor, head: localNext }
    // Entries published before claims name the writing device; this build no longer writes the field.
    const origin = (entry as IndexEntry & { origin?: string }).origin
    if (!replica && origin !== undefined && origin === this.device() && entry.next === localNext) return { cursor: 0, head: localNext }
    return undefined
  }

  /**
   * Fold a session's stream from this device's position to its end and make the stored log equal the accepted
   * history: append what it lacks, rewrite what differs, and stop a claim of this device that another claim
   * superseded.
   * @param id - the session.
   * @param entry - its index entry.
   * @param revisions - stored log revisions, by session.
   */
  private fold(id: string, entry: IndexEntry, revisions?: ReadonlyMap<string, string>): Promise<void> {
    return this.serialImport(id, async () => {
      if (this.isErased(id)) return
      const snapshot = await this.persistence.snapshot(id as SessionId)
      const local = new Set(snapshot === undefined ? [] : [id])
      const replica = snapshot?.header.replica === true
      // The revision read now is current; one a caller listed earlier may predate an append made since.
      let current = snapshot === undefined ? revisions : new Map([[id, String(snapshot.revision)]])
      const fold = { ...await this.foldStart(id, entry, local, replica, current) }
      // The stored log, read once per pass for comparing accepted events with what this device holds.
      const held: { events?: readonly SessionEvent[] } = {}
      const pass = { stored: false, restarted: false }
      let refused = false
      try {
        // A seeded artifact's inherited prefix must commit in one append, so it accumulates across the batches
        // that carry it instead of failing as a gap on every batch after the first.
        let pending: SessionEvent[] = []
        /** Store the accepted events held back so far. */
        const store = async (): Promise<'stored' | 'same' | 'gap'> => {
          const accepted = await this.applyAccepted(id, entry, pending, fold.claim, local, held, current)
          if (accepted === 'stored') pass.stored = true
          pending = []
          if (accepted === 'gap') {
            // The stored log is shorter than the recorded head: count it again and fold from the stream's start, once.
            if (pass.restarted) throw new Error(`session ${id} is stored with fewer events than its stream's accepted history`)
            pass.restarted = true
            this.folds.delete(id)
            this.localNext.delete(id)
            delete held.events
            current = undefined
            this.record(id, { head: undefined, cursor: undefined, claim: undefined, next: undefined, local: undefined })
            Object.assign(fold, { cursor: 0, head: 0, claim: undefined })
          }
          return accepted
        }
        reading: for (;;) {
          await this.yieldToAwaited(id)
          const { batches, more } = await this.sync.readStream(this.owner, streamName(id), fold.cursor)
          if (this.isClosed()) return
          for (const { seq, payload } of batches) {
            const batch = await readBatch(payload)
            const events = this.accept(batch, fold)
            // A claim's first event waits for the batch after it, unless another claim's batch follows.
            if (events !== undefined && pending.length > 0 && fold.head >= entry.inherited && batch.claim !== fold.claim
              && await store() === 'gap') continue reading
            fold.cursor = seq
            if (events === undefined) {
              const first = batch.events[0]?.seq
              if (this.refuse(id, batch, fold.head)) refused = true
              // A batch that continues the accepted history but starts past its head leaves a hole the relay never
              // fills: report it. That is a batch of the accepted claim, or of a claim that started at the head, whose
              // first batch would have been accepted. A later batch of a claim the history rejected, such as the rest
              // of a turn a device ran while it was behind, starts past the head too and is skipped like its first.
              const continues = batch.claim === undefined || batch.claim === fold.claim || batch.base === fold.head
              if (continues && first !== undefined && first > fold.head) {
                throw new Error(`session ${id} is missing events ${String(fold.head)}–${String(first - 1)}`)
              }
              continue
            }
            pending.push(...events)
            // The buffered events are the accepted history so far, so the next batch continues from their end.
            fold.head = after(events, fold.head)
            if (batch.claim !== undefined) fold.claim = batch.claim
            if (fold.head < entry.inherited) continue
            // What a rewrite asks again depends on the turn that replaced it, not on that turn's first event alone.
            if (opensClaim(batch)) continue
            if (await store() === 'gap') continue reading
          }
          if (!more && pending.length > 0 && fold.head >= entry.inherited && await store() === 'gap') continue
          // A prefix still short of its inherited length records nothing, so the next pass reads its batches again.
          if (pending.length === 0) {
            this.folds.set(id, { ...fold })
            this.record(id, { cursor: fold.cursor, head: fold.head, claim: fold.claim })
          }
          if (!more || this.isClosed()) break
        }
        // A stream read to its end that stops short of the index's `next` holds only history the fold rejects; the
        // session is not read again until the index changes.
        if (!this.isClosed() && pending.length === 0) {
          const unreached = fold.head < entry.next ? entry.next : undefined
          const previous = this.recorded(id).unreached
          if (unreached !== previous) {
            this.record(id, { unreached })
            if (unreached !== undefined) {
              this.warn(`session sync: ${id} stops at event ${String(fold.head)}; the rest of its stream up to ${String(unreached)} continues a history the fold rejects, so it is not read again until the index changes`)
            }
          }
        }
        // A claim of this device the stream never accepted, and that no turn here still continues, is over.
        // While the stored log still runs past the accepted history, those events may be dropped later and asked again.
        const mine = this.recorded(id).mine
        if (mine !== undefined && mine.claim !== fold.claim && !this.claims.has(id as SessionId)
          && await this.next(id, new Set([id])) <= fold.head) this.record(id, { mine: undefined })
        if (refused && this.rejected(id, await this.next(id, new Set([id])))) this.claimAgain(id as SessionId, fold.head)
      } finally {
        // Listeners rebuild from the whole stored log, so they follow a pass rather than each of its batches.
        if (pass.stored) this.imported?.(id as SessionId)
      }
    })
  }

  /**
   * Publish under a new claim the events of a rejected one that still continue the accepted history, such as a turn
   * claimed on events another device sent directly that the relay received later.
   * @param id - the session.
   * @param head - the accepted head.
   */
  private claimAgain(id: SessionId, head: number): void {
    const claim = this.claims.get(id)
    if (claim === undefined) {
      this.scheduleSettle()
      return
    }
    this.claims.set(id, { ...claim, id: randomUUID(), base: head, published: head })
    this.serialize(id, () => this.publishSession(id)).catch((error: unknown) => {
      this.warn(`session sync: publishing ${id} again failed: ${String(error)}`)
      this.mark(id)
    })
  }

  /**
   * Note that the history rejected a batch of the claim this device published last, so no later events continue it.
   * @param id - the session.
   * @param batch - the rejected batch.
   * @param head - the accepted head.
   * @returns whether the batch is that claim's and holds events the history lacks.
   */
  private refuse(id: string, batch: Batch, head: number): boolean {
    const { mine } = this.recorded(id)
    if (mine?.published === undefined || batch.claim !== mine.claim || (batch.events.at(-1)?.seq ?? -1) < head) return false
    this.record(id, { mine: { claim: mine.claim, base: mine.base } })
    return true
  }

  /**
   * The fold rule: the events a batch adds to the accepted history, or undefined when the history rejects it.
   * @param batch - the next batch in the relay's order.
   * @param fold - the accepted head and claim before it.
   * @returns the accepted events, starting at the head.
   */
  private accept(batch: Batch, fold: Fold): SessionEvent[] | undefined {
    if (batch.claim !== undefined && batch.claim !== fold.claim && batch.first !== batch.base) {
      // A new claim starts at the head the stream accepted, so a batch before its base belongs to no history.
      return undefined
    }
    // Events the history already holds are dropped and the batch continues from the head: a claim published again after
    // a failure repeats its own, and one from the log's start repeats a history the index lost. A claim of this build
    // that starts elsewhere cannot overlap another's, because its first batch holds one event. The rule itself stays
    // the one earlier builds fold by, or devices on different builds would disagree on the same stream.
    const events = batch.events.filter(event => event.seq >= fold.head)
    return events[0]?.seq === fold.head ? events : undefined
  }

  /**
   * Make the stored log hold accepted events at their positions.
   * @param id - the session.
   * @param entry - its index entry.
   * @param events - accepted events, contiguous from the previous head.
   * @param claim - the claim they belong to.
   * @param local - sessions stored here.
   * @param held - the stored log as this pass last read it; cleared whenever the log changes.
   * @param revisions - stored log revisions, by session.
   * @param again - set when a refused append read the stored length again: the claim this device had before the first
   *   attempt gave the session up.
   * @returns `gap` when the stored log ends before the events start, `same` when it already holds them.
   */
  private async applyAccepted(
    id: string, entry: IndexEntry, events: readonly SessionEvent[], claim: string | undefined,
    local: ReadonlySet<string>, held: { events?: readonly SessionEvent[] }, revisions?: ReadonlyMap<string, string>,
    again?: { readonly claim: Claim | undefined },
  ): Promise<'stored' | 'same' | 'gap'> {
    const first = events[0]?.seq ?? 0
    const exists = local.has(id) || this.created.has(id)
    const localNext = exists ? await this.next(id, local, revisions) : 0
    if (first > localNext) {
      if (exists || first > 0) return 'gap'
    }
    const sessionId = id as SessionId
    const standing = this.claims.get(sessionId)
    // Another device continued the session: a claim of this device ends, and so does its local agent.
    if (standing !== undefined && standing.id !== claim) await this.releaseLocal(sessionId)
    const own = standing ?? again?.claim
    let fresh = events
    if (first < localNext) {
      held.events ??= (await this.persistence.readFrom(sessionId, SessionLogOffset(0))).events
      const tail = held.events.slice(first)
      let same = 0
      while (same < tail.length && same < events.length && sameEvent(tail[same] as SessionEvent, events[same] as SessionEvent)) same++
      if (same < tail.length && same < events.length) {
        delete held.events
        await this.rewrite(sessionId, entry, first + same, events.slice(same), tail.slice(same), claim, own)
        return 'stored'
      }
      fresh = events.slice(same)
    }
    if (fresh.length === 0) return 'same'
    delete held.events
    if (!exists) {
      // A seeded artifact materializes only once its complete inherited prefix can commit together.
      if (after(fresh, first) < entry.inherited) return 'stored'
      await this.persistence.create(
        { ...entry.header, replica: true },
        entry.header.isSeeded ? SessionLogOffset(entry.inherited) : undefined,
      )
      this.created.add(id)
      this.watch(id)
    }
    try {
      await this.persistence.append(sessionId, fresh)
    } catch (error) {
      // A refused append means the stored length this pass compared with was stale, as when the agent this pass stopped
      // stored its last events; it is read again once.
      if (again !== undefined) throw error
      this.localNext.delete(id)
      delete held.events
      return await this.applyAccepted(id, entry, events, claim, local, held, undefined, { claim: own })
    }
    await this.importAttachments(fresh)
    this.localNext.set(id, after(fresh, localNext))
    this.lanClaims.set(id, { claim, end: 0 })
    return 'stored'
  }

  /**
   * Replace a stored log's tail with the accepted history. The tail this device wrote under a claim the history
   * rejected is dropped. The prompts in it, run or still queued, are asked again on the accepted history, as are its
   * rename and model change unless the accepted history changed them later. A tail that differs from events the history
   * accepted under this device's own claim was changed on disk after it was published: it is dropped and nothing in it
   * is asked again, because the history already holds the turns that answered it.
   * @param sessionId - the session.
   * @param entry - its index entry.
   * @param from - first position where the stored log differs.
   * @param accepted - accepted events from that position.
   * @param dropped - the stored events from that position.
   * @param claim - the claim the accepted events belong to.
   * @param held - the claim this device had before this pass gave the session up.
   */
  private async rewrite(
    sessionId: SessionId, entry: IndexEntry, from: number, accepted: readonly SessionEvent[], dropped: readonly SessionEvent[],
    claim: string | undefined, held: Claim | undefined,
  ): Promise<void> {
    const me = this.device()
    // A claim that published nothing has no record, so the one this pass released stands in for it.
    const active = this.claims.get(sessionId) ?? held
    const recorded = this.recorded(sessionId).mine
    const mine = active === undefined
      ? recorded
      : { claim: active.id, base: Math.min(active.base, recorded?.base ?? active.base) }
    await this.releaseLocal(sessionId)
    const prefix = (await this.persistence.readFrom(sessionId, SessionLogOffset(0))).events.slice(0, from)
    await this.persistence.delete(sessionId)
    await this.persistence.create(
      { ...entry.header, replica: true },
      entry.header.isSeeded ? SessionLogOffset(entry.inherited) : undefined,
    )
    await this.persistence.append(sessionId, [...prefix, ...accepted])
    await this.importAttachments(accepted)
    this.localNext.set(sessionId, after(accepted, from))
    this.lanClaims.set(sessionId, { claim, end: 0 })
    this.record(sessionId, { mine: undefined })
    this.warn(`session sync: ${sessionId} diverged at ${String(from)}; its log now follows the account's history`)
    // Only the device that wrote the dropped turn asks its prompts again, so each is asked once. The logs can differ
    // before this device's claim starts, such as at the end of an earlier turn the history never took.
    if (me === undefined || mine === undefined || mine.claim === claim) return
    const written = dropped.filter(event => event.seq >= mine.base)
    if (written.length > 0) this.askDropped(sessionId, prefix, accepted, written)
  }

  /**
   * Read the discovered conversation uploads and eligible history downloads.
   * @returns counters that include sessions not yet read or queued.
   */
  progress(): Readonly<SyncProgress> {
    const progress = { ...this.publicationProgress }
    if (this.docs === undefined) return progress
    const homes = this.filing?.sessionHomes()
    for (const [id, entry] of this.entries()) {
      const pending = this.downloadPending(id, entry, homes === undefined ? undefined : homes.has(id as SessionId))
      if (pending === undefined) continue
      progress.sessionsTotal += 1
      if (pending) progress.sessionsPending += 1
    }
    return progress
  }

  /**
   * Whether one session's history download is pending, as {@link progress} counts it.
   * @param id - the session.
   * @param entry - its index entry.
   * @param filed - whether a workspace here holds it; undefined while this device files nothing.
   * @returns whether it is pending, or undefined when progress does not count it.
   */
  private downloadPending(id: string, entry: IndexEntry, filed: boolean | undefined): boolean | undefined {
    if (!this.scope.belongs(entry.header) || this.claims.has(id as SessionId)) return undefined
    const next = Math.max(this.localNext.get(id) ?? 0, this.folds.get(id)?.head ?? 0)
    const local = this.localNext.has(id) || this.created.has(id)
    // A project chat waits for this device's linked workspace as an account's waits for the workspace its entry names.
    if (!local && filed === false && (this.scope.project !== undefined || entry.workspace !== undefined)) return undefined
    const oldest = accountNow() - this.tuning.backfillDays * DAY_MS
    if (!local && this.tuning.backfillDays > 0 && entry.header.createdAt < oldest) return undefined
    return entry.next > next && !this.unreachable(id, entry)
  }

  /**
   * {@link downloadPending} for a session looked up by id.
   * @param id - the session.
   * @returns whether it is pending, or undefined when progress does not count it.
   */
  private downloadPendingOf(id: string): boolean | undefined {
    const entry = this.docs?.index.doc.getMap<IndexEntry>('sessions').get(id)
    if (entry === undefined) return undefined
    const filing = this.filing
    return this.downloadPending(id, entry, filing === undefined ? undefined : filing.sessionHome(id as SessionId) !== undefined)
  }

  /**
   * Publish new events of sessions this device continues, and sessions it created that no device published yet.
   * @returns when this scan ends.
   */
  publish(): Promise<void> {
    const me = this.device()
    if (me === undefined || this.isClosed()) return Promise.resolve()
    this.fullReuses = false
    this.publishFull = true
    return this.pumpPublication()
  }

  /** The interval's scan: a full publication pass that shares the listing of every account's scan in the interval. */
  private scan(): void {
    if (this.device() === undefined || this.isClosed()) return
    this.clearStoppedMarks()
    if (!this.publishFull) this.fullReuses = true
    this.publishFull = true
    void this.pumpPublication()
  }

  /**
   * Publish a session in a pass that reads only the sessions marked for it, once
   * {@link SessionSyncTuning.publishMs} passed; the pause keeps a failing publication from retrying at once.
   * @param id - the session.
   */
  private mark(id: string): void {
    if (this.isClosed()) return
    this.marked.add(id)
    this.markTimer ??= setTimeout(() => {
      this.markTimer = undefined
      this.markedDue = true
      if (this.device() !== undefined) void this.pumpPublication()
    }, this.tuning.publishMs)
  }

  /**
   * A workspace changed on this device: publish the sessions whose workspace here differs from the one their index
   * entry names. A session no workspace holds here any more publishes at the next full scan.
   */
  workspacesChanged(): void {
    if (this.docs === undefined || this.isClosed()) return
    const project = this.scope.project
    if (project !== undefined) {
      // A project's entries name no workspace; the chats held back for a linked workspace import once one is here.
      const linked = project.workspace()
      if (linked === this.linked) return
      this.linked = linked
      this.catalogChanged?.()
      this.scheduleImport()
      return
    }
    const homes = this.filing?.sessionHomes()
    if (homes === undefined) return
    for (const [id, entry] of this.entries()) {
      const home = homes.get(id as SessionId)
      if (this.scope.belongs(entry.header) && home !== undefined && entry.workspace !== home) this.mark(id)
    }
  }

  /** The project's linked workspace here as {@link workspacesChanged} last saw it. */
  private linked: string | undefined

  /**
   * Run requested publication passes, one at a time. Marked sessions keep their own pass after a full one, because a
   * full pass may read a listing another account's mirror started before they changed.
   */
  private pumpPublication(): Promise<void> {
    this.publishing ??= (async () => {
      while (!this.isClosed() && (this.publishFull || this.markedDue)) {
        const full = this.publishFull
        const reuseMs = this.fullReuses ? this.tuning.scanMs : 0
        const ids = full ? [] : [...this.marked]
        if (full) {
          this.publishFull = false
          this.fullReuses = false
        } else {
          this.markedDue = false
          this.marked.clear()
        }
        await this.publishAll(full
          ? async () => {
            try {
              return await this.stored(reuseMs)
            } catch (error) {
              // A scan that could not read the stored sessions runs again after the pause.
              this.fullRetryTimer ??= setTimeout(() => {
                this.fullRetryTimer = undefined
                void this.publish()
              }, this.tuning.publishMs)
              throw error
            }
          }
          : () => this.snapshotsOf(ids))
      }
    })().finally(() => {
      this.publishing = undefined
      // A request that arrived after the loop's last check but before this point still needs its pass.
      if (!this.isClosed() && (this.publishFull || this.markedDue)) void this.pumpPublication()
    })
    return this.publishing
  }

  /**
   * Publish the sessions among some stored ones that have changes no device received yet.
   * @param read - reads the stored sessions to consider.
   */
  private async publishAll(read: () => Promise<readonly SessionPersistenceSnapshot[]>): Promise<void> {
    let remaining: string[] = []
    try {
      const entries = this.entries()
      const snapshots = await read()
      const homes = this.filing?.sessionHomes()
      const pending = snapshots.filter(({ header, revision }) => {
        const id = header.id as string
        const entry = entries.get(id)
        if (header.replica || !this.scope.belongs(header) || this.isErased(id)) return false
        // A workspace move changes the index entry, not the log, so it is published without a new revision. A
        // project's entries name no workspace.
        const home = this.scope.project === undefined ? homes?.get(header.id) : undefined
        if (entry !== undefined && home !== undefined && entry.workspace !== home) return true
        // A shared session publishes only under a claim; one no device published yet publishes from its start.
        if (entry !== undefined && !this.claims.has(header.id)) return false
        // One the index does not list publishes even at a revision recorded as published: its entry was lost.
        if (entry !== undefined && (this.revisions.get(id) ?? this.recorded(id).revision) === String(revision)) return false
        const claim = this.claims.get(header.id)
        if (claim !== undefined && claim.published === this.appendedNext.get(id) && entry?.running === this.running.has(header.id)) {
          this.revisions.set(id, String(revision))
          this.record(id, { revision: String(revision) })
          return false
        }
        return true
      })
      if (pending.length > 0) {
        this.publicationProgress.sessionsPending = pending.length
        this.publicationProgress.sessionsTotal = pending.length
        this.progressChanged?.()
      }
      pending.sort((left, right) => right.header.createdAt - left.header.createdAt)
      remaining = pending.map(({ header }) => header.id as string)
      for (const { header, revision } of pending) {
        if (this.isClosed()) return
        const id = header.id as string
        await pause(this.tuning.pauseMs)
        await this.serialize(id, () => this.publishSession(header.id, true))
        remaining.shift()
        this.revisions.set(id, String(revision))
        this.record(id, { revision: String(revision) })
        this.publicationProgress.sessionsPending -= 1
        this.progressChanged?.()
      }
    } catch (error) {
      this.warn(`session sync: publishing sessions failed: ${String(error)}`)
      // The failed session and those after it publish again after the pause instead of waiting for a full scan.
      for (const id of remaining) this.mark(id)
    }
  }

  /** Run one publication of a session after every earlier one of the same session, and stop waiting for it. */
  private serialize(id: string, work: () => Promise<void>): Promise<void> {
    const run = (this.publications.get(id) ?? Promise.resolve()).then(() => this.bounded(id, work))
    // The caller reports the failure; the chain only orders publications.
    this.publications.set(id, run.catch(() => {}))
    return run
  }

  /**
   * Bound one publication so a call that never settles cannot hold a session's publications forever.
   * @param id - the session being published.
   * @param work - the publication.
   */
  private async bounded(id: string, work: () => Promise<void>): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const expired = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(new Error(`publishing session ${id} did not finish within ${String(this.tuning.publishTimeoutMs)} ms`))
      }, this.tuning.publishTimeoutMs)
    })
    try {
      await Promise.race([work(), expired])
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * Publish a session's newly committed events soon, rather than at the next scan, so the account's other
   * devices follow a running turn as it streams.
   * @param header - the header of the session whose events were committed.
   * @param events - the committed events; without them the scan reads the log to find what is new.
   */
  appended(header: SessionHeader, events: readonly SessionEvent[] = []): void {
    const id = header.id as string
    // The stored length the fold compares with follows every commit, including this device's own turns.
    const committed = events.at(-1)
    if (committed !== undefined && this.localNext.has(id)) this.localNext.set(id, committed.seq + 1)
    if (header.replica || !this.scope.belongs(header) || this.isErased(id)) return
    if (this.docs === undefined) {
      // The pass that follows the mirror's start publishes it.
      if (!this.isClosed()) this.marked.add(id)
      return
    }
    const last = events.at(-1)
    if (last !== undefined) this.appendedNext.set(id, last.seq + 1)
    this.keepTail(header, events)
    if (this.live.has(id)) return
    this.live.set(id, setTimeout(() => {
      this.live.delete(id)
      if (this.device() === undefined || this.isClosed()) return
      if (this.entries().has(id) && !this.claims.has(header.id)) return
      this.serialize(id, () => this.publishSession(header.id)).catch((error: unknown) => {
        this.warn(`session sync: publishing a running session failed: ${String(error)}`)
        this.mark(id)
      })
    }, this.tuning.liveMs))
  }

  /**
   * Keep a commit's events for the session's next publication. A commit that does not continue the kept events, or
   * that grows them past {@link SessionSyncTuning.tailEvents}, drops them: that publication reads the stored log.
   */
  private keepTail(header: SessionHeader, events: readonly SessionEvent[]): void {
    const first = events.at(0)
    if (first === undefined) return
    const id = header.id as string
    const tail = this.tails.get(id)
    const last = tail?.events.at(-1)
    if (tail !== undefined && last !== undefined && first.seq === last.seq + 1
      && tail.events.length + events.length <= this.tuning.tailEvents) {
      tail.header = header
      tail.events.push(...events)
    } else if (tail === undefined && events.length <= this.tuning.tailEvents) {
      this.tails.set(id, { header, events: [...events] })
    } else {
      this.tails.delete(id)
    }
  }

  /**
   * The events to publish from `from`: the commits kept since the last publication when they hold every event from
   * `from` on, none when this process committed nothing after `from`, and the stored log otherwise.
   * @param sessionId - the session.
   * @param from - first unpublished seq.
   * @param entry - the session's index entry, whose header and inherited count an in-memory answer reuses.
   * @returns the unpublished suffix.
   */
  private async unpublished(sessionId: SessionId, from: number, entry: IndexEntry | undefined): Promise<SessionEventSuffix> {
    if (entry !== undefined) {
      const tail = this.tails.get(sessionId)
      const start = tail?.events.findIndex(event => event.seq === from) ?? -1
      const inMemory = (meta: SessionHeader, events: readonly SessionEvent[]): SessionEventSuffix => ({
        meta, inheritedEventCount: SessionLogOffset(entry.inherited), fromSeq: SessionLogOffset(from), events,
      })
      // Kept events are contiguous, so the ones from `from` on are the whole unpublished suffix.
      if (tail !== undefined && start >= 0) return inMemory(tail.header, tail.events.slice(start))
      if (tail === undefined && this.appendedNext.get(sessionId) === from) return inMemory(entry.header, [])
    }
    return this.persistence.readFrom(sessionId, SessionLogOffset(from))
  }

  /** Wait while the account's outbox holds more than {@link SessionSyncTuning.outboxLimit} frames. */
  private async outboxRoom(): Promise<void> {
    while (!this.isClosed() && this.sync.status(this.owner).pending > this.tuning.outboxLimit) await pause(this.tuning.publishMs)
  }

  /**
   * Publish a session's events after its claim's published position, and its metadata.
   * @param sessionId - the session.
   * @param history - whether this is history publication, which waits for room in the outbox between batches.
   * @param forwarding - whether the session's first input is about to be forwarded, which publishes it even when it
   *   holds initialization events only.
   */
  private async publishSession(sessionId: SessionId, history = false, forwarding = false): Promise<void> {
    const me = this.device()
    if (me === undefined || this.isErased(sessionId)) return
    let entry = this.entries().get(sessionId)
    let claim = this.claims.get(sessionId)
    // A session no device published yet starts the history: this device's first claim begins at 0.
    if (claim === undefined && entry === undefined) {
      claim = { id: randomUUID(), base: 0, published: 0 }
      this.claims.set(sessionId, claim)
    }
    const from = claim?.published ?? entry?.next ?? 0
    const suffix = await this.unpublished(sessionId, from, entry)
    if (this.isClosed() || this.isErased(sessionId)) return
    // A project's entries name no workspace: each device files a project chat into its own linked workspace.
    const home = this.scope.project === undefined ? this.filing?.sessionHome(sessionId) : undefined
    if (claim === undefined || suffix.events.length === 0) {
      // Metadata only: running state, workspace, and titles and activity times an older entry lacks.
      const current = this.entries().get(sessionId)
      if (current === undefined) return
      const backfill = current.next > 0 && (current.title === undefined || current.updatedAt === undefined)
        ? (await this.persistence.readFrom(sessionId, SessionLogOffset(0))).events
        : undefined
      if (this.isClosed()) return
      const title = current.title ?? (backfill === undefined ? undefined : titleOf(backfill))
      const updatedAt = current.updatedAt ?? backfill?.filter(humanPrompt).at(-1)?.time
      // A device that files the conversation in no workspace keeps the one another device named.
      const workspace = home ?? current.workspace
      if (current.running !== this.running.has(sessionId) || current.workspace !== workspace
        || current.title !== title || current.updatedAt !== updatedAt) {
        const { workspace: _previous, ...rest } = current
        this.entries().set(sessionId, {
          ...rest, running: this.running.has(sessionId),
          ...workspace === undefined ? {} : { workspace },
          ...title === undefined ? {} : { title },
          ...updatedAt === undefined ? {} : { updatedAt },
        })
      }
      return
    }
    if (!forwarding && !suffix.events.some(event => !INITIALIZATION_EVENTS.has(event.type))) {
      // Initialization events wait for conversation activity, so an unwritten draft never reaches the stream. A
      // conversation whose first input is forwarded has nothing else here: the device it goes to writes the rest.
      // A claim with a lease stays: the turn about to write the first message renews that lease, and its end gives it back.
      if (entry === undefined && claim.holder === undefined && this.claims.get(sessionId) === claim) this.claims.delete(sessionId)
      return
    }
    const active = claim
    if (entry === undefined) {
      // From here the index entry's writer says where the conversation runs: the desktop the user chose for it is
      // recorded as `moveTo` records a move, pinned, so the choice outlasts the first turn that desktop runs.
      const chosen = this.firstHome(sessionId)
      const pinned = chosen !== undefined && this.devices()?.get(chosen)?.alwaysOn !== true
      entry = {
        header: suffix.meta, next: 0, inherited: suffix.inheritedEventCount,
        ...home === undefined ? {} : { workspace: home },
        ...chosen === undefined ? {} : { writer: chosen, ...pinned ? { pinned: true } : {} },
      }
      this.entries().set(sessionId, entry)
      this.chosenHome.delete(sessionId)
    }
    const earlier = this.recorded(sessionId).mine
    // An earlier claim the history never accepted leaves its turns in this log, so the record keeps their start.
    const unaccepted = earlier !== undefined && this.folds.get(sessionId)?.claim !== earlier.claim
    this.record(sessionId, { mine: {
      claim: active.id, base: unaccepted ? Math.min(earlier.base, active.base) : active.base,
      // A batch of this claim the fold already rejected leaves it rejected.
      ...earlier?.claim === active.id && earlier.published === undefined ? {} : { from: active.base, published: active.published },
    } })
    let batchJson: string[] = []
    let batchFirstSeq: number | undefined
    let bytes = 0
    const prepared: Promise<Uint8Array>[] = []
    const serializedEvents = await serialized(suffix.events)
    // Attachments travel before the events that reference them, so no device imports a reference it
    // cannot fetch yet. A failed upload costs the objects themselves, not the turn: the events still
    // publish, and the objects upload again once nothing marks them published.
    try {
      await this.publishAttachments(serializedEvents)
    } catch (error) {
      this.warn(`session sync: publishing attachments of ${sessionId} failed: ${String(error)}`)
    }
    const queue = async (): Promise<void> => {
      const payloads = await Promise.all(prepared.splice(0))
      if (this.isClosed()) return
      for (const payload of payloads) {
        if (history) await this.outboxRoom()
        await this.sync.appendStream(this.owner, streamName(sessionId), payload)
      }
    }
    const claimJson = JSON.stringify(active.id)
    const flush = async (): Promise<void> => {
      if (batchFirstSeq === undefined || this.isClosed()) return
      const payloadJson = `{"first":${String(batchFirstSeq)},"events":[${batchJson.join(',')}],"claim":${claimJson},"base":${String(active.base)}}`
      prepared.push(compress(payloadJson, {
        params: { [constants.BROTLI_PARAM_QUALITY]: this.tuning.compressionQuality },
      }).then(data => new Uint8Array(data)))
      batchJson = []
      batchFirstSeq = undefined
      bytes = 0
      if (!history || prepared.length >= this.tuning.publishConcurrency) await queue()
    }
    for (let i = 0; i < suffix.events.length; i += 1) {
      const event = suffix.events[i] as SessionEvent
      const json = serializedEvents[i] as string
      const size = Buffer.byteLength(json, 'utf8')
      if (bytes + size > this.tuning.batchBytes) await flush()
      if (batchFirstSeq === undefined) batchFirstSeq = event.seq
      batchJson.push(json)
      bytes += size
      // Alone in its batch, the claim's first event is accepted at the head the claim started at or not at all.
      if (event.seq === active.base && active.base > 0) await flush()
    }
    await flush()
    await queue()
    if (this.isClosed() || this.isErased(sessionId)) return
    active.published = after(suffix.events, from)
    this.lanClaims.set(sessionId, { claim: active.id, end: 0 })
    const { mine } = this.recorded(sessionId)
    if (mine?.claim === active.id && mine.published !== undefined) {
      this.record(sessionId, { mine: { ...mine, published: active.published } })
    }
    const kept = this.tails.get(sessionId)
    if (kept !== undefined) {
      const rest = kept.events.filter(event => event.seq >= active.published)
      if (rest.length === 0) this.tails.delete(sessionId)
      else kept.events = rest
    }
    const previous = this.entries().get(sessionId)
    const workspace = home ?? previous?.workspace
    // Only a turn moves the session's home; a rename or model change published from another device does not.
    const writer = suffix.events.some(event => event.type === 'turn/start') ? this.device() : previous?.writer
    const pinned = previous?.pinned === true && writer === previous.writer
    const title = titleOf(suffix.events) ?? previous?.title
    this.entries().set(sessionId, {
      header: suffix.meta,
      running: this.running.has(sessionId),
      ...title === undefined ? {} : { title },
      updatedAt: suffix.events.filter(humanPrompt).at(-1)?.time
        ?? previous?.updatedAt ?? suffix.meta.createdAt,
      inherited: suffix.inheritedEventCount,
      // Rejected batches can leave the entry past the history's end. It still changes, or the devices that found the rest
      // of the stream rejected would not read these events.
      next: Math.max((previous?.next ?? 0) + 1, active.published),
      ...workspace === undefined ? {} : { workspace },
      ...writer === undefined ? {} : { writer },
      ...pinned ? { pinned: true } : {},
    })
  }

  /** Stop scheduling, wait for active imports and publications, and close the index. */
  async dispose(): Promise<void> {
    this.closed = true
    this.closing.abort()
    this.offLateFiling?.()
    this.resumeImports()
    for (const timer of [this.timer, this.inputTimer, this.liveTimer]) if (timer !== undefined) clearInterval(timer)
    for (const timer of [this.markTimer, this.fullRetryTimer, this.settleTimer]) if (timer !== undefined) clearTimeout(timer)
    this.marked.clear()
    for (const off of this.watchers.values()) off()
    this.watchers.clear()
    for (const timer of [...this.live.values(), ...this.lapses.values()]) clearTimeout(timer)
    this.live.clear()
    this.lapses.clear()
    await Promise.all([
      this.publishing, this.importing, this.consuming, this.settling, ...this.downloads.values(), ...this.publications.values(),
      ...this.ownership.values(), ...this.releases.values(), ...this.imports.values(), ...this.lanes.values(),
    ])
    await Promise.all([...this.claims.values()].map(claim => claim.holder?.dispose() ?? Promise.resolve()))
    // No turn runs here any more, so other devices take the next input without waiting for this state to go stale.
    if (this.docs !== undefined) {
      const states = this.liveStates()
      for (const [id, state] of [...states.entries()]) if (state.device === this.device()) states.delete(id)
    }
    // This device's jobs end with this process.
    this.sharedJobs?.dispose()
    for (const handle of Object.values(this.docs ?? {})) handle.close()
  }
}

