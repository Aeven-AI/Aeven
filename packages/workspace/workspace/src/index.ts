/**
 * Workspace entity registry (`ctx.workspaceRegistry`): durable workspace records,
 * stable registry order, and header-validated session membership over the
 * domain data form.
 * @module @aeven/workspace
 */

import type {} from '@aeven/session-handoff'
import { randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { SessionHeader, SessionId } from '@aeven/session'
import type {} from '@aeven/session-persistence'
import type { DomainGlobal, KvTable } from '@aeven/storage-domain'
import { accountNow, caughtUp, laterThan } from '@aeven/sync'
import { WorkspaceDefaultImmutableError, WorkspaceEntity } from './entity.ts'
import type { WorkspaceEntityHost } from './entity.ts'

export { WorkspaceDefaultImmutableError, WorkspaceMoveInvalidError, WorkspaceSessionHeldError } from './entity.ts'
import { defaultWorkspaceTitle, realpathNormalize } from './paths.ts'
import { placeManagedWorkspace } from './placement.ts'
import { directoryClaim, kindPathAgrees, workspaceDomainSpec } from './spec.ts'
import type { WorkspaceDomainState, WorkspaceRecord } from './spec.ts'
import { WorkspaceSync, type SyncedWorkspaces, type SyncedWorkspace, type TrashMarks } from './sync.ts'
import type {
  FolderWorkspace,
  SessionFilingRequest,
  SessionPlacement,
  Workspace,
  WorkspaceConflict,
  WorkspaceConflictChoice,
  WorkspaceConflictSource,
  WorkspaceFileStatus,
  WorkspaceId as WorkspaceIdBrand,
} from './types.ts'

export type {
  FolderWorkspace,
  SessionFilingRequest,
  SessionPlacement,
  Workspace,
  SessionFilesHolder,
  WorkspaceConflict,
  WorkspaceConflictChoice,
  WorkspaceConflictSource,
  WorkspaceFileFailure,
  WorkspaceFileState,
  WorkspaceFileStatus,
  WorkspaceKind,
} from './types.ts'
export {
  INITIAL_WORKSPACE_DOMAIN_STATE,
  directoryClaim,
  kindPathAgrees,
  WORKSPACE_KINDS,
  workspaceDomainSpec,
  workspaceDomainState,
  workspaceRecord,
} from './spec.ts'
export type { WorkspaceDomainState, WorkspaceRecord } from './spec.ts'
export { realpathNormalize } from './paths.ts'
export {
  fitsDisk, hintedDirectory, locationHint, MANAGED_PROJECTS_FOLDER, MANAGED_SHARED_PROJECTS_FOLDER, MANAGED_TRANSFER_FOLDER,
  markedDirectory, namesWorkspace, placeManagedProject, placeManagedWorkspace, placeWorkspace, WORKSPACE_MARKER, writeMarker,
} from './placement.ts'
export { WorkspaceFileStatusReport } from './file-status.ts'
export {
  PROJECT_MEMBERS_DOCUMENT, PROJECT_MEMBERS_MAP, PROJECT_PEERS_DOCUMENT, PROJECT_PEERS_MAP, SHARED_WORKSPACES_DOCUMENT,
  SHARED_WORKSPACES_MAP, SYNCED_FOLDERS_DOCUMENT, SYNCED_FOLDERS_MAP,
} from './shared-projects.ts'
export type { ProjectPeer, SharedProjectRole, SharedWorkspace } from './shared-projects.ts'
export { AccountPasses } from './passes.ts'
export { byRecentUse, onBatteryPower } from './power.ts'

/** The device-local account value that records whether the user paused file sync here. */
const FILES_PAUSED = 'workspace/files-paused'

/** Whether a registry without a built-in workspace seeds one (the schema default). */
export const DEFAULT_SEED_DEFAULT_WORKSPACE = true

/** Display title a newly seeded built-in workspace is given (the schema default). */
export const DEFAULT_DEFAULT_WORKSPACE_TITLE = 'Chats'

/** Days a session or workspace stays in the Trash before it is deleted for good (the schema default). */
export const DEFAULT_TRASH_DAYS = 14

/** Milliseconds between two checks for Trash items whose days ran out (the schema default). */
export const DEFAULT_TRASH_SWEEP_MS = 60 * 60 * 1000

/** Milliseconds in one day. */
const DAY_MS = 24 * 60 * 60 * 1000

/** Plugin configuration for the registry. */
export interface Config {
  /** Whether a registry without a built-in workspace seeds one at startup (default: true). */
  seedDefaultWorkspace?: boolean
  /** Display title given to a newly seeded workspace (default: `Chats`). */
  defaultWorkspaceTitle?: string
  /**
   * Whether a workspace another device published without a directory is one this Host continues as its own
   * (default: false). Off, it stays the other device's, as every received workspace does.
   */
  pathlessWorkspaces?: boolean
  /**
   * The absolute directory under which a Host serving many accounts gives every workspace an account owns a folder:
   * one created by title, and one received or kept here without a folder, is bound to
   * `<managedRoot>/<owner>/.aeven-projects/<workspace id>`. Omitted, such a workspace stays without a folder.
   */
  managedRoot?: string
  /** Days a session or workspace stays in the Trash before it is deleted for good (default: 14). */
  trashDays?: number
  /** Milliseconds between two checks for Trash items whose days ran out (default: one hour). */
  trashSweepMs?: number
}

/** Identifies one workspace record (see `src/types.ts` for the brand rationale). */
export type WorkspaceId = WorkspaceIdBrand

/**
 * What a new workspace needs done under its id before any reader sees the workspace, such as its link to a shared
 * project: without it, file sync would take the folder for one of the account's own. When it rejects, no workspace is
 * made. An existing workspace that the call returns instead is prepared too.
 */
export type WorkspacePreparation = (id: WorkspaceId) => Promise<void>

/**
 * Whether one workspace is folder-backed, narrowing {@link Workspace.path} to a
 * present string. The registry's own `create` is the only producer of folder
 * workspaces today, but consumers must not rely on that: the narrowing is how
 * a caller that genuinely needs a directory states the requirement instead of
 * asserting it.
 * @param workspace - any workspace.
 * @returns true when the workspace has a canonical directory path.
 */
export function isFolderWorkspace(workspace: Workspace): workspace is FolderWorkspace {
  return workspace.kind === 'folder' && workspace.path !== undefined
}

/**
 * Brand a string as a {@link WorkspaceId}.
 * @param id - Raw workspace id string.
 * @returns the same string, branded at compile time.
 */
export function WorkspaceId(id: string): WorkspaceId {
  return id as WorkspaceId
}

/**
 * An archiveSession request named a session neither live nor in session
 * persistence — a definite miss only; storage faults propagate as themselves.
 */
export class WorkspaceUnknownSessionError extends Error {
  /**
   * @param sessionId - The unknown session id.
   */
  constructor(readonly sessionId: SessionId) {
    super(`cannot archive session '${sessionId}': live sessions and session persistence hold no such session`)
    this.name = 'WorkspaceUnknownSessionError'
  }
}

/** A workspace reorder named a source or anchor absent from the durable registry order. */
export class WorkspaceOrderInvalidError extends Error {
  /**
   * @param workspaceId - Missing source or anchor id.
   */
  constructor(readonly workspaceId: WorkspaceId) {
    super(`cannot reorder unknown workspace '${workspaceId}'`)
    this.name = 'WorkspaceOrderInvalidError'
  }
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    workspaceRegistry: WorkspaceRegistry
  }
}

interface BootstrapGroup {
  readonly path: string
  readonly headers: SessionHeader[]
  readonly newestAt: number
}

const sameIds = (left: readonly WorkspaceId[], right: readonly WorkspaceId[]): boolean =>
  left.length === right.length && left.every((id, index) => id === right[index])

const compareHeaders = (left: SessionHeader, right: SessionHeader): number =>
  right.createdAt - left.createdAt || String(left.id).localeCompare(String(right.id))

/**
 * Durable workspace registry. Startup waits for `sessionPersistence`, builds
 * one canonical-cwd header index, completes the one-time history bootstrap,
 * and re-derives membership from that index before the service becomes
 * active. The persistence dependency is mandatory so an unavailable peer can
 * never be mistaken for an empty history and commit the initialized marker.
 *
 * Membership is re-derived rather than trusted because the durable record is
 * not safe to trust alone: its domain is a whole-document store with no
 * cross-process write locking, so another Host sharing this storage root can
 * replace the record with a snapshot that never saw these Sessions. A cwd that
 * canonically equals an existing Workspace's path is the one fact that
 * survives on its own.
 */
export class WorkspaceRegistry extends Service {
  static inject = ['storageDomain', 'sessionPersistence']

  // Inline schema call: the config catalog walks `static Config` statically.
  static Config: z<Config> = z.object({
    /**
     * Whether a registry with no built-in workspace seeds one at startup. On by
     * default: a first run must be able to accept a message without first
     * demanding a folder, and an off deployment has to opt out explicitly.
     */
    seedDefaultWorkspace: z.boolean().default(DEFAULT_SEED_DEFAULT_WORKSPACE),
    /**
     * Display title of the seeded workspace. A durable record keeps the title it
     * was seeded with; this only names one at creation time.
     */
    defaultWorkspaceTitle: z.string().default(DEFAULT_DEFAULT_WORKSPACE_TITLE),
    /**
     * Whether a workspace another device published without a directory is one
     * this Host continues as its own. Off by default: a received workspace stays
     * the device's that made it.
     */
    pathlessWorkspaces: z.boolean().default(false),
    /**
     * The absolute directory under which a Host serving many accounts gives
     * every workspace an account owns a folder of its own, so a workspace
     * created by title offers what a folder workspace offers. Omitted by
     * default: a device that chooses its folders gives none unasked.
     */
    managedRoot: z.string(),
    /**
     * Days a session or workspace stays in the Trash before it is deleted for
     * good. Fourteen by default, as long as a reader expects to be able to
     * take back a delete made by mistake.
     */
    trashDays: z.natural().min(1).default(DEFAULT_TRASH_DAYS),
    /**
     * Milliseconds between two checks for Trash items whose days ran out. An
     * item outlives its days by at most this much; the check also runs at start.
     */
    trashSweepMs: z.natural().min(1000).default(DEFAULT_TRASH_SWEEP_MS),
  })

  private table?: KvTable<WorkspaceId, WorkspaceRecord>
  private global?: DomainGlobal<WorkspaceDomainState>
  private state?: WorkspaceDomainState
  private readonly entities = new Map<WorkspaceId, WorkspaceEntity>()
  private readonly headers = new Map<SessionId, SessionHeader>()
  /** The indexed sessions of each shared project, by project id; subagent sessions are left out, as none is filed. */
  private readonly projectSessions = new Map<string, Set<SessionId>>()
  /** Imported sessions whose shared workspace has not reached this device yet, by shared workspace name. */
  private readonly unfiled = new Map<SessionId, string>()
  /** Observers of sessions filed after their workspace arrived from another device. */
  private readonly lateFiling = new Set<() => void>()
  /** Accounts whose ownerless workspaces this process already claimed. */
  private readonly claimed = new Set<string>()
  /** Accounts whose archive marks this process completed with the sessions archived here. */
  private readonly archiveSeeded = new Set<string>()
  private readonly sessionPaths = new Map<SessionId, string>()
  private readonly invalidSessionPaths = new Map<SessionId, string>()
  private operationTail: Promise<void> = Promise.resolve()
  private readonly synced: WorkspaceSync
  /** Device-local file statuses the file sync Consumers report; never persisted or synced. */
  private readonly fileStatuses = new Map<WorkspaceId, WorkspaceFileStatus>()
  /** File sync Consumers that list and resolve conflicting versions. */
  private readonly conflictSources = new Set<WorkspaceConflictSource>()

  private readonly host: WorkspaceEntityHost = {
    table: () => this.requireTable(),
    sessionPath: id => this.sessionPaths.get(id),
    sessionOwner: id => this.headers.get(id)?.owner,
    recordsNoDirectory: (id) => {
      const header = this.headers.get(id)
      return header !== undefined && header.cwd === undefined
    },
    replicated: (id) => {
      const header = this.headers.get(id)
      return header?.replica === true || (header?.owner !== undefined
        && this.ctx.get('sessionHandoff')?.shared(header.owner, id) === true)
    },
    titleChanged: () => {
      this.publish()
      this.ctx.emit('workspace/changed')
    },
    readSessionHeader: id => this.readSessionHeader(id),
    rememberSessionPath: (id, path) => {
      this.sessionPaths.set(id, path)
      this.invalidSessionPaths.delete(id)
    },
    isDefault: id => this.requireState().defaultWorkspaceId === id,
    isBuiltIn: id => this.isBuiltInId(this.requireState(), id),
  }

