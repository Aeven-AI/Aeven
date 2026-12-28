/**
 * The account's artifacts: the finished files Aeven created, read from stored Session logs.
 *
 * The `artifacts` Remote lists them newest Session first. Each Session's list is derived from its log
 * once per stored revision and kept, in memory and, when `cacheFile` is set, on disk, so a restarted
 * Host does not read every log again. A page ends after a set number of log reads, and Sessions whose
 * list is kept cost none, so a cold scan shows its first cards while older logs are still being read
 * and a warm one answers in a single call. The last complete answer for each account is kept in memory and in
 * `cacheFile`: a later first-page call, also the first after a restart, is answered with it at once, while the
 * Sessions are scanned again in the background and each Session whose artifacts changed is announced with
 * `artifacts/change`.
 * @module @aeven/host-artifacts
 */

import type { User } from '@aeven/identity-user'
import type {} from '@aeven/aeven-folder-sync'
import type {} from '@aeven/api-workspace-files'
import type { PresentFile } from '@aeven/host-artifact-previews'
import type { AttachmentId, FileAttachmentRef } from '@aeven/attachment'
import { brandString } from '@aeven/brand'
import type {} from '@aeven/document-extract'
import type {} from '@aeven/host-app-preview'
import type {} from '@aeven/host-app-preview/types'
import type {} from '@aeven/session-query'
import type {} from '@aeven/session-handoff'
import type {} from '@aeven/api-session-controller'
import type {} from '@aeven/tools/types'
import type {} from '@aeven/working-directory'
import type { FsInfo, FsTarget } from '@aeven/fs'
import { createHash } from 'node:crypto'
import { lstat, mkdir, readFile, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, resolve, sep } from 'node:path'
import { Context, Service } from '@deepseek-ai/cordis'
import s from '@deepseek-ai/schemastery'
import { SessionLogOffset, historyShared } from '@aeven/session'
import type { Session, SessionEvent, SessionHeader, SessionId } from '@aeven/session'
import type { SessionPersistenceRevision, SessionPersistenceSnapshot } from '@aeven/session-persistence'
import { TypertRemoteService, Remote } from '@aeven/typert-protocol'
import { noticeOutputs } from '@aeven/session-turn-outline'
import {
  ARTIFACT_TOOLS, SOURCE_FAMILY, artifactMediaType, artifactName, collectArtifacts, collectProducedFiles, comparable,
  htmlTitle, linksFile, matchesRelativePath, qualifiedRelative, turnsSettled, withoutSourcePages,
  type ProducedFile,
} from './collect.ts'
import { SearchIndex, matchExpression, readableText, type SearchDocument } from './search.ts'
import type {
  Artifact, ArtifactCursor, ArtifactId, ArtifactListRequest, ArtifactListValue, ArtifactSearchRequest, ArtifactSearchValue,
} from './types.ts'

export type * from './types.ts'
export { artifactKind, artifactName, collectArtifacts, htmlTitle, readableName } from './collect.ts'

/** Deployment settings. */
export interface Config {
  /** Session logs one `list` call reads at most; Sessions whose list is kept do not count. */
  readonly readsPerPage: number
  /**
   * How often every account whose Sessions this Host stores is scanned in the background, in milliseconds, so its
   * card pictures are drawn and the files this device holds are recorded for the account's other devices without
   * anyone opening the page; 0 scans only when the page asks.
   */
  readonly backgroundScanMs: number
  /**
   * How long another device's changes to one conversation, or to the files it holds, must pause before this Host reads
   * them for the list, in milliseconds. A turn running elsewhere arrives in many parts; the list follows its end.
   */
  readonly followDelayMs: number
  /** File the derived lists and each account's last complete answer are kept in across restarts; absent, they are kept in memory only. */
  readonly cacheFile?: string
  /** Characters of a page's opening searched for its `<title>`, which names its card. */
  readonly titleChars: number
  /** Database file of the quick-search index; absent, the index lives in memory and is rebuilt after a restart. */
  readonly searchFile?: string
  /** Characters of a file's own text the search index keeps. */
  readonly searchContentChars: number
  /** Characters of a file's conversation context the search index keeps. */
  readonly searchContextChars: number
  /** Largest PDF, Word or other office file whose text is extracted for the search index, in bytes. */
  readonly searchExtractBytes: number
  /** Most results one search returns. */
  readonly searchLimit: number
  /** Most conversations the conversation search contributes, best first, whose files follow the files matched themselves. */
  readonly searchSessionLimit: number
  /**
   * Largest listed file, in bytes, this Host stores a copy of when the conversation's log names none and no folder
   * sync carries the file, so the account's other devices open it while this device is off; 0 stores no copies. It
   * requires `ctx.attachments`, and for a conversation not running on this Host `ctx.sessionController`.
   */
  readonly copyMaxBytes: number
  /**
   * Most stored conversations one scan changes to record copies in. Each is claimed for this device as a rename
   * claims it and its Session is resumed, so the limit bounds that work per scan; the rest follow at later scans.
   */
  readonly copySessionsPerScan: number
}

/** Format of the cache file; a file of another version is ignored and rebuilt. */
const CACHE_VERSION = 24

/**
 * @param snapshot - a stored Session.
 * @returns the revision its search documents are indexed under: the list format's version is part of it, so a change
 * to what a log lists reindexes every Session.
 */
function indexedRevision(snapshot: SessionPersistenceSnapshot): string {
  return `${String(CACHE_VERSION)}:${snapshot.revision}`
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    artifacts: ArtifactsService
  }
}

/** What the live feed holds for one Session running on this Host. */
interface LiveSession {
  /** Calls whose results can add an artifact, by call id, until their result arrives. */
  readonly calls: Set<string>
  /** The artifacts last sent, serialized, so an unchanged list is not sent again. */
  sent?: string | undefined
  /** Whether a derivation is scheduled or running. */
  busy: boolean
  /** Whether another qualifying event arrived while it ran. */
  again: boolean
}

/** One Session's artifacts as of one stored revision. */
interface CachedSession {
  readonly revision: SessionPersistenceRevision
  readonly items: readonly Artifact[]
  /** Whether the Session is a chat that hides its earlier history from members who joined later. */
  readonly hidden: boolean
  /** Every file the Session's turns produced, whose copies reach the account's other devices. */
  readonly produced: readonly ProducedFile[]
  /** Whether the Session's latest turn had ended when its log was read, so its files' versions are copied. */
  readonly settled: boolean
  /**
   * The produced files a scan looked for on this device and did not find. Kept with the Session's entry in the cache
   * file: a restart would otherwise look for the produced files of every stored conversation again, several file
   * system calls each, most of them for files another device wrote and this one never holds.
   */
  readonly missing?: readonly string[]
}

/** The stored Sessions one scan reads: every one, and those it offers the acting user to check access to. */
interface Listing {
  readonly all: readonly SessionPersistenceSnapshot[]
  readonly offered: readonly SessionPersistenceSnapshot[]
  /**
   * What every page of one scan reads from the listing, put together by its first page: the Sessions the acting user
   * may reach, newest first, with their headers by id, and the ids of all that are stored. Putting these together anew
   * for each page made a scan's cost grow with the square of the account's Sessions.
   */
  read?: {
    readonly snapshots: readonly SessionPersistenceSnapshot[]
    readonly headers: ReadonlyMap<SessionId, SessionHeader>
    readonly stored: ReadonlySet<SessionId>
  }
}

/**
 * A file a copy may be stored of: an artifact as the presence check gave it, or another produced file given its
 * version on this device.
 */
type CopyCandidate = Pick<Artifact, 'path' | 'name' | 'version' | 'attachmentId' | 'copied'>
  & Partial<Pick<Artifact, 'missing' | 'stored' | 'kind'>>

/** The kinds an artifact another device recorded may name. */
const KINDS: ReadonlySet<string> = new Set(['document', 'slides', 'pdf', 'page', 'image', 'video'])

/**
 * An artifact as another device's record of present files names it, marked missing here, without that device's
 * file version.
 * @param file - one entry of the record.
 * @returns the artifact, or undefined for an entry without the fields a card reads.
 */
function recordedArtifact(file: PresentFile): Artifact | undefined {
  const { version: _version, missing: _missing, ...fields } = file
  if (typeof fields.id !== 'string' || typeof fields.name !== 'string' || typeof fields.title !== 'string'
    || typeof fields.createdAt !== 'number' || typeof fields.kind !== 'string' || !KINDS.has(fields.kind)) return undefined
  return { ...(fields as unknown as Artifact), missing: true }
}

/** Sessions whose presence checks run together before the scan yields to the Host's other work. */
const PRESENCE_BATCH = 25

/** The two header fields the newest-first order reads. */
type Position = Pick<SessionHeader, 'createdAt' | 'id'>

/** When an artifact was last made or changed: an app edited after it was made is dated by that edit. */
function dated(item: Artifact): number {
  return Math.max(item.createdAt, item.edited ?? 0)
}

/**
 * Order Sessions newest first, ties broken by id so the order is total.
 * @param a - one Session's position.
 * @param b - another Session's position.
 * @returns a negative number when `a` comes first.
 */
function newestFirst(a: Position, b: Position): number {
  return b.createdAt - a.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
}

/** The cursor that names a Session's position in the newest-first order. */
function cursorOf(header: Position): ArtifactCursor {
  return `${String(header.createdAt)}:${header.id}` as ArtifactCursor
}

/**
 * Remote service behind the Artifacts page. It reads persisted Session history and never creates an Agent or
 * Session; with `copyMaxBytes` set it resumes a stored Session through `sessionController.changeLog` to record the
 * copies of its files, at most `copySessionsPerScan` per scan.
 */
export class ArtifactsService extends TypertRemoteService {
  static inject = ['sessionPersistence', 'identityUsers']

  /** Loader validation for the deployment settings. */
  static Config: s<Config> = s.object({
    readsPerPage: s.natural().min(1).default(20),
    backgroundScanMs: s.natural().default(0),
    followDelayMs: s.natural().min(1).default(2000),
    cacheFile: s.string(),
    titleChars: s.natural().min(1).default(64 * 1024),
    searchFile: s.string(),
    searchContentChars: s.natural().min(1).default(20_000),
    searchContextChars: s.natural().min(1).default(4000),
    searchExtractBytes: s.natural().min(1).default(32 * 1024 * 1024),
    searchLimit: s.natural().min(1).default(1000),
    searchSessionLimit: s.natural().min(1).default(50),
    copyMaxBytes: s.natural().default(0),
    copySessionsPerScan: s.natural().default(10),
  })

  private readonly cache = new Map<SessionId, CachedSession>()
  /** The cache file's read, started once. */
  private loaded: Promise<void> | undefined
  /** Whether the memory cache holds entries the file does not. */
  private dirty = false
  /** The write in progress, so writes never overlap. */
  private writing: Promise<void> = Promise.resolve()
  /** Sessions running on this Host whose events the live feed follows. */
  private readonly live = new Map<SessionId, LiveSession>()
  /** Pending debounced cache write timer. */
  private saveTimer: ReturnType<typeof setTimeout> | undefined
  /** Aborts the live feed's file checks when the service stops. */
  private readonly stopped = new AbortController()

