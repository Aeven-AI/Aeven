/**
 * The account's repository workspaces on this device: what each one's repository is, which devices hold it, how a
 * device without it gets it, and its environment files.
 * @module @aeven/workspace-git-sync/repositories
 */
import { randomUUID } from 'node:crypto'
import { existsSync, lstatSync } from 'node:fs'
import { mkdir, readdir, realpath, rename, rm, stat } from 'node:fs/promises'
import { join, sep } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { Map as YMap, Transaction, YMapEvent } from 'yjs'
import { brandString } from '@aeven/brand'
import type { FileSync, FileSyncFolderId, FileSyncPeerId } from '@aeven/file-sync'
import type { SyncDocument } from '@aeven/sync'
import type { DeviceId } from '@aeven/sync-vault'
import type { SessionId } from '@aeven/session'
import type {} from '@aeven/shell'
import {
  AccountPasses, byRecentUse, fitsDisk, hintedDirectory, locationHint, MANAGED_PROJECTS_FOLDER, MANAGED_TRANSFER_FOLDER, onBatteryPower,
  placeManagedProject, placeManagedWorkspace, placeWorkspace, SYNCED_FOLDERS_DOCUMENT, SYNCED_FOLDERS_MAP, WorkspaceFileStatusReport,
} from '@aeven/workspace'
import type { SessionFilesHolder, Workspace, WorkspaceFileFailure, WorkspaceFileStatus, WorkspaceId } from '@aeven/workspace'
import { CheckoutDiscovery, parentsOf } from './discovery.ts'
import { EnvFileNames, readEnvFiles, restoreEnvFiles, type EnvFileOptions } from './env-files.ts'
import { COPY_MISSING, GitUnavailableError, openTransfer, removeTransfer, type Git } from './git.ts'
import { gitStamp, lacksIndex } from './metadata.ts'
import { isNestedPath, isUnitOf, nestedRepositories, repositoryUnit, type CommitEntries, type RepositoryUnit } from './nested.ts'
import { httpsRemote, publicRemote, remoteKey } from './remote.ts'
import { untilFolder } from './wait.ts'
import { checkpointMap, WorkState, type Checkpoint } from './work-state.ts'

/** The document describing the account's repository workspaces, their holders, and copy requests. */
const REPOSITORIES = 'workspace-git/repository-holders'
/**
 * The first such document, which each device retires. Every holder of a repository wrote its own description there,
 * so two holders replaced each other's without end and the document grew by megabytes that no merge removes.
 */
const RETIRED_REPOSITORIES = 'workspace-git/repositories'
/** The bundle file a holder writes into a transfer folder. */
const BUNDLE = 'repository.bundle'
/**
 * Entry in the local Git configuration of a repository cloned inside a work tree, naming the branch the clone stood on,
 * until it stands on its published branch with its submodules checked out.
 */
const ARRIVING = 'aeven.arriving'
/** The value of {@link ARRIVING} while the clone itself runs, which names no branch Git allows. */
const CLONING = '..'
/**
 * Folders inside a shared project's folder on a managed Host: the repository is cloned into the first, which belongs to
 * nobody yet, and renamed to the second once it is complete, from where its entries move into the project's folder with
 * `.git` last. A Host that stops on the way starts the clone over or goes on moving.
 */
const STAGED = { arriving: '.aeven-arriving', arrived: '.aeven-arrived' } as const

/**
 * Arguments and environment of a command that checks out files without their Git LFS objects, which are pulled once the
 * repository stands: a required LFS filter would fail the command on a device without Git LFS, or where `origin` holds
 * no objects.
 */
const LFS_LATER = { args: ['-c', 'filter.lfs.required=false'], env: { GIT_LFS_SKIP_SMUDGE: '1' } } as const

/** One repository workspace as the account's devices describe it. */
export interface SyncedRepository {
  /** The remote URL without credentials; absent for a repository only its devices hold. */
  remote?: string
  /** The branch checked out on the describing device. */
  branch?: string
  /** The directory relative to the describing device's home directory, `/`-separated; a placement hint. */
  hint?: string
  /** Size of the repository's objects and checked-out files. */
  bytes: number
  /** The device that described it. */
  device: string
  /** The repositories inside its work tree on the describing device, shallowest first; absent when there are none. */
  nested?: NestedRepository[]
}

/** A repository inside a repository workspace's work tree, as the describing device sees it. */
export interface NestedRepository {
  /** Its folder inside the work tree, `/`-separated. */
  path: string
  /** The remote URL without credentials; absent for a repository only its devices hold. */
  remote?: string
  /** The branch checked out on the describing device. */
  branch?: string
  /** Size of the repository's objects and checked-out files. */
  bytes: number
}

/** A device's request for a copy of a repository from one of the account's devices that holds it. */
interface CopyRequest {
  /** The requesting device's file transport peer. */
  peer: string
  /** The transfer folder the copy travels in, random per request. */
  folder: string
  /** `requested` until a holder takes it, `serving` while it writes the copy, `ready` once the copy is shared. */
  state: 'requested' | 'serving' | 'ready'
  /** The holder's file transport peer, once ready. */
  holder?: string
  /** The copy's size, once ready. */
  bytes?: number
}

/** Where received repositories go, and the time limits of getting them. */
export interface WorkspaceRepositoriesOptions {
  /** Directory a repository lands in when its hint names no free directory here. */
  root: string
  /** Share of the disk a download must leave free. */
  minFreeDiskRatio: number
  /** The most free space, in bytes, the share asks for. */
  maxFreeDiskBytes: number
  /** Directory transfer folders live in while a copy travels. */
  transferRoot: string
  /** Shortest wait before trying again to get a repository that could not be cloned or copied. */
  retryMs: number
  /** Wait after construction before the first pass; passes requested sooner run once when it ends. */
  startDelayMs: number
  /** Longest a copy request waits for a device that holds the repository to take it. */
  copyAnswerMs: number
  /** Longest a copy from another device may take, from request to clone. */
  copyTimeoutMs: number
  /** Lifetime of the lease that picks one holder for a copy. */
  copyLeaseMs: number
  /** Which ignored files travel. */
  envFiles: EnvFileOptions
  /** Largest checkpoint of uncommitted work, in bytes, that travels to other devices. */
  checkpointMaxBytes: number
  /** Untracked files a checkpoint reads the size of at once. */
  checkpointFileConcurrency: number
  /** Folder names whose untracked files no checkpoint lists or carries. */
  checkpointSkip: readonly string[]
  /** Delay after a turn before its work is checkpointed. */
  checkpointDebounceMs: number
  /** Longest a turn waits for another device's checkpoint before it runs without it. */
  handoffWaitMs: number
  /** Longest that wait goes on while nothing of the checkpoint is arriving. */
  handoffStallMs: number
  /** File recording which checkpoint each workspace last applied on this device. */
  checkpointStateFile: string
  /** Size above which a first clone or copy waits while this computer runs on battery. */
  batteryDeferBytes: number
  /** Install a received repository's dependencies from its lockfile when the toolchain is on `PATH`. */
  prepareDependencies: boolean
  /** Longest a dependency install runs. */
  prepareTimeoutMs: number
  /**
   * For a Host serving many accounts: the directory holding each account's managed folder. A repository then lands in
   * that account's `.aeven-projects/<workspace id>`, existing checkouts are never searched, transfer folders live in
   * its `.aeven-projects/.transfer`, every repository workspace of the account arrives unasked, a turn or a reader of
   * one that has not arrived waits for the pass that brings it, this Host publishes no environment files, and the Git
   * runner confines every command.
   */
  managedRoot?: string | undefined
}

/** Entries one `mv` takes, which keeps its argv well under the system's limit. */
const MOVED_AT_ONCE = 200

/** Lockfiles, the toolchain each needs, and its frozen install, in the order a repository is checked. */
const PREPARATIONS: ReadonlyArray<{ lockfile: string; tool: string; command: string }> = [
  { lockfile: 'pnpm-lock.yaml', tool: 'pnpm', command: 'pnpm install --frozen-lockfile' },
  { lockfile: 'bun.lock', tool: 'bun', command: 'bun install --frozen-lockfile' },
  { lockfile: 'bun.lockb', tool: 'bun', command: 'bun install --frozen-lockfile' },
  { lockfile: 'yarn.lock', tool: 'yarn', command: 'yarn install --frozen-lockfile' },
  { lockfile: 'package-lock.json', tool: 'npm', command: 'npm ci' },
  { lockfile: 'uv.lock', tool: 'uv', command: 'uv sync --frozen' },
  { lockfile: 'poetry.lock', tool: 'poetry', command: 'poetry install --no-interaction' },
  { lockfile: 'Pipfile.lock', tool: 'pipenv', command: 'pipenv sync' },
  { lockfile: 'Cargo.lock', tool: 'cargo', command: 'cargo fetch --locked' },
  { lockfile: 'go.sum', tool: 'go', command: 'go mod download' },
  { lockfile: 'Gemfile.lock', tool: 'bundle', command: 'bundle install' },
]

/** A conversation whose turn runs, or ended and whose work the device that ran it has not checkpointed yet. */
interface OpenTurn {
  /** The workspace's repository key. */
  repository: string
  device: string
  /** That device's file transport peer. */
  peer: string
}

interface Account {
  device: DeviceId
  document: SyncDocument
  /** The scope's document of the workspaces that sync as folders, which file sync carries. */
  folders: SyncDocument
}

/** One repository's environment files as this device follows them. */
interface EnvFiles {
  owner: string
  path: string
  document: SyncDocument
  /** The local files as this device last read them; undefined until the first read. */
  known: Map<string, string> | undefined
}

/** A copy this device serves to another device. */
interface Served {
  /** The account whose request it answers; only that account's pass stops it. */
  owner: string
  /** The request's key in that account's requests document. */
  key: string
  folder: FileSyncFolderId
  directory: string
  timer: NodeJS.Timeout
}

/** The sync scope a workspace's repository travels in, and its key there. */
interface Place { scope: string; key: WorkspaceId; projectId?: string }

/** A work tree's remote, branch, and size. */
interface Description { remote?: string; branch?: string; bytes: number }

/** The files of `.git` that change with a work tree's {@link Description}: a commit, a checkout, a fetch, a new remote. */
const DESCRIBING: readonly string[] = ['HEAD', 'index', 'config', 'logs/HEAD', 'objects/pack']

/** One pass's account, and the work trees it described. */
interface Described {
  owner: string
  paths: Set<string>
}

