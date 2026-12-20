/**
 * The account's workspace files on this device: which folder each workspace syncs as, which devices hold it, and
 * where a workspace that arrived from another device keeps its files here. A workspace the account's
 * `workspace/shared-projects` document names as a shared project syncs in the project's scope instead: its folder
 * descriptor and every member device's peer id live in the project's own `file-sync/folders` and `file-sync/peers`
 * documents, it travels to the devices of the members the project's `project/members` document lists, and a member
 * who only views receives it without sending changes.
 */
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { cp, lstat, mkdir, mkdtemp, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { Context } from '@deepseek-ai/cordis'
import type { Map as YMap, Transaction, YMapEvent } from 'yjs'
import { brandString } from '@aeven/brand'
import { mapConcurrent } from '@aeven/concurrency'
import type { FileSyncConflict, FileSyncFolderId, FileSyncFolderStatus, FileSyncPeerId } from '@aeven/file-sync'
import type { SyncDocument } from '@aeven/sync'
import type { DeviceId } from '@aeven/sync-vault'
import {
  byRecentUse, fitsDisk, hintedDirectory, locationHint, markedDirectory, namesWorkspace, onBatteryPower,
  placeManagedProject, placeManagedWorkspace, placeWorkspace,
  PROJECT_MEMBERS_DOCUMENT, PROJECT_MEMBERS_MAP, PROJECT_PEERS_DOCUMENT, PROJECT_PEERS_MAP, SHARED_WORKSPACES_DOCUMENT,
  SHARED_WORKSPACES_MAP, SYNCED_FOLDERS_DOCUMENT, SYNCED_FOLDERS_MAP, WORKSPACE_MARKER, WorkspaceFileStatusReport, writeMarker,
} from '@aeven/workspace'
import type {
  ProjectPeer, SessionFilesHolder, SharedProjectRole, SharedWorkspace, Workspace, WorkspaceConflict, WorkspaceConflictChoice,
  WorkspaceFileStatus, WorkspaceId,
} from '@aeven/workspace'
import type {} from '@aeven/sandbox'
import type {} from '@aeven/working-directory'
import type { SessionId } from '@aeven/session'
import { TURN_FILES_DOCUMENT, TurnFiles } from './turns.ts'
import type {} from '@aeven/subprocess'

/** The document mapping each device of the account to its file transport peer id. */
const PEERS = 'file-sync/peers'

/** One device's file transport identity as the peers document holds it. */
interface SyncedPeer {
  peer: string
}

/** One workspace's synchronized files as the folders document holds it. */
export interface SyncedWorkspaceFiles {
  /** The transport folder id, the same on every device. */
  folder: string
  /** Size of the files as the account's devices last agreed on them. */
  bytes: number
  files: number
  /**
   * Set once a device holding the folder completely recorded `bytes` and `files`; before then they say nothing about
   * the folder, which may hold files no other device has seen yet.
   */
  counted?: true
  /** The directory relative to the publishing device's home directory, `/`-separated; a placement hint, never a binding. */
  hint?: string
  /**
   * The workspace's directory relative to the account's Aeven folder, `/`-separated, when it lies in that folder: its
   * files then travel with the Aeven folder alone, at that place on every device. A folder of its own in there would
   * carry the same files twice, and each folder would take what the other wrote for a change made here.
   */
  within?: string
  /** Set when a device moved the workspace out of the Aeven folder: it syncs as a folder of its own from then on. */
  apart?: true
  /**
   * For a shared project: the device of the owner whose copy may lie in the Aeven folder. The owner's other devices
   * keep theirs outside, so that no two of them carry one directory through both folders.
   */
  keeper?: string
}

/** Placement and disk budget for workspaces that arrive from another device. */
export interface WorkspaceFilesOptions {
  /** Directory a workspace lands in when its hint names no usable directory here. */
  root: string
  /** Share of the disk a download must leave free. */
  minFreeDiskRatio: number
  /** The most free space, in bytes, the share asks for. */
  maxFreeDiskBytes: number
  /** Directory holding one marker per folder this device has held completely. */
  completeDirectory: string
  /** Longest a read waits for a file that is still arriving from another device. */
  readWaitMs: number
  /**
   * Longest a read waits for the newer version of a file that is here, and a command that reads the whole tree for the
   * changes of a folder that arrived before.
   */
  staleWaitMs: number
  /** Interval between checks for a file a read waits for. */
  readPollMs: number
  /** Longest the first tool call of a turn, or a publish, waits for the files the conversation's last turn on another device left. */
  turnWaitMs: number
  /** Most conversations whose last turn's files an account or a shared project lists. */
  turnsKept: number
  /**
   * How long a workspace in the Aeven folder that an earlier version shared as a folder of its own must be current with
   * a connected device before only the Aeven folder carries it.
   */
  carryAfterMs: number
  /** Delay that gathers the files the agent touched into one targeted scan. */
  scanDelayMs: number
  /** Longest a command that reads the whole tree waits for a first download to finish. */
  gateWaitMs: number
  /** Size above which a first download waits while this computer runs on battery. */
  batteryDeferBytes: number
  /** Shortest interval between two listings of one folder's conflicting versions. */
  conflictScanMs: number
  /** Largest file, in bytes, whose two versions are shown as text. */
  conflictTextMaxBytes: number
  /** Grace a stopped command gets before it is killed. */
  stopGraceMs: number
  /** Most conflicting files whose two versions are read at once. */
  conflictReadConcurrency: number
  /**
   * For a Host serving many accounts: the directory holding each account's managed folder. A workspace then lands in
   * that account's `.aeven-projects/<workspace id>` without being asked for, an existing copy is never
   * searched for, and conflicts list their paths without either version's text and are resolved by a command in the
   * account's jail: this Host's own user reads and changes nothing inside a folder an account's commands can write.
   */
  managedRoot?: string | undefined
}

interface Account {
  device: DeviceId
  peers: SyncDocument
  folders: SyncDocument
  /** The account's `workspace/shared-projects` document. */
  shared: SyncDocument
  turns: SyncDocument
}

/** One shared project's documents on this device. */
interface Project {
  peers: SyncDocument
  turns: SyncDocument
  folders: SyncDocument
  members: SyncDocument
}

/** A folder this device shares, and the workspaces and accounts it belongs to. */
interface Shared {
  /**
   * The workspaces bound to the folder here, each with its account: one for an account's folder, and for a shared
   * project's folder on a Host serving many accounts, one per member account the Host syncs it for.
   */
  bindings: Map<WorkspaceId, string>
  /** The folder's directory here. */
  path: string
  /** Set for a shared project's folder: the project, whose folders document keys the folder by project id. */
  project?: { projectId: string; scope: string }
  /** Set for a workspace whose files travel with the account's Aeven folder, not through a folder of this id. */
  carried?: true
}

/** Keeps each account's folder workspaces in sync between its devices. */
export class WorkspaceFiles {
  private readonly accounts = new Map<string, Promise<Account | undefined>>()
  /** The documents of each shared project this device syncs, by sync scope. */
  private readonly projects = new Map<string, Promise<Project | undefined>>()
  /** The sync scopes of the shared projects each open account links a workspace to. */
  private readonly scopesOf = new Map<string, ReadonlySet<string>>()
  /** The open accounts that link a workspace to each shared project, by sync scope: the reverse of {@link scopesOf}. */
  private readonly accountsOf = new Map<string, Set<string>>()
  private readonly shared = new Map<FileSyncFolderId, Shared>()
  private readonly statuses: WorkspaceFileStatusReport
  /** Paths waiting for a targeted scan, by folder. */
  private readonly pendingScans = new Map<FileSyncFolderId, Set<string>>()
  /** The size and file count this device last recorded, or found recorded, for each folder. */
  private readonly counted = new Map<FileSyncFolderId, { readonly bytes: number; readonly files: number }>()
  /** Each folder's last count of conflicting files and when it was taken. */
  private readonly conflictCounts = new Map<FileSyncFolderId, { count: number; at: number }>()
  /** Serializes each account's reconciliation, so a bind it causes runs after the pass that made it. */
  private readonly passes = new Map<string, Promise<void>>()
  /** Each account's pass that has not started yet, which reads every change made until it starts. */
  private readonly queued = new Map<string, Promise<void>>()
  /** One local initialization at a time for the folder all members share. */
  private readonly seeding = new Map<string, Promise<void>>()
  /**
   * The workspaces this device found or made a folder description for. One that is gone later was withdrawn by a device
   * whose older Æven syncs no folder that became a Git work tree; describing it again would never end.
   */
  private readonly described = new Set<WorkspaceId>()
  /** What a folder still needed when a wait for its changes ran out, which is not waited for again. */
  private readonly outwaited = new Map<FileSyncFolderId, number>()
  /** What each conversation's last turn left, here and on the other devices. */
  readonly turns: TurnFiles
  /** With a managed root, the arriving workspaces a session or reader here has asked for, each of which runs one pass. */
  private readonly wanted = new Set<WorkspaceId>()
  /** Folders about to travel with the Aeven folder alone, once {@link WorkspaceFilesOptions.carryAfterMs} passed. */
  private readonly carrying = new Map<FileSyncFolderId, NodeJS.Timeout>()
  /** Accounts with a workspace in an Aeven folder this device did not know at their last pass. */
  private readonly folderless = new Set<string>()

  /**
   * @param ctx - context providing `fileSync`, `workspaceRegistry`, and `sync`.
   * @param options - placement root and disk budget.
   */
  constructor(private readonly ctx: Context, private readonly options: WorkspaceFilesOptions) {
    this.statuses = new WorkspaceFileStatusReport(ctx.workspaceRegistry)
    this.turns = new TurnFiles(ctx, options)
  }

  private attachTurns(scope: string, document: SyncDocument): void {
    this.turns.attach(scope, document).catch((error: unknown) => {
      this.ctx.logger('workspace-file-sync').warn(`workspace-file-sync: describing the files of an unfinished turn failed: ${String(error)}`)
    })
  }

  /**
   * Whether the files a conversation's last turn on another device left are here, after waiting for them.
   * @param session - the conversation.
   * @param signal - cancels the wait.
   * @returns undefined once they are here, or the device that holds the missing ones.
   */
  async missingFrom(session: SessionId, signal: AbortSignal): Promise<SessionFilesHolder | undefined> {
    const peer = await this.turns.missing(session, signal)
    if (peer === undefined) return undefined
    const connected = await this.ctx.fileSync.connected(peer)
    for (const [owner, opening] of this.accounts) {
      const account = await opening
      const id = account === undefined ? undefined : [...this.peerMap(account).entries()].find(([, entry]) => entry.peer === peer)?.[0]
      const device = id === undefined ? undefined : (await this.ctx.sync.devices(owner)).find(listed => listed.id === id)?.name
      if (device !== undefined) return { device, connected }
    }
    return { connected }
  }

  /**
   * Open the account's documents once this device syncs it, publish this device's peer id, and reconcile. Later
   * calls for an attached account return at once; document changes, device changes, and registry changes drive it
   * from then on.
   * @param owner - the account.
   */
  async attach(owner: string): Promise<void> {
    if (this.accounts.has(owner)) return
    const account = await this.account(owner)
    if (account === undefined) return
    await this.refreshPeers(owner)
    await this.pausedChanged(owner)
  }

  /**
   * Apply the user's pause of file sync for an account on this device, then reconcile its folders.
   * @param owner - the account.
   */
  async pausedChanged(owner: string): Promise<void> {
    if (!this.accounts.has(owner)) return
    await this.ctx.fileSync.setPaused(owner, this.ctx.workspaceRegistry.filesPaused(owner))
    await this.reconcile(owner)
    const scopes = new Set<string>()
    for (const shared of this.shared.values()) {
      if (shared.project !== undefined && [...shared.bindings.values()].includes(owner)) scopes.add(shared.project.scope)
    }
    for (const scope of scopes) await this.projectPausedChanged(scope)
    for (const [id, shared] of this.shared) {
      if ([...shared.bindings.values()].includes(owner)) await this.folderChanged(id)
    }
  }

  /**
   * Pause a shared project's folders on this device, which the transport keys by the project's scope, while every
   * member account bound to them here paused file sync; one member's pause leaves the copy syncing for the others.
   * @param scope - the project's sync scope.
   */
  private async projectPausedChanged(scope: string): Promise<void> {
    const owners = new Set<string>()
    for (const shared of this.shared.values()) {
      if (shared.project?.scope === scope) for (const owner of shared.bindings.values()) owners.add(owner)
    }
    const paused = owners.size > 0 && [...owners].every(owner => this.ctx.workspaceRegistry.filesPaused(owner))
    await this.ctx.fileSync.setPaused(scope, paused)
  }

  /**
   * Share the account's folders with exactly the devices the account lists and whose peer id is known.
   * @param owner - the account.
   */
  async refreshPeers(owner: string): Promise<void> {
    const account = await this.accounts.get(owner)
    if (account === undefined) return
    const listed = new Set((await this.ctx.sync.devices(owner)).map(device => device.id))
    const peers = [...this.peerMap(account).entries()]
      .filter(([device]) => device !== account.device && listed.has(brandString<DeviceId>(device)))
      .map(([, entry]) => brandString<FileSyncPeerId>(entry.peer))
    await this.ctx.fileSync.setPeers(owner, peers)
  }

  /**
   * With a managed root, give the workspace of a session about to run a turn a directory here when its files have not
   * arrived; reads then wait for each file they need as on any device.
   * @param sessionId - the session about to run a turn.
   * @returns when the pass that binds the workspace ends.
   */
  async wantForTurn(sessionId: SessionId): Promise<void> {
    const placement = this.ctx.workspaceRegistry.placeSession(sessionId)
    if (placement.state === 'filed') await this.wantWorkspace(placement.workspace)
  }

  /**
   * With a managed root, give a workspace a reader needs a directory here when its files have not arrived.
   * @param id - the workspace.
   * @returns when the pass that binds the workspace ends.
   */
  async want(id: WorkspaceId): Promise<void> {
    if (this.options.managedRoot === undefined) return
    const workspace = this.ctx.workspaceRegistry.get(id)
    if (workspace !== undefined) await this.wantWorkspace(workspace)
  }

  private async wantWorkspace(workspace: Workspace): Promise<void> {
    if (this.options.managedRoot === undefined || workspace.kind !== 'remote' || workspace.owner === undefined) return
    if (this.wanted.has(workspace.id)) return
    this.wanted.add(workspace.id)
    await this.reconcile(workspace.owner)
  }

  /** Reconcile every account this device has attached. */
  reconcileAll(): void {
    for (const owner of this.accounts.keys()) void this.reconcile(owner)
  }

  /**
   * Report a shared folder's status as the file status of each workspace bound to it, and record the size of a folder this device
   * holds completely, so other devices can budget its download.
   * @param id - the folder whose status changed.
   */
  async folderChanged(id: FileSyncFolderId): Promise<void> {
    for (const owner of this.folderless) {
      if (await this.accountFolder(owner) !== undefined && this.folderless.delete(owner)) void this.reconcile(owner)
    }
    for (const [own, carried] of this.shared) {
      if (carried.carried !== true || (own !== id && this.ctx.fileSync.folderAt(carried.path)?.id !== id)) continue
      await this.carriedChanged(own, carried)
    }
    const shared = this.shared.get(id)
    const status = this.ctx.fileSync.status(id)
    if (status?.state !== 'idle' || status.needFiles > 0) this.stopCarrying(id)
    if (shared === undefined || shared.carried === true) return
    if (status === undefined) {
      // Until the transport first reports the folder, one this device never held completely still has files to receive.
      if (existsSync(this.completeMarker(id))) return
      for (const [workspace, owner] of shared.bindings) {
        this.statuses.set(workspace, this.ctx.workspaceRegistry.filesPaused(owner) ? { state: 'stopped' } : { state: 'waiting' })
      }
      return
    }
    const folders = await this.descriptorsOf(shared)
    if (folders === undefined) return
    const key = shared.project?.projectId ?? [...shared.bindings.keys()][0]
    const entry = key === undefined ? undefined : folders.get(key)
    if (key === undefined || entry === undefined) return
    const complete = await this.complete(id, status, entry)
    const fileStatus = folderFileStatus(status, entry, complete)
    const conflicts = fileStatus === undefined ? await this.conflictCount(id) : 0
    for (const [workspace, owner] of shared.bindings) {
      if (this.ctx.workspaceRegistry.filesPaused(owner)) this.statuses.set(workspace, { state: 'stopped' })
      else this.statuses.set(workspace, conflicts > 0 ? { state: 'conflict', count: conflicts } : fileStatus)
    }
    if (!complete || status.state !== 'idle' || status.needFiles > status.failedFiles) return
    if (shared.project === undefined) this.carrySoon(id, shared, entry)
    // Two devices may count one folder differently, as before either has the other's file list. Each records its count
    // once and again only when that count changes; answering the other's count with its own would never end.
    const counted = this.counted.get(id)
    const counts = { bytes: status.globalBytes, files: status.globalFiles }
    this.counted.set(id, counts)
    if (entry.counted === true && entry.bytes === counts.bytes && entry.files === counts.files) return
    if (entry.counted === true && counted?.bytes === counts.bytes && counted.files === counts.files) return
    folders.set(key, { ...entry, ...counts, counted: true })
  }

  /** Report the file status of a workspace in the Aeven folder from that folder's. */
  private async carriedChanged(id: FileSyncFolderId, shared: Shared): Promise<void> {
    const [binding] = shared.bindings
    if (binding === undefined) return
    const [workspace, owner] = binding
    if (this.ctx.workspaceRegistry.filesPaused(owner)) {
      this.statuses.set(workspace, { state: 'stopped' })
      return
    }
    const place = this.ctx.fileSync.folderAt(shared.path)
    const status = place === undefined ? undefined : this.ctx.fileSync.status(place.id)
    let complete = existsSync(this.completeMarker(id))
    if (!complete && status?.state === 'idle' && status.needFiles <= status.failedFiles && existsSync(join(shared.path, WORKSPACE_MARKER))) {
      await this.markComplete(id)
      complete = true
    }
    if (status?.state === 'error') this.statuses.set(workspace, { state: 'failed', reason: 'folder' })
    else if (complete) {
      const conflicts = await this.conflictCount(id)
      this.statuses.set(workspace, conflicts > 0 ? { state: 'conflict', count: conflicts } : undefined)
    } else {
      this.statuses.set(workspace, status === undefined ? { state: 'waiting' } : folderFileStatus(status, { folder: id, bytes: 0, files: 0 }, false))
    }
  }

  /**
   * Have only the Aeven folder carry a workspace in it that an earlier version also shared as a folder of its own,
   * once that folder stayed current with a connected device for `carryAfterMs`, so a change only that folder carries,
   * such as one a Host made in a copy elsewhere, is here first.
   */
  private carrySoon(id: FileSyncFolderId, shared: Shared, entry: SyncedWorkspaceFiles): void {
    if (entry.within !== undefined || entry.apart === true || this.carrying.has(id)) return
    const [binding] = shared.bindings
    if (binding === undefined) return
    const [workspace, owner] = binding
    const timer = setTimeout(() => {
      void (async () => {
        const status = this.ctx.fileSync.status(id)
        const within = await this.placeWithin(owner, shared.path)
        const account = await this.accounts.get(owner)
        if (this.carrying.get(id) !== timer) return
        this.carrying.delete(id)
        if (within === undefined || account === undefined || this.shared.get(id) !== shared) return
        if (status?.state !== 'idle' || status.needFiles > 0 || !await this.ctx.fileSync.reachable(id)) return
        const current = this.folderMap(account).get(workspace)
        if (current?.folder !== id) return
        this.folderMap(account).set(workspace, { ...current, within })
        await this.reconcile(owner)
      })().catch((error: unknown) => {
        this.stopCarrying(id)
        this.ctx.logger('workspace-file-sync').warn(`workspace-file-sync: handing ${shared.path} to the Aeven folder failed: ${String(error)}`)
      })
    }, this.options.carryAfterMs)
    this.carrying.set(id, timer)
  }

  /** Have a folder stay current for the whole of `carryAfterMs` again before {@link carrySoon} hands it over. */
  private stopCarrying(id: FileSyncFolderId): void {
    clearTimeout(this.carrying.get(id))
    this.carrying.delete(id)
  }

  /** The account's Aeven folder on this device, or undefined when it has none here. */
  private async accountFolder(owner: string): Promise<string | undefined> {
    const folder = this.ctx.bail('working-directory/account-folder', owner)
    return folder === undefined ? undefined : await realpath(folder).catch(() => folder)
  }

  /**
   * A directory's place in the account's Aeven folder, `/`-separated, when that folder carries it. One below a hidden
   * directory, such as a Host's `.aeven-projects`, does not travel with it.
   */
  private async placeWithin(owner: string, path: string): Promise<string | undefined> {
    const folder = await this.accountFolder(owner)
    if (folder === undefined) return undefined
    const inside = relative(folder, await realpath(path).catch(() => path))
    const names = inside.split(sep)
    return inside === '' || isAbsolute(inside) || names.some(name => name.startsWith('.')) ? undefined : names.join('/')
  }

  /**
   * The directory of a place in the Aeven folder that a descriptor names, or undefined when it is none. A Host serving
   * many accounts follows no symbolic link there: an account's commands can make one that leads into another's files.
   * @param folder - the Aeven folder's real path.
   */
  private async placeIn(folder: string, within: string): Promise<string | undefined> {
    const directory = directoryWithin(folder, within)
    if (directory === undefined || this.options.managedRoot === undefined) return directory
    for (let path = directory; path !== folder; path = dirname(path)) {
      if ((await lstat(path).catch(() => undefined))?.isSymbolicLink() === true) return undefined
    }
    return directory
  }

  /** Remember the place in the Aeven folder where this device has a workspace, as its descriptor names it. */
  private async settlePlace(id: FileSyncFolderId, within: string): Promise<void> {
    if (await this.settledPlace(id) === within) return
    await mkdir(this.options.completeDirectory, { recursive: true })
    await writeFile(`${this.completeMarker(id)}.within`, within)
  }

  private async settledPlace(id: FileSyncFolderId): Promise<string | undefined> {
    // No file: this device has not had the workspace in its Aeven folder yet.
    return await readFile(`${this.completeMarker(id)}.within`, 'utf8').catch(() => undefined)
  }

  /** The folder whose transport carries a workspace's files: the Aeven folder for a workspace in it. */
  private transportOf(id: FileSyncFolderId): FileSyncFolderId {
    const shared = this.shared.get(id)
    return shared?.carried === true ? this.ctx.fileSync.folderAt(shared.path)?.id ?? id : id
  }

  /** The folders document that describes a shared folder: its account's, or its project's. */
  private async descriptorsOf(shared: Shared): Promise<YMap<SyncedWorkspaceFiles> | undefined> {
    if (shared.project !== undefined) {
      const project = await this.projects.get(shared.project.scope)
      return project === undefined ? undefined : project.folders.doc.getMap<SyncedWorkspaceFiles>(SYNCED_FOLDERS_MAP)
    }
    const owner = [...shared.bindings.values()][0]
    const account = owner === undefined ? undefined : await this.accounts.get(owner)
    return account === undefined ? undefined : this.folderMap(account)
  }

  /**
   * Reconcile the open accounts that link a workspace to a shared project, such as once the project's scope holds its
   * key on this device or another member changed its documents. An account still opening reconciles once it is open.
   * @param scope - the project's sync scope.
   */
  async projectChanged(scope: string): Promise<void> {
    for (const owner of [...this.accountsOf.get(scope) ?? []]) await this.reconcile(owner)
  }

  /**
   * Close a shared project's documents because they started over under a new project key; the next pass opens them.
   * @param scope - the project's sync scope.
   */
  async resetProject(scope: string): Promise<void> {
    const opening = this.projects.get(scope)
    this.projects.delete(scope)
    this.turns.detach(scope)
    const project = await opening
    project?.turns.close()
    project?.peers.close()
    project?.folders.close()
    project?.members.close()
  }

  /**
   * Stop syncing a shared project the last member account on this device left: close its documents, which the sync
   * service disposes once every listener settled, and stop sharing its folder. The folder's files stay. Joining the
   * project again opens its documents afresh.
   * @param scope - the project's sync scope.
   */
  async leftProject(scope: string): Promise<void> {
    await this.resetProject(scope)
    for (const [id, shared] of this.shared) {
      if (shared.project?.scope !== scope) continue
      this.shared.delete(id)
      for (const workspace of shared.bindings.keys()) this.statuses.set(workspace, undefined)
      await this.ctx.fileSync.unshare(id)
      await rm(this.completeMarker(id), { force: true })
    }
  }

  /**
   * Close the account's documents because they started over under a new key; the next status attaches again.
   * @param owner - the account.
   */
  async reset(owner: string): Promise<void> {
    const opening = this.accounts.get(owner)
    this.accounts.delete(owner)
    this.folderless.delete(owner)
    for (const id of [...this.carrying.keys()]) {
      if ([...this.shared.get(id)?.bindings.values() ?? []].includes(owner)) this.stopCarrying(id)
    }
    this.indexLinks(owner, new Set())
    this.described.clear()
    this.turns.detach(owner)
    const account = await opening
    account?.turns.close()
    account?.peers.close()
    account?.folders.close()
    account?.shared.close()
  }

  /**
   * Hold a read of a file whose present version the account's devices hold and this device has not received yet: move
   * it to the front of the download queue and wait until it is here, up to `readWaitMs` for a file that is missing and
   * up to `staleWaitMs` for a newer version of one that is here. Any other read proceeds at once, and so does one whose
   * folder has no connected device to receive the file from.
   * @param path - the absolute path about to be read.
   * @param signal - cancels the wait with the tool call.
   */
  async beforeRead(path: string, signal: AbortSignal | undefined): Promise<void> {
    const folder = this.folderOf(path)
    if (folder === undefined) return
    const { fileSync } = this.ctx
    const here = existsSync(path)
    if (here && !this.behind(folder.id)) return
    if (!await fileSync.prioritize(folder.id, folder.relative)) return
    if (!await fileSync.reachable(folder.id)) return
    const deadline = Date.now() + (here ? this.options.staleWaitMs : this.options.readWaitMs)
    const arrived = async (): Promise<boolean> => here ? !await fileSync.prioritize(folder.id, folder.relative) : existsSync(path)
    while (!await arrived() && Date.now() < deadline && signal?.aborted !== true) {
      await delay(this.options.readPollMs, undefined, signal === undefined ? {} : { signal }).catch(() => undefined)
    }
  }

  /**
   * Scan a file the agent just read or wrote in a shared folder, gathered with others for `scanDelayMs`, so its change
   * reaches the peers without waiting for the filesystem watcher.
   * @param path - the absolute path that was touched.
   */
  touched(path: string): void {
    const folder = this.folderOf(path)
    if (folder === undefined) return
    const pending = this.pendingScans.get(folder.id)
    if (pending !== undefined) {
      pending.add(folder.relative)
      return
    }
    this.pendingScans.set(folder.id, new Set([folder.relative]))
    setTimeout(() => {
      const paths = [...this.pendingScans.get(folder.id) ?? []]
      this.pendingScans.delete(folder.id)
      this.ctx.fileSync.scan(folder.id, paths).catch((error: unknown) => {
        this.ctx.logger('workspace-file-sync').warn(`workspace-file-sync: scanning changed files failed: ${String(error)}`)
      })
    }, this.options.scanDelayMs)
  }

  /**
   * The shared folder of a session's workspace while its first download has not finished.
   * @param sessionId - the session the command runs in.
   * @returns the folder still arriving, or undefined when the session's files are here or not synced as a folder.
   */
  arriving(sessionId: SessionId): FileSyncFolderId | undefined {
    const placement = this.ctx.workspaceRegistry.placeSession(sessionId)
    if (placement.state !== 'filed') return undefined
    for (const [id, shared] of this.shared) {
      if (shared.bindings.has(placement.workspace.id) && !existsSync(this.completeMarker(id))) return id
    }
    return undefined
  }

  /**
   * Wait until a folder's first download finishes, up to `gateWaitMs`. A folder none of whose devices is connected
   * receives nothing, so it is not waited for.
   * @param id - a folder {@link arriving} named.
   * @param signal - cancels the wait with the command.
   * @returns whether the folder finished within the wait.
   */
  async untilArrived(id: FileSyncFolderId, signal: AbortSignal): Promise<boolean> {
    if (existsSync(this.completeMarker(id))) return true
    if (!await this.ctx.fileSync.reachable(this.transportOf(id))) return false
    const deadline = Date.now() + this.options.gateWaitMs
    while (!existsSync(this.completeMarker(id))) {
      if (Date.now() >= deadline || signal.aborted) return false
      await delay(this.options.readPollMs, undefined, { signal }).catch(() => undefined)
    }
    return true
  }

  /**
   * Wait until the shared folder a session works in holds the changes the account's devices have announced, up to
   * `staleWaitMs`. A folder none of whose devices is connected receives nothing, so it is not waited for, and what it
   * still needed when a wait ran out is not waited for again.
   * @param directory - the absolute directory the command runs in.
   * @param signal - cancels the wait with the command.
   * @returns false when changes a connected device holds are still missing.
   */
  async untilCurrent(directory: string | undefined, signal: AbortSignal): Promise<boolean> {
    const id = directory === undefined ? undefined : this.ctx.fileSync.folderAt(directory)?.id
    if (id === undefined || !this.behind(id)) return true
    if (!await this.ctx.fileSync.reachable(id)) return true
    const deadline = Date.now() + this.options.staleWaitMs
    while (this.behind(id)) {
      const needed = this.ctx.fileSync.status(id)?.needBytes ?? 0
      if (this.outwaited.get(id) === needed) return false
      if (Date.now() >= deadline || signal.aborted) {
        this.outwaited.set(id, needed)
        return false
      }
      await delay(this.options.readPollMs, undefined, { signal }).catch(() => undefined)
    }
    this.outwaited.delete(id)
    return true
  }

  /** Whether other devices announced changes of a folder that are not here, beyond files this device cannot store. */
  private behind(id: FileSyncFolderId): boolean {
    const status = this.ctx.fileSync.status(id)
    return status !== undefined && status.needFiles > status.failedFiles
  }

  /** The shared folder that contains a path, the account's Aeven folder included; undefined for a folder itself. */
  private folderOf(path: string): { id: FileSyncFolderId; relative: string } | undefined {
    const place = this.ctx.fileSync.folderAt(path)
    return place === undefined || place.relative === '' ? undefined : place
  }

  /** Close every open document and withdraw the file statuses this Consumer reported. */
  async dispose(): Promise<void> {
    for (const timer of this.carrying.values()) clearTimeout(timer)
    this.carrying.clear()
    for (const owner of [...this.accounts.keys()]) await this.reset(owner)
    for (const scope of [...this.projects.keys()]) await this.resetProject(scope)
    this.statuses.clear()
  }

  private account(owner: string): Promise<Account | undefined> {
    const existing = this.accounts.get(owner)
    if (existing !== undefined) return existing
    const status = this.ctx.sync.status(owner)
    const device = status.device
    if (status.state === 'disabled' || status.state === 'starting' || device === undefined) return Promise.resolve(undefined)
    const opening = this.open(owner, device).catch((error: unknown) => {
      this.accounts.delete(owner)
      this.ctx.logger('workspace-file-sync').warn(`workspace-file-sync: opening the account's documents failed: ${String(error)}`)
      return undefined
    })
    this.accounts.set(owner, opening)
    return opening
  }

  private async open(owner: string, device: DeviceId): Promise<Account> {
    const [peers, folders, shared, turns] = await Promise.all([
      this.ctx.sync.openDocument(owner, PEERS),
      this.ctx.sync.openDocument(owner, SYNCED_FOLDERS_DOCUMENT),
      this.ctx.sync.openDocument(owner, SHARED_WORKSPACES_DOCUMENT),
      this.ctx.sync.openDocument(owner, TURN_FILES_DOCUMENT),
    ])
    const account: Account = { device, peers, folders, shared, turns }
    this.attachTurns(owner, turns)
    const peer = await this.ctx.fileSync.peerId()
    const map = this.peerMap(account)
    if (map.get(device)?.peer !== peer) map.set(device, { peer })
    map.observe((_event: YMapEvent<SyncedPeer>, transaction: Transaction) => {
      if (!transaction.local) {
        void this.refreshPeers(owner).catch((error: unknown) => {
          this.ctx.logger('workspace-file-sync').warn(`workspace-file-sync: updating the account's file-sync peers failed: ${String(error)}`)
        })
      }
    })
    this.folderMap(account).observe((_event: YMapEvent<SyncedWorkspaceFiles>, transaction: Transaction) => {
      if (!transaction.local) void this.reconcile(owner)
    })
    // The account's Host that joins a project writes the link; this device's own write reconciles through the registry.
    this.sharedMap(account).observe(() => {
      // Only the account's open documents speak for it; a reset account's closed ones no longer do.
      void this.accounts.get(owner)?.then((current) => {
        if (current === account) this.indexLinks(owner, this.linkedScopes(account))
      })
      void this.reconcile(owner)
    })
    this.indexLinks(owner, this.linkedScopes(account))
    return account
  }

  /** The sync scopes of the shared projects an account links a workspace to. */
  private linkedScopes(account: Account): Set<string> {
    return new Set([...this.sharedMap(account).values()].flatMap(link => link.scope === undefined ? [] : [link.scope]))
  }

  /**
   * Record the shared projects an account links a workspace to, so a project's change reconciles only those accounts.
   * @param owner - the account.
   * @param scopes - the projects' sync scopes; empty for an account that is no longer open.
   */
  private indexLinks(owner: string, scopes: ReadonlySet<string>): void {
    for (const scope of this.scopesOf.get(owner) ?? []) {
      const owners = this.accountsOf.get(scope)
      owners?.delete(owner)
      if (owners?.size === 0) this.accountsOf.delete(scope)
    }
    if (scopes.size === 0) this.scopesOf.delete(owner)
    else this.scopesOf.set(owner, scopes)
    for (const scope of scopes) {
      const owners = this.accountsOf.get(scope) ?? new Set<string>()
      owners.add(owner)
      this.accountsOf.set(scope, owners)
    }
  }

  private sharedMap(account: Account): YMap<SharedWorkspace> {
    return account.shared.doc.getMap<SharedWorkspace>(SHARED_WORKSPACES_MAP)
  }

  /** A shared project's documents, opened once its scope holds the project key on this device. */
  private project(scope: string): Promise<Project | undefined> {
    const existing = this.projects.get(scope)
    if (existing !== undefined) return existing
    const status = this.ctx.sync.status(scope)
    if (status.state === 'disabled' || status.state === 'starting' || status.device === undefined) return Promise.resolve(undefined)
    const opening = this.openProject(scope).catch((error: unknown) => {
      this.projects.delete(scope)
      this.ctx.logger('workspace-file-sync').warn(`workspace-file-sync: opening a shared project's documents failed: ${String(error)}`)
      return undefined
    })
    this.projects.set(scope, opening)
    return opening
  }

  private async openProject(scope: string): Promise<Project> {
    const [peers, folders, members, turns] = await Promise.all([
      this.ctx.sync.openDocument(scope, PROJECT_PEERS_DOCUMENT),
      this.ctx.sync.openDocument(scope, SYNCED_FOLDERS_DOCUMENT),
      this.ctx.sync.openDocument(scope, PROJECT_MEMBERS_DOCUMENT),
      this.ctx.sync.openDocument(scope, TURN_FILES_DOCUMENT),
    ])
    const project: Project = { peers, folders, members, turns }
    this.attachTurns(scope, turns)
    const changed = (_event: unknown, transaction: Transaction): void => {
      if (!transaction.local) {
        void this.refreshProjectPeers(scope).then(() => this.projectChanged(scope)).catch((error: unknown) => {
          this.ctx.logger('workspace-file-sync').warn(`workspace-file-sync: updating a shared project's file-sync peers failed: ${String(error)}`)
        })
      }
    }
    peers.doc.getMap<ProjectPeer>(PROJECT_PEERS_MAP).observe(changed)
    members.doc.getMap<SharedProjectRole>(PROJECT_MEMBERS_MAP).observe(changed)
    folders.doc.getMap<SyncedWorkspaceFiles>(SYNCED_FOLDERS_MAP).observe(changed)
    return project
  }

  /**
   * Share a project's folders with exactly the devices of its current members, other than this one. A member the
   * project's members document no longer lists, such as one who left or was removed, receives nothing more.
   * @param scope - the project's sync scope.
   */
  private async refreshProjectPeers(scope: string): Promise<void> {
    const project = await this.projects.get(scope)
    if (project === undefined) return
    const members = project.members.doc.getMap<SharedProjectRole>(PROJECT_MEMBERS_MAP)
    const self = await this.ctx.fileSync.peerId()
    const peers = [...project.peers.doc.getMap<ProjectPeer>(PROJECT_PEERS_MAP).entries()]
      .filter(([peer, entry]) => peer !== self && members.has(entry.member))
      .map(([peer]) => brandString<FileSyncPeerId>(peer))
    await this.ctx.fileSync.setPeers(scope, peers)
  }

  /**
   * Sync one workspace of the account that is a shared project: publish this device's peer id in the project, share the
   * folder with the members' devices, and give a workspace that arrived from another device of the account a
   * directory here. Only the project's owner describes the folder, so every member syncs the owner's folder id; on a
   * Host serving many accounts, the workspaces of every member account here are bound to that one folder.
   * @param current - the folder each workspace syncs as after this pass, which this sets for this workspace.
   * @returns whether the project's documents are open here, so the workspace counts as present.
   */
  private async reconcileProject(
    owner: string, account: Account, workspace: Workspace, link: SharedWorkspace, power: { battery?: Promise<boolean> },
    current: Map<WorkspaceId, FileSyncFolderId>,
  ): Promise<boolean> {
    const { projectId, scope } = link
    // A member's workspace linked before any of its devices held the project key: it shares nothing until one joins.
    if (scope === undefined) {
      this.statuses.set(workspace.id, { state: 'waiting' })
      return true
    }
    // The members this Host syncs the project for, as the Aeven API lists them; a link names no project the account is not in.
    const members = this.ctx.sync.projectMembers(projectId)
    if (!members.has(owner)) return true
    const managed = this.options.managedRoot
    if (managed !== undefined && workspace.kind === 'folder' && await this.bindManagedProject(workspace, projectId, managed)) return true
    const project = await this.project(scope)
    if (project === undefined) return false
    const role = project.members.doc.getMap<SharedProjectRole>(PROJECT_MEMBERS_MAP).get(owner)
    const peer = await this.ctx.fileSync.peerId()
    const peers = project.peers.doc.getMap<ProjectPeer>(PROJECT_PEERS_MAP)
    if (peers.get(peer)?.member === undefined) peers.set(peer, { member: owner })
    await this.refreshProjectPeers(scope)
    const folders = project.folders.doc.getMap<SyncedWorkspaceFiles>(SYNCED_FOLDERS_MAP)
    const accountFolders = this.folderMap(account)
    let entry = folders.get(projectId)
    if (workspace.kind === 'folder' && workspace.path !== undefined) {
      // A Git work tree travels through Git sync, unless it already syncs as a folder, as one does where Git was
      // started later: the other members hold it without a `.git`, and Git sync leaves it to this.
      if (isWorkTree(workspace.path) && entry === undefined && !accountFolders.has(workspace.id)) return true
      if (entry === undefined) {
        if (role !== 'owner') {
          this.statuses.set(workspace.id, { state: 'waiting' })
          return true
        }
        // The folder keeps the id it synced with between the owner's devices, so their copies need no new download.
        const before = accountFolders.get(workspace.id)
        const { within: _, apart: __, ...described } = before ?? describe(workspace.path)
        entry = described
        if (before === undefined) await this.markComplete(brandString<FileSyncFolderId>(entry.folder))
        folders.set(projectId, entry)
        // The other member accounts on this Host bind their workspaces once the folder is described.
        for (const other of this.accountsOf.get(scope) ?? []) if (other !== owner) void this.reconcile(other)
      }
      if (role === 'owner' && await this.placeWithin(owner, workspace.path) !== undefined) {
        if (entry.keeper === undefined) {
          entry = { ...entry, keeper: account.device }
          folders.set(projectId, entry)
        } else if (entry.keeper !== account.device) {
          await rm(this.completeMarker(brandString<FileSyncFolderId>(entry.folder)), { force: true })
          this.statuses.set(workspace.id, { state: 'syncing', progress: 0 })
          await this.ctx.workspaceRegistry.bind(workspace.id, await placeWorkspace(workspace.title, undefined, this.options.root))
          return true
        }
      }
      if (accountFolders.has(workspace.id)) accountFolders.delete(workspace.id)
      const id = brandString<FileSyncFolderId>(entry.folder)
      current.set(workspace.id, id)
      // Each member account on a Host serving many accounts binds its own workspace to the project's one folder.
      const bound = this.shared.get(id)
      if (bound?.project?.projectId === projectId && bound.path === workspace.path) bound.bindings.set(workspace.id, owner)
      else this.shared.set(id, { bindings: new Map([[workspace.id, owner]]), path: workspace.path, project: { projectId, scope } })
      // Before the share, so a folder of an account that paused file sync starts paused.
      await this.projectPausedChanged(scope)
      // No workspace marker: each member's workspace has its own id, and the marker would travel between them.
      await this.ctx.fileSync.share({ id, owner: scope, path: workspace.path })
      await this.folderChanged(id)
    } else if (workspace.kind === 'remote' && entry !== undefined) {
      // Until the owner describes the project as a folder, it may be a repository, which Git sync clones only for a
      // workspace bound to no directory.
      if (managed === undefined) await this.place(owner, workspace, entry, power, false)
      else await this.bindManagedProject(workspace, projectId, managed)
    }
    return true
  }

  /**
   * On a Host serving many accounts, bind a member's workspace of a shared project to the Host's one copy of the
   * project, so every member account on the Host works in the same folder and the jail admits each member's commands
   * to it. While the copy is empty, the files of the workspace's current folder seed it, leaving that folder as it is;
   * an installed `node_modules` is left out, since a package install restores it, while a `node_modules` that is a
   * link, such as an app's link to the Host's shared app template, is copied as the same link, since no install
   * restores it. A Git work tree stays where it is.
   * @param workspace - the member's workspace.
   * @param projectId - the project.
   * @param managedRoot - the Host's managed root.
   * @returns whether the workspace was bound now, so this pass stops; the registry change runs the next one.
   */
  private async bindManagedProject(workspace: Workspace, projectId: string, managedRoot: string): Promise<boolean> {
    const current = workspace.kind === 'folder' ? workspace.path : undefined
    if (current !== undefined && isWorkTree(current)) return false
    const target = await realpath(await placeManagedProject(managedRoot, projectId))
    if (current === target) return false
    const previous = this.seeding.get(target) ?? Promise.resolve()
    // A seed that failed is the pass's own error; the next one queued for the folder still runs.
    const seed = previous.catch(() => undefined).then(async () => {
      if (current !== undefined) await this.seedManagedProject(current, target)
    })
    this.seeding.set(target, seed)
    try {
      await seed
      this.statuses.set(workspace.id, { state: 'syncing', progress: 0 })
      await this.ctx.workspaceRegistry.bind(workspace.id, target)
    } finally {
      if (this.seeding.get(target) === seed) this.seeding.delete(target)
    }
    return true
  }

  /**
   * Copy a workspace's files into the shared folder all members' workspaces bind to, when it holds none yet. The copy is
   * staged beside the folder and each top-level entry moves in whole, so the folder never holds a partial file tree; the
   * `.seeding` file beside it names the source while entries move, and a later pass finishes that seed from the source
   * it names, or from `current` once that source is gone.
   * @param current - the workspace's own folder.
   * @param target - the shared folder.
   */
  private async seedManagedProject(current: string, target: string): Promise<void> {
    const pending = target + '.seeding'
    const named = await readFile(pending, 'utf8').catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      return undefined
    })
    const metadata = new Set(['.stfolder', '.stignore', '.stversions', '.aeven-workspace', '.DS_Store'])
    if (named === undefined && (await readdir(target)).some(name => !metadata.has(name))) return
    const source = named !== undefined && named !== current && existsSync(named) ? named : current
    // A workspace that arrived here without files of its own has nothing to seed.
    if (!existsSync(source)) return
    const stage = await mkdtemp(target + '.stage-')
    try {
      await cp(source, stage, {
        recursive: true,
        verbatimSymlinks: true,
        filter: async path => path === source || (!metadata.has(basename(path))
          && (basename(path) !== 'node_modules' || (await lstat(path)).isSymbolicLink())),
      })
      await writeFile(pending, source)
      for (const name of await readdir(stage)) {
        const destination = join(target, name)
        if (!existsSync(destination)) await rename(join(stage, name), destination)
      }
      await rm(pending)
    } finally {
      await rm(stage, { recursive: true, force: true })
    }
  }

  private peerMap(account: Account): YMap<SyncedPeer> {
    return account.peers.doc.getMap<SyncedPeer>('peers')
  }

  private folderMap(account: Account): YMap<SyncedWorkspaceFiles> {
    return account.folders.doc.getMap<SyncedWorkspaceFiles>(SYNCED_FOLDERS_MAP)
  }

  private reconcile(owner: string): Promise<void> {
    // A burst of changes runs one pass after the current one, not one pass per change.
    const waiting = this.queued.get(owner)
    if (waiting !== undefined) return waiting
    const pass = (this.passes.get(owner) ?? Promise.resolve()).then(() => {
      this.queued.delete(owner)
      return this.reconcileNow(owner)
    }).catch((error: unknown) => {
      this.ctx.logger('workspace-file-sync').warn(`workspace-file-sync: reconciling workspace files failed: ${String(error)}`)
    })
    this.queued.set(owner, pass)
    this.passes.set(owner, pass)
    return pass
  }

  /**
   * Share each folder workspace of the account, publish a descriptor for one that has none, and give a workspace
   * that arrived from another device a directory here when its files fit the disk budget. A folder whose workspace
   * left this device stops syncing; its files stay.
   */
  private async reconcileNow(owner: string): Promise<void> {
    const account = await this.accounts.get(owner)
    if (account === undefined) return
    const registry = this.ctx.workspaceRegistry
    const workspaces = byRecentUse(registry.list().filter(workspace => workspace.owner === owner && !workspace.isBuiltIn))
    const power: { battery?: Promise<boolean> } = {}
    const present = new Set<WorkspaceId>()
    // The folder each workspace syncs as after this pass; one it synced as before, superseded since, stops.
    const current = new Map<WorkspaceId, FileSyncFolderId>()
    const links = this.sharedMap(account)
    for (const workspace of workspaces) {
      const link = links.get(workspace.id)
      try {
        const kept = link === undefined
          ? await this.reconcileFolder(owner, account, workspace, power, current)
          : await this.reconcileProject(owner, account, workspace, link, power, current)
        if (kept) present.add(workspace.id)
      } catch (error) {
        // One folder that cannot sync, such as one on a disconnected drive, stops neither the others nor its own
        // sharing: the next pass tries it again.
        present.add(workspace.id)
        this.statuses.set(workspace.id, { state: 'failed', reason: 'folder' })
        this.ctx.logger('workspace-file-sync').warn(`workspace-file-sync: syncing workspace ${workspace.id} failed: ${String(error)}`)
      }
    }
    for (const [id, shared] of this.shared) {
      for (const [workspace, bound] of shared.bindings) {
        if (bound !== owner) continue
        const syncsAs = current.get(workspace)
        if (!present.has(workspace) || (syncsAs !== undefined && syncsAs !== id)) shared.bindings.delete(workspace)
      }
      // A folder another account's workspace is still bound to keeps syncing for that account.
      if (shared.bindings.size > 0) continue
      this.shared.delete(id)
      await this.ctx.fileSync.unshare(id)
      await rm(this.completeMarker(id), { force: true })
      await rm(`${this.completeMarker(id)}.within`, { force: true })
      this.stopCarrying(id)
    }
    // Another account's workspaces keep their statuses; a deleted workspace's status goes with it.
    this.statuses.retain((id) => {
      const workspace = registry.get(id)
      return present.has(id) || (workspace !== undefined && workspace.owner !== owner)
    })
  }

  /**
   * Sync one workspace of the account's own: share its folder, described when nothing describes it yet, or give one
   * that arrived from another device a directory here.
   * @param owner - the account.
   * @param account - its documents.
   * @param workspace - the workspace.
   * @param power - the battery reading shared by one pass.
   * @param current - receives the folder the workspace syncs as.
   * @returns whether the workspace syncs as a folder.
   */
  private async reconcileFolder(
    owner: string, account: Account, workspace: Workspace, power: { battery?: Promise<boolean> },
    current: Map<WorkspaceId, FileSyncFolderId>,
  ): Promise<boolean> {
    const folders = this.folderMap(account)
    const entry = folders.get(workspace.id)
    if (workspace.kind === 'remote' && entry !== undefined) {
      await this.place(owner, workspace, entry, power, true)
      return true
    }
    if (workspace.kind !== 'folder' || workspace.path === undefined) return false
    // A Git work tree travels through Git. A folder that became one keeps syncing as a folder: the account's other
    // devices hold it without a `.git`, and Git sync leaves every folder described here to this.
    if (entry === undefined && isWorkTree(workspace.path)) return false
    if (entry === undefined && this.described.has(workspace.id)) return true
    this.described.add(workspace.id)
    const within = await this.placeWithin(owner, workspace.path)
    let files = entry ?? { ...describe(workspace.path), ...within === undefined ? {} : { within } }
    if (files.within !== undefined && files.within !== within) {
      const moved = await this.followWithin(owner, workspace, files, files.within, within)
      if (moved === undefined) return true
      files = moved
    }
    const id = brandString<FileSyncFolderId>(files.folder)
    // The device that describes a folder holds it completely by definition.
    if (entry === undefined) await this.markComplete(id)
    if (files !== entry) folders.set(workspace.id, files)
    current.set(workspace.id, id)
    if (files.within !== undefined) {
      this.shared.set(id, { bindings: new Map([[workspace.id, owner]]), path: workspace.path, carried: true })
      await this.settlePlace(id, files.within)
      // Elsewhere the marker arrives with the files and so says that they did; one written here would say it too early.
      if (existsSync(this.completeMarker(id))) await writeMarker(workspace.path, workspace.id)
      await this.ctx.fileSync.unshare(id)
      await this.folderChanged(id)
      return true
    }
    this.shared.set(id, { bindings: new Map([[workspace.id, owner]]), path: workspace.path })
    // The marker travels with the files and lets another device recognize a copy it already holds.
    await writeMarker(workspace.path, workspace.id)
    await this.ctx.fileSync.share({ id, owner, path: workspace.path })
    await this.folderChanged(id)
    return true
  }

  /**
   * Settle a workspace whose directory here is not the place in the Aeven folder its descriptor names: it moves there
   * when its files are there, or when this is a managed Host, which kept a copy of its own. Otherwise its directory was
   * moved on this device, and the descriptor follows it.
   * @param named - the place the descriptor names.
   * @param within - the directory's own place in the Aeven folder, or undefined outside it.
   * @returns the descriptor that fits the directory here, or undefined while the workspace moves, waits for its files,
   *   or this device has no Aeven folder of the account.
   */
  private async followWithin(
    owner: string, workspace: Workspace, files: SyncedWorkspaceFiles, named: string, within: string | undefined,
  ): Promise<SyncedWorkspaceFiles | undefined> {
    const folder = await this.accountFolder(owner)
    if (folder === undefined) {
      // This device says nothing about where the files are, so the other devices' place stands.
      this.folderless.add(owner)
      this.statuses.set(workspace.id, { state: 'failed', reason: 'folder' })
      return undefined
    }
    const id = brandString<FileSyncFolderId>(files.folder)
    const target = await this.placeIn(folder, named)
    const held = target !== undefined && await namesWorkspace(target, workspace.id)
    if (target !== undefined && (this.options.managedRoot !== undefined || held)) {
      if (!held) await rm(this.completeMarker(id), { force: true })
      await mkdir(target, { recursive: true })
      await this.ctx.workspaceRegistry.bind(workspace.id, target)
      return undefined
    }
    // The descriptor travels faster than files: a place this device never had the workspace at is another device's move.
    if (target !== undefined && await this.settledPlace(id) !== named) {
      this.statuses.set(workspace.id, { state: 'waiting' })
      return undefined
    }
    const status = this.ctx.fileSync.status(this.ctx.fileSync.folderAt(folder)?.id ?? brandString<FileSyncFolderId>(''))
    if (status?.state !== 'idle' || status.needFiles > status.failedFiles) {
      this.statuses.set(workspace.id, { state: 'waiting' })
      return undefined
    }
    const { within: _, ...rest } = files
    return within === undefined ? { ...rest, apart: true } : { ...rest, within }
  }

  /**
   * Give a workspace that arrived from another device a directory here when its files fit the disk budget. A managed
   * Host takes every folder unasked, so its files are here while the account's desktops are off.
   * @param owner - the account.
   * @param workspace - the arriving workspace.
   * @param entry - its folder's descriptor.
   * @param power - the battery reading shared by one pass.
   * @param marked - whether a copy this device already holds may be found by its workspace marker.
   */
  private async place(
    owner: string, workspace: Workspace, entry: SyncedWorkspaceFiles, power: { battery?: Promise<boolean> }, marked: boolean,
  ): Promise<void> {
    const registry = this.ctx.workspaceRegistry
    const managed = this.options.managedRoot
    if (registry.filesPaused(owner)) {
      this.statuses.set(workspace.id, { state: 'stopped' })
      return
    }
    if (entry.within !== undefined) {
      const folder = await this.accountFolder(owner)
      const directory = folder === undefined ? undefined : await this.placeIn(folder, entry.within)
      // Another account of this device may own its Aeven folder; the files then never come here.
      if (directory === undefined) {
        if (folder === undefined) this.folderless.add(owner)
        this.statuses.set(workspace.id, { state: 'failed', reason: 'folder' })
        return
      }
      this.statuses.set(workspace.id, { state: 'syncing', progress: 0 })
      await mkdir(directory, { recursive: true })
      await registry.bind(workspace.id, directory)
      return
    }
    if (managed !== undefined) {
      if (!await fitsDisk(managed, entry.bytes, this.options.minFreeDiskRatio, this.options.maxFreeDiskBytes)) {
        this.statuses.set(workspace.id, { state: 'failed', reason: 'disk' })
        return
      }
      this.statuses.set(workspace.id, { state: 'syncing', progress: 0 })
      await registry.bind(workspace.id, await placeManagedWorkspace(managed, owner, workspace.id))
      return
    }
    // A copy this device already holds is bound in place; the transport then exchanges only the differences.
    const held = marked ? await markedDirectory(workspace.id, workspace.title, entry.hint, this.options.root) : undefined
    if (held !== undefined) {
      await registry.bind(workspace.id, held)
      return
    }
    if (!await this.fits(entry.bytes)) {
      this.statuses.set(workspace.id, { state: 'failed', reason: 'disk' })
      return
    }
    if (entry.bytes > this.options.batteryDeferBytes && await (power.battery ??= this.onBattery())) {
      this.statuses.set(workspace.id, { state: 'paused' })
      return
    }
    // Binding commits a registry change, whose `workspace/changed` runs the pass that shares the folder.
    this.statuses.set(workspace.id, { state: 'syncing', progress: 0 })
    const hinted = entry.hint === undefined ? undefined : hintedDirectory(entry.hint)
    // The Aeven folder would carry a shared project's files between the member's devices a second time.
    const hint = !marked && hinted !== undefined && await this.placeWithin(owner, hinted) !== undefined ? undefined : entry.hint
    await registry.bind(workspace.id, await placeWorkspace(workspace.title, hint, this.options.root))
  }

  /**
   * Whether this device has held the folder completely: once its status shows every file the account's devices
   * agree on and at least as many files as the descriptor recorded, a marker keeps the answer across restarts.
   * Before the device reaches a peer it agrees with itself on an empty folder, which only a descriptor the device
   * holding the folder counted rules out; until that device counts it, the folder is not complete here.
   */
  private async complete(id: FileSyncFolderId, status: FileSyncFolderStatus, entry: SyncedWorkspaceFiles): Promise<boolean> {
    if (existsSync(this.completeMarker(id))) return true
    if (entry.counted !== true) return false
    if (status.state !== 'idle' || status.needFiles > status.failedFiles || status.globalFiles < entry.files) return false
    await this.markComplete(id)
    return true
  }

  private async markComplete(id: FileSyncFolderId): Promise<void> {
    await mkdir(this.options.completeDirectory, { recursive: true })
    await writeFile(this.completeMarker(id), '')
  }

  private completeMarker(id: FileSyncFolderId): string {
    return join(this.options.completeDirectory, id)
  }

  /**
   * The conflicts of a workspace this Consumer syncs, with both versions' text where they are small text files.
   * @param workspace - the workspace.
   * @returns its conflicts, or undefined for a workspace this Consumer does not sync as a folder.
   */
  async conflicts(workspace: WorkspaceId): Promise<WorkspaceConflict[] | undefined> {
    const found = this.sharedOf(workspace)
    if (found === undefined) return undefined
    const [id, shared] = found
    const listed = await this.conflictsIn(id, shared)
    // A managed Host reads no file an account's commands can write: a path component may lead into another account.
    if (this.options.managedRoot !== undefined) {
      return listed.map(conflict => ({ path: conflict.path, copy: conflict.copy, thisText: null, otherText: null }))
    }
    return mapConcurrent(listed, this.options.conflictReadConcurrency, async conflict => ({
      path: conflict.path,
      copy: conflict.copy,
      thisText: await this.text(join(shared.path, ...conflict.path.split('/'))),
      otherText: await this.text(join(shared.path, ...conflict.copy.split('/'))),
    }))
  }

  /**
   * Keep one version of a conflicting file in a workspace this Consumer syncs.
   * @param workspace - the workspace.
   * @param copy - the conflict's other version; a file has one per device whose change conflicted.
   * @param keep - which version stays.
   * @returns whether this Consumer syncs the workspace and the conflict is still there.
   * @throws {Error} on a managed Host whose command in the account's jail failed.
   */
  async resolve(workspace: WorkspaceId, copy: string, keep: WorkspaceConflictChoice): Promise<boolean> {
    const found = this.sharedOf(workspace)
    if (found === undefined) return false
    const [id, shared] = found
    const conflict = (await this.conflictsIn(id, shared)).find(candidate => candidate.copy === copy)
    if (conflict === undefined) return false
    if (this.options.managedRoot !== undefined) await this.resolveInJail(id, shared.path, conflict, keep)
    else {
      const prefix = this.prefixIn(shared)
      await this.ctx.fileSync.resolveConflict(
        this.transportOf(id), { path: prefix + conflict.path, copy: prefix + conflict.copy }, keep === 'this' ? 'file' : 'copy',
      )
    }
    this.conflictCounts.delete(id)
    await this.folderChanged(id)
    return true
  }

  /**
   * Keep one version of a conflicting file through a command in the account's jail, since a component of the path may
   * have become a link into another account's files.
   */
  private async resolveInJail(
    id: FileSyncFolderId, root: string, conflict: FileSyncConflict, keep: WorkspaceConflictChoice,
  ): Promise<void> {
    const sandbox = this.ctx.get('sandbox')
    const subprocess = this.ctx.get('subprocess')
    if (sandbox === undefined || subprocess === undefined) {
      throw new Error('resolving a conflict with managedRoot needs the sandbox and subprocess capabilities')
    }
    const argv = keep === 'other'
      ? ['mv', '-f', '--', `./${conflict.copy}`, `./${conflict.path}`]
      : ['rm', '-f', '--', `./${conflict.copy}`]
    const child = subprocess.spawn({
      argv: sandbox.confine(['/usr/bin/env', ...argv], { mode: 'workspace-write', workspaceRoot: root, additionalWritableRoots: [] }).argv,
      cwd: root,
      stdio: { stdin: 'ignore', stdout: { maxBytes: 4_096 }, stderr: { maxBytes: 4_096 } },
      graceMs: this.options.stopGraceMs,
    })
    const { exitCode, signal } = await child.done
    if (exitCode !== 0) {
      throw new Error(`keeping one version of a file exited ${String(exitCode ?? signal)}: ${child.collected.stderr?.readFrom(0).text.trim() ?? ''}`)
    }
    const prefix = this.prefixIn(this.shared.get(id))
    await this.ctx.fileSync.scan(this.transportOf(id), [prefix + conflict.path, prefix + conflict.copy])
  }

  /** A workspace's directory in the folder that carries it, ending in `/`; empty for a folder of its own. */
  private prefixIn(shared: Shared | undefined): string {
    const place = shared?.carried === true ? this.ctx.fileSync.folderAt(shared.path) : undefined
    return place === undefined || place.relative === '' ? '' : `${place.relative}/`
  }

  /** The conflicting files of a workspace, relative to its directory. */
  private async conflictsIn(id: FileSyncFolderId, shared: Shared | undefined): Promise<FileSyncConflict[]> {
    const prefix = this.prefixIn(shared)
    if (prefix === '') return await this.ctx.fileSync.conflicts(id)
    const listed = await this.ctx.fileSync.conflicts(this.transportOf(id), prefix.slice(0, -1))
    return listed.map(({ path, copy }) => ({ path: path.slice(prefix.length), copy: copy.slice(prefix.length) }))
  }

  private sharedOf(workspace: WorkspaceId): [FileSyncFolderId, Shared] | undefined {
    for (const entry of this.shared) {
      if (entry[1].bindings.has(workspace)) return entry
    }
    return undefined
  }

  /**
   * A folder's count of conflicting files, listed again at most every `conflictScanMs`. A listing that fails keeps the
   * last count, none before the first listing, and is tried again at the next change.
   */
  private async conflictCount(id: FileSyncFolderId): Promise<number> {
    const last = this.conflictCounts.get(id)
    if (last !== undefined && Date.now() - last.at < this.options.conflictScanMs) return last.count
    let count: number
    try {
      count = (await this.conflictsIn(id, this.shared.get(id))).length
    } catch (error) {
      this.ctx.logger('workspace-file-sync').warn(`workspace-file-sync: listing the conflicts of ${id} failed: ${String(error)}`)
      return last?.count ?? 0
    }
    this.conflictCounts.set(id, { count, at: Date.now() })
    return count
  }

  /** A file's text when it is small and has no NUL byte; otherwise null, so the two versions are not compared as text. */
  private async text(path: string): Promise<string | null> {
    const info = await stat(path).catch(() => undefined)
    if (info?.isFile() !== true || info.size > this.options.conflictTextMaxBytes) return null
    const bytes = await readFile(path)
    return bytes.includes(0) ? null : bytes.toString('utf8')
  }

  /**
   * Whether this computer runs on battery, through the subprocess capability when it is mounted.
   * @returns true only when the platform reports battery power.
   */
  onBattery(): Promise<boolean> {
    return onBatteryPower(this.ctx)
  }

  /** Whether downloading this many bytes leaves the required share of the disk free. */
  private fits(bytes: number): Promise<boolean> {
    return fitsDisk(this.options.root, bytes, this.options.minFreeDiskRatio, this.options.maxFreeDiskBytes)
  }
}