  /** Whether the plugin is being disposed; read through a call, since a loop's earlier check does not hold across its awaits. */
  private closing(): boolean {
    return this.stopped.signal.aborted
  }
  /** The quick-search index. */
  private readonly index: SearchIndex
  /** The index update in progress, so updates never overlap. */
  private indexing: Promise<void> | undefined
  /** Whether a change arrived while an update ran, so another runs after it. */
  /**
   * What the next index update covers: every stored Session, or only the Sessions known to have changed. Undefined
   * while nothing waits.
   */
  private indexWanted: 'all' | Set<SessionId> | undefined
  /** Whether an update over every stored Session finished since the start, so single Sessions can be indexed alone. */
  private indexedOnce = false
  /** Whether every stored Session was indexed at its current revision when the last update finished. */
  private indexed = false
  /**
   * The last complete answer for each account, by its id; one shared entry where nobody is signed in. Kept in
   * `cacheFile` too, so the first visit after a restart is answered at once instead of by a scan page after page.
   */
  private readonly answers = new Map<string, ArtifactListValue>()
  /**
   * What each account's kept answer was scanned from: a digest of the Sessions it may reach and their revisions. A
   * background pass scans an account again only when this differs, so a pass costs what changed since the last one,
   * and a restart, which reads these from the cache file, scans no account whose Sessions stood still.
   */
  private readonly scannedFrom = new Map<string, string>()
  /** The background scan in progress for each account, so scans of one account never overlap. */
  private readonly refreshing = new Map<string, Promise<void>>()
  /** The reads of another device's changes that wait for it to pause, by what changed. */
  private readonly following = new Map<string, ReturnType<typeof setTimeout>>()
  /** Each page version's own `<title>`, by its file's path and version. */
  private readonly titles = new Map<string, Promise<string | undefined>>()
  /** The copies being stored, one conversation after another, so storing never loads the Host with parallel reads. */
  private copying: Promise<void> = Promise.resolve()
  /** Conversations the scan in progress may still change through the session controller to record copies. */
  private copyBudget = 0
  /** File versions a copy was stored or refused for, by conversation, path and version, so each is tried once. */
  private readonly copyTried = new Set<string>()
  /**
   * The produced files of each stored conversation that a scan did not find on this device, with the list derived from
   * the log they were looked for in. A later scan looks for them again only once the log changed: most conversations
   * another device wrote name files this device never holds, and each failed lookup costs several file system calls.
   */
  private readonly producedMissing = new Map<SessionId, { readonly produced: readonly ProducedFile[]; readonly paths: Set<string> }>()
  /** Stored conversations whose produced files wait in {@link copying} to be looked for, so each waits there once. */
  private readonly producedQueued = new Set<SessionId>()