/** Keeps each account's repository workspaces present on every device that syncs the account. */
export class WorkspaceRepositories {
  private readonly accounts = new Map<string, Promise<Account | undefined>>()
  /** Each account's reconciliations, whose first one waits for {@link WorkspaceRepositories.started}. */
  private readonly passes: AccountPasses
  private readonly serving = new Map<string, Promise<void>>()
  private readonly env = new Map<WorkspaceId, EnvFiles>()
  /** When a workspace's repository, or one inside it, may next be tried after a failed clone or copy. */
  private readonly retryAt = new Map<WorkspaceId | RepositoryUnit, number>()
  private readonly served = new Map<string, Served>()
  /**
   * Sessions running a turn here, by work tree, which an apply for another turn or a reader leaves alone. Several
   * accounts' workspaces of one shared project are bound to one work tree.
   */
  private readonly turning = new Map<string, Set<SessionId>>()
  /** The latest statement of each session's turn that is still being made, which the turn's end withdraws. */
  private readonly opening = new Map<SessionId, symbol>()
  /**
   * The total size of each described work tree's tracked files, with the HEAD commit and staged changes it was listed
   * at: listing it reads every file's object, so a work tree whose HEAD and index did not change keeps its total.
   */
  private readonly trackedSizes = new Map<string, { owner: string; fingerprint: string; bytes: number }>()
  /** Each described work tree's description, with the stamp of the `.git` files it was read at. */
  private readonly descriptions = new Map<string, { owner: string; stamp: string; description: Description }>()
  /** Each work tree's commit entries as its index listed them last. */
  private readonly commitEntries: CommitEntries = new Map()
  /** Workspaces a reader or a turn waits for, whose status a pass that does not know them yet leaves alone. */
  private readonly asked = new Set<WorkspaceId>()
  /** Each attached account once nothing of a previous run is left in its document and transfer folders. */
  private readonly prepared = new Map<string, Promise<Account | undefined>>()
  /** Each work tree's applies of other devices' work, one at a time; the last one queued settles last. */
  private readonly applying = new Map<string, Promise<void>>()
  /** Each repository's arrivals here, one at a time: several accounts' passes bring one shared project's work tree. */
  private readonly arrivals = new Map<WorkspaceId, Promise<void>>()
  /** Called on every change of the copy requests, so a waiting request sees the holder's answer. */
  private readonly requestWaiters = new Set<() => void>()
  // Wakes what waits for another device to checkpoint a turn's work.
  private readonly turnWaiters = new Set<() => void>()
  private readonly ending = new AbortController()
  /** Shared-project scopes whose repository document is open on this device. */
  private readonly projects = new Map<string, Promise<Account | undefined>>()
  /** The workspaces each open scope syncs as folders, by sync scope. */
  private readonly folders = new Map<string, YMap<unknown>>()
  private readonly names: EnvFileNames
  private readonly statuses: WorkspaceFileStatusReport
  private readonly workState: WorkState
  /** Repositories whose dependencies are being installed after they arrived. */
  private readonly preparing = new Set<WorkspaceId>()
  private disposed = false
  /** Resolves when `startDelayMs` has passed, so passes stay out of the Host's startup. */
  private readonly started: Promise<void>
  private startTimer: NodeJS.Timeout | undefined
  private releaseStart: () => void = () => {}

  /**
   * @param ctx - context providing `workspaceRegistry`, `sync`, and `subprocess`, and optionally `fileSync`.
   * @param git - this device's Git.
   * @param discovery - finds existing checkouts.
   * @param options - placement, budgets, and time limits.
   */
  constructor(
    private readonly ctx: Context,
    private readonly git: Git,
    private readonly discovery: CheckoutDiscovery,
    private readonly options: WorkspaceRepositoriesOptions,
  ) {
    this.names = new EnvFileNames(options.envFiles)
    this.started = new Promise((resolve) => {
      this.releaseStart = resolve
      this.startTimer = setTimeout(resolve, options.startDelayMs)
    })
    this.passes = new AccountPasses(async (owner) => {
      if (this.disposed) return
      await this.reconcileNow(owner).catch((error: unknown) => { this.warn(`reconciling repositories failed: ${String(error)}`) })
    }, this.started)
    this.statuses = new WorkspaceFileStatusReport(ctx.workspaceRegistry)
    this.workState = new WorkState(ctx, git, {
      transferRoot: owner => this.transferRootOf(owner),
      confined: options.managedRoot !== undefined,
      checkpointMaxBytes: options.checkpointMaxBytes,
      checkpointFileConcurrency: options.checkpointFileConcurrency,
      checkpointSkip: options.checkpointSkip,
      checkpointDebounceMs: options.checkpointDebounceMs,
      handoffWaitMs: options.handoffWaitMs,
      handoffStallMs: options.handoffStallMs,
      stateFile: options.checkpointStateFile,
    }, owner => this.accounts.get(owner) ?? this.projects.get(owner) ?? Promise.resolve(undefined))
  }

  /**
   * Checkpoint a session's repository at once because another device took the session over, so that device can
   * continue from this device's work.
   * @param owner - the account.
   * @param sessionId - the session the other device claimed.
   */
  async released(owner: string, sessionId: SessionId): Promise<void> {
    const repository = this.sessionRepository(sessionId)
    if (repository !== undefined && !this.ctx.workspaceRegistry.filesPaused(owner)) {
      const place = this.placeOf(repository.workspace, owner)
      if (place === undefined) return
      const { scope, key } = place
      for (const unit of await this.units(key, repository.path)) await this.workState.checkpoint(scope, unit.unit, unit.path)
      this.closeTurn(await this.scopeAccount(scope), sessionId)
    }
  }

  /**
   * Checkpoint a session's repository shortly after a turn ends, once a burst of turns has settled.
   * @param sessionId - the session whose turn ended.
   */
  turnEnded(sessionId: SessionId): void {
    const repository = this.sessionRepository(sessionId)
    // The session may have been filed elsewhere since its turn began, and its turn is over in every repository.
    let ran = false
    for (const sessions of this.turning.values()) ran = sessions.delete(sessionId) || ran
    if (!ran || repository?.owner === undefined || this.ctx.workspaceRegistry.filesPaused(repository.owner)) return
    this.checkpointSoon(sessionId, { ...repository, owner: repository.owner })
  }

  /**
   * Checkpoint a session's repository shortly after the reader changed a file of it in this app.
   * @param sessionId - the session whose file changed.
   * @returns when the account's other devices can read that the session changes files here.
   */
  async edited(sessionId: SessionId): Promise<void> {
    const repository = this.sessionRepository(sessionId)
    if (repository?.owner === undefined || this.ctx.workspaceRegistry.filesPaused(repository.owner)) return
    // A running turn's end checkpoints the change with the turn's.
    if (this.runsTurn(repository.path)) return
    const place = this.placeOf(repository.workspace, repository.owner)
    if (place === undefined) return
    const stated = this.openTurn(place.scope, place.key, sessionId).catch((error: unknown) => { this.warn(String(error)) })
    this.checkpointSoon(sessionId, { ...repository, owner: repository.owner })
    await stated
  }

  private checkpointSoon(sessionId: SessionId, repository: { path: string; owner: string; workspace: Workspace }): void {
    const place = this.placeOf(repository.workspace, repository.owner)
    if (place === undefined) return
    const { scope, key } = place
    void this.units(key, repository.path).then(async (units) => {
      await Promise.all(units.map(unit => this.workState.schedule(scope, unit.unit, unit.path)))
      const account = await this.scopeAccount(scope)
      if (!this.isTurning(sessionId)) this.closeTurn(account, sessionId)
      // Work that reached this device while the turn ran applies now.
      await this.bringIn(repository.workspace, repository.path, repository.owner)
    }).catch((error: unknown) => { this.warn(`checkpointing ${repository.path} failed: ${String(error)}`) })
  }

  /** State that a conversation changes files here, so a device that continues it waits for the work that leaves. */
  private async openTurn(scope: string, repository: string, sessionId: SessionId): Promise<void> {
    const opening = Symbol(sessionId)
    this.opening.set(sessionId, opening)
    try {
      const account = await this.scopeAccount(scope)
      const peer = await this.ctx.get('fileSync')?.peerId()
      // The turn may have ended, and its work been checkpointed, before this device knew its peer.
      if (account === undefined || peer === undefined || this.opening.get(sessionId) !== opening) return
      turnMap(account).set(sessionId, { repository, device: account.device, peer })
    } finally {
      if (this.opening.get(sessionId) === opening) this.opening.delete(sessionId)
    }
  }

  /** Withdraw this device's {@link openTurn}, also one still being made: its checkpoint holds the turn's work. */
  private closeTurn(account: Account | undefined, sessionId: SessionId): void {
    this.opening.delete(sessionId)
    if (account !== undefined && turnMap(account).get(sessionId)?.device === account.device) turnMap(account).delete(sessionId)
  }

  /**
   * Wait until the device that ran a conversation's last turn has checkpointed it. Nothing is waited for while that
   * device is not connected, and one the scope no longer lists never checkpoints it.
   * @returns undefined once its work is in a checkpoint, or the file transport peer of the device that has not sent it.
   */
  private async turnLeft(scope: string, sessionId: SessionId, signal: AbortSignal): Promise<FileSyncPeerId | undefined> {
    const account = await this.scopeAccount(scope)
    const fileSync = this.ctx.get('fileSync')
    if (account === undefined || fileSync === undefined) return undefined
    const open = (): OpenTurn | undefined => {
      const turn = turnMap(account).get(sessionId)
      return turn === undefined || turn.device === account.device ? undefined : turn
    }
    const turn = open()
    if (turn === undefined) return undefined
    const peer = brandString<FileSyncPeerId>(turn.peer)
    if (!await fileSync.connected(peer)) {
      return (await this.ctx.sync.devices(scope)).some(listed => listed.id === turn.device) ? peer : undefined
    }
    const over = (): true | undefined => signal.aborted || open() === undefined ? true : undefined
    const left = await this.until(Date.now() + this.options.handoffStallMs, this.turnWaiters, over, signal)
    return left === true && !signal.aborted ? undefined : peer
  }

  /** Whether a turn of any session runs in a work tree here. */
  private runsTurn(path: string): boolean {
    return (this.turning.get(path)?.size ?? 0) > 0
  }

  /** Whether a conversation's turn runs on this device. */
  private isTurning(sessionId: SessionId): boolean {
    return [...this.turning.values()].some(sessions => sessions.has(sessionId))
  }

  private scopeAccount(scope: string): Promise<Account | undefined> {
    return this.accounts.get(scope) ?? this.projects.get(scope) ?? Promise.resolve(undefined)
  }

