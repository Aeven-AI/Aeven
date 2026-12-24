/**
 * JSONL durable session-persistence backend. It stores a header and contiguous
 * events in one append-only file per session, and delegates orchestration to
 * {@link PersistenceCoordinator}. Its side-effect-free locator returns the
 * absolute per-session log target before materialization.
 * @module @aeven/session-persistence-jsonl
 */

import { Context, symbols } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { readdirSync } from 'node:fs'
import { open, mkdir, readFile, readdir, realpath, link, rename, rm, stat, truncate, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { scheduler } from 'node:timers/promises'
import { randomBytes } from 'node:crypto'
import {
  DEFAULT_PREPARED_SESSION_CACHE_SIZE, DEFAULT_WRITE_BATCH_MAX_DELAY_MS, MAX_WRITE_BATCH_DELAY_MS,
  SessionPersistence, SessionPersistenceRevision, PersistenceCoordinator, SessionFormatUnsupportedError,
  SessionPersistenceBusyError,
  type BorrowedSessionSource,
  type PersistenceBackend, type SessionLocation, type SessionPersistenceSnapshot,
  type SessionEventSuffix, type SessionInspection,
  type SessionPersistenceRevision as PersistenceRevision, type SessionRawArtifact,
  type SessionStorageMetadata,
  type StoredPrefix,
} from '@aeven/session-persistence'
import type {
  Session,
  SessionEvent,
  SessionId,
  SessionHeader,
  SessionLogOffset,
  SessionLogOffset as SessionLogOffsetType,
  SessionPreparation,
} from '@aeven/session'
import {
  encodeSegment, eventLines, logPath, logSuffix, parseHeader, projectDir, scanLog, sessionDir,
  SessionLogScanner, toHeaderLine,
  type JsonlCompression,
} from './format.ts'
import {
  compressZstdFrame, createZstdFrameDecoder, decompressZstdFrame, decompressZstdPrefix, scanZstdFrames,
} from './zstd.ts'
import { ensureDurableDirectoryWin32, publishNewFileWin32, replaceFileWin32 } from './win32.ts'
import { acquireSessionWriter } from './writer-lock.ts'
import { consolidateZstdLog } from './consolidate.ts'
import { mapConcurrent, Slices } from '@aeven/concurrency'

export type { JsonlCompression } from './format.ts'

const DEFAULT_PACK_CHUNKS = true
const DEFAULT_CONSOLIDATE_AFTER_SMALL_FRAMES = 64

/** Root file recording that every log present when it was written has been checked for consolidation. */
const CONSOLIDATION_SWEEP_MARKER = '.consolidation-sweep-1'
const DEFAULT_COMPRESSION: JsonlCompression = 'zstd'
/**
 * How much decoded text a load parses between two points where it may pause. A frame holds up to 4 MiB of text, which
 * takes tens of milliseconds to parse.
 */
const PARSE_STEP_BYTES = 128 * 1024

/**
 * Internal scheduling constant, not deployment configuration: how many session
 * directories a listing inspects at once. Listing is I/O-bound on small
 * bounded reads, so concurrency hides per-file latency, while the cap keeps a
 * home with thousands of sessions from opening a file descriptor per session
 * at once.
 */
const LIST_READ_CONCURRENCY = 32

/**
 * How old a project directory's modification time must be before a header listing trusts it to show every change:
 * file systems record times in steps of up to two seconds, so a directory changed again within the step it was read
 * in keeps the time that read saw.
 */
const PROJECT_MTIME_SETTLE_MS = 3_000

/**
 * Project directories above which a lookup lists them instead of probing each for one session. A probe is three file
 * calls per directory and a listing one, so the listing costs less once the probes no longer run in one round.
 */
const PROJECT_PROBE_LIMIT = LIST_READ_CONCURRENCY

/** File beside a session's log that marks it a received copy (`true`) or this device's own (`false`). */
const REPLICA_MARKER = 'replica.json'

/**
 * One stored log's header cannot be read or names another storage path. Reading that session fails with it; a
 * listing leaves the session out and reports it, so one damaged log does not hide every other session.
 */
class CorruptSessionHeaderError extends Error {}

/**
 * A service without the Cordis proxy a context hands out. Through the proxy every `this.member` derives a context and
 * wraps the member, which a pass over every stored session pays several times per session. A method of the service
 * cannot return it, because the proxy wraps what its methods return; use it only for work that registers no effect
 * and so needs no caller context.
 * @param service - the service as a context handed it out, or already unwrapped.
 * @returns the service object itself.
 */
function unwrapped<T extends object>(service: T): T {
  return (service as T & { [symbols.original]?: T })[symbols.original] ?? service
}

/** Assert that the independently decodable first frame contains only the header record. */
function assertZstdHeaderFrame(plaintext: Buffer): void {
  if (plaintext.length === 0 || plaintext.indexOf(0x0A) !== plaintext.length - 1) {
    throw new CorruptSessionHeaderError('corrupt Zstandard session log: first frame is not exactly one header line')
  }
}

/** Loader schema for the JSONL artifact's physical encoding. */
export const JsonlCompressionSchema: z<JsonlCompression> = z.union([
  z.const('zstd'),
  z.const('none'),
]).default(DEFAULT_COMPRESSION)

/** Plugin config: where the JSONL backend keeps its session logs, and the packed-row write switch. */
export interface Config {
  /**
   * Root directory for all session files. Required (no default): a default of
   * `process.cwd()` would scatter session files as the process's cwd changes
   * (bash calls, subprocesses). Sessions group under human-readable project
   * directories, then per-session directories. An existing root must be a
   * readable directory; an absent root is created on first materialization.
   */
  root: string
  /**
   * Write runs of consecutive `assistant/chunk` delta events as packed
   * `text-chunks`/`reasoning-chunks`/`tool-call-chunks` rows (lossless,
   * ~60% smaller logs measured on a real session). Defaults to true; false
   * keeps one `SessionEvent` per line for diagnostics. Reading packed rows is
   * unconditional: a log's layout never depends on this switch.
   */
  packChunks?: boolean
  /** Physical encoding; defaults to checksummed Zstandard frames. */
  compression?: JsonlCompression
  /** Maximum cold Session preparations retained for history-to-resume reuse. */
  preparedSessionCacheSize?: number
  /** Fixed live-event coalescing window; not a backend completion deadline. */
  writeBatchMaxDelayMs?: number
  /**
   * Small append frames a Zstandard log holds before the backend rewrites it with runs of frames merged into larger
   * ones that decode to the same lines. Each append batch is compressed alone, so a long session's log is about twice
   * the size of its text compressed in larger frames. A log is checked when its session's writer is released, and every
   * log once in the background after the first listing. `0` disables consolidation. Defaults to 64.
   */
  consolidateAfterSmallFrames?: number
}

/** Opaque coordinator token for replacing bytes recovered from a torn frame. */
interface JsonlTornMarker {
  truncateTo: number
  recoveredEvents: SessionEvent[]
}

/** One listed session log: its header, where it lives, its seeded cut, and the revision it was read at. */
/** File in the session root holding the listed headers of the previous run; see `loadListingIndex`. */
const LISTING_INDEX = '.listing-index.json'
/** Format of {@link LISTING_INDEX}; a file of another version is ignored and rewritten. */
const LISTING_INDEX_VERSION = 1

interface ListedArtifact {
  readonly header: SessionHeader
  readonly path: string
  readonly inheritedEventCount?: SessionLogOffsetType
  readonly revision: PersistenceRevision
}

interface FileRevisionIdentity {
  readonly dev: bigint
  readonly ino: bigint
  readonly size: bigint
  readonly mtimeNs: bigint
  readonly ctimeNs: bigint
}

/** Build the source-qualified revision shared by full and lightweight reads. */
function fileRevision(identity: FileRevisionIdentity): PersistenceRevision {
  return SessionPersistenceRevision([
    identity.dev,
    identity.ino,
    identity.size,
    identity.mtimeNs,
    identity.ctimeNs,
  ].join(':'))
}

/** Whether a filesystem error means absence; every non-ENOENT failure must surface. */
function isENOENT(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === 'ENOENT'
}

/**
 * The JSONL persistence backend. Load as a plugin; it registers as
 * `ctx.sessionPersistence` and (via the coordinator) installs the write-path
 * listeners. Its torn-tail marker carries the byte offset and any events
 * recovered from an incomplete final Zstandard frame.
 */
export class JsonlSessionPersistence extends SessionPersistence implements PersistenceBackend<JsonlTornMarker> {
  override readonly supportsRawArtifacts = true

  static inject = ['sessions']

  static Config: z<Config> = z.object({
    root: z.string().required(),
    packChunks: z.boolean().default(DEFAULT_PACK_CHUNKS),
    compression: JsonlCompressionSchema,
    preparedSessionCacheSize: z.number().step(1).min(1).default(DEFAULT_PREPARED_SESSION_CACHE_SIZE),
    writeBatchMaxDelayMs: z.number().step(1).min(1).max(MAX_WRITE_BATCH_DELAY_MS)
      .default(DEFAULT_WRITE_BATCH_MAX_DELAY_MS),
    consolidateAfterSmallFrames: z.number().step(1).min(0).default(DEFAULT_CONSOLIDATE_AFTER_SMALL_FRAMES),
  })

  /**
   * Backend label for coordinator diagnostics and effects. It shadows
   * `Service.name` without changing the service key captured by the base
   * constructor.
   */
  override readonly name = 'session-persistence-jsonl'

  private root: string
  private packChunks: boolean
  private compression: JsonlCompression
  private consolidateAfterSmallFrames: number
  /** Sessions waiting for a consolidation check, in arrival order. */
  private readonly consolidationQueue = new Set<SessionId>()
  /** The running consolidation worker, if any. */
  private consolidationWorker: Promise<void> | undefined
  /** Whether this process has started the one-time sweep of existing logs. */
  private sweepStarted = false
  /**
   * Per-session order of this process's writer acquisitions and consolidation swaps, so a session reopened here
   * waits for a swap in progress instead of finding its writer lock taken.
   */
  private readonly writerGates = new Map<SessionId, Promise<void>>()
  private closed = false
  private coordinator: PersistenceCoordinator<JsonlTornMarker>
  private rootEncodingCheck: Promise<void> | undefined
  /**
   * Listed artifacts by log path, each valid while its log and replica marker keep the revision it was read at. A
   * header rewrite replaces the file, so a changed header always arrives with a changed revision.
   */
  private readonly listed = new Map<string, { readonly revision: PersistenceRevision; readonly artifact: ListedArtifact }>()
  /** The log path each listed or looked-up session was last read at, so {@link snapshot} reads one directory. */
  private readonly listedPaths = new Map<SessionId, string>()
  /** The listing in flight, shared by its callers; see `listArtifacts`. */
  private listing: Promise<ListedArtifact[]> | undefined
  /** Whether a complete listing of this run has filled {@link listed}, so header listings may answer from it. */
  private headersListed = false
  /**
   * The session directories each project directory held when it was last read, with the modification time it had
   * just before that read. Adding or removing a session directory changes that time.
   */
  private readonly projectSessionDirs = new Map<string, { readonly mtimeNs: bigint; readonly dirs: readonly string[] }>()
  /**
   * Session directories whose header a header listing reads again: those this backend wrote a log or replica marker
   * in, counted so a write during a read is not lost, and those that held no readable log when last read.
   */
  private readonly unsettledDirs = new Map<string, number>()
  /** The header listing in flight, shared by its callers. */
  private headerListing: Promise<ListedArtifact[]> | undefined
  /** The one listing queued behind {@link listing} for callers that arrived while it ran. */
  private listingAfter: Promise<ListedArtifact[]> | undefined
  /** The project-entry listing in flight, shared by concurrent lookups; see `listProjectEntries`. */
  private projectEntries: Promise<ReadonlyMap<string, readonly string[]>> | undefined
  /** The one project-entry listing queued behind {@link projectEntries}. */
  private projectEntriesAfter: Promise<ReadonlyMap<string, readonly string[]>> | undefined
  /** Whether {@link listed} was filled from the saved listing index of an earlier run. */
  private listingIndexLoaded = false
  /** Whether {@link listed} changed since it was last saved. */
  private listingIndexDirty = false
  /** The index writes queued so far, one at a time; awaited when the provider stops. */
  private listingIndexSave: Promise<void> | undefined

  constructor(ctx: Context, public config: Config) {
    super(ctx)
    // Resolve once so later process.cwd() changes cannot split one backend across roots.
    this.root = resolve(config.root)
    // Programmatic wrappers may construct the backend without Schemastery normalization.
    const preparedSessionCacheSize = config.preparedSessionCacheSize
      ?? DEFAULT_PREPARED_SESSION_CACHE_SIZE
    const writeBatchMaxDelayMs = config.writeBatchMaxDelayMs
      ?? DEFAULT_WRITE_BATCH_MAX_DELAY_MS
    this.packChunks = config.packChunks ?? DEFAULT_PACK_CHUNKS
    this.compression = config.compression ?? DEFAULT_COMPRESSION
    this.consolidateAfterSmallFrames = config.consolidateAfterSmallFrames ?? DEFAULT_CONSOLIDATE_AFTER_SMALL_FRAMES
    if (!Number.isSafeInteger(this.consolidateAfterSmallFrames) || this.consolidateAfterSmallFrames < 0) {
      throw new Error('session-persistence-jsonl: consolidateAfterSmallFrames must be a non-negative integer')
    }
    ctx.effect(() => () => { this.closed = true }, 'session-persistence-jsonl: stop consolidation')
    // The index write in flight finishes before the provider is gone, so nothing writes into a root its owner removed.
    ctx.effect(() => async () => { await this.listingIndexSave }, 'session-persistence-jsonl: listing index')
    this.assertUsableRoot()
    this.coordinator = new PersistenceCoordinator<JsonlTornMarker>(this.ctx, this, {
      preparedSessionCacheSize,
      writeBatchMaxDelayMs,
    })
  }

  // Each backend keeps the typed service API beside its storage hooks;
  // extracting these trivial forwards would add an inheritance layer.
  /* jscpd:ignore-start */
  // --- SessionPersistence service API (delegated to the coordinator) ---

  /** @inheritdoc */
  async acquireWriter(id: SessionId): Promise<() => void> {
    const release = await this.writerGate(id, () => acquireSessionWriter(this.root, id))
    return () => {
      release()
      // A released writer means the session went idle here; its log has stopped growing for now.
      this.scheduleConsolidation([id])
    }
  }

  /** Resolve the absolute target path without touching the filesystem. */
  locate(meta: SessionHeader): SessionLocation {
    return { kind: 'jsonl', path: logPath(this.root, meta.cwd, meta.id, this.compression) }
  }

  create(meta: SessionHeader, inheritedEventCount?: SessionLogOffset): Promise<void> {
    return this.coordinator.create(meta, inheritedEventCount)
  }

  override ensureMaterialized(session: Session): Promise<void> {
    return this.coordinator.ensureMaterialized(session)
  }

  append(id: SessionId, events: readonly SessionEvent[]): Promise<void> {
    return this.coordinator.append(id, events)
  }

  override prepare(id: SessionId, signal?: AbortSignal): Promise<SessionPreparation> {
    return this.coordinator.prepare(id, signal)
  }

  load(id: SessionId): Promise<SessionInspection> {
    return this.coordinator.load(id)
  }

  inspect(id: SessionId, signal?: AbortSignal): Promise<SessionInspection> {
    return this.coordinator.inspect(id, signal)
  }

  override borrowSession(id: SessionId, signal?: AbortSignal): Promise<BorrowedSessionSource> {
    return this.coordinator.borrowSession(id, signal)
  }

  override delete(id: SessionId): Promise<boolean> {
    return this.coordinator.delete(id)
  }

  // JSONL is sequential media: no loadStoredFrom hook, so the coordinator
  // parses the stored prefix (both encodings) and skips forward to fromSeq.
  readFrom(id: SessionId, fromSeq: SessionLogOffset, signal?: AbortSignal): Promise<SessionEventSuffix> {
    return this.coordinator.readFrom(id, fromSeq, signal)
  }

  // One method serves both public `list` and the backend hook; delegating it to
  // the coordinator would call this hook recursively.

  /* jscpd:ignore-end */

  /** @inheritdoc */
  override setReplica(id: SessionId, replica: boolean): Promise<void> {
    return this.coordinator.setReplica(id, replica)
  }

  /** @inheritdoc */
  async setStoredReplica(id: SessionId, replica: boolean): Promise<void> {
    const path = await this.findLog(id)
    if (path === undefined) throw new Error(`session "${id}" has no stored log`)
    await this.writeReplica(path, replica)
  }

  private async writeReplica(path: string, replica: boolean): Promise<void> {
    const target = join(dirname(path), REPLICA_MARKER)
    const tmp = await this.writeSyncedTempFile(target, JSON.stringify(replica) + '\n')
    try {
      if (process.platform === 'win32') {
        await replaceFileWin32(tmp, target)
      } else {
        await rename(tmp, target)
        await this.syncDirPosix(dirname(path))
      }
    } finally {
      await rm(tmp, { force: true })
      this.markSessionDirWritten(dirname(path))
    }
  }

  private async replicaMeta(path: string, meta: SessionHeader): Promise<SessionHeader> {
    let value: unknown
    try {
      value = JSON.parse(await readFile(join(dirname(path), REPLICA_MARKER), 'utf8'))
    } catch (error) {
      if (isENOENT(error)) return meta
      throw error
    }
    if (typeof value !== 'boolean') throw new Error(`invalid replica marker for session "${meta.id}"`)
    const { replica: _replica, ...header } = meta
    return value ? { ...header, replica: true } : header
  }

  private async replicaRevision(path: string, revision: PersistenceRevision): Promise<PersistenceRevision> {
    try {
      const marker = await stat(join(dirname(path), REPLICA_MARKER), { bigint: true })
      return SessionPersistenceRevision(`${revision}:replica:${fileRevision(marker)}`)
    } catch (error) {
      if (isENOENT(error)) return revision
      throw error
    }
  }

  // --- PersistenceBackend hooks (the file-bytes storage primitives) ---

  /** Read a stored prefix by id across all project directories when cwd is unknown. */
  async loadStored(id: SessionId, signal?: AbortSignal): Promise<StoredPrefix<JsonlTornMarker> | undefined> {
    signal?.throwIfAborted()
    await this.ensureRootEncoding()
    signal?.throwIfAborted()
    const path = await this.findLog(id, signal)
    if (path === undefined) return undefined
    return this.readPrefix(path, id, signal)
  }

  /**
   * Read one log's stat-derived revision without loading its event bytes.
   * Resolving an id with unknown cwd still scans the project directories.
   */
  async readStoredRevision(id: SessionId, signal?: AbortSignal): Promise<PersistenceRevision | undefined> {
    signal?.throwIfAborted()
    await this.ensureRootEncoding()
    signal?.throwIfAborted()
    const path = await this.findLog(id, signal)
    if (path === undefined) return undefined
    try {
      const identity = await stat(path, { bigint: true })
      signal?.throwIfAborted()
      return await this.replicaRevision(path, fileRevision(identity))
    } catch (error: unknown) {
      signal?.throwIfAborted()
      if (isENOENT(error)) return undefined
      throw error
    }
  }

  /**
   * Read a session's stored artifact text verbatim: the durable file bytes
   * decoded from this backend's physical encoding (complete zstd frames
   * concatenated, or UTF-8 plaintext). The content is the exact JSONL text the
   * backend wrote — never a reconstruction from parsed events — so packed-
   * chunk rows, key order, and line breaks survive byte-for-byte. A torn
   * final frame is omitted, matching the committed-prefix semantics of every
   * other read.
   * @param id - the persisted session to read.
   * @param signal - optional cancellation for the stat/read/decode work.
   * @returns the raw artifact text plus the header parsed from its own first
   * line, or `undefined` when the session has no stored artifact.
   */
  override async readRaw(id: SessionId, signal?: AbortSignal): Promise<SessionRawArtifact | undefined> {
    signal?.throwIfAborted()
    await this.ensureRootEncoding()
    signal?.throwIfAborted()
    const path = await this.findLog(id, signal)
    if (path === undefined) return undefined
    const { buffer } = await this.readStableFile(path, signal)
    let content: string
    if (this.compression === 'zstd') {
      const { frames } = scanZstdFrames(buffer)
      if (frames.length === 0) throw new Error('empty or header-less Zstandard session log')
      const decoder = createZstdFrameDecoder()
      const plaintexts: Buffer[] = []
      // The decoder yields views into a reused buffer; copy each frame's
      // plaintext immediately so a later concat cannot read overwritten memory.
      for (const plaintext of decoder.decode(buffer, frames)) {
        signal?.throwIfAborted()
        plaintexts.push(Buffer.from(plaintext))
      }
      content = Buffer.concat(plaintexts).toString('utf8')
    } else {
      content = buffer.toString('utf8')
    }
    const storage = parseHeader(content.split('\n', 1)[0] as string)
    if (storage === undefined || storage.meta.id !== id) {
      throw new Error(`corrupt session log: invalid header line in "${path}"`)
    }
    // The logical artifact name is `session.jsonl` regardless of the physical
    // encoding suffix (`.jsonl.zstd` marks compression only).
    return { ...storage, filename: 'session.jsonl', content }
  }

  /**
   * Read a file's bytes under a revision-stable loop: a writer appending
   * between stat and readFile would yield a torn physical file, so retry
   * while the stat revision changes.
   * @param path - the artifact file to read.
   * @param signal - optional cancellation for the stat/read work.
   * @returns the stable bytes and the revision that matched both stats.
   */
  private async readStableFile(
    path: string,
    signal?: AbortSignal,
  ): Promise<{ buffer: Buffer; revision: PersistenceRevision }> {
    for (;;) {
      signal?.throwIfAborted()
      const before = fileRevision(await stat(path, { bigint: true }))
      const buffer = await readFile(path, { signal })
      signal?.throwIfAborted()
      const after = fileRevision(await stat(path, { bigint: true }))
      if (before === after) return { buffer, revision: after }
    }
  }

  /**
   * Read a stored prefix and convert torn-tail state to the opaque marker the
   * coordinator can round-trip without knowing the physical encoding.
   */
  private async readPrefix(
    path: string,
    expectedId?: SessionId,
    signal?: AbortSignal,
  ): Promise<StoredPrefix<JsonlTornMarker>> {
    const { buffer, revision } = await this.readStableFile(path, signal)
    let prefix: Omit<StoredPrefix<JsonlTornMarker>, 'revision'>
    try {
      if (this.compression === 'zstd') {
        prefix = await this.readZstdPrefix(buffer, signal)
      } else {
        signal?.throwIfAborted()
        const { meta, inheritedEventCount, events, committedBytes } = scanLog(buffer)
        signal?.throwIfAborted()
        prefix = {
          meta,
          inheritedEventCount,
          events,
          ...committedBytes < buffer.byteLength
            ? { tornMarker: { truncateTo: committedBytes, recoveredEvents: [] } }
            : {},
        }
      }
    } catch (error: unknown) {
      // A parse-time format refusal predates any SessionHeader, so the
      // coordinator's locate-based enrichment cannot run; attach the artifact
      // this read actually refused.
      if (error instanceof SessionFormatUnsupportedError && error.location === undefined) {
        throw new SessionFormatUnsupportedError(`${error.message} (raw log: ${path})`, { kind: 'jsonl', path })
      }
      throw error
    }
    signal?.throwIfAborted()
    await this.assertStoredIdentity(path, prefix.meta, expectedId, signal)
    signal?.throwIfAborted()
    const before = await this.replicaRevision(path, revision)
    const meta = await this.replicaMeta(path, prefix.meta)
    const after = await this.replicaRevision(path, revision)
    if (before !== after) return this.readPrefix(path, expectedId, signal)
    return { ...prefix, meta, revision: after }
  }

  /** Decode complete frames and retain complete JSONL records from a torn final frame. */
  private async readZstdPrefix(
    buffer: Buffer,
    signal?: AbortSignal,
  ): Promise<Omit<StoredPrefix<JsonlTornMarker>, 'revision'>> {
    signal?.throwIfAborted()
    const { frames, tornStart } = scanZstdFrames(buffer)
    signal?.throwIfAborted()
    if (frames.length === 0) throw new Error('empty or header-less Zstandard session log')

    const decoder = createZstdFrameDecoder()
    const slices = new Slices()
    try {
      const decodedFrames = decoder.decode(buffer, frames)
      signal?.throwIfAborted()
      const headerFrame = decodedFrames.next()
      signal?.throwIfAborted()
      /* v8 ignore next -- a non-empty structural frame list makes the decoder yield its first frame or throw. */
      if (headerFrame.done) throw new Error('empty or header-less Zstandard session log')
      assertZstdHeaderFrame(headerFrame.value)
      const scanner = new SessionLogScanner(headerFrame.value)

      for (const plaintext of decodedFrames) {
        for (let start = 0; start < plaintext.length; start += PARSE_STEP_BYTES) {
          signal?.throwIfAborted()
          scanner.write(plaintext.subarray(start, start + PARSE_STEP_BYTES))
          if (slices.due) await slices.pause()
        }
      }
      signal?.throwIfAborted()
      const complete = scanner.checkpoint()
      if (complete.committedBytes !== complete.inputBytes) {
        throw new Error('corrupt Zstandard session log: complete frame contains a torn JSONL record')
      }
      if (tornStart === undefined) {
        const prefix = scanner.finish()
        return {
          meta: prefix.meta,
          inheritedEventCount: prefix.inheritedEventCount,
          events: prefix.events,
        }
      }

      let recoveredPlaintext: Buffer = Buffer.alloc(0)
      try {
        signal?.throwIfAborted()
        recoveredPlaintext = await decompressZstdPrefix(buffer.subarray(tornStart))
      } catch {
        /* v8 ignore next -- decoder failure plus concurrent abort is timing-dependent */
        if (signal?.aborted) signal.throwIfAborted()
        // A structurally incomplete final frame may end before Node's decoder can
        // emit any plaintext; the complete prior frames remain recoverable.
      }
      signal?.throwIfAborted()
      scanner.write(recoveredPlaintext)
      const recoveredPrefix = scanner.finish()
      signal?.throwIfAborted()
      return {
        meta: recoveredPrefix.meta,
        inheritedEventCount: recoveredPrefix.inheritedEventCount,
        events: recoveredPrefix.events,
        tornMarker: {
          truncateTo: tornStart,
          recoveredEvents: recoveredPrefix.events.slice(complete.eventCount),
        },
      }
    } catch (error) {
      /* v8 ignore next -- decoder failure plus concurrent abort is timing-dependent */
      if (signal?.aborted) signal.throwIfAborted()
      throw error
    } finally {
      decoder.close()
    }
  }

  /** Durably append a batch, lazily materializing the file when not yet present. */
  async appendBatch(
    storage: SessionStorageMetadata,
    events: readonly SessionEvent[],
    isMaterialized: boolean,
  ): Promise<void> {
    await this.ensureRootEncoding()
    if (isMaterialized) {
      await this.appendLines(storage.meta, events)
    } else {
      await this.materialize(storage, events)
    }
  }

  /** Remove the session's directory, which holds its log and nothing another session reads. */
  async deleteStored(id: SessionId): Promise<boolean> {
    await this.ensureRootEncoding()
    const path = await this.findLog(id)
    if (path === undefined) return false
    await rm(dirname(path), { recursive: true, force: true })
    this.markSessionDirWritten(dirname(path))
    this.listedPaths.delete(id)
    return true
  }

  /** Materialize a header-only JSONL artifact for an explicitly durable empty session. */
  async materializeHeader(storage: SessionStorageMetadata): Promise<void> {
    await this.materialize(storage, [])
  }

  /**
   * Make a crash repair durable: truncate a torn tail, restore complete events
   * decoded from it, then append synthetic closers. Two fsync'd steps — the seam
   * does not require this to be atomic.
   */
  async commitRepair(
    storage: SessionStorageMetadata,
    tornMarker: JsonlTornMarker | undefined,
    closers: readonly SessionEvent[],
  ): Promise<void> {
    const { meta } = storage
    if (tornMarker !== undefined) await this.repair(meta, tornMarker.truncateTo)
    const repairedEvents = [...(tornMarker?.recoveredEvents ?? []), ...closers]
    if (repairedEvents.length > 0) await this.appendLines(meta, repairedEvents)
    if (tornMarker !== undefined) this.ctx.logger.warn(`${this.name}: session "${meta.id}" recovered from a torn tail; incomplete tail bytes were discarded`)
  }

  /** List valid unique stored sessions' metadata (header line only — no full-log parse). */
  async list(signal?: AbortSignal): Promise<SessionHeader[]> {
    return (await this.listHeaderArtifacts(signal)).map(artifact => artifact.header)
  }

  /**
   * List stored sessions' metadata together with the exact inherited cut of a
   * seeded (fork) Session, which the header line already carries.
   * @param signal - optional cancellation for backend listing work.
   * @returns one entry per materialized session; the cut is present only for a seeded Session.
   */
  override async listWithInheritedCuts(signal?: AbortSignal): Promise<Array<{
    header: SessionHeader
    inheritedEventCount?: SessionLogOffsetType
  }>> {
    return (await this.listHeaderArtifacts(signal)).map(artifact => ({
      header: artifact.header,
      ...artifact.inheritedEventCount === undefined
        ? {}
        : { inheritedEventCount: artifact.inheritedEventCount },
    }))
  }

  /**
   * List metadata plus a stat-derived identity for each append-only log. Each revision is the one the listing read
   * the header at, so a log appended during the listing reports its change at the next observation.
   */
  async listSnapshots(signal?: AbortSignal): Promise<SessionPersistenceSnapshot[]> {
    const artifacts = await this.listArtifacts(signal)
    signal?.throwIfAborted()
    return artifacts.map(artifact => ({ header: artifact.header, revision: artifact.revision }))
  }

  /**
   * Read one session's header and revision from the directory the last listing or lookup found it in, and search
   * the project directories only when that directory no longer holds it.
   * @param id - the session to read.
   * @param signal - optional cancellation for the directory reads.
   * @returns the session's header and revision, or `undefined` when no log of it is stored.
   */
  override async snapshot(id: SessionId, signal?: AbortSignal): Promise<SessionPersistenceSnapshot | undefined> {
    signal?.throwIfAborted()
    await this.ensureRootEncoding()
    signal?.throwIfAborted()
    const known = this.listedPaths.get(id)
    const cached = known === undefined ? undefined : await this.readArtifactHeader(dirname(known), signal)
    if (cached?.header.id === id) return { header: cached.header, revision: cached.revision }
    const path = await this.findLog(id, signal)
    if (path === undefined) return undefined
    const found = await this.readArtifactHeader(dirname(path), signal)
    return found === undefined ? undefined : { header: found.header, revision: found.revision }
  }

  /**
   * List every stored session's header artifact. Callers that ask while a listing runs share one listing that starts
   * after it, so each caller's result is read after its call while a burst of callers costs two listings rather than
   * one each: every listing probes every session directory, and several account mirrors ask at once during startup.
   * @param signal - optional cancellation for this caller's wait; the shared read itself runs to completion.
   * @returns this caller's own copies of the listed artifacts.
   */
  private async listArtifacts(signal?: AbortSignal): Promise<ListedArtifact[]> {
    signal?.throwIfAborted()
    let listing: Promise<ListedArtifact[]>
    if (this.listing === undefined) {
      listing = this.startListing()
    } else {
      this.listingAfter ??= this.listing.then(() => undefined, () => undefined).then(() => {
        this.listingAfter = undefined
        // A caller that arrived after the earlier listing settled already started one that postdates every waiter.
        return this.listing ?? this.startListing()
      })
      listing = this.listingAfter
    }
    const artifacts = await listing
    signal?.throwIfAborted()
    // Callers own the headers they receive.
    return artifacts.map(artifact => ({ ...artifact, header: { ...artifact.header } }))
  }

  /**
   * List every stored session's header without reading a directory that cannot have changed. A header changes only
   * when its log or replica marker is replaced, and a session appears or disappears only with its directory, so
   * after one complete listing this reads the root, takes each project directory's modification time, and reads
   * again only the project directories whose time moved and the session directories in {@link unsettledDirs}.
   * A session directory another process rewrote in place keeps its earlier header until the next complete listing,
   * which every {@link listSnapshots} call is. The revisions carried are those of each header's last read.
   * @param signal - optional cancellation for this caller's wait; the shared read itself runs to completion.
   * @returns this caller's own copies of the listed artifacts.
   */
  private async listHeaderArtifacts(signal?: AbortSignal): Promise<ListedArtifact[]> {
    if (!this.headersListed) return this.listArtifacts(signal)
    signal?.throwIfAborted()
    const listing = this.headerListing ?? this.readHeaderArtifacts().finally(() => {
      if (this.headerListing === listing) this.headerListing = undefined
    })
    this.headerListing = listing
    const artifacts = await listing
    signal?.throwIfAborted()
    // Callers own the headers they receive.
    return artifacts.map(artifact => ({ ...artifact, header: { ...artifact.header } }))
  }

  private async readHeaderArtifacts(): Promise<ListedArtifact[]> {
    const own = unwrapped(this)
    const logName = `session${logSuffix(own.compression)}`
    const projects = await this.listProjectDirs()
    const known = new Set(projects)
    for (const project of own.projectSessionDirs.keys()) {
      if (!known.has(project)) own.projectSessionDirs.delete(project)
    }
    const dirs = (await mapConcurrent(projects, LIST_READ_CONCURRENCY, project => own.sessionDirsOf(project))).flat()
    const read = await mapConcurrent(dirs, LIST_READ_CONCURRENCY, async (dir) => {
      const cached = own.unsettledDirs.has(dir) ? undefined : own.listed.get(join(dir, logName))
      if (cached !== undefined) return cached.artifact
      const writes = own.unsettledDirs.get(dir)
      const artifact = await own.listedArtifactHeader(dir)
      // A directory with no readable log is read again: its log may be published without the project changing.
      if (artifact === undefined) own.unsettledDirs.set(dir, writes ?? 0)
      else if (own.unsettledDirs.get(dir) === writes) own.unsettledDirs.delete(dir)
      return artifact
    })
    const listedDirs = new Set(dirs)
    for (const dir of own.unsettledDirs.keys()) {
      if (!listedDirs.has(dir)) own.unsettledDirs.delete(dir)
    }
    return this.collectListed(read)
  }

  /**
   * The session directories of one project directory, read again only when its modification time moved since the
   * last read or lies within {@link PROJECT_MTIME_SETTLE_MS} of now, when a second change could carry the same time.
   * @param project - the project directory.
   * @returns the session directories it holds.
   */
  private async sessionDirsOf(project: string): Promise<readonly string[]> {
    const before = await stat(project, { bigint: true }).catch((error: unknown) => {
      // A project directory removed since the root was read holds no sessions.
      if (isENOENT(error)) return undefined
      throw error
    })
    if (before === undefined) {
      this.projectSessionDirs.delete(project)
      return []
    }
    const held = this.projectSessionDirs.get(project)
    if (held?.mtimeNs === before.mtimeNs) return held.dirs
    const dirs = await this.listSessionDirs(project).catch((error: unknown) => {
      if (isENOENT(error)) return []
      throw error
    })
    const settled = Date.now() - Number(before.mtimeNs / 1_000_000n) > PROJECT_MTIME_SETTLE_MS
    if (settled) this.projectSessionDirs.set(project, { mtimeNs: before.mtimeNs, dirs })
    else this.projectSessionDirs.delete(project)
    return dirs
  }

  /**
   * Record that this backend replaced or removed a log or replica marker in a session directory, so header
   * listings read the directory and its project directory again.
   * @param dir - the session directory.
   */
  private markSessionDirWritten(dir: string): void {
    this.unsettledDirs.set(dir, (this.unsettledDirs.get(dir) ?? 0) + 1)
    this.projectSessionDirs.delete(dirname(dir))
  }

  private startListing(): Promise<ListedArtifact[]> {
    const listing = this.readArtifacts().finally(() => {
      if (this.listing === listing) this.listing = undefined
    })
    this.listing = listing
    return listing
  }

  private async readArtifacts(): Promise<ListedArtifact[]> {
    let resolveEncoding: (() => void) | undefined
    let rejectEncoding: ((error: unknown) => void) | undefined
    let encodingPromise: Promise<void> | undefined
    if (this.rootEncodingCheck !== undefined) {
      await this.ensureRootEncoding()
    } else {
      encodingPromise = new Promise<void>((resolve, reject) => {
        resolveEncoding = resolve
        rejectEncoding = reject
      })
      encodingPromise.catch(() => undefined)
      this.rootEncodingCheck = encodingPromise
    }
    let read: (ListedArtifact | undefined)[]
    try {
      await this.loadListingIndex()
      // Collect every session directory first, then read them concurrently: the
      // per-directory work is three independent I/O waits (two existence probes
      // and a bounded header read), and doing them one directory at a time made
      // listing latency the sum of every session's I/O rather than its slowest.
      const projects = await this.listProjectDirs()
      const dirs = (await mapConcurrent(
        projects,
        LIST_READ_CONCURRENCY,
        project => this.listSessionDirs(project),
      )).flat()
      const own = unwrapped(this)
      read = await mapConcurrent(
        dirs,
        LIST_READ_CONCURRENCY,
        dir => own.listedArtifactHeader(dir),
      )
      resolveEncoding?.()
    } catch (error) {
      if (encodingPromise !== undefined && this.rootEncodingCheck === encodingPromise) {
        this.rootEncodingCheck = undefined
      }
      rejectEncoding?.(error)
      throw error
    }
    const artifacts = this.collectListed(read)
    this.headersListed = true
    return artifacts
  }

  /**
   * Turn one listing's directory reads into its result: forget the headers of logs no longer present, reject a
   * session id stored twice, and queue the consolidation check and the index save.
   * @param read - each session directory's artifact, in directory order; `undefined` where it holds no log.
   * @returns the listed artifacts.
   */
  private collectListed(read: readonly (ListedArtifact | undefined)[]): ListedArtifact[] {
    const artifacts: ListedArtifact[] = []
    const ids = new Set<SessionId>()
    const present = new Set(read.flatMap(artifact => artifact === undefined ? [] : [artifact.path]))
    for (const [path, entry] of this.listed) {
      if (present.has(path)) continue
      this.listed.delete(path)
      this.listingIndexDirty = true
      if (this.listedPaths.get(entry.artifact.header.id) === path) this.listedPaths.delete(entry.artifact.header.id)
    }
    // Ordering and duplicate detection stay sequential over the directory
    // order, so the result is identical to reading them one at a time.
    for (const artifact of read) {
      if (artifact === undefined) continue
      if (ids.has(artifact.header.id)) {
        throw new Error(`duplicate JSONL session id "${artifact.header.id}" appears in multiple project directories`)
      }
      ids.add(artifact.header.id)
      artifacts.push(artifact)
    }
    void this.startConsolidationSweep(artifacts).catch((error: unknown) => {
      this.ctx.logger.warn(`${this.name}: checking the listed logs for consolidation failed; the next start checks them again: ${String(error)}`)
    })
    if (this.listingIndexDirty && !this.closed) {
      this.listingIndexSave = (this.listingIndexSave ?? Promise.resolve()).then(() => this.saveListingIndex())
    }
    return artifacts
  }

  /**
   * Fill {@link listed} once from the index the previous run saved, so the first listing of a run reads the header
   * of only the logs that changed since. An entry is used exactly as an in-memory one is: while its log and replica
   * marker keep the revision it was read at. A missing or unreadable index means every header is read, as before.
   */
  private async loadListingIndex(): Promise<void> {
    if (this.listingIndexLoaded) return
    this.listingIndexLoaded = true
    let raw: string
    try {
      raw = await readFile(join(this.root, LISTING_INDEX), 'utf8')
    } catch {
      // ENOENT on a root no run listed yet; any other read failure also falls back to reading the headers.
      return
    }
    try {
      const parsed = JSON.parse(raw) as { version?: unknown; compression?: unknown; entries?: unknown }
      if (parsed.version !== LISTING_INDEX_VERSION || parsed.compression !== this.compression || !Array.isArray(parsed.entries)) return
      for (const entry of parsed.entries as ListedArtifact[]) {
        if (typeof entry.path !== 'string' || typeof entry.revision !== 'string' || typeof entry.header !== 'object') continue
        if (!this.listed.has(entry.path)) this.listed.set(entry.path, { revision: entry.revision, artifact: entry })
      }
    } catch {
      // A torn index from an interrupted write: the headers are read and the index is written again.
    }
  }

  /** Save {@link listed} for the next run; a failed write only costs that run its header reads. */
  private async saveListingIndex(): Promise<void> {
    if (this.closed || !this.listingIndexDirty) return
    this.listingIndexDirty = false
    const file = join(this.root, LISTING_INDEX)
    const temporary = `${file}.${String(process.pid)}.tmp`
    const entries = [...this.listed.values()].map(entry => entry.artifact)
    try {
      const body = JSON.stringify({ version: LISTING_INDEX_VERSION, compression: this.compression, entries })
      await writeFile(temporary, body, { mode: 0o600 })
      await rename(temporary, file)
    } catch {
      // A read-only or full root: the listing still works from memory.
      this.listingIndexDirty = true
      await rm(temporary, { force: true }).catch(() => undefined)
    }
  }

  /**
   * Check every listed log once per root: logs written before consolidation existed, or by a process that exited
   * before its writers were released, are otherwise never checked. The root marker is written after the queue drains.
   * @param artifacts - the logs the first listing found.
   */
  private async startConsolidationSweep(artifacts: readonly ListedArtifact[]): Promise<void> {
    if (this.sweepStarted || !this.consolidates()) return
    this.sweepStarted = true
    const marker = join(this.root, CONSOLIDATION_SWEEP_MARKER)
    if (await this.exists(marker)) return
    this.scheduleConsolidation(artifacts.map(artifact => artifact.header.id))
    await this.consolidationWorker
    if (this.closed) return
    try {
      await writeFile(marker, `${new Date().toISOString()}\n`, { mode: 0o600 })
    } catch (error) {
      this.ctx.logger.warn(`${this.name}: could not record the consolidation sweep; the next start checks every log again: ${String(error)}`)
    }
  }

  private consolidates(): boolean {
    return this.compression === 'zstd' && this.consolidateAfterSmallFrames > 0
  }

  /**
   * Queue sessions for a consolidation check; one worker checks them in order, one session at a time.
   * @param ids - sessions whose logs may have grown.
   */
  private scheduleConsolidation(ids: readonly SessionId[]): void {
    if (!this.consolidates() || this.closed) return
    for (const id of ids) this.consolidationQueue.add(id)
    this.consolidationWorker ??= (async () => {
      try {
        for (const id of this.consolidationQueue) {
          this.consolidationQueue.delete(id)
          if (this.closed) return
          try {
            await this.consolidate(id)
          } catch (error) {
            this.ctx.logger.warn(`${this.name}: session "${id}" was not consolidated; its log is unchanged: ${String(error)}`)
          }
          await scheduler.yield()
        }
      } finally {
        this.consolidationWorker = undefined
      }
    })()
  }

  /**
   * Run one writer acquisition or consolidation swap after the earlier ones for the same session in this process.
   * @param id - the session.
   * @param operation - the acquisition or swap.
   * @returns the operation's result.
   */
  private writerGate<T>(id: SessionId, operation: () => Promise<T>): Promise<T> {
    const prior = this.writerGates.get(id) ?? Promise.resolve()
    const next = prior.then(operation)
    const tail = next.then(() => undefined, () => undefined)
    this.writerGates.set(id, tail)
    void tail.then(() => { if (this.writerGates.get(id) === tail) this.writerGates.delete(id) })
    return next
  }

  /**
   * Rewrite one session's log with its small append frames merged. Reading, merging, verifying, and writing the
   * replacement happen without the writer lock, so most checks never touch it; only the swap takes the session's
   * writer lock, for the time of a stat and a rename, and happens only when the log is unchanged since it was read.
   * A session another owner holds at that moment is skipped. The replacement decodes to exactly the original lines.
   * @param id - the session to check.
   */
  private async consolidate(id: SessionId): Promise<void> {
    const path = await this.findLog(id)
    if (path === undefined) return
    const before = await stat(path, { bigint: true })
    const consolidated = await consolidateZstdLog(await readFile(path), this.consolidateAfterSmallFrames)
    if (consolidated === undefined || this.closed) return
    const tmp = await this.writeSyncedTempFile(path, consolidated)
    try {
      await this.writerGate(id, async () => {
        let release: () => void
        try {
          release = await acquireSessionWriter(this.root, id)
        } catch (error) {
          if (error instanceof SessionPersistenceBusyError) return
          throw error
        }
        try {
          const now = await stat(path, { bigint: true })
          if (now.ino !== before.ino || now.size !== before.size || now.mtimeNs !== before.mtimeNs) return
          if (process.platform === 'win32') {
            await replaceFileWin32(tmp, path)
          } else {
            await rename(tmp, path)
            await this.syncDirPosix(dirname(path))
          }
        } finally {
          release()
        }
      })
    } finally {
      await rm(tmp, { force: true })
    }
  }

  /**
   * Read one session directory's header artifact for a listing.
   * @param dir - the session directory to inspect.
   * @returns the artifact, or `undefined` when the directory holds no readable session log or one whose header is
   * corrupt; a corrupt header is reported and reading that session by id still fails with the cause.
   * @throws when the directory holds a log in the opposite encoding.
   */
  private async listedArtifactHeader(dir: string): Promise<ListedArtifact | undefined> {
    try {
      return await this.readArtifactHeader(dir)
    } catch (error) {
      if (!(error instanceof CorruptSessionHeaderError)) throw error
      this.ctx.logger.warn(`${this.name}: the session log in "${dir}" is left out of the session list: ${error.message}`)
      return undefined
    }
  }

  /**
   * Read one session directory's header artifact.
   * @param dir - the session directory to inspect.
   * @param signal - optional cancellation for the probes and header read.
   * @returns the artifact, or `undefined` when the directory holds no readable
   * session log (absent, empty, half-written, or not a header line).
   * @throws when the directory holds a log in the opposite encoding.
   */
  private async readArtifactHeader(dir: string, signal?: AbortSignal): Promise<ListedArtifact | undefined> {
    const own = unwrapped(this)
    signal?.throwIfAborted()
    const logName = `session${logSuffix(own.compression)}`
    const oppositeName = `session${logSuffix(own.oppositeCompression())}`
    const path = join(dir, logName)
    // One directory read answers which of the log, the opposite encoding's log, and the replica marker exist, so
    // listing a session costs no failed open or stat of a file that is absent.
    const names = await own.sessionDirNames(dir)
    signal?.throwIfAborted()
    if (names === undefined) return undefined
    if (names.includes(oppositeName)) throw own.encodingMismatch(join(dir, oppositeName))
    if (!names.includes(logName)) return undefined
    const identity = await stat(path, { bigint: true }).catch((error: unknown) => {
      // A log removed since the directory read means the directory holds no session.
      if (isENOENT(error)) return undefined
      throw error
    })
    signal?.throwIfAborted()
    if (identity === undefined) return undefined
    const revision = names.includes(REPLICA_MARKER)
      ? await own.replicaRevision(path, fileRevision(identity))
      : fileRevision(identity)
    const cached = own.listed.get(path)
    // Callers own the header they receive, so a cache hit hands out a copy.
    if (cached?.revision === revision) {
      own.listedPaths.set(cached.artifact.header.id, path)
      return { ...cached.artifact, header: { ...cached.artifact.header } }
    }
    // Read only headers so listing scales with session count, not log size.
    const first = own.compression === 'zstd'
      ? await own.readFirstZstdLine(path, signal)
      : await own.readFirstLine(path, signal)
    signal?.throwIfAborted()
    if (first === undefined) return undefined // empty/half-written file
    const parsed = parseHeader(first)
    if (parsed === undefined) return undefined // not a session header
    const meta = await own.replicaMeta(path, parsed.meta)
    await own.assertStoredIdentity(path, meta, undefined, signal)
    signal?.throwIfAborted()
    // The inherited cut rides along: it was parsed from the header line the
    // listing already read, so carrying it costs nothing, and a consumer
    // addressing a seeded Session's projection-cache row cannot reconstruct
    // it from the header alone.
    const artifact: ListedArtifact = {
      header: meta,
      path,
      ...meta.isSeeded ? { inheritedEventCount: parsed.inheritedEventCount } : {},
      revision,
    }
    own.listed.set(path, { revision, artifact: { ...artifact, header: { ...meta } } })
    own.listingIndexDirty = true
    own.listedPaths.set(meta.id, path)
    return artifact
  }

  // --- materialization / append / repair (file mechanics) ---

  /** Atomically write the header line + first batch (temp-write, fsync, publish). */
  private async materialize(storage: SessionStorageMetadata, events: readonly SessionEvent[]): Promise<void> {
    const { meta } = storage
    const project = projectDir(this.root, meta.cwd)
    const dir = sessionDir(this.root, meta.cwd, meta.id)
    const finalPath = logPath(this.root, meta.cwd, meta.id, this.compression)
    await this.rejectOppositeArtifact(meta.cwd, meta.id)
    const content = await this.encodeMaterialization(storage, events)
    // Marked before the write as well: a listing that reads the directory meanwhile reads it again afterwards.
    this.markSessionDirWritten(dir)
    /* v8 ignore next -- native Windows coverage exercises this platform dispatch; Linux covers the POSIX peer */
    if (process.platform === 'win32') {
      await this.materializeWin32(project, dir, finalPath, meta.id, content, meta.replica === true)
    } else {
      await this.materializePosix(project, dir, finalPath, meta.id, content, meta.replica === true)
    }
    this.markSessionDirWritten(dir)
    this.listedPaths.set(meta.id, finalPath)
  }

  /* v8 ignore start -- Windows uses the Win32 durable-publish path; POSIX coverage exercises this peer. */
  private async materializePosix(
    project: string,
    dir: string,
    finalPath: string,
    id: SessionId,
    content: Buffer | string,
    replica: boolean,
  ): Promise<void> {
    await mkdir(this.root, { recursive: true, mode: 0o700 })
    await this.syncDirPosix(dirname(this.root))
    await mkdir(project, { recursive: true, mode: 0o700 })
    await this.syncDirPosix(this.root)
    await mkdir(dir, { recursive: true, mode: 0o700 })
    await this.syncDirPosix(project)
    await this.rejectExistingLog(finalPath, id)
    await this.writeReplica(finalPath, replica)
    const tmp = await this.writeSyncedTempFile(finalPath, content)
    // Publish via link()+unlink(), NOT rename(): link fails with EEXIST if the
    // final path already exists, so two processes materializing the same id
    // concurrently cannot clobber each other. rename() would silently overwrite.
    let linked = false
    try {
      await link(tmp, finalPath)
      linked = true
    } finally {
      // Remove an unpublished temp on failure. After publication, defer cleanup
      // until the directory entry is durable so cleanup cannot reject a live log.
      /* v8 ignore next -- link failure is the TOCTOU/IO race guarded above; not reachable in test */
      if (!linked) await rm(tmp, { force: true })
    }
    // link() succeeded — the log is published. fsync the directory so the new
    // entry survives a power loss: the new link is not crash-durable until the
    // parent directory's metadata is synced.
    await this.syncDirPosix(dir)
    // Best-effort temp cleanup: the log is already published and durable, so a
    // failure to remove the redundant temp hard link must NOT reject the
    // append. Swallow only the rm failure; nothing else of consequence runs here.
    try {
      await rm(tmp, { force: true })
    } catch {
      /* v8 ignore next -- redundant temp link; publish already durable, rm failure is an unreachable IO edge */
    }
  }
  /* v8 ignore stop */

  /* v8 ignore start -- native Windows coverage exercises this integration path */
  private async materializeWin32(
    project: string,
    dir: string,
    finalPath: string,
    id: SessionId,
    content: Buffer | string,
    replica: boolean,
  ): Promise<void> {
    await ensureDurableDirectoryWin32(this.root)
    await ensureDurableDirectoryWin32(project)
    await ensureDurableDirectoryWin32(dir)
    await this.rejectExistingLog(finalPath, id)
    await this.writeReplica(finalPath, replica)
    const tmp = await this.writeSyncedTempFile(finalPath, content)
    try {
      await publishNewFileWin32(tmp, finalPath)
    } catch (error) {
      await rm(tmp, { force: true })
      throw error
    }
  }
  /* v8 ignore stop */

  private async rejectExistingLog(finalPath: string, id: SessionId): Promise<void> {
    // Never publish over an existing committed log: materialize is the first
    // write of a session the backend believes is new. A file here means a
    // different session shares this id on disk — reject loudly. (createCore
    // already guards the create path, so this is unreachable-in-practice TOCTOU
    // defense.)
    /* v8 ignore next 3 -- createCore guards collisions before materialize; this is a TOCTOU backstop */
    if (await this.exists(finalPath)) {
      throw new Error(`refusing to materialize "${id}": a log already exists on disk (load/resume it instead)`)
    }
  }

  private async writeSyncedTempFile(finalPath: string, content: Buffer | string): Promise<string> {
    const tmp = `${finalPath}.${randomBytes(6).toString('hex')}.tmp`
    const handle = await open(tmp, 'wx', 0o600)
    try {
      await handle.writeFile(content)
      await handle.sync()
    } finally {
      await handle.close()
    }
    return tmp
  }

  /** Encode the header and first batch without combining their frame boundaries. */
  private async encodeMaterialization(
    storage: SessionStorageMetadata,
    events: readonly SessionEvent[],
  ): Promise<Buffer | string> {
    const { replica: _replica, ...meta } = storage.meta
    const header = JSON.stringify(toHeaderLine(meta, storage.inheritedEventCount)) + '\n'
    if (events.length === 0) {
      return this.compression === 'none' ? header : compressZstdFrame(header)
    }
    const body = eventLines(events, this.packChunks) + '\n'
    if (this.compression === 'none') return header + body
    const headerFrame = await compressZstdFrame(header)
    const eventFrame = await compressZstdFrame(body)
    return Buffer.concat([headerFrame, eventFrame])
  }

  /** Encode one durable append batch in the configured physical representation. */
  private async encodeEventBatch(events: readonly SessionEvent[]): Promise<Buffer | string> {
    const body = eventLines(events, this.packChunks) + '\n'
    return this.compression === 'zstd' ? compressZstdFrame(body) : body
  }

  /** fsync a POSIX directory so a just-created/renamed entry is crash-durable. */
  /* v8 ignore start -- Windows uses write-through namespace operations; POSIX coverage exercises directory fsync. */
  private async syncDirPosix(dir: string): Promise<void> {
    const handle = await open(dir, 'r')
    try {
      await handle.sync()
    } finally {
      await handle.close()
    }
  }
  /* v8 ignore stop */

  /**
   * Append and fsync event lines. On a partial write or sync failure, restore the
   * previous size before rethrowing because the unchanged cursor will retry the
   * batch; leaving partial bytes would create duplicate sequence numbers.
   */
  private async appendLines(meta: SessionHeader, events: readonly SessionEvent[]): Promise<void> {
    const content = await this.encodeEventBatch(events)
    const path = logPath(this.root, meta.cwd, meta.id, this.compression)
    const handle = await open(path, 'a')
    let closed = false
    const closeAppendHandle = async (): Promise<void> => {
      if (closed) return
      closed = true
      await handle.close()
    }

    try {
      const { size: before } = await handle.stat()
      try {
        await handle.writeFile(content)
        await handle.sync()
      } catch (error) {
        try {
          await closeAppendHandle()
          await this.rollbackAppend(path, before)
        } catch (rollbackError) {
          throw new AggregateError([error, rollbackError], `failed to roll back append to "${path}"`)
        }
        throw error
      }
    } finally {
      await closeAppendHandle()
    }
  }

  private async rollbackAppend(path: string, size: number): Promise<void> {
    const handle = await open(path, 'r+')
    try {
      await handle.truncate(size)
      await handle.sync()
    } finally {
      await handle.close()
    }
  }

  /** Truncate the log file to `offset` bytes and fsync (discard the crash tail). */
  private async repair(meta: SessionHeader, offset: number): Promise<void> {
    const path = logPath(this.root, meta.cwd, meta.id, this.compression)
    await truncate(path, offset)
    const handle = await open(path, 'r+')
    try {
      await handle.sync()
    } finally {
      await handle.close()
    }
  }

  // --- discovery helpers ---

  /**
   * Read the first newline-terminated line of a file without loading the whole
   * file. Returns undefined if the file is empty or has no complete first line.
   * Reads in bounded chunks so a huge log costs only the header read.
   */
  private async readFirstLine(path: string, signal?: AbortSignal): Promise<string | undefined> {
    signal?.throwIfAborted()
    const handle = await open(path, 'r')
    try {
      signal?.throwIfAborted()
      const chunks: Buffer[] = []
      const buf = Buffer.alloc(8192)
      for (;;) {
        signal?.throwIfAborted()
        const { bytesRead } = await handle.read(buf, 0, buf.length, null)
        signal?.throwIfAborted()
        if (bytesRead === 0) return undefined // EOF with no newline → no complete line
        const slice = buf.subarray(0, bytesRead)
        const nl = slice.indexOf(0x0a)
        if (nl !== -1) {
          chunks.push(slice.subarray(0, nl))
          signal?.throwIfAborted()
          return Buffer.concat(chunks).toString('utf8')
        }
        chunks.push(Buffer.from(slice))
      }
    } finally {
      await handle.close()
    }
  }

  /** Read and validate only the independently compressed header frame. */
  private async readFirstZstdLine(path: string, signal?: AbortSignal): Promise<string | undefined> {
    signal?.throwIfAborted()
    const handle = await open(path, 'r')
    try {
      signal?.throwIfAborted()
      let content = Buffer.alloc(0)
      const chunk = Buffer.alloc(8192)
      for (;;) {
        signal?.throwIfAborted()
        const { bytesRead } = await handle.read(chunk, 0, chunk.length, null)
        signal?.throwIfAborted()
        if (bytesRead === 0) return undefined
        signal?.throwIfAborted()
        content = Buffer.concat([content, chunk.subarray(0, bytesRead)])
        signal?.throwIfAborted()
        const first = scanZstdFrames(content, 1).frames[0]
        signal?.throwIfAborted()
        if (first === undefined) continue
        let plaintext: Buffer
        try {
          signal?.throwIfAborted()
          plaintext = await decompressZstdFrame(content.subarray(first.start, first.end))
        } catch (error) {
          /* v8 ignore next -- decoder failure plus concurrent abort is timing-dependent */
          if (signal?.aborted) signal.throwIfAborted()
          throw new CorruptSessionHeaderError('corrupt Zstandard session log: header frame failed validation', { cause: error })
        }
        signal?.throwIfAborted()
        assertZstdHeaderFrame(plaintext)
        return plaintext.subarray(0, -1).toString('utf8')
      }
    } finally {
      await handle.close()
    }
  }

  /** Find the unique physical log for an id across every project directory. */
  private async findLog(id: SessionId, signal?: AbortSignal): Promise<string | undefined> {
    const cached = this.listedPaths.get(id)
    if (cached !== undefined) {
      try {
        await stat(cached)
        return cached
      } catch {
        // The cached path moved or was removed; fall through to the full scan.
        this.listedPaths.delete(id)
      }
    }
    const oppositeName = `session${logSuffix(this.oppositeCompression())}`
    const logName = `session${logSuffix(this.compression)}`
    const projects = await this.projectsNaming(id, await this.listProjectDirs(signal))
    signal?.throwIfAborted()
    const found = await mapConcurrent(projects, LIST_READ_CONCURRENCY, async (project) => {
      signal?.throwIfAborted()
      await this.rejectLegacyFlatArtifact(project, id, signal)
      signal?.throwIfAborted()
      const dir = join(project, encodeSegment(id))
      const names = await this.sessionDirNames(dir)
      signal?.throwIfAborted()
      if (names === undefined) return undefined
      if (names.includes(oppositeName)) throw this.encodingMismatch(join(dir, oppositeName))
      return names.includes(logName) ? join(dir, logName) : undefined
    })
    const matches = found.filter((path): path is string => path !== undefined)
    if (matches.length > 1) {
      throw new Error(`duplicate JSONL session id "${id}" appears in multiple project directories`)
    }
    signal?.throwIfAborted()
    if (matches[0] !== undefined) this.listedPaths.set(id, matches[0])
    return matches[0]
  }

  /**
   * The project directories that may hold a session: those with an entry of its name in any letter case, because a
   * case-insensitive filesystem opens them all. The caller probes each one it gets.
   * @param id - the session.
   * @param projects - the project directories under the root.
   * @returns the directories to probe; every one of them while they are few.
   */
  private async projectsNaming(id: SessionId, projects: readonly string[]): Promise<readonly string[]> {
    if (projects.length <= PROJECT_PROBE_LIMIT) return projects
    const names = await this.listProjectEntries()
    const encoded = encodeSegment(id).toLowerCase()
    return [...new Set([encoded, encoded + logSuffix('zstd'), encoded + logSuffix('none')].flatMap(name => names.get(name) ?? []))]
  }

  /**
   * List every project directory's entries. Callers that ask while one listing runs share the next one, which starts
   * after their call, so a session another process stored before the call is always found.
   * @returns the project directories by the lower-case name of each entry.
   */
  private listProjectEntries(): Promise<ReadonlyMap<string, readonly string[]>> {
    if (this.projectEntries === undefined) return this.startProjectEntries()
    this.projectEntriesAfter ??= this.projectEntries.then(() => undefined, () => undefined).then(() => {
      this.projectEntriesAfter = undefined
      // A lookup that arrived after the earlier listing settled already started one that postdates every waiter.
      return this.projectEntries ?? this.startProjectEntries()
    })
    return this.projectEntriesAfter
  }

  private startProjectEntries(): Promise<ReadonlyMap<string, readonly string[]>> {
    const entries = this.readProjectEntries().finally(() => {
      if (this.projectEntries === entries) this.projectEntries = undefined
    })
    this.projectEntries = entries
    return entries
  }

  private async readProjectEntries(): Promise<ReadonlyMap<string, readonly string[]>> {
    const byName = new Map<string, string[]>()
    await mapConcurrent(await this.listProjectDirs(), LIST_READ_CONCURRENCY, async (project) => {
      for (const entry of await this.sessionDirNames(project) ?? []) {
        const name = entry.toLowerCase()
        const holders = byName.get(name)
        if (holders === undefined) byName.set(name, [project])
        else holders.push(project)
      }
    })
    return byName
  }

  /** Require an existing configured root to be a readable directory. */
  private assertUsableRoot(): void {
    try {
      readdirSync(this.root)
    } catch (error) {
      if (isENOENT(error)) return
      throw error
    }
  }

  /** Reject metadata that does not identify the selected physical log. */
  private async assertStoredIdentity(
    path: string,
    meta: SessionHeader,
    expectedId?: SessionId,
    signal?: AbortSignal,
  ): Promise<void> {
    signal?.throwIfAborted()
    if (expectedId !== undefined && meta.id !== expectedId) {
      throw new CorruptSessionHeaderError(`corrupt session log "${path}": requested id "${expectedId}" does not match header id "${meta.id}"`)
    }
    let expectedPath: string
    try {
      expectedPath = logPath(this.root, meta.cwd, meta.id, this.compression)
    } catch (error) {
      throw new CorruptSessionHeaderError(`corrupt session log "${path}": header id cannot name a storage path`, { cause: error })
    }
    if (path !== expectedPath && !await this.sameFile(path, expectedPath, signal)) {
      throw new CorruptSessionHeaderError(`corrupt session log "${path}": header id "${meta.id}" and cwd identify "${expectedPath}"`)
    }
    signal?.throwIfAborted()
  }

  /**
   * Whether two path spellings resolve to the same physical file. This admits
   * case aliases on case-insensitive filesystems without weakening identity
   * checks on case-sensitive stores.
   */
  private async sameFile(path: string, expectedPath: string, signal?: AbortSignal): Promise<boolean> {
    signal?.throwIfAborted()
    try {
      const [actual, expected] = await Promise.all([realpath(path), realpath(expectedPath)])
      signal?.throwIfAborted()
      return actual === expected
    } catch (error) {
      signal?.throwIfAborted()
      /* v8 ignore else -- non-ENOENT realpath failures require an external permission or I/O fault */
      if (isENOENT(error)) return false
      /* v8 ignore next -- non-ENOENT realpath failures are external I/O faults, propagated unchanged */
      throw error
    }
  }

  /** The human-readable project directories under the configured root. */
  private async listProjectDirs(signal?: AbortSignal): Promise<string[]> {
    try {
      signal?.throwIfAborted()
      const entries = await readdir(this.root, { withFileTypes: true })
      signal?.throwIfAborted()
      return entries.filter(e => e.isDirectory()).map(e => join(this.root, e.name))
    } catch (error) {
      // Only an absent root means no sessions; rethrow every other I/O failure.
      if (isENOENT(error)) return []
      throw error
    }
  }

  /** List session-owned directories and reject the obsolete flat-file layout. */
  private async listSessionDirs(project: string, signal?: AbortSignal): Promise<string[]> {
    signal?.throwIfAborted()
    const entries = await readdir(project, { withFileTypes: true })
    signal?.throwIfAborted()
    const legacy = entries.find(entry =>
      entry.isFile() && (entry.name.endsWith('.jsonl') || entry.name.endsWith('.jsonl.zstd')))
    if (legacy !== undefined) throw this.legacyLayout(join(project, legacy.name))
    return entries.filter(entry => entry.isDirectory()).map(entry => join(project, entry.name))
  }

  /** Reject a root that already belongs to the other physical encoding. */
  private ensureRootEncoding(): Promise<void> {
    this.rootEncodingCheck ??= this.checkRootEncoding()
    return this.rootEncodingCheck
  }

  private async checkRootEncoding(): Promise<void> {
    const oppositeName = `session${logSuffix(this.oppositeCompression())}`
    const projects = await this.listProjectDirs()
    const sessionDirsByProject = await mapConcurrent(projects, LIST_READ_CONCURRENCY, project => this.listSessionDirs(project))
    const allDirs = sessionDirsByProject.flat()
    await mapConcurrent(allDirs, LIST_READ_CONCURRENCY, async (dir) => {
      if ((await this.sessionDirNames(dir))?.includes(oppositeName) === true) {
        throw this.encodingMismatch(join(dir, oppositeName))
      }
    })
  }

  /**
   * Read the entry names of one session directory.
   * @param dir - the session directory.
   * @returns its entry names, or `undefined` when the directory is absent.
   */
  private async sessionDirNames(dir: string): Promise<string[] | undefined> {
    try {
      return await readdir(dir)
    } catch (error) {
      // Only an absent directory means no session; a file in its place or an unreadable directory surfaces.
      if (isENOENT(error)) return undefined
      throw error
    }
  }

  private async rejectLegacyFlatArtifact(
    project: string,
    id: SessionId,
    signal?: AbortSignal,
  ): Promise<void> {
    signal?.throwIfAborted()
    const encoded = encodeSegment(id)
    for (const compression of ['zstd', 'none'] as const) {
      const path = join(project, encoded + logSuffix(compression))
      const artifactExists = await this.exists(path)
      signal?.throwIfAborted()
      if (artifactExists) throw this.legacyLayout(path)
    }
  }

  private async rejectOppositeArtifact(cwd: string | undefined, id: SessionId): Promise<void> {
    const path = logPath(this.root, cwd, id, this.oppositeCompression())
    if (await this.exists(path)) throw this.encodingMismatch(path)
  }

  private oppositeCompression(): JsonlCompression {
    return this.compression === 'zstd' ? 'none' : 'zstd'
  }

  private encodingMismatch(path: string): Error {
    return new Error(
      `session artifact ${JSON.stringify(path)} uses ${logSuffix(this.oppositeCompression())}, `
      + `but this backend is configured for compression ${JSON.stringify(this.compression)}; `
      + 'use a separate root or select the matching compression mode',
    )
  }

  private legacyLayout(path: string): Error {
    return new Error(
      `session artifact ${JSON.stringify(path)} uses the unsupported flat-file layout; `
      + 'use a separate root or move it into a project/session directory before loading',
    )
  }

  private async exists(path: string): Promise<boolean> {
    try {
      const handle = await open(path, 'r')
      await handle.close()
      return true
    } catch (error) {
      // Only ENOENT means absent. A permission/I/O error must surface rather
      // than letting load or collision checks proceed under false absence.
      /* v8 ignore else -- Windows reports file-valued parents as ENOENT; POSIX covers direct ENOTDIR. */
      if (isENOENT(error)) {
        // Windows reports ENOENT, not ENOTDIR, for `regular-file/child`, so it
        // alone verifies the immediate parent to keep a blocked session
        // directory a storage fault. POSIX open already reported ENOTDIR before
        // this point, where the extra stat would only cost a syscall per probe.
        /* v8 ignore next -- native Windows coverage exercises this platform dispatch; POSIX reports ENOTDIR from open */
        if (process.platform === 'win32') await this.assertLogParentAllowsAbsence(path)
        return false
      }
      /* v8 ignore next -- Windows repairs ENOTDIR from ENOENT above; POSIX covers direct ENOTDIR. */
      throw error
    }
  }

  /* v8 ignore start -- native Windows coverage exercises this repair; POSIX open reports ENOTDIR before this point. */
  private async assertLogParentAllowsAbsence(path: string): Promise<void> {
    try {
      const parent = dirname(path)
      const info = await stat(parent)
      if (info.isDirectory()) return
      const error = new Error(`ENOTDIR: parent path exists but is not a directory: ${parent}`) as NodeJS.ErrnoException
      error.code = 'ENOTDIR'
      error.path = parent
      throw error
    } catch (error) {
      if (isENOENT(error)) return
      throw error
    }
  }
  /* v8 ignore stop */
}

export default JsonlSessionPersistence