/** A new descriptor for a folder workspace this device opened, under a random folder id, not counted yet. */
function describe(path: string): SyncedWorkspaceFiles {
  const hint = locationHint(path)
  return { folder: randomUUID(), bytes: 0, files: 0, ...hint === undefined ? {} : { hint } }
}

/**
 * A shared folder's status as its workspace's file status: nothing while the folder is complete and current, the
 * download progress against the larger of the agreed size and the descriptor's size before it first completes, and the
 * share of the folder's bytes already here while later changes arrive.
 */
function folderFileStatus(
  status: FileSyncFolderStatus,
  entry: SyncedWorkspaceFiles,
  complete: boolean,
): WorkspaceFileStatus | undefined {
  if (status.state === 'error') return { state: 'failed', reason: 'folder' }
  // Files this device cannot store stay needed forever; the rest decides whether the folder is current.
  const need = Math.max(0, status.needFiles - status.failedFiles)
  // Idle while files are missing: no device that holds them is reachable.
  if (status.state === 'idle' && (need > 0 || !complete)) return { state: 'waiting' }
  if (complete && (need > 0 || status.state === 'syncing')) return status.globalBytes > 0
    ? { state: 'syncing', progress: fraction(status.globalBytes - status.needBytes, status.globalBytes) }
    : { state: 'syncing' }
  if (complete) return status.failedFiles > 0 ? { state: 'failed', reason: 'unstorable', count: status.failedFiles } : undefined
  const total = Math.max(status.globalBytes, entry.bytes)
  if (total === 0) return { state: 'syncing' }
  return { state: 'syncing', progress: fraction(status.globalBytes - status.needBytes, total) }
}

/**
 * The share of `total` that `done` is, from 0 to 1, in whole percents: a status changes, and reaches the windows that
 * show it, at most once per percent of a sync.
 */
function fraction(done: number, total: number): number {
  return Math.floor(Math.min(1, Math.max(0, done / total)) * 100) / 100
}

/**
 * A descriptor's place in the Aeven folder as a directory here; another device wrote it, so it is checked.
 * @returns the directory, or undefined for a place that would leave the folder.
 */
function directoryWithin(folder: string, within: string): string | undefined {
  const names = within.split('/')
  return names.some(name => name === '' || name.startsWith('.') || /[\\:\u0000]/u.test(name)) ? undefined : join(folder, ...names)
}

/** Whether a directory is the top of a Git work tree. */
function isWorkTree(path: string): boolean {
  return existsSync(join(path, '.git'))
}