  /**
   * @param ctx - Host context the registry publishes itself on.
   * @param config - Seeding configuration. Optional so a direct
   *   `ctx.plugin(WorkspaceRegistry)` mount stays valid; the defaults are stated
   *   once as {@link DEFAULT_SEED_DEFAULT_WORKSPACE} and
   *   {@link DEFAULT_DEFAULT_WORKSPACE_TITLE} and resolved at each use, so they
   *   hold whether or not a loader applied `WorkspaceRegistry.Config`.
   */
  constructor(ctx: Context, private readonly config: Config = {}) {
    super(ctx, 'workspaceRegistry')
    if (config.managedRoot !== undefined && !isAbsolute(config.managedRoot)) {
      throw new Error(`workspace: managedRoot "${config.managedRoot}" must be absolute`)
    }
    // Every birth re-derives membership, so no creation path can strand a
    // Session outside the Workspace its own cwd names.
    ctx.on('session/created', (session) => { void this.adoptByCwd(session.header) })
    // An erased session leaves its workspace, the archive set, and the account's archive marks.
    ctx.on('session-persistence/erased', (header) => {
      void this.forgetSession(header.id).catch((error: unknown) => {
        ctx.logger('workspace').warn(`workspace: forgetting erased session ${header.id} failed: ${String(error)}`)
      })
      if (header.owner !== undefined) {
        void this.synced.unmark(header.owner, header.id).catch((error: unknown) => {
          ctx.logger('workspace').warn(`workspace: dropping the archive mark of erased session ${header.id} failed: ${String(error)}`)
        })
      }
    })
    this.synced = new WorkspaceSync(
      ctx,
      (owner, projection) => { void this.applySynced(owner, projection) },
      (message) => { ctx.logger('workspace').warn(message) },
      undefined,
      // A failed write here must not escape: on a Host that exits on an unhandled rejection it would stop every account.
      (owner, marks) => {
        void this.applyArchive(owner, marks).catch((error: unknown) => {
          ctx.logger('workspace').warn(`workspace: applying the account's archive marks failed: ${String(error)}`)
        })
      },
      (owner, marks) => {
        void this.applyTrash(owner, marks).catch((error: unknown) => {
          ctx.logger('workspace').warn(`workspace: applying the account's Trash marks failed: ${String(error)}`)
        })
      },
    )
    // The account's workspaces follow it to every device its sync vault holds, once that vault is served here.
    ctx.on('sync/status', (owner) => {
      void this.synced.attach(owner).then(async (handle) => {
        if (handle === undefined) return
        if (this.claimed.has(owner)) {
          if (!this.archiveSeeded.has(owner)) await this.seedArchive(owner)
          return
        }
        this.claimed.add(owner)
        await this.claimOwnerless(owner)
        await this.seedArchive(owner)
        await this.seedTrash(owner)
        // Workspaces registered before devices stated their directories state them once the account is served here.
        await this.publishDirectories(owner)
      }).catch((error: unknown) => {
        ctx.logger('workspace').warn(`workspace: claiming workspaces for the account failed: ${String(error)}`)
      })
    })
    // A new key starts the account's documents over; claiming again republishes this device's workspaces.
    ctx.on('sync/reset', (owner) => {
      this.claimed.delete(owner)
      this.archiveSeeded.delete(owner)
      void this.synced.reset(owner).catch((error: unknown) => {
        ctx.logger('workspace').warn(`workspace: closing the account's workspaces document failed: ${String(error)}`)
      })
    })
    ctx.effect(() => () => this.synced.dispose(), 'workspace.sync')
    ctx.effect(() => {
      const timer = setInterval(() => { void this.sweepTrash() }, this.config.trashSweepMs ?? DEFAULT_TRASH_SWEEP_MS)
      return () => { clearInterval(timer) }
    }, 'workspace.trashSweep')
  }

  /**
   * Open the domain, finish bootstrap when required, seed the built-in
   * workspace, and rebuild the ordered cache.
   *
   * Seeding happens here, before the service becomes active, and never in a
   * separate startup plugin. A consumer that observes the registry must never
   * see a first run without its built-in workspace: the client's startup
   * navigation resolves a workspace exactly once and latches, so a workspace
   * that appeared after its first baseline would leave the reader on the
   * blocked empty state for the rest of the session.
   */
  protected async [Service.init](): Promise<void> {
    // The stored headers do not depend on the workspace domain, so their listing runs while the domain opens
    // instead of after it; every Host start waits for both. A registry with no workspace leaves the listing unread.
    const storedHeaders = this.ctx.sessionPersistence.list()
    // Observed where the listing is awaited below; this handler only keeps an unread rejection from being unhandled.
    storedHeaders.catch(() => undefined)
    const domain = await this.ctx.storageDomain.open(workspaceDomainSpec)
    this.ctx.effect(() => () => domain.close(), 'workspace.domainClose')
    this.table = domain.table('workspaces')
    this.global = domain.global
    this.state = domain.global.get()

    await this.recoverPendingMutation()
    this.validateStoredState(this.state)
    if (!this.state.initialized) {
      const headers = await storedHeaders
      await this.replaceHeaderIndex(headers)
      await this.bootstrap(headers)
    } else if (this.table.size > 0) {
      await this.replaceHeaderIndex(await storedHeaders)
    }

    await this.indexLiveSessions()
    this.validateStoredState(this.requireState())
    await this.ensureDefaultWorkspace()
    await this.pinDefaultWorkspaceHead()
    this.validateStoredState(this.requireState())
    this.rebuildEntities()
    await this.reconcileMembership()
    this.reportFilteredCandidates()
    // Items whose days ran out while the Host was stopped go once the registry is active.
    queueMicrotask(() => { void this.sweepTrash() })
    // A workspace kept here without a folder gets one once the registry is active.
    queueMicrotask(() => { void this.giveFolders() })
  }

  /**
   * Bind each account-owned workspace without a folder to its managed folder, on a registry with `managedRoot`. A
   * built-in workspace keeps none: every account reaches it. A workspace whose folder cannot be made stays without
   * one and is tried again at the next start or sync.
   */
  private async giveFolders(): Promise<void> {
    if (this.config.managedRoot === undefined) return
    for (const workspace of this.list()) {
      if (workspace.kind !== 'virtual' || workspace.owner === undefined || workspace.isBuiltIn) continue
      await this.giveFolder(workspace)
    }
  }

  /**
   * Bind one account-owned workspace without a folder to `<managedRoot>/<owner>/.aeven-projects/<workspace id>`.
   * @param workspace - the workspace.
   * @returns the workspace, bound when its folder was made.
   */
  private async giveFolder(workspace: Workspace): Promise<Workspace> {
    const root = this.config.managedRoot
    if (root === undefined || workspace.owner === undefined) return workspace
    try {
      return await this.bind(workspace.id, await placeManagedWorkspace(root, workspace.owner, workspace.id))
    } catch (error) {
      this.ctx.logger('workspace').warn(`workspace: giving workspace '${workspace.id}' a folder failed: ${String(error)}`)
      return workspace
    }
  }

  /**
   * Restore the built-in workspace to the head of the durable order.
   *
   * A registration created before the head was held was prepended above it, so
   * an order read back from storage can hold the head lower than the product
   * puts it. The repair is one write, made only when the order disagrees and
   * before any consumer reads the order, so a stored arrangement converges on
   * the pinned one at the next mount instead of waiting for a drag.
   */
  private async pinDefaultWorkspaceHead(): Promise<void> {
    const state = this.requireState()
    const workspaceIds = this.pinnedHead(state, state.workspaceIds)
    if (workspaceIds === state.workspaceIds) return
    await this.setState(this.carryState(state, { initialized: state.initialized, workspaceIds }))
  }

  /**
   * Create or reuse a workspace for an existing directory. The fully qualified
   * path is canonicalized through `fs.realpath`; a relative, nonexistent, or
   * non-directory path rejects. Repeated calls for the same canonical path and
   * owner return the existing entity without changing its title; another
   * account registering the same directory gets a workspace of its own.
   * A newly created workspace lands directly below the built-in one, which
   * keeps the head of the order — and so the first screen — where the reader
   * left it instead of handing it to whichever registration was created last.
   * Different canonical paths may share a display title.
   * @param path - Existing directory to own, in a fully qualified path spelling.
   * @param title - Display title used only when a new record is created.
   * @param owner - Account id of the signed-in user registering the directory; absent when nobody is signed in.
   * @param prepare - {@link WorkspacePreparation}, for a workspace whose id must be recorded before others see it.
   * @returns the existing or newly durable workspace.
   */
  async create(path: string, title?: string, owner?: string, prepare?: WorkspacePreparation): Promise<Workspace> {
    const canonical = await realpathNormalize(path)
    if (!(await stat(canonical)).isDirectory()) {
      throw new Error(`cannot create a workspace at '${canonical}': path is not a directory`)
    }
    return await this.enqueueOperation(async () => {
      const workspace = await this.createCanonical(canonical, title, owner, false, prepare)
      // A reader registering a hidden workspace's directory makes it one the lists show.
      if (workspace.hidden) await workspace.reveal()
      return workspace
    })
  }

  /**
   * Create or reuse a hidden workspace for an existing directory: one registered only so its files travel between
   * the account's devices, which no workspace list shows. A workspace that already holds the directory for the
   * owner is returned as it is, hidden or not.
   * @param path - Existing directory to own, in a fully qualified path spelling.
   * @param owner - Account id the directory's files belong to.
   * @param prepare - {@link WorkspacePreparation}, for a workspace whose id must be recorded before others see it.
   * @returns the existing or newly durable workspace.
   */
  async createHidden(path: string, owner: string, prepare?: WorkspacePreparation): Promise<Workspace> {
    const canonical = await realpathNormalize(path)
    if (!(await stat(canonical)).isDirectory()) {
      throw new Error(`cannot create a workspace at '${canonical}': path is not a directory`)
    }
    return await this.enqueueOperation(() => this.createCanonical(canonical, undefined, owner, true, prepare))
  }

  /**
   * Create one workspace under a title, owned by the account that asks for it.
   * Without `managedRoot` it has no directory: its sessions record no cwd, so
   * the registration travels between devices unchanged, and a device that
   * later wants a folder for it binds one. With `managedRoot` and an owner it
   * is bound to its managed folder before it is returned; when that folder
   * cannot be made it is returned without one, and the next start or sync
   * tries again. Every call creates a new registration: titles may repeat.
   * The new workspace lands directly below the built-in one, like {@link create}.
   * @param title - display title of the new workspace.
   * @param owner - account id of the signed-in user creating it; absent when nobody is signed in.
   * @returns the newly durable workspace.
   */
  async createVirtual(title: string, owner?: string): Promise<Workspace> {
    const workspace = await this.enqueueOperation(() => this.createVirtualCanonical(
      title,
      (state, id) => this.carryState(state, { initialized: true, workspaceIds: this.withNewWorkspace(state, id) }),
      owner,
    ))
    return await this.giveFolder(workspace)
  }

  /**
   * Look up a workspace by id.
   * @param id - Workspace id.
   * @returns the workspace, or `undefined` when unknown.
   */
  get(id: WorkspaceId): Workspace | undefined {
    return this.entities.get(id)
  }

  /**
   * Synchronous workspace projection in durable registry order. Every
   * entity's `sessionIds` getter is already filtered by the startup/live
   * canonical-cwd header index; this method performs no persistence reads.
   * @returns a fresh ordered array of workspace entities.
   */
  list(): Workspace[] {
    return this.requireState().workspaceIds.map((id) => {
      const entity = this.entities.get(id)
      if (entity === undefined) {
        throw new Error(`workspace registry order references missing workspace '${id}'`)
      }
      return entity
    })
  }

  /**
   * Read a workspace's file status on this device.
   * @param id - Workspace id.
   * @returns the status a file sync Consumer reported, or `undefined` while the files are here and up to date, or
   *   for a workspace whose files no Consumer syncs.
   */
  fileStatus(id: WorkspaceId): WorkspaceFileStatus | undefined {
    return this.fileStatuses.get(id)
  }

  /**
   * Report a workspace's file status on this device and emit `workspace/files` when it changed. The Consumer that
   * syncs the workspace's files is its only reporter, and clears what it reported when it stops.
   * @param id - Workspace id.
   * @param status - the new status, or `undefined` once the files are here and up to date.
   */
  setFileStatus(id: WorkspaceId, status: WorkspaceFileStatus | undefined): void {
    const previous = this.fileStatuses.get(id)
    const same = previous?.state === status?.state && previous?.progress === status?.progress
      && previous?.reason === status?.reason && previous?.count === status?.count
    if (same) return
    if (status === undefined) this.fileStatuses.delete(id)
    else this.fileStatuses.set(id, status)
    this.ctx.emit('workspace/files', id)
  }