  /**
   * Wait until this device holds the work a conversation's last turn on another device left in its repository.
   * @param sessionId - the conversation.
   * @param signal - the caller's cancellation, which ends the wait.
   * @returns undefined once it is here, or the device whose work is missing.
   */
  async missingFrom(sessionId: SessionId, signal: AbortSignal): Promise<SessionFilesHolder | undefined> {
    const repository = this.sessionRepository(sessionId)
    const fileSync = this.ctx.get('fileSync')
    const owner = repository?.owner
    if (fileSync === undefined || repository === undefined || owner === undefined || this.ctx.workspaceRegistry.filesPaused(owner)) {
      return undefined
    }
    const place = this.placeOf(repository.workspace, owner)
    if (place === undefined) return undefined
    const { scope } = place
    const left = await this.turnLeft(scope, sessionId, signal)
    // What the devices did send comes in also while the one that ran the last turn is off.
    const behind = left === undefined || !await fileSync.connected(left)
      ? await this.bringIn(repository.workspace, repository.path, owner, signal)
      : undefined
    const peer = left ?? behind
    if (peer === undefined) return undefined
    const account = await this.scopeAccount(scope)
    const stated = account === undefined ? [] : [...turnMap(account).values(), ...checkpointMap(account).values()]
    const id = stated.find(entry => entry.peer === peer)?.device
    const device = id === undefined ? undefined : (await this.ctx.sync.devices(owner)).find(listed => listed.id === id)?.name
    return { ...device === undefined ? {} : { device }, connected: await fileSync.connected(peer) }
  }

  /**
   * Bring in work of other devices without a turn here, unless a turn of the repository runs, whose work tree that
   * would change under it. Local changes the other device's work does not hold stay as they are.
   * @param found - the repositories of the work tree, when the caller already listed them.
   * @returns the file transport peer of a device whose work had not arrived, or undefined.
   */
  private async bringIn(
    workspace: Workspace, path: string, owner: string, signal: AbortSignal = this.ending.signal,
    found?: ReadonlyArray<{ unit: RepositoryUnit; path: string }>,
  ): Promise<FileSyncPeerId | undefined> {
    let missing: FileSyncPeerId | undefined
    await this.oneApplyAtATime(path, signal, async () => {
      const place = this.placeOf(workspace, owner)
      if (this.runsTurn(path) || place === undefined) return
      const { scope, key } = place
      for (const unit of found ?? await this.units(key, path)) {
        if (signal.aborted) return
        missing = await this.workState.apply(scope, unit.unit, unit.path, signal, true) ?? missing
      }
    })
    return missing
  }

  /**
   * Bring another device's new checkpoints into the repositories here, so their files are current before anybody asks.
   * @param scope - the account or the shared project's sync scope.
   * @param units - the repositories whose checkpoints are new.
   */
  private arrived(scope: string, units: readonly string[]): void {
    for (const workspace of this.ctx.workspaceRegistry.list()) {
      const { owner, path } = workspace
      if (owner === undefined || path === undefined || workspace.kind !== 'folder' || this.ctx.workspaceRegistry.filesPaused(owner)) continue
      const place = this.placeOf(workspace, owner)
      if (place?.scope !== scope || !units.some(unit => isUnitOf(place.key, unit))) continue
      if (!isWorkTree(path) || this.syncsAsFolder(workspace, owner)) continue
      void this.bringIn(workspace, path, owner)
    }
  }

  /**
   * Bring in a checkpoint that had not arrived when it was wanted, once its transfer folder changes.
   * @param folder - the changed folder.
   */
  folderChanged(folder: FileSyncFolderId): void {
    const awaited = this.workState.awaits(folder)
    if (awaited !== undefined && this.ctx.get('fileSync')?.status(folder)?.state === 'idle') this.arrived(awaited.owner, [awaited.unit])
  }

  /**
   * Before a session's turn, apply newer work another device left in the session's repository, unless a turn of
   * another session of the repository runs here, whose work tree the apply would change under it; that work then
   * applies before a later turn. The turn waits for an apply already under way in the repository, until its signal aborts.
   * @param sessionId - the session about to run a turn.
   * @param signal - the turn's abort signal.
   */
  async beforeTurn(sessionId: SessionId, signal: AbortSignal): Promise<void> {
    if (this.options.managedRoot !== undefined) await this.fetchForTurn(sessionId, signal)
    const repository = this.sessionRepository(sessionId)
    if (repository === undefined) return
    const sessions = this.turning.get(repository.path) ?? new Set<SessionId>()
    this.turning.set(repository.path, sessions)
    const owner = repository.owner
    const syncs = owner !== undefined && !this.ctx.workspaceRegistry.filesPaused(owner)
    const place = syncs ? this.placeOf(repository.workspace, owner) : undefined
    if (place === undefined) {
      sessions.add(sessionId)
      return
    }
    await this.turnLeft(place.scope, sessionId, signal)
    await this.oneApplyAtATime(repository.path, signal, async () => {
      // A turn stopped while it waited does not run, and its end was already reported.
      if (signal.aborted) return
      const others = [...sessions].some(running => running !== sessionId)
      sessions.add(sessionId)
      const { scope, key } = place
      void this.openTurn(scope, key, sessionId).catch((error: unknown) => { this.warn(String(error)) })
      const units = await this.units(key, repository.path)
      for (const unit of units) this.workState.flush(unit.unit)
      if (others) return
      // The workspace's own repository first: moving its branch leaves the folders of the ones inside it alone.
      for (const unit of units) await this.workState.apply(scope, unit.unit, unit.path, signal)
    })
  }