  /**
   * @param ctx - Host context carrying Session persistence and identity.
   * @param config - validated deployment settings.
   */
  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'artifacts')
    ctx.on('session/event', (session, event) => { this.observe(session, event) })
    ctx.on('session/disposed', (session) => { this.live.delete(session.id) })
    ctx.on('session-persistence/erased', (header, events, _origin, replacedBy) => { this.erased(header, events, replacedBy) })
    // What another device of an account did reaches an open page without a visit: the conversation it ran, the files it
    // holds, and the apps it published.
    ctx.on('session-handoff/imported', (owner, sessionId) => {
      this.follow(`${owner}\0${sessionId}`, () => this.ctx.identityUsers.runAs({ id: owner }, () => this.updateStored(owner, sessionId)))
    })
    ctx.on('artifact-previews/present', (bucket) => {
      const members = bucket.startsWith('project-') ? this.ctx.identityUsers.projectMembers(bucket.slice('project-'.length)) : [bucket]
      for (const account of members) {
        this.follow(account, async () => {
          await this.refreshing.get(account)
          const kept = this.answers.get(account)
          if (kept !== undefined) this.ctx.identityUsers.runAs({ id: account }, () => { this.refresh(account, kept) })
        })
      }
    })
    ctx.on('app-preview/published', (sessionId) => {
      for (const [account, answer] of [...this.answers]) {
        const items = answer.items.filter(item => item.sessionId === sessionId)
        this.replace(account, sessionId, this.withCurrentPublishState({ ...answer, items }).items)
      }
    })
    ctx.effect(() => () => {
      this.stopped.abort()
      for (const timer of this.following.values()) clearTimeout(timer)
      this.following.clear()
      if (this.saveTimer !== undefined) {
        clearTimeout(this.saveTimer)
        this.saveTimer = undefined
        this.flushSave()
      }
    }, 'artifacts: live feed')
    // Preload lists.json eagerly at startup so the first /created open never waits on disk I/O + JSON.parse.
    this.loaded ??= this.load()
    this.index = new SearchIndex(config.searchFile ?? ':memory:')
    ctx.effect(() => () => { void this.index.close() }, 'artifacts: search index')
    if (config.backgroundScanMs > 0) {
      ctx.effect(() => {
        // The first pass waits one interval's tenth, so a starting Host serves its readers first.
        const first = setTimeout(() => { void this.scanEveryAccount() }, Math.min(config.backgroundScanMs / 10, 60_000))
        const every = setInterval(() => { void this.scanEveryAccount() }, config.backgroundScanMs)
        return () => {
          clearTimeout(first)
          clearInterval(every)
        }
      }, 'artifacts: background scans')
    }
  }

  /**
   * Forget an erased Session at once: its cached artifacts, its place in every kept answer, and its search entries,
   * then announce it with no artifacts so open pages drop its cards without waiting for the next scan, and delete its
   * files (see {@link removeFiles}). A moved Session's files stay: its replacement's log names them.
   * @param header - the erased Session's metadata.
   * @param events - the erased Session's log.
   * @param replacedBy - the Session a move wrote this log into, if any.
   */
  private erased(header: SessionHeader, events: readonly SessionEvent[], replacedBy: SessionId | undefined): void {
    const sessionId = header.id
    // A forked Session's log starts with its parent's events, whose files the parent lists; without the cut a cached
    // scan recorded, such a Session names no files of its own.
    const items = this.cache.get(sessionId)?.items
      ?? (header.isSeeded ? [] : collectArtifacts(header, SessionLogOffset(0), events))
    this.live.delete(sessionId)
    if (this.cache.delete(sessionId)) {
      this.dirty = true
      this.save()
    }
    for (const [account, answer] of this.answers) {
      const items = answer.items.filter(item => item.sessionId !== sessionId)
      if (items.length !== answer.items.length) this.keepAnswer(account, { ...answer, items })
    }
    void this.index.remove(sessionId).catch((error: unknown) => {
      this.ctx.logger('artifacts').debug('search entries of %s not removed: %s', sessionId, error instanceof Error ? error.message : String(error))
    })
    const readers = header.project === undefined ? [header.owner ?? ''] : this.ctx.identityUsers.projectMembers(header.project)
    for (const account of readers) this.tell(account, sessionId, [])
    if (replacedBy !== undefined) return
    void this.removeFiles(header, items).catch((error: unknown) => {
      this.ctx.logger('artifacts').warn('files of erased session %s not removed: %s', sessionId, error instanceof Error ? error.message : String(error))
    })
  }

  /**
   * Delete the files an erased Session lists that lie in the account's Aeven folder, which file sync carries to the
   * account's other devices; a file another stored Session also lists stays, and so does every file outside that
   * folder, such as one in a project the Session worked in. A Motion film listed by the MP4 under its folder's
   * `renders/` takes that folder with it, the film's source.
   * @param header - the erased Session's metadata.
   * @param items - the erased Session's artifacts.
   */
  private async removeFiles(header: SessionHeader, items: readonly Artifact[]): Promise<void> {
    const folder = this.ctx.get('aevenFolder')
    if (folder === undefined || header.owner === undefined || items.length === 0) return
    const listed = new Set<string>()
    for (const cached of this.cache.values()) for (const item of cached.items) listed.add(item.path)
    for (const item of items) {
      // A candidate app page is a file the Session may only have worked beside, so an erasure leaves it.
      if (item.project === true) continue
      const absolute = isAbsolute(item.path) ? item.path : header.cwd === undefined ? undefined : resolve(header.cwd, item.path)
      if (absolute === undefined || listed.has(item.path) || listed.has(absolute)) continue
      const film = item.callId !== undefined && item.stored !== true
      const local = await folder.localPath(header.owner, film ? dirname(dirname(absolute)) : absolute)
      if (local === undefined) continue
      const entry = await lstat(local).catch(() => undefined)
      if (entry === undefined) continue
      if (entry.isDirectory()) {
        if (film) await rm(local, { recursive: true, force: true })
      } else {
        await unlink(local).catch((error: unknown) => {
          if ((error as { code?: unknown } | null)?.code !== 'ENOENT') throw error
        })
      }
    }
  }

  /**
   * @param listing - the stored Sessions offered to the acting user.
   * @returns a digest of the Sessions the acting user may reach and their revisions.
   */
  private digest(listing: Listing): string {
    const hash = createHash('sha1')
    for (const { header, revision } of this.readOf(listing).snapshots) hash.update(`${header.id}\0${revision}\n`)
    return hash.digest('base64')
  }

  /**
   * A scan left work for a later one, such as copies beyond its allowance: the next background pass scans the
   * account again though its Sessions stand still.
   * @param header - the Session the work belongs to; a shared project's Session concerns every member.
   */
  private scanAgain(header: SessionHeader): void {
    if (header.project === undefined && header.owner !== undefined) this.scannedFrom.delete(header.owner)
    else this.scannedFrom.clear()
    this.dirty = true
  }

  /**
   * @param listing - the listing one scan reads.
   * @returns what its pages share, put together at the first call and kept on the listing.
   */
  private readOf(listing: Listing): NonNullable<Listing['read']> {
    const users = this.ctx.identityUsers
    return listing.read ??= (() => {
      const snapshots = listing.offered.filter(snapshot => users.mayReach(snapshot.header)).sort((a, b) => newestFirst(a.header, b.header))
      return {
        snapshots,
        headers: new Map(snapshots.map(snapshot => [snapshot.header.id, snapshot.header])),
        stored: new Set(listing.all.map(snapshot => snapshot.header.id)),
      }
    })()
  }

  /** The background pass in progress, so passes never overlap. */
  private scanningAll: Promise<void> | undefined

  /**
   * Scan every account whose Sessions this Host stores, one at a time, each as that account, and keep each complete
   * answer for its next visit. A scan draws the account's missing card pictures and records its present files. The
   * pass lists the stored Sessions once and offers each account only the Sessions it can reach: its own, and every
   * shared project's, which the identity service then decides on; a Host that enforces no ownership offers all.
   * Never rejects: a pass that fails is logged.
   */
  private scanEveryAccount(): Promise<void> {
    this.scanningAll ??= (async () => {
      try {
        await (this.loaded ??= this.load())
        const all = await this.ctx.sessionPersistence.listSnapshots(this.stopped.signal)
        const owned = new Map<string, SessionPersistenceSnapshot[]>()
        const shared: SessionPersistenceSnapshot[] = []
        for (const snapshot of all) {
          const { owner, project } = snapshot.header
          if (project !== undefined) {
            shared.push(snapshot)
            for (const member of this.ctx.identityUsers.projectMembers(project)) {
              if (!owned.has(member)) owned.set(member, [])
            }
          }
          if (owner === undefined) continue
          const own = owned.get(owner) ?? []
          if (project === undefined) own.push(snapshot)
          owned.set(owner, own)
        }
        const enforcing = this.ctx.identityUsers.enforcing
        for (const [owner, own] of owned) {
          if (this.closing()) return
          const listing: Listing = { all, offered: enforcing ? [...own, ...shared] : all }
          try {
            await this.ctx.identityUsers.runAs({ id: owner }, async () => {
              const from = this.digest(listing)
              if (this.scannedFrom.get(owner) === from && this.answers.has(owner)) return
              // Before the scan: copies it has to leave for a later scan take this away again (`scanAgain`).
              this.scannedFrom.set(owner, from)
              try {
                this.settle(owner, await this.scanAll(this.stopped.signal, listing))
              } catch (error) {
                this.scannedFrom.delete(owner)
                throw error
              }
            })
            // An account that was skipped held the thread for its digest only; the next one waits for the Host's other work.
            await new Promise(resolve => setImmediate(resolve))
          } catch (error) {
            // One account's failed scan leaves the others to scan; the next pass tries it again.
            this.ctx.logger('artifacts').debug('background scan of %s failed: %s', owner, error instanceof Error ? error.message : String(error))
          }
        }
      } catch (error) {
        // The timers drop this promise; a listing that fails, such as on one unreadable log, waits for the next pass.
        this.ctx.logger('artifacts').warn('background scan failed: %s', error instanceof Error ? error.message : String(error))
      } finally {
        this.scanningAll = undefined
      }
    })()
    return this.scanningAll
  }

  /**
   * Follow one appended event. Only an event that can change the Session's artifacts schedules a derivation: a
   * result of a call that writes, generates or shows a file, a result that declares output files, a reply that
   * links an image or names a finished file by its path, a file stored for a settled call, a new title, or a rewind.
   * Streaming chunks and every other event cost a lookup.
   * @param session - the Session whose log grew.
   * @param event - the appended event.
   */
  private observe(session: Session, event: SessionEvent): void {
    let state = this.live.get(session.id)
    switch (event.type) {
      case 'tool/call':
        if (!ARTIFACT_TOOLS.has(event.data.name)) return
        if (state === undefined) {
          state = { calls: new Set(), busy: false, again: false }
          this.live.set(session.id, state)
        }
        state.calls.add(String(event.data.callId))
        return
      case 'tool/result': {
        const callId = String(event.data.message.source.callId)
        const meta: unknown = event.data.meta
        const declares = typeof meta === 'object' && meta !== null && 'producedFiles' in meta && Array.isArray(meta.producedFiles)
          && meta.producedFiles.length > 0
        if (state?.calls.delete(callId) !== true && !declares) return
        break
      }
      case 'user/message':
        // A background job's completion notice can list the files the job wrote.
        if ((noticeOutputs(event.seq, event.data.source)?.length ?? 0) === 0) return
        break
      case 'assistant/message':
        if (!event.data.message.content.some(block => block.type === 'text' && linksFile(block.text))) return
        break
      case 'session/rewind':
      case 'turn/end':
        // A turn's end settles the versions of the files it wrote, which are copied then.
        break
      default:
        // `tool/result-file` adds a file to a settled call, such as the video of an earlier Motion film.
        if ((event.type as string) !== 'session/title' && (event.type as string) !== 'tool/result-file') return
    }
    if (state === undefined) {
      state = { calls: new Set(), busy: false, again: false }
      this.live.set(session.id, state)
    }
    if (state.busy) {
      state.again = true
      return
    }
    state.busy = true
    // Events appended in one burst share one derivation, which runs after the burst.
    setImmediate(() => { void this.send(session, state) })
  }

  /**
   * The artifacts of a Session a caller may read: in a chat that hides its earlier history from members who joined
   * later, such a member reads those logged from their join on (`IdentityUsers.historyStart`).
   * @param items - the Session's artifacts.
   * @param header - the Session's header.
   * @param hidden - whether the chat hides its earlier history.
   * @param caller - the reader; defaults to the acting user.
   * @returns the readable artifacts.
   */
  private readableBy(
    items: readonly Artifact[], header: SessionHeader, hidden: boolean, caller = this.ctx.identityUsers.actingUser(),
  ): readonly Artifact[] {
    const start = hidden ? this.ctx.identityUsers.historyStart(header, caller) : undefined
    return start === undefined ? items : items.filter(item => item.createdAt >= start)
  }

  /**
   * Send a Session's changed artifacts to its readers: at once to all of them, or, for a shared project's chat that
   * hides its earlier history, to each member with what that member may read.
   * @param header - the Session's header.
   * @param hidden - whether the chat hides its earlier history.
   * @param items - the Session's artifacts.
   */
  private announce(header: SessionHeader, hidden: boolean, items: readonly Artifact[]): void {
    if (header.project === undefined || !hidden) {
      this.ctx.emit('artifacts/change', header.id, items)
      return
    }
    for (const account of this.ctx.identityUsers.projectMembers(header.project)) {
      this.ctx.emit('artifacts/change', header.id, this.readableBy(items, header, hidden, { id: account }), account)
    }
  }

  /**
   * Send one account the artifacts of a Session as a list read for that account gave them.
   * @param account - the account, or empty where no identity authority is mounted.
   * @param sessionId - the Session.
   * @param items - its artifacts as that account reads them.
   */
  private tell(account: string, sessionId: SessionId, items: readonly Artifact[]): void {
    if (account === '') this.ctx.emit('artifacts/change', sessionId, items)
    else this.ctx.emit('artifacts/change', sessionId, items, account)
  }

  /**
   * Derive a live Session's artifacts from its log in memory and send them when they changed since the last send.
   * @param session - the Session.
   * @param state - its live feed state.
   */
  private async send(session: Session, state: LiveSession): Promise<void> {
    // Read through a call: events appended during the await set the flag again.
    const again = (): boolean => state.again
    try {
      do {
        state.again = false
        const events = session.snapshotEvents()
        const items = collectArtifacts(session.header, session.inheritedEventCount, events)
        const shown = await this.present(items, session.header, this.stopped.signal)
        if (turnsSettled(events)) {
          const produced = collectProducedFiles(session.inheritedEventCount, events)
          const others = await this.producedHere(produced, shown, session.header, this.stopped.signal)
          this.keepCopies(session.header, [...shown, ...others], session)
        }
        const hidden = !historyShared(events)
        const serialized = JSON.stringify({ shown, hidden })
        if (serialized !== state.sent && this.live.get(session.id) === state) {
          state.sent = serialized
          this.announce(session.header, hidden, shown)
          this.keepLive(session.header, hidden, shown, turnsSettled(events))
          // New work is searchable once its log is stored, which the next update reads.
          this.scheduleIndex(session.id)
        }
      } while (again() && !this.closing())
    } catch (error) {
      // A failed check costs only this update; the page reads the Session again on its next visit.
      this.ctx.logger('artifacts').debug('live update not sent: %s', error instanceof Error ? error.message : String(error))
    } finally {
      state.busy = false
    }
  }

  /**
   * The produced files of a conversation that are on this device and are not among its artifacts, each with its
   * version here, for {@link keepCopies}.
   * @param produced - the conversation's produced files.
   * @param shown - its artifacts, whose copies follow their own presence check.
   * @param header - the conversation's metadata.
   * @param signal - cancellation.
   * @param missing - paths an earlier check of the same list did not find here, which are skipped; the paths this
   *   check does not find are added.
   * @returns the files to consider for a copy; none when copies are off.
   */
  private async producedHere(
    produced: readonly ProducedFile[], shown: readonly Artifact[], header: SessionHeader, signal: AbortSignal,
    missing?: Set<string>,
  ): Promise<CopyCandidate[]> {
    if (this.config.copyMaxBytes === 0 || produced.length === 0 || this.ctx.get('fs') === undefined) return []
    const listed = new Set(shown.map(item => item.path))
    const locate = this.locator(header, signal)
    const found: CopyCandidate[] = []
    for (const file of produced) {
      if (listed.has(file.path) || missing?.has(file.path) === true) continue
      try {
        const located = await locate(file.path)
        if (located === undefined || located.info.type !== 'file') {
          if (!signal.aborted) missing?.add(file.path)
          continue
        }
        found.push({ ...file, version: `${String(located.info.version)}:${String(located.info.size ?? '')}` })
      } catch {
        // A path this device cannot resolve or read holds nothing here to copy.
        if (!signal.aborted) missing?.add(file.path)
      }
    }
    return found
  }

  /**
   * Whether a file a Session names lies in the Session's workspace here.
   * @param header - the Session's metadata.
   * @param path - the path as the Session's log names it.
   * @param user - the account the check acts for.
   * @param signal - cancellation.
   * @returns true for a file the workspace holds; false for one outside it, or where no workspace answers.
   */
  private async inWorkspace(header: SessionHeader, path: string, user: User | undefined, signal: AbortSignal): Promise<boolean> {
    const workspaceFiles = this.ctx.get('workspaceFiles')
    if (workspaceFiles === undefined) return false
    try {
      const located = await this.ctx.identityUsers.runAs(user, () => workspaceFiles.locateFile(header.id, path, signal, false))
      return located !== undefined
    } catch {
      // A path outside the workspace, or a Session this Host places in no workspace, is not the workspace's.
      return false
    }
  }

  /**
   * Store a copy of each listed file of a conversation that is on this device, has no stored copy of its current
   * version, and lies outside the account's Aeven folder and outside a shared project's folder, and record the copies
   * in the conversation's log with `tool/result-file` events naming each file's path. The files are its artifacts
   * and every other file its turns produced, such as source files a turn edited, so each file a turn wrote opens on
   * every device. Session sync carries the copies to the account's other devices, which open them while this device
   * is off. A page is left out: its copy would lack the folder it loads from.
   *
   * A conversation running on this Host records its copies directly. Any other stored conversation, including one
   * another device of the account wrote last, is changed through `sessionController.changeLog`, which claims it for
   * this device as a rename does and reports a turn running elsewhere; such a conversation is tried again at a later
   * scan. One scan changes at most `copySessionsPerScan` conversations that way.
   * @param header - the conversation's metadata.
   * @param shown - its artifacts as last checked against this device's files, and its other produced files here.
   * @param live - the conversation's Session when its own events started the check.
   */
  private keepCopies(
    header: SessionHeader,
    shown: readonly CopyCandidate[],
    live?: Session,
    produced?: readonly ProducedFile[],
  ): void {
    const max = this.config.copyMaxBytes
    const attachments = this.ctx.get('attachments')
    // A replica's events arrive from the device that writes it; only a scan takes such a conversation over.
    if (max === 0 || attachments === undefined || (live !== undefined && header.replica === true)) return
    const key = (item: CopyCandidate): string => `${header.id}\0${item.path}\0${String(item.version)}`
    const needsCopy = (item: CopyCandidate): boolean => {
      if (item.version === undefined || item.missing === true || item.stored === true || item.kind === 'page') return false
      if (item.attachmentId !== undefined && (item.copied === undefined || item.copied === item.version)) return false
      return !this.copyTried.has(key(item))
    }
    const wanted = shown.filter(needsCopy)
    const known = this.producedMissing.get(header.id)
    const missing = produced !== undefined && known?.produced === produced ? known.paths : new Set<string>()
    const hasProduced = produced !== undefined && produced.length > missing.size && !this.producedQueued.has(header.id)
    if (wanted.length === 0 && !hasProduced) return
    const controller = live === undefined ? this.ctx.get('sessionController') : undefined
    if (live === undefined && (controller === undefined || this.copyBudget <= 0)) {
      if (controller !== undefined) this.scanAgain(header)
      return
    }
    for (const item of wanted) this.copyTried.add(key(item))
    const user = this.ctx.identityUsers.actingUser()
    // Files whose copies were not recorded are tried again at a later scan; a refused or skipped file is not.
    const later = (): void => {
      for (const item of wanted) this.copyTried.delete(key(item))
      this.scanAgain(header)
    }
    if (hasProduced) this.producedQueued.add(header.id)
    this.copying = this.copying.then(async () => {
      const signal = this.stopped.signal
      // The conversations queued before this one used the scan's allowance: a later scan takes this one.
      if (live === undefined && this.copyBudget <= 0) {
        later()
        return
      }
      if (hasProduced) {
        const extra = await this.ctx.identityUsers.runAs(
          user,
          () => this.producedHere(produced, shown as readonly Artifact[], header, signal, missing),
        )
        if (!signal.aborted) {
          this.producedMissing.set(header.id, { produced, paths: missing })
          const entry = this.cache.get(header.id)
          if (entry?.produced === produced && (entry.missing?.length ?? 0) !== missing.size) {
            this.cache.set(header.id, { ...entry, missing: [...missing] })
            this.dirty = true
            this.save()
          }
        }
        for (const item of extra) {
          if (!needsCopy(item)) continue
          this.copyTried.add(key(item))
          wanted.push(item)
        }
      }
      if (wanted.length === 0) return
      const locate = this.locator(header, signal)
      const folder = this.ctx.get('aevenFolder')
      const copies: Array<{ file: FileAttachmentRef; path: string; version: string; replaces?: string }> = []
      for (const item of wanted) {
        if (this.closing()) return
        try {
          const located = await locate(item.path)
          const size = located?.info.size
          if (located === undefined || size === undefined || size === 0 || size > max) continue
          const absolute = located.target.displayPath
          // The Aeven folder reaches every device of the account by its own sync.
          if (folder !== undefined && header.owner !== undefined && await folder.localPath(header.owner, absolute) !== undefined) continue
          // A shared project's folder, its chats' workspace, reaches every member's devices by the project's file sync.
          if (header.project !== undefined && await this.inWorkspace(header, item.path, user, signal)) continue
          const file = await attachments.saveProducedFile({
            path: absolute,
            mediaType: artifactMediaType(item.name),
            name: item.name,
            text: { text: `File ${item.name}, made in the conversation.`, method: 'native', extractor: 'host-artifacts', truncated: false },
          })
          // The same bytes under a new version, as after a restart or a checkout that rewrote the file, are copied already.
          if (file.attachmentId === item.attachmentId) continue
          copies.push({
            file, path: item.path, version: String(item.version),
            // The copy it replaces is removed on every device once no conversation cites it elsewhere.
            ...item.attachmentId === undefined ? {} : { replaces: item.attachmentId },
          })
        } catch (error) {
          // A file that vanished, or one the store refuses, keeps no copy; the card still lists the file on this device.
          this.ctx.logger('artifacts').debug('copy of %s not stored: %s', item.path, error instanceof Error ? error.message : String(error))
        }
      }
      if (copies.length === 0) return
      const record = (session: Session): void => {
        const turn = session.snapshotEvents().findLast(event => event.type === 'turn/start')?.data.turn ?? 0
        for (const copy of copies) session.append('tool/result-file', { turn, ...copy })
      }
      try {
        if (live !== undefined) {
          // Another device of the account may have taken the conversation while the files were read.
          const handoff = this.ctx.get('sessionHandoff')
          if (header.owner !== undefined && handoff?.runnerOf(header.owner, header.id) !== undefined) later()
          else if (this.ctx.get('sessions')?.get(header.id) === live) record(live)
          else later()
          return
        }
        // Only a conversation that is changed counts: one whose files all travel by folder sync costs no claim.
        this.copyBudget -= 1
        const changed = await this.ctx.identityUsers.runAs(
          user, () => controller?.changeLog(header.id, (agent) => { record(agent.session) }),
        )
        // Another device runs a turn of the conversation now: a later scan records the copies.
        if (changed === undefined) later()
      } catch (error) {
        // A conversation that cannot be opened here now keeps no record of the copies; a later scan tries again.
        later()
        this.ctx.logger('artifacts').debug('copies of %s not recorded: %s', header.id, error instanceof Error ? error.message : String(error))
      }
    }).catch((error: unknown) => {
      // A failure outside the per-file and recording steps must not reject the chain, which every later copy waits on.
      later()
      this.ctx.logger('artifacts').warn('copies of %s not stored: %s', header.id, error instanceof Error ? error.message : String(error))
    }).then(() => { if (hasProduced) this.producedQueued.delete(header.id) })
  }

  /** Nothing to open: the list is derived from stored logs on demand. */
  protected [Service.init](): void {}

  /**
   * List the artifacts of the next Sessions the acting user may read, newest Session first.
   * @param request - where the previous page stopped.
   * @param signal - carrier cancellation.
   * @returns the page's artifacts, the cursor for the next page, and the scan progress.
   */
  @Remote('list')
  async list(request: ArtifactListRequest, signal: AbortSignal): Promise<ArtifactListValue> {
    await (this.loaded ??= this.load())
    if (request.cursor !== undefined) return await this.scan(request.cursor, signal)
    // The page's first read also brings the search index up to date, so it is ready by the time the reader searches.
    this.scheduleIndex()
    const account = this.ctx.identityUsers.actingUser()?.id ?? ''
    const kept = this.answers.get(account)
    if (kept !== undefined) {
      const current = this.withCurrentPublishState(kept)
      if (current !== kept) this.keepAnswer(account, current)
      this.refresh(account, current)
      return current
    }
    const value = await this.scan(undefined, signal)
    if (value.nextCursor === null) this.keepAnswer(account, value)
    return value
  }

  /**
   * Overlay the live `appProjects` publish state onto a cached list answer so publishing or unpublishing an app
   * reflects immediately on `/created` without waiting for a full background rescan.
   * @param value - cached list answer.
   * @returns list answer with current `published` and `publishedUrl` on every page artifact.
   */
  private withCurrentPublishState(value: ArtifactListValue): ArtifactListValue {
    const projects = this.ctx.get('appProjects')
    if (projects === undefined) return value
    const items = value.items.map((item) => {
      if (item.kind !== 'page') return item
      const published = projects.published(item.sessionId, [item.path])
      const publishedUrl = projects.publishedUrl?.(item.sessionId, [item.path])
      if (item.published === published && item.publishedUrl === publishedUrl) return item
      const { published: _oldPub, publishedUrl: _oldUrl, ...rest } = item
      return {
        ...rest,
        published,
        ...publishedUrl === undefined ? {} : { publishedUrl },
      }
    })
    return items.some((item, index) => item !== value.items[index]) ? { ...value, items } : value
  }

  /**
   * Scan an account's Sessions again behind an answer already given, and announce each Session whose artifacts
   * differ from that answer. The scan runs as the acting user of the call that started it.
   * @param account - the account's key in `answers`.
   * @param kept - the answer given.
   */
  private refresh(account: string, kept: ArtifactListValue): void {
    if (this.refreshing.has(account)) return
    const running = (async () => {
      try {
        this.settle(account, await this.scanAll(this.stopped.signal), kept)
      } catch (error) {
        // A failed scan leaves the kept answer standing; the next visit scans again.
        this.ctx.logger('artifacts').debug('list not refreshed: %s', error instanceof Error ? error.message : String(error))
      } finally {
        this.refreshing.delete(account)
      }
    })()
    this.refreshing.set(account, running)
  }

  /**
   * Keep an account's newly scanned answer, and announce each Session whose artifacts differ from an answer given before.
   * @param account - the account's key in `answers`.
   * @param value - the complete answer just scanned.
   * @param given - the answer open pages hold; absent, the one kept until now.
   */
  private settle(account: string, value: ArtifactListValue, given = this.answers.get(account)): void {
    this.keepAnswer(account, value)
    // No page holds an answer this Host never gave.
    if (given === undefined) return
    const bySession = (items: readonly Artifact[]): Map<SessionId, Artifact[]> => {
      const groups = new Map<SessionId, Artifact[]>()
      for (const item of items) {
        const group = groups.get(item.sessionId)
        if (group === undefined) groups.set(item.sessionId, [item])
        else group.push(item)
      }
      return groups
    }
    const before = bySession(given.items)
    const after = bySession(value.items)
    for (const [sessionId, items] of after) {
      if (JSON.stringify(items) !== JSON.stringify(before.get(sessionId) ?? [])) this.tell(account, sessionId, items)
    }
    for (const sessionId of before.keys()) if (!after.has(sessionId)) this.tell(account, sessionId, [])
  }

  /**
   * Run a read of another device's changes once no more of them arrived for `followDelayMs`.
   * @param key - what changed; a later change of the same key starts the wait over.
   * @param work - the read; its failure is logged, and the next scan covers what it missed.
   */
  private follow(key: string, work: () => Promise<void>): void {
    clearTimeout(this.following.get(key))
    this.following.set(key, setTimeout(() => {
      this.following.delete(key)
      void work().catch((error: unknown) => {
        this.ctx.logger('artifacts').debug('another device\'s change not listed: %s', error instanceof Error ? error.message : String(error))
      })
    }, this.config.followDelayMs))
  }

  /**
   * Put one Session's artifacts into an account's kept answer, and tell its open pages when they differ.
   * @param account - the account's key in `answers`.
   * @param sessionId - the Session.
   * @param items - its artifacts as that account reads them.
   * @param told - whether the account's pages were sent these artifacts already.
   * @returns whether the answer changed; false for an account with no complete answer, whose next visit scans.
   */
  private replace(account: string, sessionId: SessionId, items: readonly Artifact[], told = false): boolean {
    const answer = this.answers.get(account)
    if (answer === undefined) return false
    if (JSON.stringify(items) === JSON.stringify(answer.items.filter(item => item.sessionId === sessionId))) return false
    const rest = answer.items.filter(item => item.sessionId !== sessionId)
    this.keepAnswer(account, { ...answer, items: [...rest, ...items].sort((a, b) => dated(b) - dated(a)) })
    if (!told) this.tell(account, sessionId, items)
    return true
  }

  /**
   * Read one stored Session another device of the acting account wrote, and put its artifacts into the kept answer.
   * @param account - the acting account.
   * @param sessionId - the Session.
   */
  private async updateStored(account: string, sessionId: SessionId): Promise<void> {
    if (!this.answers.has(account)) return
    const signal = this.stopped.signal
    const snapshot = await this.ctx.sessionPersistence.snapshot(sessionId)
    if (snapshot === undefined || !this.ctx.identityUsers.mayReach(snapshot.header)) return
    const { header } = snapshot
    const { derived } = await this.derive(snapshot, signal)
    const elsewhere = await this.ctx.get('artifactThumbs')?.presentElsewhere().catch(() => undefined)
    const shown = await this.present(this.readableBy(derived.items, header, derived.hidden), header, signal, elsewhere)
    // A file only another device's record names stays listed until a scan reads that record again.
    const paths = new Set(shown.map(item => item.path))
    const recorded = (this.answers.get(account)?.items ?? []).filter(item => item.sessionId === sessionId && item.missing === true
      && !paths.has(item.path) && elsewhere?.has(`${sessionId}\0${item.path}`) === true)
    this.replace(account, sessionId, withoutSourcePages([...shown, ...recorded], header.cwd).sort((a, b) => dated(b) - dated(a)))
    this.scheduleIndex(sessionId)
  }

  /**
   * Put a running Session's artifacts into the kept answers of its readers, which `announce` just told, and, once its
   * turn ended, record the files this device now holds for the account's other devices.
   * @param header - the Session's header.
   * @param hidden - whether the chat hides its earlier history.
   * @param items - the Session's artifacts.
   * @param settled - whether its latest turn ended.
   */
  private keepLive(header: SessionHeader, hidden: boolean, items: readonly Artifact[], settled: boolean): void {
    const readers = header.project === undefined ? [header.owner ?? ''] : this.ctx.identityUsers.projectMembers(header.project)
    for (const account of readers) {
      this.replace(account, header.id, this.readableBy(items, header, hidden, account === '' ? undefined : { id: account }), true)
    }
    const { owner } = header
    const answer = owner === undefined ? undefined : this.answers.get(owner)
    if (!settled || owner === undefined || answer === undefined) return
    void this.ctx.identityUsers.runAs({ id: owner }, () => this.publishPresent(answer.items)).catch((error: unknown) => {
      this.ctx.logger('artifacts').debug('present files not recorded: %s', error instanceof Error ? error.message : String(error))
    })
  }

  /**
   * One stored Session's artifacts, from the cache while its log is unchanged.
   * @param snapshot - the stored Session.
   * @param signal - cancellation.
   * @returns what its log names, and whether the log was read for it.
   */
  private async derive(
    snapshot: SessionPersistenceSnapshot, signal: AbortSignal,
  ): Promise<{ readonly derived: CachedSession; readonly read: boolean }> {
    const cached = this.cache.get(snapshot.header.id)
    if (cached !== undefined && cached.revision === snapshot.revision) return { derived: cached, read: false }
    const inspection = await this.ctx.sessionPersistence.inspect(snapshot.header.id, signal)
    const derived: CachedSession = {
      revision: snapshot.revision,
      items: collectArtifacts(inspection.meta, inspection.inheritedEventCount, inspection.events),
      hidden: !historyShared(inspection.events),
      produced: collectProducedFiles(inspection.inheritedEventCount, inspection.events),
      settled: turnsSettled(inspection.events),
    }
    this.cache.set(snapshot.header.id, derived)
    this.dirty = true
    return { derived, read: true }
  }

  /**
   * Read every page of the acting user's artifacts, one page of log reads at a time with the event loop yielded
   * between pages, and record the files this device holds once all are read. Every page reads the same listing.
   * @param signal - stops the scan.
   * @param given - the stored Sessions a background pass listed for every account; absent, the scan lists them once.
   * @returns every artifact, as one complete answer.
   */
  private async scanAll(signal: AbortSignal, given?: Listing): Promise<ArtifactListValue> {
    const listing = given ?? await this.listing(signal)
    let page = await this.scan(undefined, signal, listing)
    if (page.nextCursor === null) return page
    const items = [...page.items]
    while (page.nextCursor !== null) {
      await new Promise(resolve => setImmediate(resolve))
      page = await this.scan(page.nextCursor, signal, listing)
      items.push(...page.items)
    }
    await this.publishPresent(items)
    return { ...page, items: items.sort((a, b) => dated(b) - dated(a)), scanned: page.total }
  }

  /**
   * Record the files of a complete scan that this device holds, for the account's other devices.
   * @param items - every artifact the scan listed.
   */
  private async publishPresent(items: readonly Artifact[]): Promise<void> {
    await this.ctx.get('artifactThumbs')?.publishPresent(
      items.filter(item => item.missing !== true && item.stored !== true).map(item => ({ ...item })),
    )
  }

  /**
   * List the stored Sessions, every one offered to the acting user.
   * @param signal - carrier cancellation.
   * @returns the listing.
   */
  private async listing(signal: AbortSignal): Promise<Listing> {
    const all = await this.ctx.sessionPersistence.listSnapshots(signal)
    return { all, offered: all }
  }

  /**
   * Read the artifacts of the next Sessions the acting user may read from stored logs and this device's files.
   * @param cursor - where the previous page stopped; absent starts at the newest Session.
   * @param signal - carrier cancellation.
   * @param given - the stored Sessions a scan of several pages listed once; absent, this page lists them.
   * @returns the page.
   */
  private async scan(cursor: ArtifactCursor | undefined, signal: AbortSignal, given?: Listing): Promise<ArtifactListValue> {
    const { snapshots, headers, stored } = this.readOf(given ?? await this.listing(signal))
    // Sessions of other accounts stay cached; only Sessions gone from storage are forgotten. A scan's first page does
    // this for all its pages, which read the same listing.
    if (cursor === undefined || given === undefined) {
      for (const id of this.cache.keys()) {
        if (stored.has(id)) continue
        this.cache.delete(id)
        this.producedMissing.delete(id)
        this.dirty = true
      }
    }
    if (cursor === undefined) this.copyBudget = this.config.copySessionsPerScan
    // A cursor whose Session was deleted since still names a position in the order.
    const after = cursor === undefined ? undefined : positionOf(cursor)
    const start = after === undefined ? 0 : snapshots.findIndex(snapshot => newestFirst(snapshot.header, after) > 0)
    const from = start < 0 ? snapshots.length : start
    // Each Session's presence check runs beside the scan, a batch at a time, so a scan of every Session never holds
    // the Host's other work, such as the card pictures the same page asks for.
    // What the account's other devices recorded as holding; a file not here is listed when one of them holds it.
    const thumbs = this.ctx.get('artifactThumbs')
    const elsewhere = await thumbs?.presentElsewhere().catch(() => undefined)
    const presented: Promise<Artifact[]>[] = []
    // Whether each scanned Session hides its earlier history, for the files other devices recorded for it.
    const hiding = new Map<SessionId, boolean>()
    let reads = 0
    let next = from
    while (next < snapshots.length && reads < this.config.readsPerPage && presented.length < PRESENCE_BATCH) {
      signal.throwIfAborted()
      const snapshot = snapshots[next] as (typeof snapshots)[number]
      next += 1
      const { derived: cached, read } = await this.derive(snapshot, signal)
      if (read) reads += 1
      hiding.set(snapshot.header.id, cached.hidden)
      const readable = this.readableBy(cached.items, snapshot.header, cached.hidden)
      if (readable.length === 0 && cached.produced.length === 0) continue
      const { header } = snapshot
      const { produced, settled } = cached
      presented.push(this.present(readable, header, signal, elsewhere).then((shown) => {
        // Copying produced files runs strictly on the background `copying` queue and never blocks the /created response.
        if (settled) this.keepCopies(header, shown, undefined, produced)
        return shown
      }))
    }
    const items = (await Promise.all(presented)).flat()
    this.save()
    const last = snapshots[next - 1]
    // A scan of every Session in one call records what this device holds in the background so it never delays /created;
    // a paged scan records it once its last page is read (see `scanAll`).
    if (from === 0 && next >= snapshots.length) {
      void this.publishPresent(items).catch(() => {})
    }
    // A file another device holds whose Session's log here does not name it, such as one this Host's copy of the log
    // has not caught up with, is listed as that device recorded it: with the page that scanned its Session, or with
    // the last page when this Host stores no such Session.
    let shown = items
    if (elsewhere !== undefined) {
      const listed = new Set(items.map(item => `${item.sessionId}\0${item.path}`))
      const inPage = new Set(snapshots.slice(from, next).map(snapshot => snapshot.header.id as string))
      const finished = next >= snapshots.length
      const listedComparable = new Set<string>()
      const listedRelative = new Map<string, Set<string>>()
      for (const item of items) {
        listedComparable.add(`${item.sessionId}\0${comparable(item.path, headers.get(item.sessionId)?.cwd)}`)
        const rel = qualifiedRelative(item.path)
        if (rel === undefined) continue
        let rels = listedRelative.get(item.sessionId)
        if (rels === undefined) {
          rels = new Set()
          listedRelative.set(item.sessionId, rels)
        }
        rels.add(rel)
      }
      // A Session a device of the account erased lists nothing, though another device's record still names its files.
      const handoff = this.ctx.get('sessionHandoff')
      const account = this.ctx.identityUsers.actingUser()?.id
      const recordedIn = new Set<SessionId>()
      for (const [key, file] of elsewhere) {
        if (listed.has(key) || !(inPage.has(file.sessionId) || (finished && !stored.has(file.sessionId as SessionId)))) continue
        const header = headers.get(file.sessionId as SessionId)
        const fileComparable = comparable(file.path, header?.cwd)
        const rels = listedRelative.get(file.sessionId)
        if (listedComparable.has(`${file.sessionId}\0${fileComparable}`) || (rels !== undefined && matchesRelativePath(fileComparable, rels))) continue
        if (account !== undefined && handoff?.isErased(account, file.sessionId as SessionId) === true) continue
        const item = recordedArtifact(file)
        if (item !== undefined && (header === undefined || this.readableBy([item], header, hiding.get(header.id) ?? false).length > 0)) {
          items.push(item)
          recordedIn.add(item.sessionId)
        }
      }
      // A device that recorded its files before apps were listed by their build page names their source pages too.
      if (recordedIn.size > 0) {
        const bySession = new Map<SessionId, Artifact[]>()
        for (const item of items) {
          if (!recordedIn.has(item.sessionId)) continue
          const own = bySession.get(item.sessionId)
          if (own === undefined) bySession.set(item.sessionId, [item])
          else own.push(item)
        }
        const kept = new Set([...bySession].flatMap(([id, own]) => withoutSourcePages(own, headers.get(id)?.cwd)))
        shown = items.filter(item => !recordedIn.has(item.sessionId) || kept.has(item))
      }
    }
    return {
      items: shown.sort((a, b) => dated(b) - dated(a)),
      nextCursor: last === undefined || next >= snapshots.length ? null : cursorOf(last.header),
      scanned: next,
      total: snapshots.length,
    }
  }

  /**
   * Search the artifacts the acting user may read by what they are called, the conversation that made them, and
   * their own text, including PDF and Word text. The index is updated in the background from the stored Sessions;
   * a search answers from it at once and starts an update when Sessions changed since.
   * @param request - what the reader typed.
   * @param signal - carrier cancellation.
   * @returns the matching artifacts' ids, best first, and whether the index covered every Session.
   */
  @Remote('search')
  async search(request: ArtifactSearchRequest, signal: AbortSignal): Promise<ArtifactSearchValue> {
    this.scheduleIndex()
    const match = matchExpression(request.query)
    if (match === undefined) return { ids: [], complete: this.indexed }
    signal.throwIfAborted()
    const caller = this.ctx.identityUsers.actingUser()
    // Files that match themselves, by name, title, conversation context or text, come first; then the files of the
    // few conversations the sidebar's search ranks best, which brings in what a conversation made about a subject the
    // files never name. Only the best few: a long conversation that mentions the words once would bury the matches.
    const [own, conversations] = await Promise.all([
      this.index.search(match, this.config.searchLimit, hit => this.ctx.identityUsers.mayReach(hit, caller)),
      this.conversationsMatching(request.query, signal),
    ])
    const ids: ArtifactId[] = []
    const seen = new Set<string>()
    const add = (hit: { artifact: string; owner: string | undefined; project: string | undefined }): void => {
      if (seen.has(hit.artifact) || ids.length >= this.config.searchLimit || !this.ctx.identityUsers.mayReach(hit, caller)) return
      seen.add(hit.artifact)
      ids.push(hit.artifact as ArtifactId)
    }
    for (const hit of own) add(hit)
    if (ids.length < this.config.searchLimit && conversations.length > 0) {
      const bySession = await this.index.artifactsOf(conversations)
      for (const session of conversations) for (const hit of bySession.get(session) ?? []) add(hit)
    }
    return { ids, complete: this.indexed }
  }

  /**
   * The conversations the session search finds for a query, as the sidebar's search runs it: the reader's messages
   * and the replies of each conversation's current thread, within the acting user's account.
   * @param query - what the reader typed.
   * @param signal - carrier cancellation.
   * @returns matching Session ids, best first; empty where no session search is mounted or it fails.
   */
  private async conversationsMatching(query: string, signal: AbortSignal): Promise<string[]> {
    const provider = this.ctx.get('sessionQuery')
    if (provider === undefined || query.trim() === '') return []
    const caller = this.ctx.identityUsers.actingUser()
    try {
      // Do not restrict to `owner === caller.id`, because shared-project conversations may be owned by other members;
      // `mayReach` filters the returned headers to personal and shared-project sessions the caller can reach.
      const page = await provider.searchSessions({
        query: query.trim(),
        eventFilters: [
          { kind: 'type', values: ['user/message', 'assistant/message'] },
          { kind: 'surface', values: ['current'] },
        ],
        limit: this.config.searchSessionLimit * 4,
      }, { signal })
      return page.items
        .filter(item => this.ctx.identityUsers.mayReach(item.header, caller))
        .slice(0, this.config.searchSessionLimit)
        .map(item => item.header.id)
    } catch (error) {
      signal.throwIfAborted()
      // A session search that is off or failing leaves the files' own matches standing.
      this.ctx.logger('artifacts').debug('conversation search failed: %s', error instanceof Error ? error.message : String(error))
      return []
    }
  }

  /**
   * Start an index update, or run one more after the update in progress. A caller that knows which Session changed
   * names it: once every stored Session was indexed, that Session alone is read, where an update over all of them
   * lists every stored Session.
   * @param changed - the Session whose log changed; absent when any may have.
   */
  private scheduleIndex(changed?: SessionId): void {
    const wants = this.indexWanted
    if (changed === undefined || !this.indexedOnce) this.indexWanted = 'all'
    else if (wants === undefined) this.indexWanted = new Set([changed])
    else if (wants !== 'all') wants.add(changed)
    if (this.indexing !== undefined) return
    // Read through a call: a request made during an await sets the field again.
    const take = (): 'all' | Set<SessionId> | undefined => {
      const wanted = this.indexWanted
      this.indexWanted = undefined
      return wanted
    }
    this.indexing = (async () => {
      try {
        for (let wanted = take(); wanted !== undefined && !this.closing(); wanted = take()) {
          if (wanted === 'all') await this.updateIndex(this.stopped.signal)
          else for (const session of wanted) await this.indexStored(session, this.stopped.signal)
        }
      } catch (error) {
        // A failed update costs only this round; the next search or list starts another.
        this.ctx.logger('artifacts').debug('search index not updated: %s', error instanceof Error ? error.message : String(error))
      } finally {
        this.indexing = undefined
      }
    })()
  }

  /**
   * Index every stored Session whose revision moved since it was indexed, and forget Sessions gone from storage.
   * Sessions are indexed one at a time, newest first, so recent work is searchable soonest.
   * @param signal - stops the update when the service stops.
   */
  private async updateIndex(signal: AbortSignal): Promise<void> {
    this.indexed = false
    const snapshots = (await this.ctx.sessionPersistence.listSnapshots(signal)).sort((a, b) => newestFirst(a.header, b.header))
    const indexed = await this.index.revisions()
    const stored = new Set(snapshots.map(snapshot => snapshot.header.id as string))
    for (const session of indexed.keys()) if (!stored.has(session)) await this.index.remove(session)
    for (const snapshot of snapshots) {
      signal.throwIfAborted()
      // Checked here as well, without a turn of the event loop: an update that finds nothing changed ends within the
      // search that started it, which then answers as complete.
      if (indexed.get(snapshot.header.id) === indexedRevision(snapshot)) continue
      await this.indexSnapshot(snapshot, undefined, signal)
      // Each Session yields the event loop, so a first build never holds the Host's other work.
      await new Promise(resolve => setImmediate(resolve))
    }
    this.indexed = !signal.aborted
    if (this.indexed) this.indexedOnce = true
  }

  /**
   * Index one stored Session whose log changed, or forget it when it is gone from storage, without listing the others.
   * @param session - the Session.
   * @param signal - stops the update when the service stops.
   */
  private async indexStored(session: SessionId, signal: AbortSignal): Promise<void> {
    const snapshot = await this.ctx.sessionPersistence.snapshot(session, signal)
    if (snapshot === undefined) await this.index.remove(session)
    else await this.indexSnapshot(snapshot, await this.index.revision(session), signal)
  }

  /**
   * Build one stored Session's search documents when its revision moved since it was indexed.
   * @param snapshot - the stored Session.
   * @param indexed - the revision its documents were last built from, if any.
   * @param signal - stops the update when the service stops.
   * @returns whether its log was read.
   */
  private async indexSnapshot(snapshot: SessionPersistenceSnapshot, indexed: string | undefined, signal: AbortSignal): Promise<boolean> {
    const revision = indexedRevision(snapshot)
    if (indexed === revision) return false
    try {
      const inspection = await this.ctx.sessionPersistence.inspect(snapshot.header.id, signal)
      const items = collectArtifacts(inspection.meta, inspection.inheritedEventCount, inspection.events)
      const retrieving = { copies: false }
      const documents = await this.documentsOf(inspection.meta, inspection.events, items, signal, retrieving)
      // A Session indexed while a stored copy of it is still arriving is indexed again on the next round.
      await this.index.replace(snapshot.header.id, retrieving.copies ? `${revision}:retrieving` : revision, documents)
    } catch (error) {
      signal.throwIfAborted()
      // A Session that cannot be read is skipped this round and tried again on the next.
      this.ctx.logger('artifacts').debug('session %s not indexed: %s', snapshot.header.id, error instanceof Error ? error.message : String(error))
    }
    return true
  }

  /**
   * The search documents of one Session's artifacts.
   * @param header - the Session's metadata.
   * @param events - its whole log.
   * @param items - its artifacts.
   * @param signal - carrier cancellation.
   * @param retrieving - set when a stored copy is still arriving, so its text is not in these documents yet.
   * @returns one document per artifact.
   */
  private async documentsOf(
    header: SessionHeader, events: readonly SessionEvent[], items: readonly Artifact[], signal: AbortSignal,
    retrieving: { copies: boolean },
  ): Promise<SearchDocument[]> {
    if (items.length === 0) return []
    // The conversation's title, and the readable messages of each turn, by the time the turn started.
    let conversation = ''
    // Names of the files the reader attached anywhere in the conversation, such as the photo a picture was made from.
    const attached = new Set<string>()
    const turns: Array<{ time: number; text: string }> = []
    for (const event of events) {
      const type = event.type as string
      const data: unknown = event.data
      if (type === 'session/title' && typeof data === 'object' && data !== null && 'title' in data && typeof data.title === 'string') {
        conversation = data.title
      } else if (type === 'turn/start') {
        turns.push({ time: event.time, text: '' })
      } else if (event.type === 'user/message' || event.type === 'assistant/message') {
        const content: unknown = event.type === 'user/message' ? event.data.content : event.data.message.content
        if (!Array.isArray(content)) continue
        if (event.type === 'user/message') {
          for (const block of content as unknown[]) {
            const attachment = typeof block === 'object' && block !== null && 'attachment' in block ? block.attachment : undefined
            if (typeof attachment === 'object' && attachment !== null && 'name' in attachment && typeof attachment.name === 'string') {
              attached.add(attachment.name.replace(/\.[^.]+$/u, '').replace(/[-_.]+/gu, ' '))
            }
          }
        }
        const text = readableText(content.flatMap((block: unknown) => (
          typeof block === 'object' && block !== null && 'type' in block && block.type === 'text' && 'text' in block && typeof block.text === 'string'
            ? [block.text]
            : []
        )).join(' '))
        if (text === '') continue
        const turn = turns.at(-1) ?? { time: event.time, text: '' }
        if (turns.length === 0) turns.push(turn)
        if (turn.text.length < this.config.searchContextChars) turn.text = `${turn.text} ${text}`.slice(0, this.config.searchContextChars)
      }
    }
    const turnText = (time: number): string => {
      let found = ''
      for (const turn of turns) {
        if (turn.time > time) break
        found = turn.text
      }
      return found
    }
    const locate = this.locator(header, signal)
    // The Markdown and text files the log wrote whole, rebuilt once per Session and only when a file needs it.
    let rebuilt: Promise<ReadonlyMap<string, string>> | undefined
    const logTexts = (): Promise<ReadonlyMap<string, string>> => {
      rebuilt ??= import('@aeven/host-artifact-previews').then(({ rebuildTexts }) => rebuildTexts(events), () => new Map<string, string>())
      return rebuilt
    }
    const documents: SearchDocument[] = []
    for (const item of items) {
      const folders = item.path.split(/[\\/]/u).slice(-3, -1).join(' ')
      documents.push({
        artifact: item.id,
        session: header.id,
        owner: header.owner,
        project: header.project,
        name: `${item.name} ${folders}`,
        title: item.title,
        context: `${conversation} ${[...attached].join(' ')} ${turnText(item.createdAt)}`.slice(0, this.config.searchContextChars),
        content: await this.contentOf(item, locate, signal, logTexts, retrieving),
      })
    }
    return documents
  }

  /**
   * An artifact's own text for the index: a Markdown, text or HTML file's text, and a PDF, Word or other office
   * file's text through the document extractor, read from the file here or else from its stored copy. Read once per
   * file version.
   * @param item - the artifact.
   * @param locate - finds the Session's files on this device.
   * @param signal - carrier cancellation.
   * @param logTexts - the Markdown and text files the log wrote whole.
   * @param retrieving - set when the item's stored copy is not on this device yet and is being retrieved.
   * @returns the text, cut to `searchContentChars`; empty for a picture, a clip, or an unreadable file.
   */
  private async contentOf(
    item: Artifact,
    locate: (path: string) => Promise<{ target: FsTarget; info: FsInfo } | undefined>,
    signal: AbortSignal,
    logTexts: () => Promise<ReadonlyMap<string, string>>,
    retrieving: { copies: boolean },
  ): Promise<string> {
    if (item.kind === 'image' || item.kind === 'video') return ''
    const name = artifactName(item.path)
    const plain = /\.(md|markdown|txt)$/iu.test(name)
    const html = /\.html?$/iu.test(name)
    // An optional service: a Host composed without document extraction indexes names and context only.
    const extractor = this.ctx.get('documentExtract')
    const extract = !plain && !html && extractor !== undefined && extractor.accepts(name, '')
    if (!plain && !html && !extract) return ''
    let located: { target: FsTarget; info: FsInfo } | undefined
    try {
      located = item.stored === true ? undefined : await locate(item.path)
    } catch {
      // A path this device cannot resolve reads as not here; its stored copy may stand for it.
      located = undefined
    }
    const key = located !== undefined
      ? `file\0${located.target.displayPath}\0${String(located.info.version)}\0${String(located.info.size ?? '')}`
      : item.attachmentId === undefined ? undefined : `copy\0${item.attachmentId}`
    // A Markdown or text file on neither this device nor a stored copy is indexed by the text its log wrote.
    if (key === undefined) return plain ? ((await logTexts()).get(item.path) ?? '').replace(/\s+/gu, ' ').trim().slice(0, this.config.searchContentChars) : ''
    const kept = await this.index.text(key)
    if (kept !== undefined) return kept
    let bytes: Uint8Array | undefined
    try {
      if (located !== undefined) {
        const fs = this.ctx.get('fs')
        if (fs !== undefined && (located.info.size ?? 0) <= this.config.searchExtractBytes) {
          bytes = await fs.readBytes(located.target, signal, this.config.searchExtractBytes)
        }
      } else if (item.attachmentId !== undefined) {
        const attachments = this.ctx.get('attachments')
        const path = attachments?.fileHostPath({ attachmentId: item.attachmentId } as FileAttachmentRef)
        if (attachments !== undefined && path !== undefined) {
          // A copy another device of the account stored is retrieved without holding the search for its download; it
          // keeps no text until then, so a later round reads it once it arrives.
          const id = brandString<AttachmentId>(item.attachmentId)
          if (!await attachments.hasObject(id)) {
            void attachments.retrieveObject(id).catch((error: unknown) => {
              this.ctx.logger.warn(`artifacts: retrieving the stored copy of ${item.path} failed: ${String(error)}`)
            })
            retrieving.copies = true
            return ''
          }
          const info = await stat(path)
          if (info.size <= this.config.searchExtractBytes) {
            const data = await readFile(path, { signal })
            if (data.byteLength <= this.config.searchExtractBytes) bytes = new Uint8Array(data)
          }
        }
      }
    } catch {
      // A file that vanished or cannot be read keeps no text, so a later round reads it again.
      return ''
    }
    let text = ''
    if (bytes !== undefined) {
      if (extract) {
        try {
          text = (await extractor.extract({ data: bytes, name, mediaType: '' }, signal)).text
        } catch {
          // A document no reader can open is found by its name and conversation alone.
          text = ''
        }
      } else {
        text = new TextDecoder().decode(bytes.subarray(0, this.config.searchContentChars * 4))
        if (html) text = text.replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/giu, ' ').replace(/<[^>]+>/gu, ' ').replace(/&[#\w]+;/gu, ' ')
      }
    }
    text = text.replace(/\s+/gu, ' ').trim().slice(0, this.config.searchContentChars)
    await this.index.keepText(key, text)
    return text
  }

  /**
   * Keep an account's complete answer for its next first-page call, and in the cache file for the first after a restart.
   * @param account - the account's key in `answers`.
   * @param value - a complete answer: every page read.
   */
  private keepAnswer(account: string, value: ArtifactListValue): void {
    this.answers.set(account, value)
    this.dirty = true
    this.save()
  }

  /** Read the cache file once; a missing, unreadable or older file starts an empty cache and keeps no answer. */
  private async load(): Promise<void> {
    if (this.config.cacheFile === undefined) return
    try {
      const parsed = JSON.parse(await readFile(this.config.cacheFile, 'utf8')) as {
        version?: unknown
        sessions?: Record<string, CachedSession> | null
        answers?: Record<string, Partial<ArtifactListValue> | null> | null
        scannedFrom?: Record<string, unknown> | null
      }
      if (parsed.version !== CACHE_VERSION || typeof parsed.sessions !== 'object' || parsed.sessions === null) return
      for (const [id, entry] of Object.entries(parsed.sessions)) {
        const complete = Array.isArray(entry.items) && typeof entry.hidden === 'boolean' && Array.isArray(entry.produced)
          && typeof entry.settled === 'boolean'
        if (typeof entry.revision === 'string' && complete) {
          this.cache.set(id as SessionId, entry)
          if (Array.isArray(entry.missing)) {
            const paths = new Set<string>(entry.missing)
            this.producedMissing.set(id as SessionId, { produced: entry.produced, paths })
          }
        }
      }
      for (const [account, answer] of Object.entries(parsed.answers ?? {})) {
        const whole = answer !== null && Array.isArray(answer.items) && answer.nextCursor === null
          && typeof answer.scanned === 'number' && typeof answer.total === 'number'
        if (whole) this.answers.set(account, answer as ArtifactListValue)
      }
      for (const [account, from] of Object.entries(parsed.scannedFrom ?? {})) {
        if (typeof from === 'string' && this.answers.has(account)) this.scannedFrom.set(account, from)
      }
    } catch {
      // No cache file yet, or one this build cannot read: every Session is derived from its log again.
    }
  }

  /** Schedule a debounced write of the cache file so multi-page scans serialize lists.json once instead of per page. */
  private save(): void {
    if (this.config.cacheFile === undefined || !this.dirty || this.saveTimer !== undefined) return
    this.saveTimer = setTimeout(() => {
      this.saveTimer = undefined
      this.flushSave()
    }, 1500)
  }

  /** Write the cache file now when it lags the memory cache; one write at a time, through a temporary name. */
  private flushSave(): void {
    const file = this.config.cacheFile
    if (file === undefined || !this.dirty) return
    this.dirty = false
    const body = JSON.stringify({
      version: CACHE_VERSION,
      sessions: Object.fromEntries(this.cache),
      answers: Object.fromEntries(this.answers),
      scannedFrom: Object.fromEntries(this.scannedFrom),
    })
    this.writing = this.writing.then(async () => {
      await mkdir(dirname(file), { recursive: true })
      const temporary = `${file}.${String(process.pid)}.tmp`
      await writeFile(temporary, body)
      await rename(temporary, file)
    }).catch((error: unknown) => {
      // A failed write costs only a longer first read after a restart; the next list call tries again.
      this.dirty = true
      this.ctx.logger('artifacts').debug('cache not written: %s', error instanceof Error ? error.message : String(error))
    })
  }

  /**
   * The artifacts that can still be shown: those whose file is on this device now, each given its version token,
   * and, marked missing, those whose file is gone but whose stored copy stands for it, and those another device of
   * the account recorded as holding, whether or not that device is reachable. Before any other device has recorded
   * its files, a file that would be on this device, under its home folder or in the account's Aeven folder, and is
   * not, was removed and is left out, and any other file is listed. Each shown artifact
   * carries its card picture's id where a Host plugin draws pictures. Checked on every read, because a file can be
   * deleted or moved without its Session changing; a check never waits for a sync to bring the file. A page, PDF or
   * document the log does not place in a set is placed by the skill source file beside it on disk, which a command
   * may have written without a file tool; each folder is checked once.
   * @param items - one Session's artifacts.
   * @param header - that Session's metadata, whose working directory relative paths resolve against.
   * @param signal - carrier cancellation.
   * @param others - the files the account's other devices recorded as holding, by `<sessionId>\0<path>`, with their
   * picture ids; undefined before any other device has recorded its files.
   * @returns the artifacts that can be shown.
   */
  private async present(
    items: readonly Artifact[], header: SessionHeader, signal: AbortSignal, others?: ReadonlyMap<string, PresentFile>,
  ): Promise<Artifact[]> {
    const fs = this.ctx.get('fs')
    if (fs === undefined) return items.filter(item => item.project !== true)
    const locate = this.locator(header, signal)
    const exists = async (path: string): Promise<boolean> => {
      try {
        return await locate(path) !== undefined
      } catch {
        // A path this device cannot resolve or read holds nothing here.
        return false
      }
    }
    const folders = new Map<string, Promise<Artifact['family']>>()
    const familyOf = (path: string): Promise<Artifact['family']> => {
      const folder = path.slice(0, Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1)
      let found = folders.get(folder)
      if (found === undefined) {
        found = (async () => {
          for (const [name, family] of Object.entries(SOURCE_FAMILY)) if (await exists(`${folder}${name}`)) return family
          return undefined
        })()
        folders.set(folder, found)
      }
      return found
    }
    // An optional service: a Host composed without card pictures lists the files alone.
    const thumbs = this.ctx.get('artifactThumbs')
    const home = `${homedir()}${sep}`
    /** Whether a file that is not here could be on another device: one outside this device's home and Aeven folder. */
    const elsewhere = async (path: string): Promise<boolean> => {
      const windows = /^[A-Za-z]:[\\/]/u.test(path)
      if (!windows && !isAbsolute(path) && header.cwd === undefined) return false
      const absolute = windows || isAbsolute(path) ? path : resolve(header.cwd ?? '', path)
      if (absolute.startsWith(home)) return false
      const folder = this.ctx.get('aevenFolder')
      if (folder === undefined || header.owner === undefined) return true
      try {
        return await folder.localPath(header.owner, absolute) === undefined
      } catch {
        // An Aeven folder that cannot be read places no path; the file then counts as another device's.
        return true
      }
    }
    /** The picture id of an artifact whose card shows its stored copy. */
    const ofCopy = (item: Artifact): string | undefined =>
      item.attachmentId === undefined ? undefined : thumbs?.idOfCopy(item.path, item.attachmentId)
    /**
     * Whether a page on this device is the page of an app the Session made: its folder is a project the preview runs,
     * and that folder's `package.json` was written after the Session began, which leaves out a project the Session
     * only changed.
     */
    const madeHere = async (page: string): Promise<boolean> => {
      if (!isAbsolute(page) || await this.ctx.get('appProjects')?.projectAt(page) === undefined) return false
      const manifest = await stat(join(dirname(page), 'package.json')).catch(() => undefined)
      if (manifest === undefined || manifest.birthtimeMs < header.createdAt) return false
      // An app made outside every workspace becomes a hidden one of the account's, so its files reach the other
      // devices. The checks above show the folder on this disk is the Session's, also for a copy of a log another
      // device last wrote.
      this.ctx.get('workingDirectory')?.adoptFolder(header, dirname(page))
      return true
    }
    // Created lists what a Session's own results name; a published site is never listed apart from the app it came from.
    const shown = await Promise.all(items.map(async (candidate): Promise<Artifact | undefined> => {
      const { project, ...item } = candidate
      // A stored copy is the artifact itself and never changes, so there is no file to look for.
      if (item.stored === true) {
        const thumb = ofCopy(item)
        return thumb === undefined ? item : { ...item, thumb }
      }
      let version: string | undefined
      let target: FsTarget | undefined
      try {
        const located = await locate(item.path)
        if (located !== undefined) {
          target = located.target
          version = `${String(located.info.version)}:${String(located.info.size ?? '')}`
        }
      } catch {
        // A path this device cannot resolve or read, such as another device's home folder, is not here.
      }
      // An app with no page file of its own, such as a TanStack Start project, is listed by the page its folder's
      // address stands for, with its `package.json` as the file whose version the card follows. That holds however the
      // log names the page, also when only a reply does.
      if (version === undefined && item.kind === 'page' && artifactName(item.path) === 'index.html') {
        const manifest = await locate(join(dirname(item.path), 'package.json')).catch(() => undefined)
        // The log names the page relative to the Session's folder, or by its place on the device that wrote it; the
        // app's folder on this device is the one its manifest was found in.
        const beside = manifest === undefined ? undefined : join(dirname(manifest.target.displayPath), 'index.html')
        const page = beside !== undefined && isAbsolute(beside) ? beside : item.path
        if (manifest !== undefined && await madeHere(page)) {
          const paths = [...new Set([item.path, page])]
          const thumb = await thumbs?.idOf(header.id, item.path, locate, item.edited).catch(() => undefined)
          const published = this.ctx.get('appProjects')?.published(header.id, paths)
          const publishedUrl = this.ctx.get('appProjects')?.publishedUrl?.(header.id, paths)
          const manifestVersion = `${String(manifest.info.version)}:${String(manifest.info.size ?? '')}`
          for (const path of paths) this.ctx.get('appProjects')?.keepCopy(header.id, path, header.owner, `${manifestVersion}:${String(item.edited ?? '')}`)
          return {
            ...item,
            version: manifestVersion,
            ...published === undefined ? {} : { published },
            ...publishedUrl === undefined ? {} : { publishedUrl },
            ...thumb === undefined ? {} : { thumb },
          }
        }
      }
      if (version !== undefined && target !== undefined) {
        if (project === true && !await madeHere(target.displayPath)) return undefined
        const placed = item.family === undefined && (item.kind === 'page' || item.kind === 'pdf' || item.kind === 'document')
        const family = placed ? await familyOf(item.path) : undefined
        const resolved = target
        const title = item.kind === 'page'
          ? await this.titleOf(`${item.path}\0${version}`, () => this.fileOpening(resolved, signal))
          : undefined
        let thumb: string | undefined
        try {
          thumb = await thumbs?.idOf(header.id, item.path, locate, item.edited)
        } catch {
          // A file that vanished between the two checks has no picture id this round.
          thumb = undefined
        }
        const published = item.kind === 'page'
          ? this.ctx.get('appProjects')?.published(header.id, [item.path, resolved.displayPath])
          : undefined
        const publishedUrl = item.kind === 'page'
          ? this.ctx.get('appProjects')?.publishedUrl?.(header.id, [item.path, resolved.displayPath])
          : undefined
        // A page's folder is kept for the account's other devices, under each path a preview may open it by.
        if (item.kind === 'page') {
          const stamp = `${version}:${String(item.edited ?? '')}`
          for (const path of new Set([item.path, resolved.displayPath])) {
            this.ctx.get('appProjects')?.keepCopy(header.id, path, header.owner, stamp)
          }
        }
        return {
          ...item,
          version,
          ...title === undefined ? {} : { title },
          ...published === undefined ? {} : { published },
          ...publishedUrl === undefined ? {} : { publishedUrl },
          ...family === undefined ? {} : { family },
          ...thumb === undefined ? {} : { thumb },
        }
      }
      // A page's stored copy lacks the folder it loads its styles, scripts and pictures from; any other kind's copy
      // is the whole file and stands for it.
      if (item.attachmentId !== undefined && item.kind !== 'page') {
        const thumb = ofCopy(item)
        return { ...item, missing: true as const, ...thumb === undefined ? {} : { thumb } }
      }
      // A film whose video is yet to be rendered is listed without a file: its card asks for the video.
      if (item.pending === true) return { ...item, missing: true as const }
      const key = `${header.id}\0${item.path}`
      // A file another device recorded as holding is listed whether that device is reachable or not; a page opens in
      // its conversation from the copy that device kept. Before any other device has recorded its files, every file
      // another device may hold is listed. A page that is only a candidate app is listed from another device's record
      // of it, never on a guess.
      if (others !== undefined ? !others.has(key) : project === true || !await elsewhere(item.path)) return undefined
      const thumb = others?.get(key)?.thumb ?? await thumbs?.known(header.id, item.path)
      const relative = header.cwd !== undefined && isAbsolute(item.path) && item.path.startsWith(`${header.cwd}/`)
        ? [item.path.slice(header.cwd.length + 1)]
        : []
      const published = item.kind === 'page'
        ? this.ctx.get('appProjects')?.published(header.id, [item.path, ...relative])
        : undefined
      const publishedUrl = item.kind === 'page'
        ? this.ctx.get('appProjects')?.publishedUrl?.(header.id, [item.path, ...relative])
        : undefined
      return {
        ...item,
        missing: true as const,
        ...published === undefined ? {} : { published },
        ...publishedUrl === undefined ? {} : { publishedUrl },
        ...thumb === undefined ? {} : { thumb },
      }
    }))
    return shown.filter(item => item !== undefined)
  }

  /**
   * How to find a Session's files on this device. A deployment that confines reads asks `workspaceFiles` alone.
   * Otherwise: a path as written, a relative path of a Session with no working
   * directory in its workspace, and a path another device of the account wrote in its Aeven folder in this device's.
   * @param header - the Session's metadata.
   * @param signal - carrier cancellation.
   * @returns the finder; it answers undefined for a file not here.
   */
  private locator(header: SessionHeader, signal: AbortSignal): (path: string) => Promise<{ target: FsTarget; info: FsInfo } | undefined> {
    const fs = this.ctx.get('fs')
    if (fs === undefined) return () => Promise.resolve(undefined)
    const where = header.cwd === undefined ? { signal } : { cwd: header.cwd, signal }
    const workspaceFiles = this.ctx.get('workspaceFiles')
    const user = this.ctx.identityUsers.actingUser()
    // Check once per Session whether its recorded cwd exists locally, so deleted files in a local cwd skip workspaceFiles.
    let cwdLocal: Promise<boolean> | undefined
    const isCwdLocal = (): Promise<boolean> => {
      if (header.cwd === undefined) return Promise.resolve(false)
      cwdLocal ??= fs.resolve(header.cwd, { signal })
        .then(target => fs.stat(target, signal))
        .then(info => info !== undefined)
        .catch(() => false)
      return cwdLocal
    }
    let workspaceUnavailable = false
    const locateInWorkspace = async (path: string): Promise<{ target: FsTarget; info: FsInfo } | undefined> => {
      if (workspaceFiles === undefined || workspaceUnavailable) return undefined
      try {
        return await this.ctx.identityUsers.runAs(user, () => workspaceFiles.locateFile(header.id, path, signal, false))
      } catch (error: unknown) {
        const code = (error as { code?: unknown } | null)?.code
        if (code === 'session/not-found' || (error instanceof Error && error.name === 'WorkingDirectoryUnavailableError')) {
          workspaceUnavailable = true
        }
        // A path outside the workspace, or a Session with no local directory here, falls back to direct resolution.
        return undefined
      }
    }
    const cwdPrefix = header.cwd === undefined ? undefined : `${header.cwd.replace(/[/\\]+$/u, '')}/`
    // Where reads are confined, a path a conversation names is found only where that conversation may read: its
    // workspace, its account's other workspaces and its account's Aeven folder. Resolved as written, it would name
    // any file of the Host.
    if (workspaceFiles?.confinesReads === true) return locateInWorkspace
    return async (path: string): Promise<{ target: FsTarget; info: FsInfo } | undefined> => {
      const absolute = isAbsolute(path) || /^[A-Za-z]:[\\/]/u.test(path)
      // A relative path in a Session with no working directory resolves against the Session's workspace first,
      // never against this Host process's own working directory.
      if (header.cwd === undefined && !absolute) {
        const located = await locateInWorkspace(path)
        if (located !== undefined) return located
      }
      const target = await fs.resolve(path, where)
      const info = await fs.stat(target, signal)
      if (info !== undefined) return { target, info }
      // A Session whose working directory was recorded on another device (such as a shared project or synced
      // workspace) maps both relative paths and that device's absolute paths through workspaceFiles.
      const underCwd = !absolute || (cwdPrefix !== undefined && path.replaceAll('\\', '/').startsWith(cwdPrefix))
      if ((header.cwd !== undefined || absolute) && !(underCwd && await isCwdLocal())) {
        const located = await locateInWorkspace(path)
        if (located !== undefined) return located
      }
      // A file another device of the account wrote into its Aeven folder, such as the cloud workspace, is found at
      // the same place in this device's Aeven folder, which the folder sync keeps in step.
      const folder = this.ctx.get('aevenFolder')
      const owner = user?.id ?? header.owner
      if (folder === undefined || owner === undefined || !absolute) return undefined
      const local = await folder.localPath(owner, path)
      if (local === undefined || local === path) return undefined
      const synced = await fs.resolve(local, { signal })
      const syncedInfo = await fs.stat(synced, signal)
      return syncedInfo === undefined ? undefined : { target: synced, info: syncedInfo }
    }
  }

  /**
   * A page version's own `<title>`, read once per key.
   * @param key - the file's path and version.
   * @param opening - reads the page's opening.
   * @returns the title, or undefined when the page declares none or cannot be read.
   */
  private titleOf(key: string, opening: () => Promise<string | undefined>): Promise<string | undefined> {
    let title = this.titles.get(key)
    if (title === undefined) {
      // An unreadable page keeps the title its log gave it.
      title = opening().then(text => (text === undefined ? undefined : htmlTitle(text)), () => undefined)
      this.titles.set(key, title)
    }
    return title
  }

  /** The opening of a page on this device, read as a stream so the rest is never decoded. */
  private async fileOpening(target: FsTarget, signal: AbortSignal): Promise<string> {
    const fs = this.ctx.get('fs')
    if (fs === undefined) return ''
    let text = ''
    for await (const chunk of await fs.streamText(target, signal)) {
      text += chunk
      if (text.length >= this.config.titleChars) break
    }
    return text
  }

}

/**
 * The position a cursor names.
 * @param cursor - a cursor this service issued.
 * @returns the creation time and id the cursor encodes.
 */
function positionOf(cursor: ArtifactCursor): Position {
  const split = cursor.indexOf(':')
  return { createdAt: Number(cursor.slice(0, split)), id: cursor.slice(split + 1) as SessionId }
}

export default ArtifactsService