  /**
   * Whether the user paused file sync for an account on this device.
   * @param owner - the account.
   * @returns true while paused; false when file sync runs or the account does not sync.
   */
  filesPaused(owner: string): boolean {
    const sync = this.ctx.get('sync')
    return sync !== undefined && sync.status(owner).device !== undefined && sync.localValue(owner, FILES_PAUSED) === '1'
  }

  /**
   * Pause or resume file sync for an account on this device, remembered across restarts; emits
   * `workspace/files-paused`.
   * @param owner - the account.
   * @param paused - whether file sync pauses.
   */
  setFilesPaused(owner: string, paused: boolean): void {
    const sync = this.ctx.get('sync')
    if (sync === undefined || sync.status(owner).device === undefined || this.filesPaused(owner) === paused) return
    sync.setLocalValue(owner, FILES_PAUSED, paused ? '1' : '0')
    this.ctx.emit('workspace/files-paused', owner)
  }

  /**
   * Register a file sync Consumer's conflict listing and resolution.
   * @param source - the Consumer's conflicts.
   * @returns the disposer that removes it.
   */
  registerConflicts(source: WorkspaceConflictSource): () => void {
    this.conflictSources.add(source)
    return () => { this.conflictSources.delete(source) }
  }

  /**
   * List the files of a workspace that two devices changed differently.
   * @param id - Workspace id.
   * @returns the conflicts, empty for a workspace no source syncs.
   */
  async conflicts(id: WorkspaceId): Promise<readonly WorkspaceConflict[]> {
    for (const source of this.conflictSources) {
      const listed = await source.list(id)
      if (listed !== undefined) return listed
    }
    return []
  }

  /**
   * Keep one version of a conflicting file.
   * @param id - Workspace id.
   * @param copy - the conflict's other version, as {@link WorkspaceConflict.copy} names it.
   * @param keep - which version stays.
   * @returns whether a source resolved it.
   */
  async resolveConflict(id: WorkspaceId, copy: string, keep: WorkspaceConflictChoice): Promise<boolean> {
    for (const source of this.conflictSources) {
      if (await source.resolve(id, copy, keep)) return true
    }
    return false
  }

  /**
   * Ask for a workspace's files now on the user's behalf, for example after they accept to install Git; emits
   * `workspace/files-requested` for the Consumer that syncs them.
   * @param id - Workspace id.
   */
  requestFiles(id: WorkspaceId): void {
    this.ctx.emit('workspace/files-requested', id)
  }

  /**
   * Bring the files of a session's workspace to this device for a reader that needs them, as a turn of the session
   * here would; emits `workspace/session-files-wanted` for the Consumers that sync workspace files.
   * @param sessionId - the session whose workspace files are wanted.
   * @param signal - the reader's cancellation; an abort ends the wait, not the transfer.
   * @returns once every Consumer settled: the workspace is here, or the wait ended.
   */
  async wantSessionFiles(sessionId: SessionId, signal: AbortSignal): Promise<void> {
    await this.ctx.parallel('workspace/session-files-wanted', sessionId, signal)
  }

  /**
   * Delete one workspace registration while retaining its directory and every
   * session log. The workspace's sessions join the archive set in the same
   * write that removes it from the durable order, so no session is left
   * without a group; a shared project's chat stays out of the archive while
   * another workspace here is linked to its project, whose members still list
   * it there. The order and archive write precedes the table deletion;
   * a failed table write restores the prior order and archive set and keeps
   * the entity published. Unknown ids are an idempotent no-op for domain
   * callers.
   *
   * The built-in workspace refuses deletion. It is the one registration the
   * product guarantees a reader has, and removing it would restore the state
   * the registration exists to prevent — a first screen that demands a folder
   * before it accepts a message. A deployment that does not want one turns
   * seeding off in configuration rather than deleting it at runtime.
   * @param id - Workspace registration to remove.
   * @returns `true` when a record was deleted, `false` when it was unknown.
   * @throws {WorkspaceDefaultImmutableError} when the id names the built-in workspace.
   */
  delete(id: WorkspaceId): Promise<boolean> {
    return this.enqueueOperation(async () => {
      if (this.isBuiltInId(this.requireState(), id)) {
        throw new WorkspaceDefaultImmutableError(id, 'delete')
      }
      const record = this.requireTable().get(id)
      const deleted = await this.deleteKnown(id)
      // The removal reaches the account's other devices only as this explicit tombstone.
      if (deleted && record?.owner !== undefined) {
        void this.synced.forget(record.owner, id, record.title).catch((error: unknown) => {
          this.ctx.logger('workspace').warn(`workspace: publishing a removal to the account's other devices failed: ${String(error)}`)
        })
        void this.synced.unmarkWorkspace(record.owner, id).catch((error: unknown) => {
          this.ctx.logger('workspace').warn(`workspace: dropping the Trash mark of deleted workspace ${id} failed: ${String(error)}`)
        })
      }
      return deleted
    })
  }

  /**
   * Name the workspace a session belongs to in the terms every device of the account shares: `default` for the
   * built-in default workspace, `builtin:<key>` for a plugin-declared one, and the workspace id otherwise.
   * @param sessionId - the session.
   * @returns the shared name, or undefined when no workspace holds the session.
   */
  sessionHome(sessionId: SessionId): string | undefined {
    const home = this.holderOf(sessionId)
    return home === undefined ? undefined : this.sharedName(home.id)
  }

  /**
   * The workspace that files a session.
   * @param sessionId - the session.
   * @returns the first workspace, in registry order, whose `sessionIds` contains it, or undefined when none does.
   */
  sessionWorkspace(sessionId: SessionId): Workspace | undefined {
    return this.holderOf(sessionId)
  }

  /**
   * Find the first workspace, in registry order, whose `sessionIds` contains a session. Each workspace answers for
   * that one session, so a caller asking about every session in turn does not filter every account each time.
   * @param sessionId - the session.
   * @returns the workspace holding it, or undefined when none does.
   */
  private holderOf(sessionId: SessionId): WorkspaceEntity | undefined {
    for (const id of this.requireState().workspaceIds) {
      const entity = this.entities.get(id)
      if (entity === undefined) throw new Error(`workspace registry order references missing workspace '${id}'`)
      if (entity.holds(sessionId)) return entity
    }
    return undefined
  }

  /**
   * Name the workspace of every filed session at once, as {@link sessionHome} names each, in one pass over the
   * registry; a caller that asks about many sessions uses this instead of one {@link sessionHome} call per session.
   * @returns each filed session's shared workspace name.
   */
  sessionHomes(): ReadonlyMap<SessionId, string> {
    const homes = new Map<SessionId, string>()
    for (const workspace of this.list()) {
      const home = this.sharedName(workspace.id)
      for (const sessionId of workspace.sessionIds) if (!homes.has(sessionId)) homes.set(sessionId, home)
    }
    return homes
  }

  /**
   * Name the workspace that accounts a Session on this device, as a consumer that needs a directory reads it.
   *
   * The answer is about this device only: a Session imported from another device is `pending` until its
   * workspace arrives, never filed by the path in its header, because that path names another machine's folder.
   * @param sessionId - the session.
   * @returns the local workspace, the shared name it awaits, or the fact that none accounts it.
   */
  placeSession(sessionId: SessionId): SessionPlacement {
    const filed = this.holderOf(sessionId)
    if (filed !== undefined) return { state: 'filed', workspace: filed }
    const pending = this.unfiled.get(sessionId)
    return pending === undefined ? { state: 'unfiled' } : { state: 'pending', home: pending }
  }

  /**
   * Whether a Session's log was published by another device, so the directory its header records belongs to that
   * device rather than to this one.
   * @param sessionId - the session to check.
   * @returns whether this device holds a copy of another device's log.
   */
  replicated(sessionId: SessionId): boolean {
    return this.host.replicated(sessionId)
  }

  private sharedName(id: WorkspaceId): string {
    const state = this.requireState()
    if (state.defaultWorkspaceId === id) return 'default'
    const key = Object.entries(state.builtInWorkspaceIds ?? {}).find(([, builtIn]) => builtIn === id)?.[0]
    return key === undefined ? id : `builtin:${key}`
  }

  /**
   * File sessions another device published into the workspaces their {@link sessionHome} names, when this device
   * holds those workspaces and a session is not filed yet. Each workspace takes its sessions in one write, in the
   * order given, so the last given ends first. A session whose workspace has not arrived waits for it; one that may
   * not join its workspace is logged and stays where it was.
   * @param requests - the sessions and their workspaces, oldest first.
   * @returns the sessions now filed where their request names.
   */
  async fileSessions(requests: readonly SessionFilingRequest[]): Promise<ReadonlySet<SessionId>> {
    const learned = new Set<SessionId>()
    for (const { sessionId, header } of requests) {
      if (header === undefined) continue
      if (header.id !== sessionId) throw new Error('shared session metadata names another session')
      if (header.owner !== undefined && this.headers.get(sessionId)?.owner !== header.owner) learned.add(sessionId)
      this.setHeader(header)
    }
    if (learned.size > 0) this.announceOwners(learned)
    const state = this.requireState()
    const held = new Set<SessionId>()
    for (const entity of this.entities.values()) for (const sessionId of entity.sessionIds) held.add(sessionId)
    const filed = new Set<SessionId>()
    const byTarget = new Map<WorkspaceEntity, SessionId[]>()
    for (const { sessionId, home } of requests) {
      const id = home === 'default'
        ? state.defaultWorkspaceId
        : home.startsWith('builtin:') ? state.builtInWorkspaceIds?.[home.slice('builtin:'.length)] : WorkspaceId(home)
      const target = id === undefined ? undefined : this.entities.get(id)
      if (target === undefined) {
        this.unfiled.set(sessionId, home)
      } else if (held.has(sessionId)) {
        this.unfiled.delete(sessionId)
        filed.add(sessionId)
      } else {
        const group = byTarget.get(target)
        if (group === undefined) byTarget.set(target, [sessionId])
        else group.push(sessionId)
      }
    }
    for (const [target, sessionIds] of byTarget) {
      // A session stays pending until its workspace holds it, so a failed write leaves it for the next pass.
      const refused = await target.attachSessions(sessionIds)
      for (const sessionId of sessionIds) {
        const reason = refused.get(sessionId)
        if (reason !== undefined) {
          this.ctx.logger('workspace').warn(`workspace: filing session '${sessionId}' failed: ${reason.message}`)
          continue
        }
        this.unfiled.delete(sessionId)
        filed.add(sessionId)
      }
    }
    return filed
  }

  /**
   * Observe sessions that {@link fileSessions} could not file earlier joining their workspace once it arrived from
   * another device.
   * @param listener - called after one or more such sessions were filed.
   * @returns the disposer.
   */
  onLateFiling(listener: () => void): () => void {
    this.lateFiling.add(listener)
    return () => { this.lateFiling.delete(listener) }
  }

  /**
   * Point a workspace at a directory on this device. A record another device
   * registered, or one without a folder, gains its first directory here; a
   * folder record whose directory moved is relinked to the new one. Either way the account's other devices
   * keep their own paths: the binding is device-local, while the workspace id
   * is what they share.
   * @param id - the workspace to point at a directory here.
   * @param path - existing directory, in a fully qualified spelling.
   * @returns the workspace, folder-backed and naming that directory.
   */
  async bind(id: WorkspaceId, path: string): Promise<Workspace> {
    const canonical = await realpathNormalize(path)
    if (!(await stat(canonical)).isDirectory()) {
      throw new Error(`cannot bind a workspace to '${canonical}': path is not a directory`)
    }
    return await this.enqueueOperation(async () => {
      const entity = this.entities.get(id)
      if (entity === undefined) throw new Error(`no workspace '${id}'`)
      const taken = this.list().find(other => other.id !== id
        && other.owner === entity.owner
        && (other.path === canonical || other.anchorPaths.includes(canonical)))
      if (taken !== undefined) throw new Error(`'${canonical}' is already the directory of workspace '${taken.title}'`)
      if (entity.kind === 'folder') await entity.relinkDirectory(canonical)
      else await entity.bindDirectory(canonical)
      return entity
    })
  }