  /**
   * Run an apply in a work tree after the ones already queued there. The caller stops waiting once its signal aborts;
   * its apply still runs in turn, and sees the abort.
   */
  private async oneApplyAtATime(path: string, signal: AbortSignal, run: () => Promise<void>): Promise<void> {
    const before = this.applying.get(path) ?? Promise.resolve()
    const mine = before.then(run)
    const settled = mine.catch((error: unknown) => { this.warn(`applying work from another device failed: ${String(error)}`) })
    this.applying.set(path, settled)
    void settled.then(() => { if (this.applying.get(path) === settled) this.applying.delete(path) })
    if (signal.aborted) return
    let onAbort = (): void => {}
    const stopped = new Promise<void>((resolve) => { onAbort = resolve })
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      await Promise.race([settled, stopped])
    } finally {
      signal.removeEventListener('abort', onAbort)
    }
  }

  /** Run one step of a repository's arrival here after the ones already queued for it. */
  private async oneArrivalAtATime(repository: WorkspaceId, run: () => Promise<void>): Promise<void> {
    const mine = (this.arrivals.get(repository) ?? Promise.resolve()).then(run)
    // The pass that asked for a step reports its failure; the next one queued still runs.
    const settled = mine.catch(() => undefined)
    this.arrivals.set(repository, settled)
    void settled.then(() => { if (this.arrivals.get(repository) === settled) this.arrivals.delete(repository) })
    await mine
  }

  /**
   * Bring a session's repository here for a reader of its files, such as the explorer of a client following the
   * session: fetch it as a turn would, then apply newer work another device left in it, unless a turn of a session of
   * this repository runs here, whose work tree the apply would change under it. Local changes the other device's work
   * does not hold stay as they are: only a turn combines the two.
   * @param sessionId - the session whose files are wanted.
   * @param signal - the reader's cancellation; an abort ends the wait, not the fetch.
   */
  async wantedForReading(sessionId: SessionId, signal: AbortSignal): Promise<void> {
    if (this.options.managedRoot !== undefined) await this.fetchForTurn(sessionId, signal)
    const repository = this.sessionRepository(sessionId)
    const owner = repository?.owner
    if (repository === undefined || owner === undefined || this.ctx.workspaceRegistry.filesPaused(owner)) return
    await this.bringIn(repository.workspace, repository.path, owner, signal)
  }

  /**
   * The repositories of a workspace's work tree on this device: the workspace's own, then each one inside it.
   * @param workspace - the workspace.
   * @param path - its work tree here.
   * @param found - the repositories inside it, when the caller already listed them.
   * @returns each repository's unit key and folder here.
   */
  private async units(
    workspace: WorkspaceId, path: string, found?: Promise<string[]>,
  ): Promise<Array<{ unit: RepositoryUnit; path: string }>> {
    const nested = await (found ?? nestedRepositories(this.git, path, this.commitEntries))
    return [
      { unit: repositoryUnit(workspace), path },
      ...nested.map(inner => ({ unit: repositoryUnit(workspace, inner), path: join(path, ...inner.split('/')) })),
    ]
  }

  /**
   * With a managed root, run a pass for the repository of a session's workspace when it has not arrived here: the turn
   * waits for the pass that clones or copies it, and stopping the turn ends the wait while the fetch goes on.
   */
  private async fetchForTurn(sessionId: SessionId, signal: AbortSignal): Promise<void> {
    const placement = this.ctx.workspaceRegistry.placeSession(sessionId)
    if (placement.state === 'filed') await this.fetch(placement.workspace, signal)
  }

  /**
   * With a managed root, fetch a workspace's repository for a reader when it has not arrived here, and wait for the
   * pass that clones or copies it.
   * @param id - the workspace a reader needs.
   * @param signal - the reader's cancellation; an abort ends the wait while the fetch goes on.
   */
  async fetchWorkspace(id: WorkspaceId, signal: AbortSignal): Promise<void> {
    if (this.options.managedRoot === undefined) return
    const workspace = this.ctx.workspaceRegistry.get(id)
    if (workspace !== undefined) await this.fetch(workspace, signal)
  }

  private async fetch(workspace: Workspace, signal: AbortSignal): Promise<void> {
    if (workspace.kind !== 'remote' || workspace.owner === undefined) return
    await Promise.race([this.bring(workspace, workspace.owner), new Promise<void>((resolve) => {
      if (signal.aborted) resolve()
      else signal.addEventListener('abort', () => { resolve() }, { once: true })
    })])
  }

  /**
   * Bring one workspace's repository here at once, ahead of the first pass and of the account's other workspaces. An
   * account or a project that does not sync here yet, and a repository nobody described, wait for a pass.
   */
  private async bring(workspace: Workspace, owner: string): Promise<void> {
    this.asked.add(workspace.id)
    try {
      const place = this.placeOf(workspace, owner)
      const account = await this.prepared.get(owner)
      const scoped = account === undefined || place?.projectId === undefined ? account : await this.project(place.scope)
      if (place !== undefined && scoped !== undefined && !this.disposed && !this.syncsAsFolder(workspace, owner)
        && await this.arrive(workspace, owner, place, scoped) !== 'undescribed') return
    } catch (error) {
      this.warn(`getting the repository of ${workspace.title} failed: ${String(error)}`)
      return
    } finally {
      this.asked.delete(workspace.id)
    }
    await this.reconcile(owner)
  }

  /** The directory this device's transfer folders for an account or shared project live in. */
  private transferRootOf(owner: string): string {
    const managed = this.options.managedRoot
    if (managed === undefined) return this.options.transferRoot
    if (owner.startsWith('project-')) return join(managed, '.projects', owner.slice('project-'.length), MANAGED_TRANSFER_FOLDER)
    return join(managed, owner, MANAGED_PROJECTS_FOLDER, MANAGED_TRANSFER_FOLDER)
  }

  /**
   * Delete what a previous run left in a managed account's or shared project's transfer folders: they live only while
   * a copy travels and are never resumed. What cannot be deleted only takes space, so the account syncs regardless.
   */
  private async clearTransfers(owner: string): Promise<void> {
    if (this.options.managedRoot === undefined) return
    try {
      await removeTransfer(this.git, this.transferRootOf(owner))
    } catch (error) {
      this.warn(`clearing the transfer folders of a previous run failed: ${String(error)}`)
    }
  }

  /**
   * Re-check repositories that wait for power after this computer was plugged in.
   */
  powerChanged(): void {
    for (const workspace of this.ctx.workspaceRegistry.list()) {
      if (this.ctx.workspaceRegistry.fileStatus(workspace.id)?.state === 'paused') this.retryAt.delete(workspace.id)
    }
    this.reconcileAll()
  }

  /**
   * Install a repository's dependencies from its lockfile through the shell capability, which applies the Host's
   * sandbox; a missing lockfile, toolchain, or shell skips the step, and the agent installs them when a task needs it.
   */
  private async prepare(workspace: WorkspaceId, directory: string): Promise<void> {
    const shell = this.ctx.get('shell')
    if (!this.options.prepareDependencies || shell === undefined) return
    const step = PREPARATIONS.find(candidate => existsSync(join(directory, candidate.lockfile)))
    if (step === undefined) return
    if (await this.ctx.subprocess.resolveExecutable(step.tool).catch(() => undefined) === undefined) return
    this.preparing.add(workspace)
    this.statuses.set(workspace, { state: 'preparing' })
    try {
      const result = await shell.run(shell.resolve({ command: step.command, workdir: directory, timeoutMs: this.options.prepareTimeoutMs }))
      if (result.exitCode !== 0) this.warn(`installing dependencies with ${step.command} in ${directory} exited ${String(result.exitCode)}`)
    } catch (error) {
      this.warn(`installing dependencies in ${directory} failed: ${String(error)}`)
    } finally {
      this.preparing.delete(workspace)
      this.statuses.set(workspace, undefined)
    }
  }

  /**
   * The sync scope a workspace's repository travels in, and its key there: its shared project's, or its account's.
   * Undefined while this device does not sync the project a workspace is linked to for the account: what the members
   * share then travels nowhere, rather than in the account's own scope.
   */
  private placeOf(workspace: Workspace, owner: string): Place | undefined {
    const projectId = this.ctx.bail('workspace/shared-project', workspace.id)
    if (projectId === undefined) return { scope: owner, key: workspace.id }
    if (!this.ctx.sync.projectMembers(projectId).has(owner)) return undefined
    return { scope: `project-${projectId}`, key: brandString<WorkspaceId>(projectId), projectId }
  }

  /** The workspaces, of any account here, that hold a shared project's repository. */
  private projectCopies(projectId: string): Array<Workspace & { path: string }> {
    return this.ctx.workspaceRegistry.list().filter((workspace): workspace is Workspace & { path: string } =>
      workspace.kind === 'folder' && workspace.path !== undefined && isWorkTree(workspace.path)
      && this.ctx.bail('workspace/shared-project', workspace.id) === projectId)
  }

  /**
   * Whether file sync carries a workspace as a folder, as it does one that became a Git work tree after the account's
   * devices began to sync it. Git sync leaves such a workspace alone, so its files never travel both ways.
   */
  private syncsAsFolder(workspace: Workspace, owner: string): boolean {
    const place = this.placeOf(workspace, owner)
    if (place !== undefined && this.folders.get(place.scope)?.has(place.key) === true) return true
    return this.folders.get(owner)?.has(workspace.id) === true
  }

  /** The repository workspace a session works in on this device, when it is a bound Git work tree that Git sync carries. */
  private sessionRepository(
    sessionId: SessionId,
  ): { id: WorkspaceId; path: string; owner: string | undefined; workspace: Workspace } | undefined {
    const placement = this.ctx.workspaceRegistry.placeSession(sessionId)
    if (placement.state !== 'filed') return undefined
    const { workspace } = placement
    if (workspace.kind !== 'folder' || workspace.path === undefined || !isWorkTree(workspace.path)) return undefined
    if (workspace.owner !== undefined && this.syncsAsFolder(workspace, workspace.owner)) return undefined
    return { id: workspace.id, path: workspace.path, owner: workspace.owner, workspace }
  }

  /**
   * Open a shared project's repository document once its scope syncs here, and reconcile. Later calls for an open
   * project, whose scope reports every connection and loss of one, return at once.
   * @param scope - the project's sync scope (`project-<projectId>`).
   */
  async attachProject(scope: string): Promise<void> {
    if (this.projects.has(scope)) return
    if (await this.project(scope) !== undefined) this.reconcileAll()
  }

  /**
   * Close a shared project's document because it started over under a new project key or the last member account here
   * left it; the next status of a joined project opens it again.
   * @param scope - the project's sync scope.
   */
  async resetProject(scope: string): Promise<void> {
    const opening = this.projects.get(scope)
    this.projects.delete(scope)
    this.close(scope, await opening)
  }

  /**
   * A shared project's open document, opened on first use once this device syncs the project scope. Opening it withdraws
   * the copy requests a previous run left, whose transfers are never resumed, and answers the other members' requests.
   */
  private project(scope: string): Promise<Account | undefined> {
    let opening = this.projects.get(scope)
    if (opening === undefined) {
      const { state, device } = this.ctx.sync.status(scope)
      if (state === 'disabled' || state === 'starting' || device === undefined) return Promise.resolve(undefined)
      opening = this.open(scope, device, true).then(async (project) => {
        if (project === undefined) return undefined
        const requests = requestMap(project)
        for (const key of [...requests.keys()]) {
          if (key.endsWith(`/${project.device}`)) requests.delete(key)
        }
        await this.clearTransfers(scope)
        return project
      })
      this.projects.set(scope, opening)
      void this.serve(scope)
    }
    return opening
  }

  /**
   * Open the account's document once this device syncs it, withdraw copy requests a previous run left, and
   * reconcile. Later calls for an attached account return at once.
   * @param owner - the account.
   */
  async attach(owner: string): Promise<void> {
    if (this.accounts.has(owner)) return
    const prepared = this.account(owner).then(async (account) => {
      if (account === undefined) return undefined
      const requests = requestMap(account)
      for (const key of [...requests.keys()]) {
        if (key.endsWith(`/${account.device}`)) requests.delete(key)
      }
      await this.clearTransfers(owner)
      return account
    })
    this.prepared.set(owner, prepared)
    if (await prepared === undefined) return
    await this.reconcile(owner)
    await this.serve(owner)
  }

  /** Run {@link serveNow} after the account's previous run, so one request is never taken twice. */
  private serve(owner: string): Promise<void> {
    if (this.disposed) return Promise.resolve()
    const run = (this.serving.get(owner) ?? Promise.resolve()).then(() => this.serveNow(owner)).catch((error: unknown) => {
      this.warn(`answering copy requests failed: ${String(error)}`)
    })
    this.serving.set(owner, run)
    return run
  }

  /** Reconcile every attached account. */
  reconcileAll(): void {
    for (const owner of this.accounts.keys()) void this.reconcile(owner)
  }

  /**
   * Act on the user's request for a workspace's files: install Git when the repository waits for it, which the user
   * has just accepted, then try every repository that waited for Git again at once. A request for a workspace this
   * Consumer does not report on is ignored.
   * @param workspace - the workspace whose files were requested.
   */
  requested(workspace: WorkspaceId): void {
    const registry = this.ctx.workspaceRegistry
    if (!needsGit(registry.fileStatus(workspace))) return
    const waiting = registry.list().filter(other => needsGit(registry.fileStatus(other.id))).map(other => other.id)
    for (const id of waiting) this.statuses.set(id, { state: 'installing' })
    this.git.install().then(() => {
      for (const id of waiting) this.retryAt.delete(id)
      this.reconcileAll()
    }, (error: unknown) => {
      this.warn(`installing Git failed: ${String(error)}`)
      for (const id of waiting) this.statuses.set(id, { state: 'failed', reason: 'git-install' })
    })
  }

  /**
   * Close the account's documents because they started over under a new key; the next status attaches again.
   * @param owner - the account.
   */
  async reset(owner: string): Promise<void> {
    const opening = this.accounts.get(owner)
    this.accounts.delete(owner)
    this.prepared.delete(owner)
    const account = await opening
    this.close(owner, account)
    for (const [workspace, files] of this.env) {
      if (files.owner !== owner) continue
      files.document.close()
      this.env.delete(workspace)
    }
  }

  /** Let running passes finish, stop serving copies, close every open document, and withdraw reported file statuses. */
  async dispose(): Promise<void> {
    this.disposed = true
    this.ending.abort()
    clearTimeout(this.startTimer)
    this.releaseStart()
    await Promise.all([this.passes.settled(), ...this.serving.values(), ...this.arrivals.values()])
    await this.workState.dispose()
    for (const key of [...this.served.keys()]) await this.stopServing(key)
    for (const owner of [...this.accounts.keys()]) await this.reset(owner)
    for (const [scope, opening] of [...this.projects]) {
      this.projects.delete(scope)
      this.close(scope, await opening)
    }
    this.statuses.clear()
  }

  /** The account's open document, opened on first use once this device syncs the account. */
  private account(owner: string): Promise<Account | undefined> {
    let opening = this.accounts.get(owner)
    if (opening === undefined) {
      const { state, device } = this.ctx.sync.status(owner)
      if (state === 'disabled' || state === 'starting' || device === undefined) return Promise.resolve(undefined)
      opening = this.open(owner, device)
      this.accounts.set(owner, opening)
    }
    return opening
  }

  private close(scope: string, account: Account | undefined): void {
    this.folders.delete(scope)
    account?.document.close()
    account?.folders.close()
  }

  private open(owner: string, device: DeviceId, isProject = false): Promise<Account | undefined> {
    const opened = (isProject ? Promise.resolve() : this.ctx.sync.retireDocument(owner, RETIRED_REPOSITORIES))
      .then(() => Promise.all([
        this.ctx.sync.openDocument(owner, REPOSITORIES),
        this.ctx.sync.openDocument(owner, SYNCED_FOLDERS_DOCUMENT),
      ]))
    return opened.then(([document, folders]) => {
      const account: Account = { device, document, folders }
      const changed = (): void => {
        if (isProject) this.reconcileAll()
        else void this.reconcile(owner)
      }
      repositoryMap(account).observe((_event: YMapEvent<SyncedRepository>, transaction: Transaction) => {
        if (!transaction.local) changed()
      })
      checkpointMap(account).observe((event: YMapEvent<Checkpoint>, transaction: Transaction) => {
        if (transaction.local) return
        this.arrived(owner, [...event.changes.keys.keys()].map(key => key.slice(0, key.lastIndexOf('/'))))
      })
      turnMap(account).observe(() => { for (const wake of this.turnWaiters) wake() })
      const synced = folders.doc.getMap<unknown>(SYNCED_FOLDERS_MAP)
      this.folders.set(owner, synced)
      // File sync describes a folder on this device as well, so a local change counts; its size changes nothing here.
      synced.observe((event: YMapEvent<unknown>) => {
        if ([...event.changes.keys.values()].some(change => change.action !== 'update')) changed()
      })
      requestMap(account).observe((_event: YMapEvent<CopyRequest>, transaction: Transaction) => {
        for (const wake of this.requestWaiters) wake()
        if (!transaction.local) void this.serve(owner)
      })
      return account
    }).catch((error: unknown) => {
      if (isProject) this.projects.delete(owner)
      else this.accounts.delete(owner)
      this.warn(`opening the account's repositories failed: ${String(error)}`)
      return undefined
    })
  }

  private reconcile(owner: string): Promise<void> {
    return this.disposed ? Promise.resolve() : this.passes.run(owner)
  }

  /**
   * Describe each repository workspace this device holds and publish its environment files, and give a repository
   * workspace that arrived from another device an existing checkout, a clone, or a copy from a device that holds it.
   */
  private async reconcileNow(owner: string): Promise<void> {
    const account = await this.accounts.get(owner)
    if (account === undefined) return
    const holders = holderMap(account)
    const workspaces = byRecentUse(this.ctx.workspaceRegistry.list().filter(workspace => workspace.owner === owner && !workspace.isBuiltIn))
    const held = new Set<WorkspaceId>()
    const arriving = new Set<WorkspaceId>()
    const described: Described = { owner, paths: new Set<string>() }
    for (const workspace of workspaces) {
      // One repository that Git cannot read keeps none of the others from their turn.
      try {
        await this.reconcileOne(workspace, account, described, held, arriving)
      } catch (error) {
        this.warn(`reconciling the repository of ${workspace.title} failed: ${String(error)}`)
      }
    }
    // Another account's workspaces keep their statuses; a deleted or bound workspace's status goes.
    this.statuses.retain((id) => {
      const other = this.ctx.workspaceRegistry.get(id)
      return other !== undefined && (other.owner !== owner || arriving.has(id) || this.preparing.has(id) || this.asked.has(id))
    })
    for (const key of [...holders.keys()]) {
      const [workspace, device] = key.split('/')
      if (device === account.device && !held.has(brandString<WorkspaceId>(workspace ?? ''))) holders.delete(key)
    }
    for (const [scope, opening] of [...this.projects]) {
      const project = await opening
      if (project === undefined || this.projects.get(scope) !== opening) continue
      const projectId = scope.slice('project-'.length)
      const key = `${projectId}/${project.device}`
      if (holderMap(project).has(key) && this.projectCopies(projectId).length === 0) holderMap(project).delete(key)
    }
    for (const [path, size] of this.trackedSizes) {
      if (size.owner === owner && !described.paths.has(path)) this.trackedSizes.delete(path)
    }
    for (const [path, known] of this.descriptions) {
      if (known.owner === owner && !described.paths.has(path)) this.descriptions.delete(path)
    }
    const bound = this.ctx.workspaceRegistry.list().flatMap(workspace => workspace.path === undefined ? [] : [workspace.path])
    for (const path of this.commitEntries.keys()) {
      if (!bound.some(top => path === top || path.startsWith(join(top, sep)))) this.commitEntries.delete(path)
    }
    for (const [workspace, files] of this.env) {
      if (files.owner !== owner || held.has(workspace)) continue
      files.document.close()
      this.env.delete(workspace)
    }
  }

  /**
   * One workspace's part of a pass.
   * @param account - the account's documents.
   * @param described - the pass's account, and the work trees it described.
   * @param held - receives the workspace when its repository is here.
   * @param arriving - receives the workspace when its repository is still to come.
   */
  private async reconcileOne(
    workspace: Workspace, account: Account, described: Described, held: Set<WorkspaceId>, arriving: Set<WorkspaceId>,
  ): Promise<void> {
    const { owner } = described
    const place = this.placeOf(workspace, owner)
    const projectId = place?.projectId
    const repoAccount = place === undefined || projectId === undefined ? account : await this.project(place.scope)
    if (place === undefined || repoAccount === undefined) {
      // The project's scope does not sync here yet; its first status runs a pass again.
      if (workspace.kind === 'folder') held.add(workspace.id)
      return
    }
    const { scope: repoScope, key: repoKey } = place
    const repoMap = repositoryMap(repoAccount)
    const repoHolders = holderMap(repoAccount)
    if (this.syncsAsFolder(workspace, owner)) {
      // Another device's description stays its own to withdraw; an older Æven there would only write it again.
      if (repoHolders.has(`${repoKey}/${repoAccount.device}`)) repoHolders.delete(`${repoKey}/${repoAccount.device}`)
      if (repoMap.get(repoKey)?.device === repoAccount.device) repoMap.delete(repoKey)
      return
    }
    if (workspace.kind === 'folder' && workspace.path !== undefined && isWorkTree(workspace.path)) {
      held.add(workspace.id)
      const path = workspace.path
      // The repositories inside the work tree, listed once for the description and the checkpoints of this pass.
      let inside: Promise<string[]> | undefined
      const found = (): Promise<string[]> => inside ??= nestedRepositories(this.git, path, this.commitEntries)
      const key = `${repoKey}/${repoAccount.device}`
      if (repoHolders.get(key) !== true) repoHolders.set(key, true)
      // One holder describes a repository: the hint and the size differ on every device, so holders that each wrote
      // their own description would replace each other's on every pass without end.
      const published = repoMap.get(repoKey)
      if (published === undefined || published.device === repoAccount.device || repoHolders.get(`${repoKey}/${published.device}`) !== true) {
        const next: SyncedRepository = { ...await this.describe(path, await found(), described), device: repoAccount.device }
        if (JSON.stringify(published) !== JSON.stringify(next)) repoMap.set(repoKey, next)
      }
      // Paused file sync publishes no file content, environment files included.
      if (this.ctx.workspaceRegistry.filesPaused(owner)) return
      // A managed Host reads no file of a work tree itself; its copies take environment files and publish none.
      if (projectId === undefined) {
        if (this.options.managedRoot === undefined) await this.publishEnv(owner, workspace.id, path)
        else if (!this.env.has(workspace.id)) {
          // Files published while this Host was off; the document then reports later ones.
          await this.restoreEnv(owner, workspace.id, path).catch((error: unknown) => {
            this.warn(`restoring environment files failed: ${String(error)}`)
          })
        }
      }
      await this.oneArrivalAtATime(repoKey, () => this.arriveNested(workspace, path, repoMap.get(repoKey)?.nested ?? []))
      // The pass also catches work done outside a turn; an unchanged work tree writes nothing.
      const units = await this.units(repoKey, path, found())
      const written = units.map(unit => this.workState.checkpoint(repoScope, unit.unit, unit.path))
      void Promise.all(written).then(async () => {
        // A turn this device was switched off in left its work in the checkpoint just written.
        for (const [session, turn] of [...turnMap(repoAccount).entries()]) {
          if (turn.repository !== repoKey || turn.device !== repoAccount.device) continue
          if (!this.isTurning(brandString<SessionId>(session))) turnMap(repoAccount).delete(session)
        }
        await this.bringIn(workspace, path, owner, this.ending.signal, units)
      }).catch((error: unknown) => { this.warn(String(error)) })
    } else if (workspace.kind === 'remote') {
      // Also one whose clone fails, which keeps its status.
      if (repoMap.has(repoKey)) arriving.add(workspace.id)
      if (await this.arrive(workspace, owner, place, repoAccount) === 'arriving') arriving.add(workspace.id)
    }
  }

  /**
   * Get one workspace's repository, after the arrivals already queued for it: another account's pass may have brought a
   * shared project's one copy on this Host, and somebody who waits for the workspace may have asked ahead of a pass.
   * @returns `undescribed` when no device described it yet, `arriving` when it is still to come, or `here`.
   */
  private async arrive(
    workspace: Workspace, owner: string, place: Place, account: Account,
  ): Promise<'undescribed' | 'arriving' | 'here'> {
    const registry = this.ctx.workspaceRegistry
    let state: 'undescribed' | 'arriving' | 'here' = 'here'
    await this.oneArrivalAtATime(place.key, async () => {
      if (this.disposed || registry.get(workspace.id)?.kind !== 'remote') return
      if (place.projectId !== undefined && this.options.managedRoot !== undefined) {
        const sharedDir = await placeManagedProject(this.options.managedRoot, place.projectId)
        if (existsSync(join(sharedDir, STAGED.arrived))) await this.moveIn(sharedDir)
        if (isWorkTree(sharedDir)) {
          await registry.bind(workspace.id, await realpath(sharedDir))
          this.statuses.set(workspace.id, undefined)
          return
        }
      }
      const entry = repositoryMap(account).get(place.key)
      state = entry === undefined ? 'undescribed' : 'arriving'
      if (entry === undefined) return
      if (registry.filesPaused(owner)) {
        this.statuses.set(workspace.id, { state: 'stopped' })
        return
      }
      if (Date.now() < (this.retryAt.get(workspace.id) ?? 0)) return
      await this.materialize(account, place.scope, place.key, workspace, entry, place.projectId)
    })
    return state
  }

  /**
   * The repository at a work tree as the account's devices see it, with the ones inside it, without the describing device.
   * @param path - the work tree.
   * @param inside - the repositories inside it.
   * @param described - the account, and the work trees this pass described, whose tracked sizes stay remembered.
   */
  private async describe(path: string, inside: readonly string[], described: Described): Promise<Omit<SyncedRepository, 'device'>> {
    const own = await this.describeOne(path, described)
    const hint = locationHint(path)
    const nested: NestedRepository[] = []
    for (const inner of inside) {
      nested.push({ path: inner, ...await this.describeOne(join(path, ...inner.split('/')), described) })
    }
    return {
      ...own,
      ...hint === undefined ? {} : { hint },
      ...nested.length === 0 ? {} : { nested },
    }
  }

  /** One work tree's remote, branch, and size, read again only once a file of `.git` they follow from changed. */
  private async describeOne(path: string, described: Described): Promise<Description> {
    described.paths.add(path)
    const stamp = await gitStamp(path, DESCRIBING)
    const known = this.descriptions.get(path)
    if (stamp !== undefined && known?.stamp === stamp) return known.description
    const description = await this.read(path, described.owner)
    if (stamp !== undefined) this.descriptions.set(path, { owner: described.owner, stamp, description })
    return description
  }

  /** Read one work tree's remote, branch, and size. */
  private async read(path: string, owner: string): Promise<Description> {
    const names = (await this.git.output(['remote'], { cwd: path })).split('\n').filter(name => name !== '')
    const name = names.includes('origin') ? 'origin' : names[0]
    // The configured URL, not `git remote get-url`: that one applies `url.<base>.insteadOf`, which on a Host that
    // routes Git through a local proxy yields an address no other device reaches.
    const url = name === undefined ? undefined : (await this.git.run(['config', '--get', `remote.${name}.url`], { cwd: path })).stdout.trim()
    const remote = url === undefined || url === '' ? undefined : publicRemote(url)
    const branch = (await this.git.run(['symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd: path })).stdout.trim()
    return {
      ...remote === undefined ? {} : { remote },
      ...branch === '' ? {} : { branch },
      bytes: await this.size(path, owner),
    }
  }

  /**
   * Clone each repository the describing device holds inside the workspace's work tree into the same folder here, when
   * that folder is missing or empty. A folder holding other files is left alone, and a repository without a remote
   * this device can reach waits for this device to work in it. A failed clone, and one that could not take its
   * published branch or its submodules yet, waits `retryMs` before the next try.
   * @param workspace - the workspace.
   * @param path - its work tree here.
   * @param nested - the repositories inside it as the describing device published them.
   */
  private async arriveNested(workspace: Workspace, path: string, nested: readonly NestedRepository[]): Promise<void> {
    const managed = this.options.managedRoot !== undefined
    for (const inner of nested) {
      // Another device wrote the entry: the path must stay inside the work tree and the branch may not read as an option.
      if (typeof inner.path !== 'string' || !isNestedPath(inner.path)) continue
      const folder = join(path, ...inner.path.split('/'))
      const unit = repositoryUnit(workspace.id, inner.path)
      if (Date.now() < (this.retryAt.get(unit) ?? 0)) continue
      const branch = inner.branch?.startsWith('-') === false ? inner.branch : undefined
      if (isWorkTree(folder)) {
        const stood = (await this.git.run(['config', '--local', '--get', ARRIVING], { cwd: folder })).stdout.trim()
        if (stood === '') continue
        this.retryAt.set(unit, Date.now() + this.options.retryMs)
        if (stood !== CLONING || !lacksIndex(folder)) {
          const left = stood === CLONING ? await this.leftAt(folder) : stood
          if (await this.resumed(path, folder, branch, left) && await this.settledNested(folder)) this.retryAt.delete(unit)
          continue
        }
        // This device stopped while it cloned: nothing but the clone's own `.git` may go.
        if ((await readdir(folder)).length > 1) {
          this.warn(`the repository at ${inner.path} in ${path} was only partly cloned, and its folder holds files; it stays as it is`)
          continue
        }
        await this.removeInside(folder, '.git')
      }
      const remote = inner.remote === undefined || remoteKey(inner.remote) === undefined
        ? undefined
        : managed ? httpsRemote(inner.remote) : inner.remote
      if (remote === undefined) continue
      const entries = await readdir(folder).catch(() => undefined)
      if (entries !== undefined && entries.length > 0) {
        this.warn(`the repository at ${inner.path} in ${path} was not cloned: its folder already holds other files`)
        this.retryAt.set(unit, Date.now() + this.options.retryMs)
        continue
      }
      this.retryAt.set(unit, Date.now() + this.options.retryMs)
      // This Host's own user writes nothing inside an account's work tree; a confined command makes the folder.
      if (managed) {
        const made = await this.git.tool(['mkdir', '-p', '--', inner.path], { cwd: path })
        if (made.exitCode !== 0) {
          this.warn(`making the folder of the repository at ${inner.path} failed: ${made.stderr.trim().slice(-300)}`)
          continue
        }
      } else {
        await mkdir(folder, { recursive: true })
      }
      await this.clone(remote, folder, ['-c', `${ARRIVING}=${CLONING}`])
      // Git keeps a clone whose submodules could not be cloned.
      if (!isWorkTree(folder)) continue
      await this.leftAt(folder)
      if (branch !== undefined && !await this.switched(folder, branch)) continue
      if (await this.settledNested(folder)) this.retryAt.delete(unit)
    }
  }

  /**
   * Put a nested repository whose arrival was cut short on its published branch, unless somebody works in it: a clone
   * on another branch than the one it was left on, or with commits of its own, stays where it is.
   * @param path - the workspace's work tree.
   * @param folder - the nested repository's folder.
   * @param branch - the published branch.
   * @param stood - the branch the clone was left on.
   * @returns false when it has to be tried again later.
   */
  private async resumed(path: string, folder: string, branch: string | undefined, stood: string): Promise<boolean> {
    const run = (args: string[], transfer = false) => this.git.run(args, { cwd: folder, transfer })
    if (branch === undefined || branch === await this.branchAt(folder)) return true
    // The branch may have reached the remote since the clone.
    await run(['fetch', '--no-tags', 'origin'], true)
    let ready = false
    await this.oneApplyAtATime(path, this.ending.signal, async () => {
      if (this.runsTurn(path)) return
      const own = await run(['rev-list', '-n', '1', 'HEAD', '--not', '--remotes'])
      if ((await this.branchAt(folder) || 'HEAD') !== stood || own.stdout.trim() !== '') {
        ready = true
        return
      }
      const changes = await run(['status', '--porcelain', '--ignore-submodules=all'])
      ready = changes.exitCode === 0 && changes.stdout === '' && await this.switched(folder, branch)
    })
    return ready
  }

  /**
   * Check out the submodules and Git LFS objects of a nested repository that stands on its branch, which ends its
   * arrival. Submodules in which somebody committed meanwhile stay as they are.
   * @returns false when a submodule could not be checked out yet.
   */
  private async settledNested(folder: string): Promise<boolean> {
    const own = await this.git.run(
      ['submodule', 'foreach', '--quiet', '--recursive', 'git rev-list -n 1 HEAD --not --remotes'], { cwd: folder },
    )
    if (own.stdout.trim() === '' && await this.submodules(folder) !== true) return false
    await this.pullLfs(folder)
    await this.git.run(['config', '--local', '--unset', ARRIVING], { cwd: folder })
    return true
  }

  /**
   * Record the branch a nested clone stands on before it takes its published one.
   * @returns that branch.
   */
  private async leftAt(folder: string): Promise<string> {
    const stood = await this.branchAt(folder) || 'HEAD'
    await this.git.run(['config', '--local', ARRIVING, stood], { cwd: folder })
    return stood
  }

  /** Delete an entry of a folder: through a confined command on a managed Host, whose own user owns no file there. */
  private async removeInside(folder: string, entry: string): Promise<void> {
    if (this.options.managedRoot === undefined) {
      await rm(join(folder, entry), { recursive: true, force: true })
      return
    }
    const removed = await this.git.tool(['rm', '-rf', '--', entry], { cwd: folder })
    if (removed.exitCode !== 0) throw new Error(`removing ${entry} in ${folder} failed: ${removed.stderr.trim().slice(-300)}`)
  }

  /**
   * Move a complete clone out of its staging folder into the shared project's folder around it, `.git` last, so that
   * the folder is a work tree only once every file is there. An entry somebody made there meanwhile stays.
   * @param directory - the project's folder.
   */
  private async moveIn(directory: string): Promise<void> {
    const staged = join(directory, STAGED.arrived)
    const move = async (entries: readonly string[]): Promise<void> => {
      // `mv -n` leaves what is there already and may report that as a failure; what is missing after it says what failed.
      const moved = await this.git.tool(['mv', '-n', '--', ...entries.map(entry => join(STAGED.arrived, entry)), '.'], { cwd: directory })
      const missing = entries.filter(entry => lstatSync(join(directory, entry), { throwIfNoEntry: false }) === undefined)
      if (missing.length > 0) throw new Error(`moving ${missing.join(', ').slice(0, 300)} into ${directory} failed: ${moved.stderr.trim().slice(-300)}`)
    }
    const entries = (await readdir(staged)).filter(entry => entry !== '.git')
    for (let start = 0; start < entries.length; start += MOVED_AT_ONCE) await move(entries.slice(start, start + MOVED_AT_ONCE))
    if (isWorkTree(staged)) {
      // A folder somebody made meanwhile lacks the repository's other files of that folder.
      if ((await readdir(staged)).length > 1) {
        await this.git.run([`--git-dir=${join(STAGED.arrived, '.git')}`, '--work-tree=.', 'checkout-index', '--all', '--quiet'], { cwd: directory })
      }
      await move(['.git'])
    }
    await removeTransfer(this.git, directory, staged)
  }

  /** The branch a work tree stands on; empty on a detached `HEAD`. */
  private async branchAt(directory: string): Promise<string> {
    return (await this.git.run(['symbolic-ref', '--quiet', '--short', 'HEAD'], { cwd: directory })).stdout.trim()
  }

  /**
   * Bytes of the repository's objects plus its checked-out files as the index records them. The files' total is listed
   * again only when the HEAD commit or the staged changes differ from the last listing of the work tree.
   * @param path - the work tree.
   * @param owner - the account, whose pass forgets the totals of work trees it no longer describes.
   * @returns the size in bytes.
   */
  private async size(path: string, owner: string): Promise<number> {
    const counts = await this.git.output(['count-objects', '-v'], { cwd: path })
    const kib = (field: string): number => Number(new RegExp(`^${field}: (\\d+)$`, 'mu').exec(counts)?.[1] ?? 0)
    const head = (await this.git.run(['rev-parse', '--verify', '--quiet', 'HEAD'], { cwd: path })).stdout.trim()
    const staged = await this.git.run(['diff', '--cached', '--raw', '-z', '--no-renames', '--no-abbrev'], { cwd: path })
    const fingerprint = staged.exitCode === 0 ? `${head}\0${staged.stdout}` : undefined
    const known = this.trackedSizes.get(path)
    let files: number
    if (fingerprint !== undefined && known?.fingerprint === fingerprint) files = known.bytes
    else {
      // `%(objectsize)` needs Git 2.38; an older Git counts the objects alone.
      const listed = await this.git.run(['ls-files', '--format=%(objectsize)'], { cwd: path })
      files = listed.exitCode === 0 ? listed.stdout.split('\n').reduce((sum, line) => sum + (Number(line) || 0), 0) : 0
      if (fingerprint !== undefined && listed.exitCode === 0) this.trackedSizes.set(path, { owner, fingerprint, bytes: files })
    }
    return (kib('size') + kib('size-pack')) * 1024 + files
  }

  /**
   * Get a repository workspace that arrived from another device: bind an existing checkout of its remote, or clone
   * it into a placed directory, or copy it from a device that holds it, when it fits the disk budget. A failure waits
   * for `retryMs` before the next try. The workspace's file status follows each step and stays at the last failure
   * until the next try.
   */
  private async materialize(
    account: Account,
    owner: string,
    repoKey: WorkspaceId,
    workspace: Workspace,
    entry: SyncedRepository,
    projectId?: string,
  ): Promise<void> {
    this.retryAt.set(workspace.id, Date.now() + this.options.retryMs)
    const registry = this.ctx.workspaceRegistry
    const bound = registry.list().flatMap(other => other.path === undefined ? [] : [other.path])
    // Another device wrote the entry: a remote must be a network URL, and a branch name may not read as an option.
    const key = entry.remote === undefined ? undefined : remoteKey(entry.remote)
    const managed = this.options.managedRoot
    // A confined clone reaches the network through HTTPS alone.
    const remote = key === undefined ? undefined : managed === undefined ? entry.remote : httpsRemote(entry.remote ?? '')
    const branch = entry.branch?.startsWith('-') === false ? entry.branch : undefined
    if (key !== undefined && managed === undefined) {
      const hinted = entry.hint === undefined ? undefined : hintedDirectory(entry.hint)
      const direct = hinted === undefined ? [] : [hinted]
      const existing = await this.discovery.find(key, direct, parentsOf(bound), new Set(bound))
      if (existing !== undefined) {
        if (projectId === undefined) await this.restoreEnv(owner, workspace.id, existing)
        this.retryAt.delete(workspace.id)
        // Binding commits a registry change, whose `workspace/changed` runs the pass that describes the repository.
        await registry.bind(workspace.id, existing)
        this.statuses.set(workspace.id, undefined)
        return
      }
    }
    if (!await fitsDisk(managed ?? this.options.root, entry.bytes, this.options.minFreeDiskRatio, this.options.maxFreeDiskBytes)) {
      this.statuses.set(workspace.id, { state: 'failed', reason: 'disk' })
      return
    }
    if (managed === undefined && entry.bytes > this.options.batteryDeferBytes && await onBatteryPower(this.ctx)) {
      this.statuses.set(workspace.id, { state: 'paused' })
      return
    }
    // Git installs only once the user accepts; the request then tries this repository again.
    if (!await this.git.available()) {
      if (this.ctx.workspaceRegistry.fileStatus(workspace.id)?.state !== 'installing') {
        this.statuses.set(workspace.id, { state: 'git-needed' })
      }
      return
    }
    this.statuses.set(workspace.id, { state: 'syncing' })
    const place = managed === undefined
      ? await placeWorkspace(workspace.title, entry.hint, this.options.root)
      : projectId !== undefined
        ? await placeManagedProject(managed, projectId)
        : await placeManagedWorkspace(managed, owner, workspace.id)
    const staged = managed !== undefined && projectId !== undefined
    if (staged && (await readdir(place)).some(name => name !== STAGED.arriving && name !== MANAGED_TRANSFER_FOLDER)) {
      // The members' files lie there without a repository; a clone would replace them.
      this.warn(`the repository of a shared project was not cloned: ${place} already holds other files`)
      this.statuses.set(workspace.id, { state: 'failed', reason: 'unknown' })
      return
    }
    const directory = staged ? join(place, STAGED.arriving) : place
    if (staged) {
      // What a Host that stopped while it cloned left.
      await removeTransfer(this.git, place, directory)
      await mkdir(directory)
    }
    try {
      const cloned = remote === undefined ? undefined : await this.clone(remote, directory)
      // A clone that cannot take the published branch, such as one no remote has yet, gives way to a copy that has it.
      let got = cloned === true && (branch === undefined || await this.switched(directory, branch))
      if (!got) {
        await emptyDirectory(directory)
        got = await this.copy(account, owner, repoKey, { remote, branch }, directory)
      }
      if (!got) {
        await rm(directory, { recursive: true, force: true })
        // A failed copy means no device that holds the repository answered; without file sync only the clone could run.
        this.statuses.set(workspace.id, this.ctx.get('fileSync') === undefined && typeof cloned === 'string'
          ? { state: 'failed', reason: cloneFailure(cloned) }
          : { state: 'waiting' })
        return
      }
      const submodules = await this.submodules(directory)
      if (submodules !== true) {
        // Not ready while a submodule is missing: the workspace stays unbound and is tried again after `retryMs`.
        await rm(directory, { recursive: true, force: true })
        this.statuses.set(workspace.id, { state: 'failed', reason: cloneFailure(submodules) })
        return
      }
      await this.pullLfs(directory)
      if (projectId === undefined) await this.restoreEnv(owner, workspace.id, directory)
      if (staged) {
        await rename(directory, join(place, STAGED.arrived))
        await this.moveIn(place)
      }
      this.retryAt.delete(workspace.id)
      await registry.bind(workspace.id, place)
      this.statuses.set(workspace.id, undefined)
      void this.prepare(workspace.id, place)
    } catch (error) {
      await rm(directory, { recursive: true, force: true })
      this.statuses.set(workspace.id, { state: 'failed', reason: error instanceof GitUnavailableError ? 'git-install' : 'unknown' })
      throw error
    }
  }

  /**
   * Clone from the remote with this device's own credentials, leaving Git LFS objects for {@link pullLfs}.
   * @param remote - the remote.
   * @param directory - the empty directory it fills.
   * @param options - further arguments of `git clone`.
   * @returns true when the clone succeeded, otherwise the end of Git's error output; a failure leaves the copy from
   *   another device to try.
   */
  private async clone(remote: string, directory: string, options: readonly string[] = []): Promise<true | string> {
    // The clone fills the empty directory it runs in, which is all a confined clone may write.
    const result = await this.git.run(
      [...LFS_LATER.args, 'clone', '--recurse-submodules', ...options, '--', remote, '.'],
      { cwd: directory, transfer: true, env: LFS_LATER.env },
    )
    if (result.exitCode === 0) return true
    const error = result.stderr.trim().slice(-300)
    this.warn(`cloning a repository failed, trying a copy from another device: ${error}`)
    return error
  }

  /**
   * Check out a branch in a fresh clone, leaving Git LFS objects for {@link pullLfs}, and confirm the work tree stands
   * on it.
   * @returns whether it does; a failure is reported.
   */
  private async switched(directory: string, branch: string): Promise<boolean> {
    const switchedTo = await this.git.run([...LFS_LATER.args, 'switch', branch], { cwd: directory, env: LFS_LATER.env })
    if (switchedTo.exitCode === 0 && await this.branchAt(directory) === branch) return true
    this.warn(`switching a received repository to ${branch} failed: ${switchedTo.stderr.trim().slice(-300)}`)
    return false
  }

  /**
   * Check out the submodules of a fresh clone.
   * @returns true, or the end of Git's error output when a submodule could not be checked out.
   */
  private async submodules(directory: string): Promise<true | string> {
    const updated = await this.git.run(['submodule', 'update', '--init', '--recursive'], { cwd: directory, transfer: true })
    if (updated.exitCode === 0) return true
    const error = updated.stderr.trim().slice(-300)
    this.warn(`checking out a received repository's submodules failed: ${error}`)
    return error
  }

  /** Fetch Git LFS objects of the checked-out files when Git LFS is installed; without it they stay pointer files. */
  private async pullLfs(directory: string): Promise<void> {
    if ((await this.git.run(['lfs', 'version'], { cwd: directory })).exitCode !== 0) return
    await this.git.run(['lfs', 'install', '--local'], { cwd: directory })
    const pulled = await this.git.run(['lfs', 'pull'], { cwd: directory, transfer: true })
    if (pulled.exitCode !== 0) this.warn(`fetching Git LFS objects failed: ${pulled.stderr.trim().slice(-300)}`)
  }

  /**
   * Copy the repository from one of the account's devices that holds it: post a request, wait for a holder to share
   * a bundle of every ref through a transfer folder shared only between the two devices, and clone from it. The
   * clone's `origin` is the published remote, or none.
   * @returns whether the copy succeeded.
   */
  private async copy(
    account: Account,
    owner: string,
    repoKey: WorkspaceId,
    checkout: { remote: string | undefined; branch: string | undefined },
    directory: string,
  ): Promise<boolean> {
    const fileSync = this.ctx.get('fileSync')
    const hasHolder = [...holderMap(account).keys()].some(key => key.startsWith(`${repoKey}/`) && !key.endsWith(`/${account.device}`))
    if (fileSync === undefined || !hasHolder) return false
    const requests = requestMap(account)
    const key = `${repoKey}/${account.device}`
    const folder = brandString<FileSyncFolderId>(randomUUID())
    const transfer = join(this.transferRootOf(owner), folder)
    const deadline = Date.now() + this.options.copyTimeoutMs
    requests.set(key, { peer: await fileSync.peerId(), folder, state: 'requested' })
    try {
      // A holder that is offline never takes the request; giving up early keeps it from holding up the pass.
      const taken = await this.until(Math.min(deadline, Date.now() + this.options.copyAnswerMs), this.requestWaiters, () => {
        const request = requests.get(key)
        return request?.folder === folder && request.state !== 'requested' ? request : undefined
      })
      if (taken === undefined) return false
      const ready = await this.until(deadline, this.requestWaiters, () => {
        const request = requests.get(key)
        return request?.folder === folder && request.state === 'ready' ? request : undefined
      })
      if (ready?.holder === undefined || ready.bytes === undefined) return false
      await fileSync.share({ id: folder, owner, path: transfer, peers: [brandString<FileSyncPeerId>(ready.holder)], exact: true })
      const bundle = join(transfer, BUNDLE)
      const bytes = ready.bytes
      const arrived = await untilFolder(this.ctx, fileSync, folder, deadline, async () => {
        return (await stat(bundle).catch(() => undefined))?.size === bytes
      })
      if (!arrived) return false
      // The bundle holds no Git LFS objects.
      await this.git.output(
        [...LFS_LATER.args, 'clone', '--', bundle, '.'], { cwd: directory, roots: [transfer], transfer: true, env: LFS_LATER.env },
      )
      // Switch while the bundle's branches are still remote-tracking branches of `origin`.
      if (checkout.branch !== undefined && !await this.switched(directory, checkout.branch)) return false
      if (checkout.remote === undefined) await this.git.output(['remote', 'remove', 'origin'], { cwd: directory })
      else await this.git.output(['remote', 'set-url', 'origin', checkout.remote], { cwd: directory })
      return true
    } finally {
      if (requests.get(key)?.folder === folder) requests.delete(key)
      await fileSync.unshare(folder)
      await rm(transfer, { recursive: true, force: true })
    }
  }

  /**
   * Answer copy requests for repositories this device holds. One holder per request takes it through a lease, writes
   * a bundle of every ref into a new transfer folder, and shares that folder with the requesting device alone; the
   * copy stops being served when the request is withdrawn or `copyTimeoutMs` elapses.
   */
  private async serveNow(owner: string): Promise<void> {
    const isProject = owner.startsWith('project-')
    // A paused account serves no copies; the transfer folders would not move anyway.
    if (!isProject && this.ctx.workspaceRegistry.filesPaused(owner)) return
    const account = await (isProject ? this.projects.get(owner) : this.accounts.get(owner))
    const fileSync = this.ctx.get('fileSync')
    if (account === undefined || fileSync === undefined) return
    const requests = requestMap(account)
    for (const [id, served] of this.served) {
      if (served.owner === owner && requests.get(served.key)?.folder !== served.folder) await this.stopServing(id)
    }
    const projectId = isProject ? owner.slice('project-'.length) : undefined
    for (const [key, request] of requests) {
      const [repoKey, device] = key.split('/')
      const workspace = projectId !== undefined
        ? this.projectCopies(projectId).find(candidate =>
          repoKey === projectId && (candidate.owner === undefined || !this.ctx.workspaceRegistry.filesPaused(candidate.owner)))
        : this.ctx.workspaceRegistry.list().find(candidate => candidate.id === repoKey && candidate.owner === owner)
      if (request.state !== 'requested' || device === account.device || this.served.has(servedId(owner, key))) continue
      if (workspace?.kind !== 'folder' || workspace.path === undefined || !isWorkTree(workspace.path)) continue
      await this.serveOne(owner, account, fileSync, key, request, workspace.path).catch((error: unknown) => {
        this.warn(`serving a repository copy failed: ${String(error)}`)
      })
    }
  }

  private async serveOne(
    owner: string,
    account: Account,
    fileSync: FileSync,
    key: string,
    request: CopyRequest,
    path: string,
  ): Promise<void> {
    const lease = `workspace-git/copy/${request.folder}`
    if (!(await this.ctx.sync.acquireLease(owner, lease, this.options.copyLeaseMs)).granted) return
    const requests = requestMap(account)
    const id = servedId(owner, key)
    try {
      if (requests.get(key)?.folder !== request.folder || requests.get(key)?.state !== 'requested') return
      requests.set(key, { ...request, state: 'serving' })
      const folder = brandString<FileSyncFolderId>(request.folder)
      const directory = join(this.transferRootOf(owner), folder)
      const timer = setTimeout(() => {
        void this.stopServing(id).catch((error: unknown) => { this.warn(`ending a copy this device served failed: ${String(error)}`) })
      }, this.options.copyTimeoutMs)
      this.served.set(id, { owner, key, folder, directory, timer })
      try {
        await mkdir(directory, { recursive: true })
        await this.git.output(['bundle', 'create', join(directory, BUNDLE), '--all'], { cwd: path, roots: [directory], transfer: true })
        if (this.options.managedRoot !== undefined) await openTransfer(this.git, directory)
        const bytes = (await stat(join(directory, BUNDLE))).size
        await fileSync.share({ id: folder, owner, path: directory, peers: [brandString<FileSyncPeerId>(request.peer)], exact: true })
        if (requests.get(key)?.folder === request.folder) requests.set(key, { ...request, state: 'ready', holder: await fileSync.peerId(), bytes })
      } catch (error) {
        // A copy this device could not write goes back to the account's other holders at once.
        await this.stopServing(id)
        const current = requests.get(key)
        if (current?.folder === request.folder && current.state === 'serving') requests.set(key, { ...current, state: 'requested' })
        throw error
      }
    } finally {
      await this.ctx.sync.releaseLease(owner, lease).catch(() => undefined)
    }
  }

  private async stopServing(id: string): Promise<void> {
    const served = this.served.get(id)
    if (served === undefined) return
    this.served.delete(id)
    clearTimeout(served.timer)
    await this.ctx.get('fileSync')?.unshare(served.folder)
    await removeTransfer(this.options.managedRoot === undefined ? undefined : this.git, served.directory)
  }

  /**
   * Publish the work tree's environment files that are new or changed since this device last read them. The first read
   * after start also restores the ones that arrived unseen, except those this copy held before, which somebody deleted.
   */
  private async publishEnv(owner: string, workspace: WorkspaceId, path: string): Promise<void> {
    const files = await this.envFiles(owner, workspace, path)
    const published = files.document.doc.getMap<string>('files')
    if (files.known === undefined) {
      const held = await this.workState.envHeld(workspace, path)
      await this.restoreEnv(owner, workspace, path, held).catch((error: unknown) => {
        this.warn(`restoring environment files failed: ${String(error)}`)
      })
    }
    const local = await readEnvFiles(this.git, path, this.names, this.options.envFiles)
    for (const [name, content] of local) {
      // The first read after start publishes only names the account lacks, so a stale local copy replaces nothing.
      const changed = files.known === undefined ? !published.has(name) : files.known.get(name) !== content
      if (changed && published.get(name) !== content) published.set(name, content)
    }
    files.known = local
    await this.workState.recordEnv(workspace, path, local.keys())
  }

  /**
   * Write the environment files another device published that this work tree lacks.
   * @param except - files to leave out.
   */
  private async restoreEnv(owner: string, workspace: WorkspaceId, path: string, except: ReadonlySet<string> = new Set()): Promise<void> {
    const files = await this.envFiles(owner, workspace, path)
    const entries = [...files.document.doc.getMap<string>('files').entries()].filter(([name]) => !except.has(name))
    let written: string[]
    if (this.options.managedRoot === undefined) {
      written = await restoreEnvFiles(path, entries, this.names, this.options.envFiles)
      await this.workState.recordEnv(workspace, path, written)
    } else {
      // This Host's own user writes nothing inside a work tree: the files go to a staging folder no jail has seen, and
      // a confined copy that skips existing files moves them in.
      const staging = join(this.transferRootOf(owner), `env-${randomUUID()}`)
      try {
        // The jail's user reads the staged files through the account folder's access list, whose mask follows group read.
        written = await restoreEnvFiles(staging, entries, this.names, this.options.envFiles, 0o640)
        if (written.length > 0) {
          const copied = await this.git.tool(COPY_MISSING.concat(`${staging}/.`, '.'), { cwd: path, roots: [staging] })
          if (copied.exitCode !== 0) {
            this.warn(`restoring environment files failed: ${copied.stderr.trim().slice(-300)}`)
            written = []
          }
        }
      } finally {
        await rm(staging, { recursive: true, force: true })
      }
    }
    if (written.length > 0) this.ctx.logger('workspace-git-sync').info(`workspace-git-sync: restored ${String(written.length)} environment files`)
  }

  private async envFiles(owner: string, workspace: WorkspaceId, path: string): Promise<EnvFiles> {
    const open = this.env.get(workspace)
    if (open !== undefined) {
      open.path = path
      return open
    }
    const document = await this.ctx.sync.openDocument(owner, `workspace-git/env/${workspace}`)
    const files: EnvFiles = { owner, path, document, known: undefined }
    this.env.set(workspace, files)
    document.doc.getMap<string>('files').observe((_event: YMapEvent<string>, transaction: Transaction) => {
      if (!transaction.local) void this.restoreEnv(owner, workspace, files.path).catch((error: unknown) => { this.warn(String(error)) })
    })
    return files
  }

  /** Resolve with the first value `check` returns while waiters are woken, or undefined at the deadline. */
  private until<T>(
    deadline: number, waiters: Set<() => void>, check: () => T | undefined, signal?: AbortSignal,
  ): Promise<T | undefined> {
    return new Promise((resolve) => {
      const settle = (value: T | undefined): void => {
        waiters.delete(wake)
        signal?.removeEventListener('abort', wake)
        clearTimeout(timer)
        resolve(value)
      }
      const wake = (): void => {
        const value = check()
        if (value !== undefined) settle(value)
      }
      const timer = setTimeout(() => { settle(undefined) }, Math.max(0, deadline - Date.now()))
      waiters.add(wake)
      signal?.addEventListener('abort', wake, { once: true })
      wake()
    })
  }

  private warn(message: string): void {
    this.ctx.logger('workspace-git-sync').warn(`workspace-git-sync: ${message}`)
  }
}

function repositoryMap(account: Account): YMap<SyncedRepository> {
  return account.document.doc.getMap<SyncedRepository>('repositories')
}

/** `<workspace id>/<device id>` for each device that holds the workspace's repository. */
function holderMap(account: Account): YMap<boolean> {
  return account.document.doc.getMap<boolean>('holders')
}

/** `<workspace id>/<device id>` for each device asking for a copy of the workspace's repository. */
function requestMap(account: Account): YMap<CopyRequest> {
  return account.document.doc.getMap<CopyRequest>('requests')
}

/** The conversations whose last turn's work is not in a checkpoint yet, by session id. */
function turnMap(account: Account): YMap<OpenTurn> {
  return account.document.doc.getMap<OpenTurn>('turns')
}

/** A served copy's key across accounts: an account's request key, which names a device of that account. */
function servedId(owner: string, key: string): string {
  return `${owner}\0${key}`
}

/** Whether a directory is the top of a Git work tree. */
function isWorkTree(path: string): boolean {
  return existsSync(join(path, '.git'))
}

/** Whether a repository waits for Git: it was never installed, or the last install failed and may be tried again. */
function needsGit(status: WorkspaceFileStatus | undefined): boolean {
  return status?.state === 'git-needed' || (status?.state === 'failed' && status.reason === 'git-install')
}

/**
 * Why a clone failed, from the end of Git's error output: refused credentials, an unreachable remote, a full disk, or
 * anything else.
 */
function cloneFailure(stderr: string): WorkspaceFileFailure {
  if (/authentication failed|could not read username|permission denied|repository not found|access denied|403/iu.test(stderr)) return 'access'
  if (/could not resolve host|unable to access|connection (refused|timed out)|network is unreachable|timed out/iu.test(stderr)) return 'network'
  if (/no space left on device|disk quota/iu.test(stderr)) return 'disk'
  return 'unknown'
}

/** Remove what a failed clone left in a directory, keeping the directory. */
async function emptyDirectory(directory: string): Promise<void> {
  for (const entry of await readdir(directory)) await rm(join(directory, entry), { recursive: true, force: true })
}