  /**
   * Move one workspace within the durable display order, DOM-insertBefore-like.
   * With an anchor it lands before that workspace; without one it appends.
   *
   * The built-in workspace holds the head of the order: it is where a reader
   * lands when nothing is selected, so its position is part of what makes the
   * first screen predictable rather than a preference a drag can reorder. An
   * anchor of the built-in therefore lands the moved workspace directly below
   * it, the same place a new registration takes.
   * @param id - Workspace to move.
   * @param beforeId - Workspace anchor; omitted appends.
   * @returns the complete committed workspace order.
   * @throws {WorkspaceDefaultImmutableError} when the id names a built-in workspace.
   */
  insertBefore(id: WorkspaceId, beforeId?: WorkspaceId): Promise<readonly WorkspaceId[]> {
    return this.enqueueOperation(async () => {
      const state = this.requireState()
      // A built-in workspace does not move at all — not by an anchor, not by
      // an append: its position is where the product puts it, so the registry
      // refuses the move instead of computing one and undoing it afterwards.
      if (this.isBuiltInId(state, id)) {
        throw new WorkspaceDefaultImmutableError(id, 'move')
      }
      if (!state.workspaceIds.includes(id)) throw new WorkspaceOrderInvalidError(id)
      if (beforeId !== undefined && !state.workspaceIds.includes(beforeId)) {
        throw new WorkspaceOrderInvalidError(beforeId)
      }
      if (beforeId === id) return state.workspaceIds
      const without = state.workspaceIds.filter(workspaceId => workspaceId !== id)
      const at = beforeId === undefined ? without.length : without.indexOf(beforeId)
      const workspaceIds = this.pinnedHead(state, [...without.slice(0, at), id, ...without.slice(at)])
      if (sameIds(workspaceIds, state.workspaceIds)) return state.workspaceIds
      await this.setState({ ...state, workspaceIds: [...workspaceIds] })
      return workspaceIds
    })
  }

  /**
   * The registry-global archive set: sessions hidden from every grouping
   * surface. Archiving never touches workspace accounting — an archived
   * session keeps its `sessionIds` slot so unarchiving restores its position.
   * @returns the archived session ids in archive order.
   */
  get archivedSessionIds(): readonly SessionId[] {
    return this.requireState().archivedSessionIds
  }

  /**
   * Archive one session durably. The session must exist (live or in session
   * persistence); its workspace accounting — or lack of one — is irrelevant.
   * An already archived id resolves without writing.
   * @param sessionId - The session to archive.
   * @returns resolution after durability.
   */
  archiveSession(sessionId: SessionId): Promise<void> {
    return this.enqueueOperation(async () => {
      // The chain slot serializes against every other registry write, so this
      // check-then-write pair cannot interleave with another archive.
      if (this.requireState().archivedSessionIds.includes(sessionId)) return
      if (!(await this.sessionKnown(sessionId))) {
        throw new WorkspaceUnknownSessionError(sessionId)
      }
      const state = this.requireState()
      await this.setState({ ...state, archivedSessionIds: [...state.archivedSessionIds, sessionId] })
      this.markArchived([sessionId], true)
    })
  }

  /**
   * Unarchive one session durably by dropping it from the registry-global
   * archive set; the accounting slot was never touched, so the session
   * returns to its recorded position. Removing an id cannot introduce an
   * unknown one, so no session-existence check runs. An id that is not
   * archived resolves without writing.
   * @param sessionId - The session to unarchive.
   * @returns resolution after durability.
   */
  unarchiveSession(sessionId: SessionId): Promise<void> {
    return this.enqueueOperation(async () => {
      const state = this.requireState()
      if (!state.archivedSessionIds.includes(sessionId)) return
      await this.setState({ ...state, archivedSessionIds: state.archivedSessionIds.filter(id => id !== sessionId) })
      this.markArchived([sessionId], false)
    })
  }

  /**
   * Group sessions by the account their header names; a session without a header or owner is left out.
   * @param sessionIds - the sessions to group.
   * @returns each owning account's sessions, in the given order.
   */
  private sessionsByOwner(sessionIds: readonly SessionId[]): Map<string, SessionId[]> {
    const byOwner = new Map<string, SessionId[]>()
    for (const id of sessionIds) {
      const owner = this.headers.get(id)?.owner
      if (owner !== undefined) byOwner.set(owner, [...byOwner.get(owner) ?? [], id])
    }
    return byOwner
  }

  /**
   * Record archive changes in the account's synced document, so the account's other devices follow them.
   * @param sessionIds - sessions whose archive state changed here.
   * @param archived - whether they are archived now.
   */
  private markArchived(sessionIds: readonly SessionId[], archived: boolean): void {
    for (const [owner, ids] of this.sessionsByOwner(sessionIds)) {
      void this.synced.markArchived(owner, ids, archived).catch((error: unknown) => {
        this.ctx.logger('workspace').warn(`workspace: publishing archive changes failed: ${String(error)}`)
      })
    }
  }

  /**
   * Join this device's archive set with the account's once the account syncs here: every mark applies here, and a session
   * archived here that the account has no mark for is marked archived. The archive set has no times, so that marking
   * waits until the account's history arrived, and the next `sync/status` tries again; another device's mark that
   * took a session out of the archive then stands.
   * @param owner - the account.
   * @returns when both sides agree.
   */
  private async seedArchive(owner: string): Promise<void> {
    const marks = await this.synced.archiveMarks(owner)
    if (marks === undefined) return
    if (caughtUp(this.ctx.get('sync')?.status(owner))) {
      this.archiveSeeded.add(owner)
      const unmarked = this.requireState().archivedSessionIds
        .filter(id => !marks.has(id) && this.headers.get(id)?.owner === owner)
      await this.synced.markArchived(owner, unmarked, true)
    }
    await this.applyArchive(owner, await this.synced.archiveMarks(owner) ?? marks)
  }

  /**
   * Make this device's archive set follow the account's marks.
   * @param _owner - the account the marks belong to.
   * @param marks - each marked session's archive state.
   * @returns when the archive set is durable.
   */
  private applyArchive(_owner: string, marks: ReadonlyMap<string, boolean>): Promise<void> {
    return this.enqueueOperation(async () => {
      const state = this.requireState()
      const current = new Set<string>(state.archivedSessionIds)
      const archived = [
        ...state.archivedSessionIds.filter(id => marks.get(id) !== false),
        ...[...marks].filter(([id, on]) => on && !current.has(id)).map(([id]) => id as SessionId),
      ]
      if (archived.length === state.archivedSessionIds.length && archived.every((id, i) => id === state.archivedSessionIds[i])) return
      await this.setState({ ...state, archivedSessionIds: archived })
    }, false)
  }

  /**
   * The sessions in the Trash, each with when it was moved there. Like the archive set, the Trash leaves workspace
   * accounting alone: a trashed session keeps its `sessionIds` slot, so restoring it returns it to its position.
   * @returns each trashed session's move time, in milliseconds since the Unix epoch.
   */
  get trashedSessions(): Readonly<Record<SessionId, number>> {
    return this.requireState().trashedSessions
  }

  /**
   * Move one session to the Trash durably. The session must exist (live or in session persistence). It stays
   * readable until it is restored or its days run out, when `workspace/trash-expired` announces it for erasure.
   * An already trashed id resolves without writing.
   * @param sessionId - The session to move.
   * @returns resolution after durability.
   * @throws {WorkspaceUnknownSessionError} when no session has the id.
   */
  trashSession(sessionId: SessionId): Promise<void> {
    return this.enqueueOperation(async () => {
      if (this.requireState().trashedSessions[sessionId] !== undefined) return
      if (!(await this.sessionKnown(sessionId))) throw new WorkspaceUnknownSessionError(sessionId)
      const at = accountNow()
      const state = this.requireState()
      await this.setState({ ...state, trashedSessions: { ...state.trashedSessions, [sessionId]: at } })
      this.markTrashedSessions([sessionId], true, at)
    })
  }

  /**
   * Take one session out of the Trash durably; it returns to its recorded workspace position. An id that is not
   * trashed resolves without writing.
   * @param sessionId - The session to restore.
   * @returns resolution after durability.
   */
  restoreSession(sessionId: SessionId): Promise<void> {
    return this.enqueueOperation(async () => {
      const state = this.requireState()
      const trashedAt = state.trashedSessions[sessionId]
      if (trashedAt === undefined) return
      const { [sessionId]: _restored, ...trashedSessions } = state.trashedSessions
      await this.setState({ ...state, trashedSessions })
      // After the move even when the device that made it has a clock ahead of this one's.
      this.markTrashedSessions([sessionId], false, laterThan(trashedAt))
    })
  }

  /**
   * Move one workspace to the Trash durably. Its record, sessions, and directory stay; once its days run out the
   * registry deletes it as {@link delete} does. An already trashed workspace resolves without writing.
   * @param id - The workspace to move.
   * @returns resolution after durability.
   * @throws {WorkspaceDefaultImmutableError} when the id names a built-in workspace.
   */
  trashWorkspace(id: WorkspaceId): Promise<void> {
    return this.enqueueOperation(async () => {
      const entity = this.entities.get(id)
      if (entity === undefined || entity.trashedAt !== undefined) return
      const at = accountNow()
      await entity.setTrashed(new Date(at).toISOString())
      this.markTrashedWorkspace(entity, true, at)
    })
  }

  /**
   * Take one workspace out of the Trash durably. An unknown or listed workspace resolves without writing.
   * @param id - The workspace to restore.
   * @returns resolution after durability.
   */
  restoreWorkspace(id: WorkspaceId): Promise<void> {
    return this.enqueueOperation(async () => {
      const entity = this.entities.get(id)
      if (entity === undefined || entity.trashedAt === undefined) return
      const trashedAt = Date.parse(entity.trashedAt)
      await entity.setTrashed(undefined)
      this.markTrashedWorkspace(entity, false, laterThan(trashedAt))
    })
  }

  /**
   * Record Trash changes of sessions in the account's synced document, so the account's other devices follow them.
   * @param sessionIds - sessions whose Trash state changed here.
   * @param trashed - whether they are in the Trash now.
   * @param at - when the change was made, in milliseconds since the Unix epoch.
   */
  private markTrashedSessions(sessionIds: readonly SessionId[], trashed: boolean, at: number): void {
    for (const [owner, ids] of this.sessionsByOwner(sessionIds)) {
      void this.synced.markTrashed(owner, 'sessions', ids, trashed, at).catch((error: unknown) => {
        this.ctx.logger('workspace').warn(`workspace: publishing Trash changes failed: ${String(error)}`)
      })
    }
  }

  /**
   * Record a workspace's Trash change in its account's synced document.
   * @param workspace - the workspace whose Trash state changed here.
   * @param trashed - whether it is in the Trash now.
   * @param at - when the change was made, in milliseconds since the Unix epoch.
   */
  private markTrashedWorkspace(workspace: Workspace, trashed: boolean, at: number): void {
    if (workspace.owner === undefined) return
    void this.synced.markTrashed(workspace.owner, 'workspaces', [workspace.id], trashed, at).catch((error: unknown) => {
      this.ctx.logger('workspace').warn(`workspace: publishing Trash changes failed: ${String(error)}`)
    })
  }

  /**
   * Join this device's Trash with the account's once the account syncs here: an item trashed here that the account
   * has no mark for is marked, and every mark then applies here.
   * @param owner - the account.
   * @returns when both sides agree.
   */
  private async seedTrash(owner: string): Promise<void> {
    const marks = await this.synced.trashMarks(owner)
    if (marks === undefined) return
    const sessions = Object.entries(this.requireState().trashedSessions)
      .filter(([id]) => !marks.sessions.has(id) && this.headers.get(id as SessionId)?.owner === owner)
    for (const [id, at] of sessions) await this.synced.markTrashed(owner, 'sessions', [id], true, at)
    for (const workspace of this.list()) {
      if (workspace.owner !== owner || workspace.trashedAt === undefined || marks.workspaces.has(workspace.id)) continue
      await this.synced.markTrashed(owner, 'workspaces', [workspace.id], true, Date.parse(workspace.trashedAt))
    }
    await this.applyTrash(owner, await this.synced.trashMarks(owner) ?? marks)
  }

  /**
   * Make this device's Trash follow the account's marks: a mark later than this device's own state wins.
   * @param owner - the account the marks belong to.
   * @param marks - each marked session's and workspace's Trash state.
   * @returns when the Trash is durable.
   */
  private applyTrash(owner: string, marks: TrashMarks): Promise<void> {
    return this.enqueueOperation(async () => {
      const state = this.requireState()
      const trashed = new Map(Object.entries(state.trashedSessions))
      let changed = false
      for (const [id, mark] of marks.sessions) {
        const here = trashed.get(id)
        if (mark.trashed && here === undefined) {
          trashed.set(id, mark.at)
          changed = true
        } else if (!mark.trashed && here !== undefined && mark.at >= here) {
          trashed.delete(id)
          changed = true
        }
      }
      if (changed) await this.setState({ ...state, trashedSessions: Object.fromEntries(trashed) })
      for (const [id, mark] of marks.workspaces) {
        const entity = this.entities.get(WorkspaceId(id))
        if (entity === undefined || entity.owner !== owner || this.isBuiltInId(this.requireState(), entity.id)) continue
        const here = entity.trashedAt === undefined ? undefined : Date.parse(entity.trashedAt)
        if (mark.trashed && here === undefined) await entity.setTrashed(new Date(mark.at).toISOString())
        else if (!mark.trashed && here !== undefined && mark.at >= here) await entity.setTrashed(undefined)
      }
    }, false)
  }

  /**
   * Delete what stayed in the Trash for the configured number of days: workspaces through {@link delete}, sessions
   * by announcing them on `workspace/trash-expired` to the Consumer that erases sessions. An account's items wait until
   * this device holds what its other devices did, since one of them may have restored an item meanwhile.
   */
  private async sweepTrash(): Promise<void> {
    if (this.state === undefined) return
    const cutoff = accountNow() - (this.config.trashDays ?? DEFAULT_TRASH_DAYS) * DAY_MS
    const due = (at: number): boolean => at <= cutoff
    const settled = new Map<string, Promise<boolean>>()
    const current = async (owner: string | undefined): Promise<boolean> => {
      if (owner === undefined) return true
      const settling = settled.get(owner) ?? this.settledTrash(owner)
      settled.set(owner, settling)
      return await settling
    }
    const ownerOf = (id: string): string | undefined => this.headers.get(id as SessionId)?.owner
    for (const [id, at] of Object.entries(this.requireState().trashedSessions)) if (due(at)) await current(ownerOf(id))
    for (const workspace of this.list()) {
      if (workspace.trashedAt !== undefined && due(Date.parse(workspace.trashedAt))) await current(workspace.owner)
    }
    // Read again: settling may have taken items out of the Trash.
    const expired: SessionId[] = []
    for (const [id, at] of Object.entries(this.requireState().trashedSessions)) {
      if (due(at) && await current(ownerOf(id))) expired.push(id as SessionId)
    }
    if (expired.length > 0) this.ctx.emit('workspace/trash-expired', expired)
    for (const workspace of this.list()) {
      if (workspace.trashedAt === undefined || !due(Date.parse(workspace.trashedAt)) || !await current(workspace.owner)) continue
      void this.delete(workspace.id).catch((error: unknown) => {
        this.ctx.logger('workspace').warn(`workspace: deleting workspace ${workspace.id} from the Trash failed: ${String(error)}`)
      })
    }
  }

  /**
   * Make this device's Trash follow the account's marks now, when it holds all of them.
   * @param owner - the account.
   * @returns whether the Trash is current: always without account sync, and otherwise only while this device is
   * connected and has caught up.
   */
  private async settledTrash(owner: string): Promise<boolean> {
    const status = this.ctx.get('sync')?.status(owner)
    if (status === undefined) return true
    if (!caughtUp(status)) return false
    try {
      const marks = await this.synced.trashMarks(owner)
      if (marks === undefined) return false
      await this.applyTrash(owner, marks)
      return true
    } catch (error) {
      this.ctx.logger('workspace').warn(`workspace: reading the account's Trash marks failed: ${String(error)}`)
      return false
    }
  }

  /**
   * Drop every registry fact about a deleted session: its workspace
   * accounting, its archive entry, and its indexed header. The caller has
   * already removed the session from live state and persistence, so nothing
   * re-adopts it.
   * @param sessionId - The deleted session.
   * @returns resolution after durability.
   */
  forgetSession(sessionId: SessionId): Promise<void> {
    return this.enqueueOperation(async () => {
      this.dropHeader(sessionId)
      this.unfiled.delete(sessionId)
      this.sessionPaths.delete(sessionId)
      this.invalidSessionPaths.delete(sessionId)
      // `sessionIds` is the path-filtered projection, so it no longer lists the
      // dropped id; detach reads the stored record and writes only on a change.
      for (const entity of this.entities.values()) await entity.detachSession(sessionId)
      const state = this.requireState()
      if (state.archivedSessionIds.includes(sessionId) || state.trashedSessions[sessionId] !== undefined) {
        const { [sessionId]: _dropped, ...trashedSessions } = state.trashedSessions
        await this.setState({ ...state, archivedSessionIds: state.archivedSessionIds.filter(id => id !== sessionId), trashedSessions })
      }
    })
  }

  /**
   * Publish each account's workspaces to its synced document after a committed mutation.
   *
   * A directory path, session accounting, and the archive set stay on this device; what travels is the
   * workspace's identity, title, and timestamps together with the account's display order.
   */
  private publish(): void {
    if (this.ctx.get('sync') === undefined) return
    const state = this.requireState()
    const accounts = new Map<string, { records: ({ readonly id: WorkspaceId } & SyncedWorkspace)[]; order: WorkspaceId[] }>()
    // An account whose last workspace was just deleted still has to publish that removal.
    for (const owner of this.synced.owners()) accounts.set(owner, { records: [], order: [] })
    for (const id of state.workspaceIds) {
      const record = this.requireTable().get(id)
      // A built-in registration is declared by the composition on every device, so it is not the account's.
      if (record?.owner === undefined || this.isBuiltInId(state, id)) continue
      const group = accounts.get(record.owner) ?? { records: [], order: [] }
      group.records.push({
        id, title: record.title, owner: record.owner, createdAt: record.createdAt, updatedAt: record.titleChangedAt ?? record.createdAt,
        ...record.kind === 'virtual' ? { pathless: true as const } : {},
        ...record.hidden === true ? { hidden: true as const } : {},
      })
      group.order.push(id)
      accounts.set(record.owner, group)
    }
    for (const [owner, projection] of accounts) {
      void this.synced.publish(owner, projection).then(() => this.publishDirectories(owner)).catch((error: unknown) => {
        this.ctx.logger('workspace').warn(`workspace: publishing to the account's other devices failed: ${String(error)}`)
      })
    }
  }

  /** State the directory this device keeps each of the account's folder workspaces in, for its other devices. */
  private async publishDirectories(owner: string): Promise<void> {
    const device = this.ctx.get('sync')?.status(owner).device
    if (device === undefined) return
    const directories = new Map<WorkspaceId, string>()
    for (const workspace of this.list()) {
      if (workspace.owner === owner && !workspace.isBuiltIn && isFolderWorkspace(workspace)) directories.set(workspace.id, workspace.path)
    }
    await this.synced.publishDirectories(owner, device, directories)
  }

  /**
   * Read a path a device of the account recorded as a place inside one of the account's workspaces: the workspace
   * whose directory on some device contains the path, the innermost one when several do. That device may be this one.
   * @param owner - the account.
   * @param path - an absolute path in the spelling of the device that recorded it.
   * @returns the workspace as this device holds it and the path's segments inside its directory, or undefined when
   *   no device's directory of a workspace this device knows contains the path.
   */
  async locateRecordedPath(owner: string, path: string): Promise<{ workspace: Workspace; segments: readonly string[] } | undefined> {
    let best: { workspace: Workspace; root: string; rest: string } | undefined
    const consider = (workspace: Workspace | undefined, stated: string): void => {
      const root = stated.replace(/[/\\]+$/, '')
      if (workspace === undefined || workspace.owner !== owner || root === '') return
      const rest = path === root ? '' : (path.startsWith(`${root}/`) || path.startsWith(`${root}\\`)) ? path.slice(root.length + 1) : undefined
      if (rest !== undefined && (best === undefined || root.length > best.root.length)) best = { workspace, root, rest }
    }
    for (const workspace of this.list()) if (isFolderWorkspace(workspace)) consider(workspace, workspace.path)
    for (const stated of await this.synced.directories(owner)) consider(this.get(stated.workspace), stated.path)
    if (best === undefined) return undefined
    const segments = best.rest.split(/[/\\]/).filter(segment => segment !== '')
    // A recorded path never climbs out of its workspace; one that does names no place inside it.
    return segments.includes('..') ? undefined : { workspace: best.workspace, segments }
  }

  /**
   * Bring one workspace's files to this device for a reader that needs them, as a turn of a session of it here
   * would; emits `workspace/files-wanted` for the Consumers that sync workspace files.
   * @param id - the workspace whose files are wanted.
   * @param signal - the reader's cancellation; an abort ends the wait, not the transfer.
   * @returns once every Consumer settled: the workspace is here, or the wait ended.
   */
  async wantFiles(id: WorkspaceId, signal: AbortSignal): Promise<void> {
    await this.ctx.parallel('workspace/files-wanted', id, signal)
  }

  /**
   * Give the account each workspace that has no owner and holds sessions of that account and of no other, then
   * publish. Workspaces registered before workspaces carried an owner would otherwise never reach the account's
   * other devices, and their sessions would arrive there without a workspace.
   * @param owner - the account this device now syncs.
   * @returns when the claimed workspaces are stored and published.
   */
  private async claimOwnerless(owner: string): Promise<void> {
    await this.enqueueOperation(async () => {
      const state = this.requireState()
      const table = this.requireTable()
      let changed = false
      for (const id of state.workspaceIds) {
        const record = table.get(id)
        if (record === undefined || record.owner !== undefined || this.isBuiltInId(state, id)) continue
        const owners = new Set(record.sessionIds.flatMap(sessionId => this.headers.get(sessionId)?.owner ?? []))
        if (owners.size !== 1 || !owners.has(owner)) continue
        await table.put(id, { ...record, owner, updatedAt: new Date().toISOString() })
        changed = true
      }
      if (changed) this.rebuildEntities()
    })
  }

  /**
   * Store another device's workspaces of one account.
   *
   * A workspace this device opened a directory for keeps its path and kind. One it only received is `virtual`
   * when the device that created it gave it no directory, and `remote`, waiting for a folder here, otherwise.
   * A later title wins, and a removal drops this device's record without touching a directory or a session log.
   * @param owner - the account the workspaces belong to.
   * @param projection - its workspaces and their order as another device published them.
   */
  private async applySynced(owner: string, projection: SyncedWorkspaces): Promise<void> {
    try {
      await this.enqueueOperation(async () => {
        const table = this.requireTable()
        const remote = new Map(projection.records.map(record => [record.id, record]))
        // A removal takes the same path as one made here, so the workspace's sessions join the archive set.
        for (const id of this.requireState().workspaceIds) {
          const record = table.get(id)
          // A built-in registration and a workspace of another account are not this account's to remove here.
          const foreign = this.isBuiltInId(this.requireState(), id) || record?.owner !== owner
          if (!foreign && remote.get(id)?.removed === true) await this.deleteKnown(id)
        }
        const state = this.requireState()
        const kept: WorkspaceId[] = []
        for (const id of state.workspaceIds) {
          const record = table.get(id)
          if (record === undefined) continue
          const entry = remote.get(id)
          // The account's document says nothing about it yet, or it is another account's; this device keeps it as
          // it is: one account's document never retitles or re-kinds another account's workspace.
          if (entry === undefined || entry.removed === true || record.owner !== owner) {
            kept.push(id)
            continue
          }
          const titled = record.titleChangedAt ?? record.createdAt
          const retitled = entry.title !== undefined && entry.updatedAt !== undefined
            && entry.updatedAt > titled && entry.title !== record.title
          // A workspace received before its device said it has no directory waits for none.
          const usable = this.config.pathlessWorkspaces === true && record.kind === 'remote' && entry.pathless === true
          // Another device's reader registered the directory, so the workspace is listed here too.
          const revealed = record.hidden === true && entry.hidden !== true
          if (retitled || usable || revealed) {
            const { hidden: _hidden, ...listed } = record
            await table.put(id, {
              ...revealed ? listed : record,
              ...usable ? { kind: 'virtual' as const } : {},
              ...retitled ? { title: entry.title, titleChangedAt: entry.updatedAt } : {},
              updatedAt: new Date().toISOString(),
            })
          }
          kept.push(id)
        }
        const known = new Set(kept)
        const arriving: Array<SyncedWorkspaces['records'][number] & { readonly title: string }> = []
        for (const entry of projection.records) {
          if (entry.removed === true || known.has(entry.id) || entry.title === undefined) continue
          // The document is the account's own, so a workspace it lists is that account's, whatever it claims.
          if (entry.owner !== undefined && entry.owner !== owner) {
            this.ctx.logger('workspace').warn(`workspace: account '${owner}' lists workspace '${entry.id}' as another account's; it was not stored`)
            continue
          }
          known.add(entry.id)
          arriving.push({ ...entry, title: entry.title })
        }
        // Each new record is written as a create is: the pending marker first, then the record, then the order that
        // lists it, so a restart between the writes finds a marker to complete instead of a record outside the order.
        // The order write that lists one record also marks the next, so a first sync waits for the disk twice per
        // workspace instead of three times.
        const marker = (entry: { readonly id: WorkspaceId } | undefined): Pick<WorkspaceDomainState, 'pendingMutation'> =>
          entry === undefined ? {} : { pendingMutation: { operation: 'create', workspaceId: entry.id } }
        if (arriving.length > 0) await this.setState({ ...this.requireState(), ...marker(arriving[0]) })
        for (const [index, entry] of arriving.entries()) {
          const at = entry.updatedAt ?? new Date(accountNow()).toISOString()
          await table.put(entry.id, {
            kind: this.config.pathlessWorkspaces === true && entry.pathless === true ? 'virtual' : 'remote',
            title: entry.title,
            owner,
            sessionIds: [],
            createdAt: entry.createdAt ?? at,
            updatedAt: at,
            ...entry.updatedAt === undefined ? {} : { titleChangedAt: entry.updatedAt },
            ...entry.hidden === true ? { hidden: true } : {},
          })
          const before = this.requireState()
          const listed = [...before.workspaceIds, entry.id]
          this.rebuildEntities(listed)
          try {
            await this.setState({
              ...this.carryState(before, { initialized: before.initialized, workspaceIds: listed }),
              ...marker(arriving[index + 1]),
            })
          } catch (error) {
            // The marker stays durable, so the next start completes the create or drops the record.
            this.rebuildEntities()
            throw error
          }
          kept.push(entry.id)
        }
        const rank = new Map(projection.order.map((id, index) => [id, index]))
        const account = kept.filter(id => rank.has(id)).sort((left, right) => (rank.get(left) ?? 0) - (rank.get(right) ?? 0))
        const workspaceIds = [...this.pinnedHead(state, [...account, ...kept.filter(id => !rank.has(id))])]
        // Observers of the state write look the new workspaces up, so their entities exist before it commits.
        this.rebuildEntities(workspaceIds)
        const current = this.requireState()
        try {
          if (!sameIds(workspaceIds, current.workspaceIds)) await this.setState({ ...current, workspaceIds })
        } finally {
          this.rebuildEntities()
        }
        this.validateStoredState(this.requireState())
      }, false)
      // Sessions imported before their workspace arrived join it now.
      const pending = [...this.unfiled].map(([sessionId, home]) => ({ sessionId, home }))
      const filed = pending.length === 0
        ? new Set<SessionId>()
        : await this.fileSessions(pending).catch((error: unknown) => {
          this.ctx.logger('workspace').warn(`workspace: filing sessions that waited for their workspace failed: ${String(error)}`)
          return new Set<SessionId>()
        })
      if (filed.size > 0) for (const listener of this.lateFiling) listener()
      // A workspace another device made without a folder gets one here.
      await this.giveFolders()
    } catch (error: unknown) {
      this.ctx.logger('workspace').warn(`workspace: another device's workspaces were not stored: ${String(error)}`)
    }
  }

  /**
   * Whether a session is live, header-indexed, or present in a fresh
   * persistence listing. Only a definite miss returns false — a failing
   * `sessionPersistence.list()` propagates so storage faults never
   * masquerade as an unknown session.
   */
  private async sessionKnown(id: SessionId): Promise<boolean> {
    if (this.ctx.get('sessions')?.get(id) !== undefined) return true
    if (this.headers.has(id)) return true
    await this.indexHeaders(await this.ctx.sessionPersistence.list())
    return this.headers.has(id)
  }

  /**
   * Resolve by canonical directory path without creating or mutating a
   * workspace. A missing path rejects during `realpath`; an existing unowned
   * directory returns `undefined`.
   * @param path - Existing directory path in a fully qualified spelling.
   * @param owner - Account whose workspace to find; absent finds the one no account owns.
   * @returns that account's workspace for the canonical path, when one exists.
   */
  async resolveByPath(path: string, owner?: string): Promise<Workspace | undefined> {
    const canonical = await realpathNormalize(path)
    for (const entity of this.entities.values()) {
      if (entity.path === canonical && entity.owner === owner) return entity
    }
    return undefined
  }

  /**
   * Owner recorded in an indexed session header.
   * @param sessionId - the session to read.
   * @returns the account id, or `undefined` when the session records none or is not indexed.
   */
  sessionOwner(sessionId: SessionId): string | undefined {
    return this.headers.get(sessionId)?.owner
  }

  /**
   * Shared project recorded in an indexed session header.
   * @param sessionId - the session to read.
   * @returns the project's id, or `undefined` when the session is not shared or not indexed.
   */
  sessionProject(sessionId: SessionId): string | undefined {
    return this.headers.get(sessionId)?.project
  }

  /**
   * The sessions of a shared project indexed here, whichever workspace files them; subagent sessions are left out.
   * @param project - the project's id.
   * @returns the session ids, in no particular order.
   */
  projectSessionIds(project: string): readonly SessionId[] {
    return [...this.projectSessions.get(project) ?? []]
  }

  private setHeader(header: SessionHeader): void {
    this.dropHeader(header.id)
    this.headers.set(header.id, header)
    if (header.project === undefined || header.origin === 'subagent') return
    const sessions = this.projectSessions.get(header.project) ?? new Set<SessionId>()
    sessions.add(header.id)
    this.projectSessions.set(header.project, sessions)
  }

  private dropHeader(sessionId: SessionId): void {
    const project = this.headers.get(sessionId)?.project
    this.headers.delete(sessionId)
    if (project === undefined) return
    const sessions = this.projectSessions.get(project)
    sessions?.delete(sessionId)
    if (sessions?.size === 0) this.projectSessions.delete(project)
  }

  private async createCanonical(
    canonical: string, title?: string, owner?: string, hidden = false, prepare?: WorkspacePreparation,
  ): Promise<WorkspaceEntity> {
    for (const entity of this.entities.values()) {
      if (entity.path !== canonical || entity.owner !== owner) continue
      await prepare?.(entity.id)
      return entity
    }

    const id = WorkspaceId(randomUUID())
    await prepare?.(id)
    const workspaceName = title ?? defaultWorkspaceTitle(canonical)
    const table = this.requireTable()
    const state = this.requireState()
    const now = new Date(accountNow()).toISOString()
    const record: WorkspaceRecord = {
      kind: 'folder',
      path: canonical,
      title: workspaceName,
      ...owner === undefined ? {} : { owner },
      sessionIds: [],
      createdAt: now,
      updatedAt: now,
      ...hidden ? { hidden: true } : {},
    }
    const entity = new WorkspaceEntity(this.host, id, record)
    this.entities.set(id, entity)
    await this.writePendingCreate(id, state, record, `workspace '${id}' record write and pending-marker rollback both failed`)

    try {
      await this.setState(this.carryState(state, {
        initialized: true,
        workspaceIds: this.withNewWorkspace(state, id),
      }))
    } catch (error) {
      this.entities.delete(id)
      try {
        await table.delete(id)
      } catch (rollbackError) {
        throw new AggregateError(
          [error, rollbackError],
          `workspace '${id}' order write and record rollback both failed; the pending marker remains recoverable`,
        )
      }
      try {
        await this.setState(state)
      } catch (rollbackError) {
        throw new AggregateError(
          [error, rollbackError],
          `workspace '${id}' order write and pending-marker rollback both failed`,
        )
      }
      throw error
    }
    return entity
  }

  /**
   * Seed or return one built-in workspace declared by a plugin under a stable
   * key. The registration has no directory, every account reaches it, and it
   * refuses delete, rename, and move like the default workspace. The key binds
   * durably to the registration, so repeated calls and restarts return the
   * same workspace; a changed declared title is adopted on the next call, and a
   * new one lands directly below the default workspace.
   * @param key - stable key naming the declaring plugin's registration.
   * @param title - display title the declaring plugin owns.
   * @returns the built-in workspace.
   */
  builtIn(key: string, title: string): Promise<Workspace> {
    return this.enqueueOperation(async () => {
      const existing = this.requireState().builtInWorkspaceIds?.[key]
      const entity = existing === undefined ? undefined : this.entities.get(existing)
      if (entity !== undefined) {
        if (entity.title !== title) await entity.adoptDeclaredTitle(title)
        return entity
      }
      return await this.createVirtualCanonical(title, (state, id) => ({
        ...this.carryState(state, { initialized: true, workspaceIds: this.withNewWorkspace(state, id) }),
        builtInWorkspaceIds: { ...state.builtInWorkspaceIds, [key]: id },
      }))
    })
  }

  /**
   * Create one workspace that has no directory, using the same three-write
   * choreography as {@link createCanonical} — pending marker, record, then
   * order — so an interrupted seeding is recovered exactly like any other
   * create.
   * @param title - display title for the new registration.
   * @param place - the committed state that orders and marks the new registration.
   * @param owner - account that owns the registration; absent for product structure every account reaches.
   * @returns the newly durable pathless entity, already cached.
   */
  private async createVirtualCanonical(
    title: string,
    place: (state: WorkspaceDomainState, id: WorkspaceId) => WorkspaceDomainState,
    owner?: string,
  ): Promise<WorkspaceEntity> {
    const table = this.requireTable()
    const state = this.requireState()
    const id = WorkspaceId(randomUUID())
    const now = new Date(accountNow()).toISOString()
    // No `path` key at all, not an explicit `undefined`: the record schema is
    // the shape that reaches durable storage, and `kind`/`path` agreement is
    // exactly what the domain refuses to violate.
    const record: WorkspaceRecord = {
      kind: 'virtual',
      title,
      ...owner === undefined ? {} : { owner },
      sessionIds: [],
      createdAt: now,
      updatedAt: now,
    }
    const entity = new WorkspaceEntity(this.host, id, record)
    this.entities.set(id, entity)
    const pendingState: WorkspaceDomainState = {
      ...state,
      pendingMutation: { operation: 'create', workspaceId: id },
    }
    await this.writePendingCreate(
      id,
      state,
      record,
      `built-in workspace '${id}' record write and pending-marker rollback both failed`,
      pendingState,
    )

    try {
      await this.setState(place(state, id))
    } catch (error) {
      this.entities.delete(id)
      try {
        await table.delete(id)
      } catch (rollbackError) {
        throw new AggregateError(
          [error, rollbackError],
          `built-in workspace '${id}' order write and record rollback both failed; the pending marker remains recoverable`,
        )
      }
      try {
        await this.setState(state)
      } catch (rollbackError) {
        throw new AggregateError(
          [error, rollbackError],
          `built-in workspace '${id}' order write and pending-marker rollback both failed`,
        )
      }
      throw error
    }
    return entity
  }

  /**
   * Ensure the registry publishes its built-in workspace, creating it when the
   * deployment asks for one and this registry has none.
   *
   * This runs inside startup, before the service becomes active, because the
   * built-in workspace is a precondition of the product's first screen rather
   * than a convenience: a consumer that resolves "the workspace to start in"
   * does so once and latches, so a registration that appeared a moment later
   * would leave the reader on the blocked empty state for the rest of the
   * session.
   *
   * The recorded id is the fast path: when it names a registration, startup
   * performs no write at all — `validateStoredState` has already proved the
   * record exists and is ordered, and a marker naming a missing record fails
   * loud there rather than being silently repaired, exactly as every other
   * order/table divergence does.
   *
   * A registry with no marker adopts a pathless registration it already holds
   * before seeding a new one: the durable global and the table are written
   * separately, so another process sharing this storage root can republish a
   * snapshot that predates the marker while the record itself survives, and
   * creating a second built-in workspace would be the wrong answer to that.
   */
  private async ensureDefaultWorkspace(): Promise<void> {
    if (!(this.config.seedDefaultWorkspace ?? DEFAULT_SEED_DEFAULT_WORKSPACE)) return
    const state = this.requireState()
    if (state.defaultWorkspaceId !== undefined) return
    const table = this.requireTable()
    const adoptable = state.workspaceIds.find((id) => {
      const record = table.get(id)
      // A pathless workspace an account created is that account's, never the product's default.
      return record !== undefined && record.kind !== 'folder' && record.owner === undefined && !this.isBuiltInId(state, id)
    })
    if (adoptable !== undefined) {
      await this.setState({ ...state, defaultWorkspaceId: adoptable })
      return
    }
    await this.createVirtualCanonical(this.config.defaultWorkspaceTitle ?? DEFAULT_DEFAULT_WORKSPACE_TITLE, (current, id) => ({
      ...this.carryState(current, { initialized: true, workspaceIds: [id, ...current.workspaceIds] }),
      defaultWorkspaceId: id,
    }))
  }

  /**
   * The id of the built-in workspace, when this registry has one.
   * @returns the durable default workspace id, or `undefined`.
   */
  get defaultWorkspaceId(): WorkspaceId | undefined {
    return this.requireState().defaultWorkspaceId
  }

  private async deleteKnown(id: WorkspaceId): Promise<boolean> {
    const entity = this.entities.get(id)
    if (entity === undefined) return false
    const state = this.requireState()
    const archived = new Set(state.archivedSessionIds)
    // A shared project's chat another workspace here still links stays the other members': archiving is one mark
    // every account on this Host reads, so deleting one member's copy must not archive the project's chats for all.
    const linkedElsewhere = new Set(this.list().flatMap((workspace) => {
      if (workspace.id === id) return []
      const project = this.ctx.bail('workspace/shared-project', workspace.id)
      return project === undefined ? [] : [project]
    }))
    const archives = (sessionId: SessionId): boolean => {
      if (archived.has(sessionId)) return false
      const project = this.sessionProject(sessionId)
      return project === undefined || !linkedElsewhere.has(project)
    }
    const nextState = {
      ...this.carryState(state, {
        initialized: true,
        workspaceIds: state.workspaceIds.filter(workspaceId => workspaceId !== id),
      }),
      archivedSessionIds: [
        ...state.archivedSessionIds,
        ...entity.sessionIds.filter(archives),
      ],
    }
    await this.setState({
      ...nextState,
      pendingMutation: { operation: 'delete', workspaceId: id },
    })
    this.entities.delete(id)
    try {
      await this.requireTable().delete(id)
    } catch (error) {
      this.entities.set(id, entity)
      try {
        await this.setState(state)
      } catch (rollbackError) {
        // The durable marker still says to finish deletion, so the cache must
        // agree with that recoverable direction rather than republish a row
        // absent from the persisted order.
        this.entities.delete(id)
        throw new AggregateError(
          [error, rollbackError],
          `workspace '${id}' record deletion and registry-order rollback both failed`,
        )
      }
      throw error
    }
    try {
      await this.setState(nextState)
    } catch (error) {
      // The deletion committed at the table write and was already published
      // to Host streams. Keep the durable marker for startup recovery rather
      // than reporting failure after the requested state became true.
      this.ctx.logger.warn(
        `workspace '${id}' was deleted but its pending marker could not be cleared: ${String(error)}`,
      )
    }
    return true
  }

  /**
   * Complete the one mutation explicitly named by durable state. Unexplained
   * order/table divergence still reaches {@link validateStoredState} and
   * fails loud; this path never guesses which operation created a row from its shape alone.
   */
  private async recoverPendingMutation(): Promise<void> {
    const state = this.requireState()
    const pending = state.pendingMutation
    if (pending === undefined) return
    if (state.workspaceIds.includes(pending.workspaceId)) {
      throw new Error(
        `workspace domain is inconsistent: pending ${pending.operation} workspace `
        + `'${pending.workspaceId}' is still present in registry order`,
      )
    }
    await this.requireTable().delete(pending.workspaceId)
    await this.setState(this.carryState(state, {
      initialized: state.initialized,
      workspaceIds: state.workspaceIds,
    }))
  }

  private async bootstrap(headers: readonly SessionHeader[]): Promise<void> {
    const table = this.requireTable()
    const state = this.requireState()
    const groupsByPath = new Map<string, SessionHeader[]>()
    for (const header of headers) {
      const path = this.sessionPaths.get(header.id)
      if (path === undefined) continue
      const group = groupsByPath.get(path)
      if (group === undefined) groupsByPath.set(path, [header])
      else group.push(header)
    }
    const groups: BootstrapGroup[] = [...groupsByPath].map(([path, groupHeaders]) => {
      groupHeaders.sort(compareHeaders)
      const newest = groupHeaders[0] as SessionHeader
      return { path, headers: groupHeaders, newestAt: newest.createdAt }
    }).sort((left, right) =>
      right.newestAt - left.newestAt || left.path.localeCompare(right.path))

    const byPath = new Map<string, WorkspaceId>()
    const accounted = new Map<SessionId, WorkspaceId>()
    for (const [id, record] of table.entries()) {
      // A pathless record owns no directory, so it can never be the group a
      // header-derived path resolves to; its account stays intact below.
      if (record.path !== undefined) byPath.set(record.path, id)
      for (const sessionId of record.sessionIds) accounted.set(sessionId, id)
    }

    for (const group of groups) {
      let id = byPath.get(group.path)
      if (id === undefined) {
        const sessionIds = group.headers
          .map(header => header.id)
          .filter(sessionId => !accounted.has(sessionId))
        if (sessionIds.length === 0) continue
        id = WorkspaceId(randomUUID())
        const createdAt = new Date(group.newestAt).toISOString()
        const record: WorkspaceRecord = {
          kind: 'folder',
          path: group.path,
          title: defaultWorkspaceTitle(group.path),
          sessionIds,
          createdAt,
          updatedAt: createdAt,
        }
        await table.put(id, record)
        byPath.set(group.path, id)
        for (const sessionId of sessionIds) accounted.set(sessionId, id)
        continue
      }

      const current = table.get(id) as WorkspaceRecord
      const historical = group.headers
        .map(header => header.id)
        .filter(sessionId => accounted.get(sessionId) === undefined || accounted.get(sessionId) === id)
      const historicalSet = new Set(historical)
      const sessionIds = [
        ...historical,
        ...current.sessionIds.filter(sessionId => !historicalSet.has(sessionId)),
      ]
      if (sameSessionIds(current.sessionIds, sessionIds)) continue
      await table.update(id, record => ({
        ...record,
        sessionIds,
        updatedAt: new Date().toISOString(),
      }))
      for (const sessionId of historical) accounted.set(sessionId, id)
    }

    const groupRank = new Map(groups.map(group => [group.path, group.newestAt]))
    const priorRank = new Map(state.workspaceIds.map((id, index) => [id, index]))
    // Time rank, falling back to the record's own creation instant. A pathless
    // record has no header group to rank by, so its `createdAt` is the answer.
    // Ranking orders the registrations; it never decides the head (pinnedHead).
    const rankOf = (record: WorkspaceRecord): number => (
      record.path === undefined ? Date.parse(record.createdAt) : groupRank.get(record.path) ?? Date.parse(record.createdAt)
    )
    const workspaceIds = this.pinnedHead(state, [...table.entries()]
      .sort(([leftId, left], [rightId, right]) => {
        const leftTime = rankOf(left)
        const rightTime = rankOf(right)
        return rightTime - leftTime
          || (priorRank.get(leftId) ?? Number.MAX_SAFE_INTEGER)
            - (priorRank.get(rightId) ?? Number.MAX_SAFE_INTEGER)
          || String(leftId).localeCompare(String(rightId))
      })
      .map(([id]) => id))

    if (!sameIds(state.workspaceIds, workspaceIds)) {
      await this.setState(this.carryState(state, { initialized: false, workspaceIds }))
    }
    await this.setState(this.carryState(state, { initialized: true, workspaceIds }))
  }

  private validateStoredState(state: WorkspaceDomainState): void {
    const table = this.requireTable()
    const order = new Set<WorkspaceId>()
    for (const id of state.workspaceIds) {
      if (order.has(id)) {
        throw new Error(`workspace domain is inconsistent: registry order repeats workspace '${id}'`)
      }
      if (table.get(id) === undefined) {
        throw new Error(`workspace domain is inconsistent: registry order references missing workspace '${id}'`)
      }
      order.add(id)
    }
    if (state.initialized && order.size !== table.size) {
      const orphan = [...table.keys()].find(id => !order.has(id))
      throw new Error(
        `workspace domain is inconsistent: workspace '${orphan as WorkspaceId}' is absent from registry order`,
      )
    }
    // The built-in marker names a registration that must exist. A marker left
    // pointing at a vanished record is exactly the state seeding exists to
    // repair, so it is checked here and repaired in `ensureDefaultWorkspace`
    // rather than tolerated as an ordinary absence.
    if (state.defaultWorkspaceId !== undefined && !order.has(state.defaultWorkspaceId)) {
      throw new Error(
        `workspace domain is inconsistent: default workspace '${state.defaultWorkspaceId}' `
        + 'is absent from registry order',
      )
    }
    for (const [key, id] of Object.entries(state.builtInWorkspaceIds ?? {})) {
      if (!order.has(id)) {
        throw new Error(`workspace domain is inconsistent: built-in workspace '${key}' (${id}) is absent from registry order`)
      }
    }

    const paths = new Map<string, WorkspaceId>()
    const accounted = new Map<SessionId, WorkspaceId>()
    for (const [id, record] of table.entries()) {
      if (!kindPathAgrees(record.kind, record.path)) {
        throw new Error(
          `workspace domain is inconsistent: workspace '${id}' is kind '${record.kind}' `
          + (record.path === undefined
            ? 'but records no path'
            : `but records path '${record.path}'`),
        )
      }
      // Only a folder workspace claims a directory, so only it can collide on
      // one. Pathless records are deliberately excluded: keying the uniqueness
      // map on `undefined` would report two virtual workspaces as sharing a
      // path neither of them has. A directory is unique per account (see
      // `directoryClaim`), the same rule `bind` and `create` enforce on write.
      if (record.path !== undefined) {
        const claim = directoryClaim(record.owner, record.path)
        const pathHolder = paths.get(claim)
        if (pathHolder !== undefined) {
          throw new Error(
            `workspace domain is inconsistent: path '${record.path}' is claimed `
            + `by both workspace '${pathHolder}' and workspace '${id}'`,
          )
        }
        paths.set(claim, id)
      }
      for (const sessionId of record.sessionIds) {
        const holder = accounted.get(sessionId)
        if (holder !== undefined) {
          throw new Error(
            `workspace domain is inconsistent: session '${sessionId}' is accounted `
            + `by both workspace '${holder}' and workspace '${id}'`,
          )
        }
        accounted.set(sessionId, id)
      }
    }
  }

  /**
   * Publish one entity per listed workspace from the table. A workspace that stays listed keeps its object, refreshed:
   * a caller holding it from {@link createVirtual} or {@link get} writes through the object the registry publishes,
   * so `list()` and {@link delete} never read a session list older than the table's.
   * @param workspaceIds - the listed workspaces, in order.
   */
  private rebuildEntities(workspaceIds: readonly WorkspaceId[] = this.requireState().workspaceIds): void {
    const previous = new Map(this.entities)
    this.entities.clear()
    for (const id of workspaceIds) {
      const record = this.requireTable().get(id) as WorkspaceRecord
      const kept = previous.get(id)
      if (kept === undefined) {
        this.entities.set(id, new WorkspaceEntity(this.host, id, record))
        continue
      }
      kept.refresh(record)
      this.entities.set(id, kept)
    }
  }

  private async replaceHeaderIndex(headers: readonly SessionHeader[]): Promise<void> {
    this.headers.clear()
    this.projectSessions.clear()
    this.sessionPaths.clear()
    this.invalidSessionPaths.clear()
    await this.indexHeaders(headers)
  }

  private async indexHeaders(headers: readonly SessionHeader[]): Promise<void> {
    const learned = new Set<SessionId>()
    // Many sessions record the same directory, so one pass resolves each distinct cwd once instead of once per
    // session: a home with hundreds of sessions in a handful of folders otherwise waits on two file calls for each.
    const resolutions = new Map<string, Promise<SessionPathResolution>>()
    for (const header of headers) {
      if (header.owner !== undefined && this.headers.get(header.id)?.owner !== header.owner) learned.add(header.id)
      await this.indexHeader(header, resolutions)
    }
    this.announceOwners(learned)
  }

  /** Tell each workspace listing one of these sessions that the session's owner is now known. */
  private announceOwners(learned: ReadonlySet<SessionId>): void {
    if (learned.size === 0) return
    for (const [id, entity] of this.entities) {
      if (entity.sessionIds.some(sessionId => learned.has(sessionId))) this.ctx.emit('workspace/session-owner', id)
    }
  }

  /**
   * Record one session's header and the canonical directory its cwd names.
   * @param header - the session's header.
   * @param resolutions - directory resolutions shared by the headers of one pass, keyed by recorded cwd; omitted when
   * a single header is indexed.
   */
  private async indexHeader(
    header: SessionHeader,
    resolutions?: Map<string, Promise<SessionPathResolution>>,
  ): Promise<void> {
    this.setHeader(header)
    this.sessionPaths.delete(header.id)
    if (header.cwd === undefined) {
      this.invalidSessionPaths.set(header.id, 'header has no cwd')
      return
    }
    let resolution = resolutions?.get(header.cwd)
    if (resolution === undefined) {
      resolution = resolveSessionPath(header.cwd)
      resolutions?.set(header.cwd, resolution)
    }
    const resolved = await resolution
    if (resolved.path === undefined) {
      this.invalidSessionPaths.set(header.id, resolved.invalid)
      return
    }
    this.sessionPaths.set(header.id, resolved.path)
    this.invalidSessionPaths.delete(header.id)
  }

  private async indexLiveSessions(): Promise<void> {
    const sessions = this.ctx.get('sessions')
    if (sessions === undefined) return
    await this.indexHeaders(sessions.list().map(session => session.header))
  }

  /**
   * Re-assert membership the durable record may have lost while another Host
   * held the shared storage root: ordinary Sessions with a matching folder
   * are attached again, and unassigned pathless Sessions enter Chats. An already-accounted
   * Session costs one set lookup and no write, so a healthy start performs no
   * storage write at all. A registration the user deleted stays deleted: only
   * Workspaces that still exist admit.
   */
  private async reconcileMembership(): Promise<void> {
    // Keyed per account: members of a shared project each hold a workspace on
    // the project's one folder, and each re-admits only its own account's sessions.
    const byClaim = new Map<string, WorkspaceEntity>()
    const accounted = new Set<SessionId>()
    for (const workspace of this.entities.values()) {
      if (isFolderWorkspace(workspace)) {
        byClaim.set(directoryClaim(workspace.owner, workspace.path), workspace)
        // A relinked workspace still owns its earlier directories, so a session
        // recorded under one of them is re-admitted here rather than orphaned.
        for (const anchor of workspace.anchorPaths) byClaim.set(directoryClaim(workspace.owner, anchor), workspace)
      }
      for (const sessionId of workspace.sessionIds) accounted.add(sessionId)
    }
    const defaultWorkspace = this.defaultWorkspaceId === undefined ? undefined : this.entities.get(this.defaultWorkspaceId)
    const pending: Array<{ sessionId: SessionId; workspace: WorkspaceEntity; header: SessionHeader }> = []
    for (const [sessionId, header] of this.headers) {
      if (header.origin === 'subagent' || accounted.has(sessionId)) continue
      const path = this.sessionPaths.get(sessionId)
      const workspace = header.cwd === undefined
        ? defaultWorkspace
        : path === undefined ? undefined : byClaim.get(directoryClaim(header.owner, path))
      if (workspace === undefined || workspace.owner !== header.owner) continue
      pending.push({ sessionId, workspace, header })
    }
    // Attach prepends, so adopting oldest-first leaves the newest Session on top.
    pending.sort((left, right) => compareHeaders(right.header, left.header))
    const byWorkspace = new Map<WorkspaceEntity, SessionId[]>()
    for (const { sessionId, workspace } of pending) {
      const group = byWorkspace.get(workspace)
      if (group === undefined) byWorkspace.set(workspace, [sessionId])
      else group.push(sessionId)
    }
    // One write per workspace, because every write waits for the disk and this registry's start waits for all of them.
    for (const [workspace, sessionIds] of byWorkspace) {
      let refused: ReadonlyMap<SessionId, Error>
      try {
        refused = await workspace.attachSessions(sessionIds)
      } catch (error) {
        refused = new Map(sessionIds.map(sessionId => [sessionId, error instanceof Error ? error : new Error(String(error))]))
      }
      for (const [sessionId, reason] of refused) {
        this.ctx.logger.warn(
          `workspace '${workspace.id}' could not re-admit session '${sessionId}': ${String(reason)}`,
        )
      }
    }
  }

  /**
   * Attach one just-announced Session to the Workspace that owns its canonical
   * cwd, if any. The product offers no way to leave such a Session
   * deliberately ungrouped, so a cwd match means the Session belongs in that
   * group and the record is simply missing the fact.
   * @param header - header of the Session that was just entered and announced.
   */
  private async adoptByCwd(header: SessionHeader): Promise<void> {
    try {
      // A Session may be announced before this registry finished starting; its
      // own startup pass adopts it from the header index in that case.
      // A Session reaches a store through `enter()`, which publishes only after
      // its mount settles, and this registry's startup assigns `state` before
      // its first await; so by the time any announcement reaches this listener
      // the state is always there. The guard stays as the belt to that braces:
      // adopting off a half-built registry would read an empty `entities` and
      // write nothing anyway.
      /* v8 ignore next */
      if (this.state === undefined) return
      await this.indexHeader(header)
      const path = this.sessionPaths.get(header.id)
      if (path === undefined) return
      // Adoption is a folder-workspace mechanism only: it exists to recover a
      // membership the durable record lost, keyed on a cwd match. A pathless
      // workspace has no cwd to match and its record is the sole authority, so
      // there is nothing to adopt from a header.
      // Only a workspace of the account the session belongs to adopts it.
      const target = this.list().find(
        workspace => isFolderWorkspace(workspace)
          && (workspace.path === path || workspace.anchorPaths.includes(path))
          && workspace.owner === header.owner,
      )
      // A session another workspace files stays there; a cwd match never moves it.
      if (target === undefined || this.holderOf(header.id) !== undefined) return
      await target.attachSession(header.id)
    } catch (error) {
      this.ctx.logger.warn(
        `workspace could not admit session '${header.id}' by its cwd: ${String(error)}`,
      )
    }
  }

  private reportFilteredCandidates(): void {
    for (const entity of this.entities.values()) {
      const record = this.requireTable().get(entity.id) as WorkspaceRecord
      // A workspace with no directory filters nothing: every accounted session
      // is a member by definition, so reporting one would be a false alarm.
      if (record.kind !== 'folder' || record.path === undefined) continue
      for (const sessionId of record.sessionIds) {
        // The entity decides membership: a session replicated from another device is a member whatever directory its
        // cwd names there, and so is one whose cwd is a directory a relink replaced.
        if (entity.holds(sessionId)) continue
        const path = this.sessionPaths.get(sessionId)
        const reason = this.invalidSessionPaths.get(sessionId)
          ?? (this.headers.has(sessionId)
            ? `canonical cwd '${path}' differs from workspace path '${record.path}'`
            : 'session header is missing')
        this.ctx.logger.warn(
          `workspace '${entity.id}' filtered session '${sessionId}' from membership: ${reason}`,
        )
      }
    }
  }

  private async readSessionHeader(id: SessionId): Promise<SessionHeader> {
    const live = this.ctx.get('sessions')?.get(id)
    if (live !== undefined) {
      this.setHeader(live.header)
      return live.header
    }
    const cached = this.headers.get(id)
    if (cached !== undefined) return cached

    // One session is read where it is stored: a listing probes every stored session, and a session another device
    // wrote arrives here unknown each time.
    const stored = await this.ctx.sessionPersistence.snapshot(id)
    if (stored !== undefined) await this.indexHeaders([stored.header])
    const header = this.headers.get(id)
    if (header === undefined) {
      throw new Error(`cannot validate session '${id}': session persistence holds no such session`)
    }
    return header
  }

  private requireTable(): KvTable<WorkspaceId, WorkspaceRecord> {
    if (this.table === undefined) throw new Error('workspace registry is not started yet')
    return this.table
  }

  private requireState(): WorkspaceDomainState {
    if (this.state === undefined) throw new Error('workspace registry is not started yet')
    return this.state
  }

  /**
   * Publish the first two writes of one create: the pending-create marker, then
   * the record itself, rolling the published entity back when either fails.
   *
   * The two create paths — a folder-backed registration and the built-in
   * pathless one — differ only in the state they finally commit and in the
   * wording of their failure, so the marker/record/rollback choreography lives
   * here once. Marker before record is what makes an interrupted create
   * recoverable: a record without a marker is invisible to recovery, while a
   * marker without a record is exactly the state {@link recoverPendingMutation}
   * completes.
   * @param id - id of the record being written, and the entity to unpublish on failure.
   * @param state - the state the create is derived from, restored if the record write fails.
   * @param record - the record itself.
   * @param recordWriteMessage - failure text naming the caller's registration kind.
   * @param pendingState - complete marker state; defaults to the caller's state plus the marker.
   */
  private async writePendingCreate(
    id: WorkspaceId,
    state: WorkspaceDomainState,
    record: WorkspaceRecord,
    recordWriteMessage: string,
    pendingState: WorkspaceDomainState = {
      ...state,
      pendingMutation: { operation: 'create', workspaceId: id },
    },
  ): Promise<void> {
    const table = this.requireTable()
    try {
      await this.setState(pendingState)
    } catch (error) {
      this.entities.delete(id)
      throw error
    }
    try {
      await table.put(id, record)
    } catch (error) {
      this.entities.delete(id)
      try {
        await this.setState(state)
      } catch (rollbackError) {
        throw new AggregateError([error, rollbackError], recordWriteMessage)
      }
      throw error
    }
  }

  private async setState(state: WorkspaceDomainState): Promise<void> {
    await (this.global as DomainGlobal<WorkspaceDomainState>).set(state)
    this.state = state
  }

  /**
   * Force the built-in workspace to the head of an order derived without it.
   *
   * The built-in workspace is the one entry no order write may displace: it is
   * where a reader lands when nothing is selected, so its position is part of
   * what makes the first screen predictable rather than a preference. Ranking,
   * insertion, and load-time repair all end here, which keeps that promise in
   * one place instead of at each writer.
   * @param state - state whose built-in id applies.
   * @param workspaceIds - derived order.
   * @returns the order with the built-in first, or the input when it already is.
   */
  private pinnedHead(state: WorkspaceDomainState, workspaceIds: readonly WorkspaceId[]): readonly WorkspaceId[] {
    const pinned = state.defaultWorkspaceId
    if (pinned === undefined || workspaceIds[0] === pinned) return workspaceIds
    return [pinned, ...workspaceIds.filter(id => id !== pinned)]
  }

  /**
   * Place a newly created workspace in the durable order: directly below the
   * built-in one, or at the head while no built-in exists.
   * @param state - state the create is derived from.
   * @param id - the newly durable workspace.
   * @returns complete order for the create write.
   */
  private withNewWorkspace(state: WorkspaceDomainState, id: WorkspaceId): readonly WorkspaceId[] {
    const at = state.defaultWorkspaceId !== undefined && state.workspaceIds[0] === state.defaultWorkspaceId ? 1 : 0
    return [...state.workspaceIds.slice(0, at), id, ...state.workspaceIds.slice(at)]
  }

  /**
   * Build the next global state for a write that changes only the initialized
   * marker and the workspace order, carrying every other field over from the
   * state it was derived from.
   *
   * Reconstructing the global from a fresh object literal is how a field
   * silently disappears: an optional field left out of the literal is dropped
   * from durable storage without a type error, and nothing else in the registry
   * would notice. Funnelling those five writes through one helper keeps the
   * carried fields in a single place, and the `pendingMutation` marker is
   * deliberately never carried — every caller here is either clearing it
   * because its operation settled, or re-adding one afterwards.
   * @param state - the state the change is derived from.
   * @param changes - the marker and order this write establishes.
   * @returns complete state for this write.
   */
  private carryState(
    state: WorkspaceDomainState,
    changes: { readonly initialized: boolean; readonly workspaceIds: readonly WorkspaceId[] },
  ): WorkspaceDomainState {
    return {
      initialized: changes.initialized,
      workspaceIds: [...changes.workspaceIds],
      archivedSessionIds: state.archivedSessionIds,
      trashedSessions: state.trashedSessions,
      ...state.defaultWorkspaceId === undefined ? {} : { defaultWorkspaceId: state.defaultWorkspaceId },
      ...state.builtInWorkspaceIds === undefined ? {} : { builtInWorkspaceIds: state.builtInWorkspaceIds },
    }
  }

  private isBuiltInId(state: WorkspaceDomainState, id: WorkspaceId): boolean {
    return state.defaultWorkspaceId === id || Object.values(state.builtInWorkspaceIds ?? {}).includes(id)
  }

  private enqueueOperation<T>(operation: () => Promise<T>, publish = true): Promise<T> {
    const result = this.operationTail.then(async () => {
      // A committed delete may leave only its marker cleanup pending. Retry
      // recovery before another create/delete can overwrite that pending operation record.
      await this.recoverPendingMutation()
      return await operation()
    })
    this.operationTail = result.then(() => {}, () => {})
    // Publish after the write committed, so the account's other devices never see a half-applied mutation.
    return result.then((committed) => {
      if (publish) this.publish()
      this.ctx.emit('workspace/changed')
      return committed
    })
  }
}

/** The canonical directory a recorded cwd names, or why it names none. */
type SessionPathResolution =
  | { readonly path: string }
  | { readonly path?: undefined; readonly invalid: string }

/**
 * Resolve a session header's cwd to the canonical directory it names.
 * @param cwd - the directory a session header records.
 * @returns the canonical directory, or the reason the cwd names no directory.
 */
async function resolveSessionPath(cwd: string): Promise<SessionPathResolution> {
  try {
    const path = await realpathNormalize(cwd)
    if (!(await stat(path)).isDirectory()) return { invalid: `cwd '${cwd}' is not a directory` }
    return { path }
  } catch {
    // realpath or stat rejected: the recorded directory is missing or unreadable on this device.
    return { invalid: `cwd '${cwd}' does not resolve` }
  }
}

const sameSessionIds = (left: readonly SessionId[], right: readonly SessionId[]): boolean =>
  left.length === right.length && left.every((id, index) => id === right[index])

export default WorkspaceRegistry
