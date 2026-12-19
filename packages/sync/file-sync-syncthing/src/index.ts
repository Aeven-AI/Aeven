/**
 * Syncthing Service Provider for file sync. One Syncthing process per Host, supervised through the subprocess
 * capability with its home under `$AVN_HOME/file-sync/syncthing`, keeps every shared folder in sync with the peers
 * each account lists. The provider configures it only through its loopback REST API under a random key, turns off
 * usage and crash reporting and automatic upgrades, and restarts it with backoff after it exits unexpectedly.
 * @module @aeven/file-sync-syncthing
 */
import { randomBytes } from 'node:crypto'
import { mkdir, readdir, realpath, rename, rm, stat } from 'node:fs/promises'
import { isAbsolute, join, relative as relativePath, sep } from 'node:path'
import { createServer } from 'node:net'
import { Context, Service } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import { z } from 'zod'
import { brandString } from '@aeven/brand'
import {
  conflictOriginal, type FileSyncConflict,
  FileSync, type FileSyncFolder, type FileSyncFolderId, type FileSyncFolderState, type FileSyncFolderStatus,
  type FileSyncMark, type FileSyncPeerId, type FileSyncPlace, type FileSyncVersion,
} from '@aeven/file-sync'
import { avnHomePath } from '@aeven/home-paths'
import { credentialRef } from '@aeven/credentials'
import type { SettingsScope } from '@aeven/settings'
import type {} from '@aeven/sync'
import type { SubprocessHandle } from '@aeven/subprocess'
import {
  folderSummarySchema, localChangesSchema, SyncthingRequestError, SyncthingRest, type FolderSummary, type SyncthingEvent,
} from './rest.ts'

/** Provider configuration. */
export interface Config {
  /** Syncthing executable, absolute or a bare name on `PATH`. */
  binary: string
  /** Syncthing's configuration and database directory. */
  home: string
  /** Addresses Syncthing accepts peer connections on, in its own syntax; `default` is TCP and QUIC on port 22000 plus relays. */
  listenAddresses: string[]
  /** Global discovery servers, in Syncthing's syntax; `default` is the public Syncthing pool. */
  discoveryServers: string[]
  /** Whether peers on the same local network find each other by broadcast. */
  localDiscovery: boolean
  /** Whether connections may go through relays when no direct connection succeeds. */
  relays: boolean
  /** Filesystem-watcher delay of shared folders, in seconds. */
  watcherDelayS: number
  /**
   * Longest Syncthing holds back a changed file while others in the folder change, in seconds. It does so for a file it
   * replaced a moment ago, whose change it reads as a removal; its own limit is a minute.
   */
  watcherTimeoutS: number
  /** Wait between learning of a peer's change and pulling it, in seconds; Syncthing's own default is 1. */
  pullerDelayS: number
  /** Full rescan interval of shared folders, in seconds; the watcher reports changes in between. */
  rescanIntervalS: number
  /** Interval between full scans of a folder nothing watches, because watching it would end another folder's watch, in seconds. */
  unwatchedRescanIntervalS: number
  /** Days a file replaced or deleted by a peer is kept in the folder's `.stversions`. */
  versionRetentionDays: number
  /**
   * Whether shared folders leave permission bits out of sync: files and folders a peer sends are created with this
   * device's defaults instead of the sender's mode. A Host whose folders other local users write through ACLs sets
   * it, since a sender's `0755` would narrow the ACL mask and lock those users out.
   */
  ignorePerms: boolean
  /** Ignore patterns, in Syncthing's syntax, written for every shared folder. */
  ignores: string[]
  /** Most changed files whose versions a mark lists; a mark of more names only this device's change count. */
  markFiles: number
  /** Longest the process may take to answer its REST API after it starts, in milliseconds. */
  startupTimeoutMs: number
  /** Longest one REST request may take, in milliseconds. */
  requestTimeoutMs: number
  /** Longest one event long poll waits for an event, in seconds. */
  eventsWaitS: number
  /** Time between asking the process to stop and killing it, in milliseconds. */
  stopGraceMs: number
  /** First wait before restarting a process that exited unexpectedly, doubling per consecutive failure, in milliseconds. */
  restartMs: number
  /** Longest wait between restarts; a process that ran this long resets the backoff, in milliseconds. */
  restartMaxMs: number
  /**
   * The file cloud's endpoint, such as `https://aeven.io/api/cloud/files`; empty keeps every folder peer to peer. The
   * cloud stores an encrypted copy, so a device receives a folder while no other device of its account is online.
   */
  cloudUrl: string
  /** Credential reference holding each account's Aeven access token, which registers this device with the cloud. */
  credentialRef: string
  /** Wait before registering with the file cloud again after its token was missing or the request failed, in milliseconds. */
  cloudRetryMs: number
}

/** Folder labels and device names the provider writes, so it recognizes its own entries in Syncthing's configuration. */
const LABEL_PREFIX = 'aeven:'

/** Where this device reaches an account's file cloud. */
interface FileCloud {
  peer: FileSyncPeerId
  addresses: string[]
}

/** The file cloud's answer to a device registration. */
const fileCloudSchema = z.object({ peer: z.string().min(1), addresses: z.array(z.string()) })

/** The user-editable settings of file sync: the patterns no folder syncs. */
const IGNORE_SETTINGS = Schema.object({
  /** Syncthing ignore patterns applied to every folder; the composition's `ignores` are the default. */
  ignores: Schema.array(Schema.string()).default([]),
})

/** Events that change a folder's status. */
const FOLDER_EVENTS = ['StateChanged', 'FolderSummary', 'FolderErrors', 'LocalIndexUpdated'] as const

/** How a folder notices changes of its files, in Syncthing's own configuration fields. */
interface FolderWatch {
  fsWatcherEnabled: boolean
  rescanIntervalS: number
}

/** Changed paths one scan request names, which keeps its URL short. */
const SCAN_BATCH = 100

/** Syncthing's folder states mapped to the capability's. */
function folderState(state: string): FileSyncFolderState {
  switch (state) {
    case 'idle':
      return 'idle'
    case 'scanning':
    case 'scan-waiting':
      return 'scanning'
    case 'error':
      return 'error'
    // `syncing`, `sync-waiting`, `sync-preparing`, `cleaning`, and states later Syncthing versions add are transfers.
    default:
      return 'syncing'
  }
}

function folderStatus(summary: FolderSummary): FileSyncFolderStatus {
  const state = folderState(summary.state)
  return {
    state,
    globalBytes: summary.globalBytes,
    globalFiles: summary.globalFiles,
    needBytes: summary.needBytes,
    needFiles: summary.needFiles,
    failedFiles: summary.pullErrors ?? 0,
    ...state === 'error' && summary.error !== undefined && summary.error !== '' ? { error: summary.error } : {},
  }
}

/** A free loopback port for the REST listener, released before Syncthing binds it. */
async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
  if (address === null || typeof address === 'string') throw new Error('syncthing: no loopback port was assigned')
  return address.port
}

/** The running process and the client bound to it. */
interface Running {
  handle: SubprocessHandle
  rest: SyncthingRest
  peer: FileSyncPeerId
  startedAt: number
}

/** Syncthing file sync provider. */
export default class SyncthingFileSync extends FileSync {
  static inject = ['subprocess']

  static Config: Schema<Config> = Schema.object({
    binary: Schema.string().required(),
    cloudUrl: Schema.string().default(''),
    credentialRef: Schema.string().default('AEVEN_TOKEN'),
    cloudRetryMs: Schema.natural().min(1_000).default(60_000),
    home: Schema.string().default(avnHomePath('file-sync', 'syncthing')),
    listenAddresses: Schema.array(Schema.string()).default(['default']),
    discoveryServers: Schema.array(Schema.string()).default(['default']),
    localDiscovery: Schema.boolean().default(true),
    relays: Schema.boolean().default(true),
    watcherDelayS: Schema.natural().min(1).default(1),
    watcherTimeoutS: Schema.natural().min(1).default(2),
    pullerDelayS: Schema.natural().default(0),
    rescanIntervalS: Schema.natural().min(60).default(3_600),
    unwatchedRescanIntervalS: Schema.natural().min(10).default(60),
    versionRetentionDays: Schema.natural().min(1).default(30),
    ignorePerms: Schema.boolean().default(false),
    ignores: Schema.array(Schema.string()).default([
      // `dist` and `build` are not listed: an app's last build travels with it, so a device that cannot run the
      // project, such as a Host without its packages, still shows the app.
      '.git', 'node_modules', '.venv', 'venv', '__pycache__', 'target', '.next', '.turbo', '.cache', '.npm', '.local',
      // A Host's managed copies of folder workspaces (`@aeven/working-directory`), whose files sync through the workspace.
      '.aeven-projects',
      '(?d).DS_Store', '(?d)Thumbs.db', '*.tmp',
    ]),
    markFiles: Schema.natural().default(100),
    startupTimeoutMs: Schema.natural().min(1_000).default(30_000),
    requestTimeoutMs: Schema.natural().min(1_000).default(15_000),
    eventsWaitS: Schema.natural().min(1).default(60),
    stopGraceMs: Schema.natural().min(100).default(10_000),
    restartMs: Schema.natural().min(100).default(1_000),
    restartMaxMs: Schema.natural().min(1_000).default(60_000),
  })

  private executable: string | undefined
  private running: Running | undefined
  /** Settles with the running process once it answers; replaced on every restart. */
  private ready: Promise<Running>
  private markReady!: (running: Running) => void
  private failReady!: (error: unknown) => void
  private disposed = false
  /** Whether the process was started; it starts once an account has a peer and a folder to share with it. */
  private started = false
  /** Each account's file cloud, once this device registered with it. */
  private readonly clouds = new Map<string, FileCloud>()
  /** Registrations with the file cloud in flight, so one account registers once at a time. */
  private readonly registering = new Map<string, Promise<void>>()
  /** Each account's next registration attempt after one that did not succeed. */
  private readonly cloudRetries = new Map<string, ReturnType<typeof setTimeout>>()
  /** Accounts whose folders are paused on this device. */
  private readonly pausedOwners = new Set<string>()
  /** The user's ignore patterns, absent while the composition mounts no `settings` service. */
  private ignoreSettings: SettingsScope<{ ignores: string[] }> | undefined
  /** This device's peer id, read from the key without running the process. */
  private identity: Promise<FileSyncPeerId> | undefined
  private failures = 0
  private restartTimer: NodeJS.Timeout | undefined
  /** Folders shared through {@link share}, by id. */
  private readonly folders = new Map<FileSyncFolderId, FileSyncFolder>()
  /** The operating system, whose file watching decides {@link watchOf}. */
  private readonly platform: NodeJS.Platform = process.platform
  /** Each shared folder's real directory, by which two folders are compared whatever path named them. */
  private readonly places = new Map<FileSyncFolderId, string>()
  /** How each folder notices changes of its files, as last configured. */
  private readonly watches = new Map<FileSyncFolderId, FolderWatch>()
  /** Folders an earlier run shared that this one found configured and has not shared. */
  private readonly left = new Set<FileSyncFolderId>()
  /** Folders {@link unshare} ended whose removal Syncthing has yet to take. */
  private readonly ended = new Set<FileSyncFolderId>()
  /** Each account's peers, as {@link setPeers} last listed them. */
  private readonly peers = new Map<string, readonly FileSyncPeerId[]>()
  private readonly statuses = new Map<FileSyncFolderId, FileSyncFolderStatus>()
  /** Serializes configuration writes so a restart's reapply and a caller's change never interleave. */
  private writes: Promise<void> = Promise.resolve()
  /**
   * Set when a configuration write failed, so the maps above may hold a change Syncthing never took: the next write
   * applies every peer and folder again first, and none is skipped as already applied.
   */
  private unapplied = false
  /** Whether {@link applyAll} looked at the folders an earlier run left configured. */
  private applied = false
  /** The write that applies everything again after a failed one, `restartMs` later. */
  private reapplyTimer: NodeJS.Timeout | undefined

  /**
   * @param ctx - context providing `subprocess`.
   * @param config - executable, directories, transport, and process budgets.
   */
  constructor(ctx: Context, private readonly config: Config) {
    super(ctx)
    this.ready = this.pendingReady()
  }

  /**
   * Resolve the executable and stop the process when the plugin is disposed. The process itself starts only once an
   * account has a peer, another of its devices or the file cloud, and a folder to share with it.
   */
  async [Service.init](): Promise<void> {
    this.executable = await this.ctx.subprocess.resolveExecutable(this.config.binary)
    this.ctx.effect(() => async () => {
      this.disposed = true
      clearTimeout(this.restartTimer)
      clearTimeout(this.reapplyTimer)
      for (const timer of this.cloudRetries.values()) clearTimeout(timer)
      this.cloudRetries.clear()
      const running = this.running
      this.running = undefined
      if (running !== undefined) {
        running.handle.terminate()
        await running.handle.waitForExit()
      }
    }, 'file-sync-syncthing: process')
    // The ignore patterns are the user's to change: one list for every folder, the same on every computer.
    this.ctx.inject(['settings'], (settingsCtx) => {
      const scope = settingsCtx.settings.register('file-sync', IGNORE_SETTINGS, { base: { ignores: this.config.ignores }, reach: 'account' })
      this.ignoreSettings = scope
      const stop = scope.watch(() => { this.ignoresChanged() })
      settingsCtx.effect(() => () => {
        stop()
        this.ignoreSettings = undefined
      }, 'file-sync-syncthing: ignore settings')
    })
    this.demand()
  }

  /** @inheritdoc */
  async setPaused(owner: string, paused: boolean): Promise<void> {
    if (!this.unapplied && this.pausedOwners.has(owner) === paused) return
    if (paused) this.pausedOwners.add(owner)
    else this.pausedOwners.delete(owner)
    await this.write(async (running) => {
      for (const folder of this.folders.values()) {
        if (folder.owner === owner) await this.applyFolder(running, folder)
      }
      await this.turnWatches(running, true)
    })
  }

  /** Apply every folder again, such as after the user changed the ignore patterns. */
  /**
   * Apply changed ignore patterns to every folder. A Syncthing that refuses them is reported, and the next change or
   * restart applies them again.
   */
  private ignoresChanged(): void {
    void this.reapplyFolders().catch((error: unknown) => {
      this.ctx.logger('file-sync').warn(`file-sync: applying the changed ignore patterns failed: ${String(error)}`)
    })
  }

  private async reapplyFolders(): Promise<void> {
    await this.write(async (running) => {
      for (const folder of this.folders.values()) await this.applyFolder(running, folder)
    })
  }

  /** @inheritdoc */
  peerId(): Promise<FileSyncPeerId> {
    this.identity ??= this.readIdentity().catch((error: unknown) => {
      this.identity = undefined
      throw error
    })
    return this.identity
  }

  /** @inheritdoc */
  async setPeers(owner: string, peers: readonly FileSyncPeerId[]): Promise<void> {
    this.registerCloud(owner)
    const listed = [...new Set(peers)].sort()
    if (!this.unapplied && JSON.stringify(this.peers.get(owner)) === JSON.stringify(listed)) return
    this.peers.set(owner, listed)
    this.demand()
    await this.write(async (running) => {
      await this.applyDevices(running)
      for (const folder of this.folders.values()) {
        if (folder.owner === owner) await this.applyFolder(running, folder)
      }
    })
  }

  /** @inheritdoc */
  async connected(peer: FileSyncPeerId): Promise<boolean> {
    return (await this.connectedDevices()).has(peer)
  }

  /** @inheritdoc */
  async reachable(id: FileSyncFolderId): Promise<boolean> {
    const folder = this.folders.get(id)
    const running = this.running
    if (folder === undefined || running === undefined) return false
    const connected = await this.connectedDevices()
    return this.folderDevices(running, folder).some(device => connected.has(device))
  }

  /** The devices holding a connection to the running process; none while it is not running. */
  private async connectedDevices(): Promise<Set<string>> {
    const running = this.running
    if (running === undefined) return new Set()
    try {
      return await running.rest.connectedDevices()
    } catch (error) {
      // A process that stopped or restarts answers no request, and holds no connection either.
      if (error instanceof SyncthingRequestError) return new Set()
      throw error
    }
  }

  /** The other devices a folder travels to: its account's peers, or the subset it names, and the file cloud. */
  private folderDevices(running: Running, folder: FileSyncFolder): string[] {
    const only = folder.peers === undefined ? undefined : new Set(folder.peers)
    const peers = (this.peers.get(folder.owner) ?? []).filter(peer => peer !== running.peer && (only?.has(peer) ?? true))
    const cloud = folder.peers === undefined ? this.clouds.get(folder.owner) : undefined
    return [...peers, ...cloud === undefined ? [] : [cloud.peer]]
  }

  /** @inheritdoc */
  async share(folder: FileSyncFolder): Promise<void> {
    const known = this.folders.get(folder.id)
    if (!this.unapplied && known?.path === folder.path && known.owner === folder.owner
      && known.derived === folder.derived && known.exact === folder.exact
      && samePeers(known.peers, folder.peers)) return
    this.folders.set(folder.id, { ...folder, ...folder.peers === undefined ? {} : { peers: [...folder.peers] } })
    this.ended.delete(folder.id)
    this.left.delete(folder.id)
    await mkdir(folder.path, { recursive: true })
    this.places.set(folder.id, await realpath(folder.path))
    this.demand()
    await this.write(async (running) => {
      await this.startOverIfReplaced(running, folder)
      await this.applyFolder(running, folder)
      await this.refreshStatus(running, folder.id)
    })
    if (folder.derived === true) await this.dropConflictCopies(folder)
  }

  /** Remove the conflict copies in a folder whose files a Host makes again; a failure leaves them for the next start. */
  private async dropConflictCopies(folder: FileSyncFolder): Promise<void> {
    try {
      for (const { copy } of await this.conflicts(folder.id)) await rm(join(folder.path, ...copy.split('/')), { force: true })
    } catch (error) {
      this.ctx.logger('file-sync').warn(`file-sync: removing the conflict copies of ${folder.id} failed: ${String(error)}`)
    }
  }

  /** @inheritdoc */
  async unshare(id: FileSyncFolderId): Promise<void> {
    const known = this.folders.delete(id) || this.left.delete(id)
    // A folder whose removal failed is gone from the map already; applying everything again removes it. Until everything
    // was applied once, this one may still be configured from an earlier run.
    if (!known && !this.unapplied && this.applied) return
    this.statuses.delete(id)
    this.places.delete(id)
    this.watches.delete(id)
    if (known || !this.applied) this.ended.add(id)
    await this.write(async (running) => {
      if (this.ended.has(id)) await this.removeFolder(running, id)
      await this.turnWatches(running, true)
    })
    this.notifyFolder(id)
  }

  /** @inheritdoc */
  async scan(id: FileSyncFolderId, paths: readonly string[]): Promise<void> {
    if (!this.folders.has(id) || paths.length === 0) return
    await this.write(running => requestScan(running, id, paths))
  }

  /** @inheritdoc */
  folderAt(path: string): FileSyncPlace | undefined {
    let found: { folder: FileSyncFolder; relative: string } | undefined
    for (const folder of this.folders.values()) {
      const inside = relativePath(folder.path, path)
      if (inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) continue
      if (found === undefined || folder.path.length > found.folder.path.length) found = { folder, relative: inside.split(sep).join('/') }
    }
    return found === undefined ? undefined : { id: found.folder.id, owner: found.folder.owner, relative: found.relative }
  }

  /** @inheritdoc */
  async mark(id: FileSyncFolderId, paths: readonly string[], since: number): Promise<FileSyncMark | undefined> {
    const running = this.running
    if (!this.folders.has(id) || running === undefined) return undefined
    const whole = paths.length === 0 || paths.includes('')
    await this.write(async (current) => {
      const query = whole ? '' : paths.map(path => `&sub=${encodeURIComponent(path)}`).join('')
      await current.rest.request('POST', `/rest/db/scan?folder=${encodeURIComponent(id)}${query}`)
    })
    const [{ sequence = 0 }, changed] = await Promise.all([running.rest.folderStatus(id), running.rest.changedFiles(id, since)])
    const mark: FileSyncMark = { peer: running.peer, sequence }
    if (changed.size > this.config.markFiles) return mark
    const files: Record<string, FileSyncVersion> = {}
    for (const path of changed) {
      const local = (await running.rest.file(id, path))?.local
      if (local !== null && local !== undefined) files[path] = versionOf(local.version)
    }
    return { ...mark, files }
  }

  /** @inheritdoc */
  async holds(id: FileSyncFolderId, mark: FileSyncMark): Promise<boolean> {
    const running = this.running
    if (!this.folders.has(id) || running === undefined || mark.peer === running.peer) return true
    if (mark.files === undefined) {
      const status = await running.rest.folderStatus(id)
      return (status.remoteSequence?.[mark.peer] ?? 0) >= mark.sequence && status.needFiles <= (status.pullErrors ?? 0)
    }
    for (const [path, version] of Object.entries(mark.files)) {
      const here = versionOf((await running.rest.file(id, path))?.local?.version)
      if (Object.entries(version).some(([device, count]) => (here[device] ?? 0) < count)) return false
    }
    return true
  }

  /** @inheritdoc */
  async prioritize(id: FileSyncFolderId, path: string): Promise<boolean> {
    if (!this.folders.has(id) || !this.started) return false
    const running = await this.ready
    const file = `folder=${encodeURIComponent(id)}&file=${encodeURIComponent(path)}`
    let info: unknown
    try {
      info = await running.rest.request('GET', `/rest/db/file?${file}`)
    } catch (error) {
      // Syncthing answers 404 for a file no device of the folder holds.
      if (error instanceof SyncthingRequestError && error.status === 404) return false
      throw error
    }
    if (!wantedFromPeers(info)) return false
    await running.rest.request('POST', `/rest/db/prio?${file}`)
    return true
  }

  /** @inheritdoc */
  async conflicts(id: FileSyncFolderId, inside = ''): Promise<FileSyncConflict[]> {
    const folder = this.folders.get(id)
    if (folder === undefined) return []
    // A directory the ignore patterns name never syncs, so a copy in it is no conflict and its tree is not read.
    const skipped = new Set([...SYNCTHING_DIRECTORIES, ...HOST_DIRECTORIES, ...ignoredNames(this.ignoresOf(folder))])
    const conflicts: FileSyncConflict[] = []
    const pending = [inside]
    for (let directory = pending.pop(); directory !== undefined; directory = pending.pop()) {
      let entries
      try {
        entries = await readdir(join(folder.path, ...directory.split('/')), { withFileTypes: true })
      } catch (error) {
        // A directory removed during the listing holds no conflict; any other failure leaves the listing unknown.
        if (directory !== '' && (error as NodeJS.ErrnoException).code === 'ENOENT') continue
        throw error
      }
      for (const entry of entries) {
        const relative = directory === '' ? entry.name : `${directory}/${entry.name}`
        if (entry.isDirectory()) {
          if (!skipped.has(entry.name)) pending.push(relative)
          continue
        }
        const original = conflictOriginal(relative)
        if (original !== undefined) conflicts.push({ path: original, copy: relative })
      }
    }
    return conflicts
  }

  /** @inheritdoc */
  async resolveConflict(id: FileSyncFolderId, conflict: FileSyncConflict, keep: 'file' | 'copy'): Promise<void> {
    const folder = this.folders.get(id)
    // Both paths came from a listing of this folder; one that does not name a conflict copy here is refused.
    if (folder === undefined || conflictOriginal(conflict.copy) !== conflict.path) return
    const copy = join(folder.path, ...conflict.copy.split('/'))
    if (keep === 'copy') await rename(copy, join(folder.path, ...conflict.path.split('/')))
    else await rm(copy, { force: true })
    await this.scan(id, [conflict.path, conflict.copy])
  }

  /** @inheritdoc */
  status(id: FileSyncFolderId): FileSyncFolderStatus | undefined {
    return this.statuses.get(id)
  }

  /** Whether the plugin is still mounted; read through a call because awaits in between may dispose it. */
  private live(): boolean {
    return !this.disposed
  }

  private pendingReady(): Promise<Running> {
    const ready = new Promise<Running>((resolve, reject) => {
      this.markReady = resolve
      this.failReady = reject
    })
    // A start that fails before anyone asked must not surface as an unhandled rejection; callers await `ready`.
    ready.catch(() => {})
    return ready
  }

  /**
   * Start the process once some account has a peer and a folder to share with it. Before that, changes stay in the
   * folder and peer maps, which the start applies in full.
   */
  private demand(): void {
    if (this.started || this.disposed || this.executable === undefined) return
    const wanted = [...this.folders.values()].some(folder =>
      (folder.peers ?? this.peers.get(folder.owner) ?? []).length > 0 || (folder.peers === undefined && this.clouds.has(folder.owner)))
    if (!wanted) return
    this.started = true
    void this.start()
  }

  /** This device's peer id from its key, which `generate` creates once and keeps. */
  private async readIdentity(): Promise<FileSyncPeerId> {
    const executable = this.executable ?? await this.ctx.subprocess.resolveExecutable(this.config.binary)
    await this.generate(executable)
    const child = this.ctx.subprocess.spawn({
      argv: [executable, 'device-id', `--home=${this.config.home}`],
      cwd: this.config.home,
      stdio: { stdin: 'ignore', stdout: { maxBytes: 1_024 }, stderr: { maxBytes: 16_384 } },
      graceMs: this.config.stopGraceMs,
    })
    const outcome = await child.done
    const id = child.collected.stdout?.readFrom(0).text.trim() ?? ''
    if (outcome.exitCode !== 0 || id === '') throw new Error(`syncthing device-id exited with ${String(outcome.exitCode ?? outcome.signal)}`)
    return brandString<FileSyncPeerId>(id)
  }

  /** Create the key and configuration when absent; an existing one is kept. */
  private async generate(executable: string): Promise<void> {
    const home = this.config.home
    await mkdir(home, { recursive: true })
    const generate = this.ctx.subprocess.spawn({
      argv: [executable, 'generate', `--home=${home}`, '--no-port-probing'],
      cwd: home,
      stdio: { stdin: 'ignore', stdout: { maxBytes: 16_384 }, stderr: { maxBytes: 16_384 } },
      env: { STNODEFAULTFOLDER: '1', STNOUPGRADE: '1' },
      graceMs: this.config.stopGraceMs,
    })
    const generated = await generate.done
    if (generated.exitCode !== 0) {
      throw new Error(`syncthing generate exited with ${String(generated.exitCode ?? generated.signal)}: ${generate.collected.stderr?.readFrom(0).text ?? ''}`)
    }
  }

  /** Run one configuration change against the running process, after the changes queued before it. */
  private write(change: (running: Running) => Promise<void>): Promise<void> {
    // Before the process starts there is nothing to change; the start applies the maps in full.
    if (!this.started) return Promise.resolve()
    const next = this.writes.then(async () => {
      const running = await this.ready
      if (this.unapplied) await this.applyAll(running)
      await change(running)
    })
    this.writes = next.catch(() => {
      // The caller sees the failure; the change stays in the maps, which a later write applies in full.
      this.unapplied = true
      clearTimeout(this.reapplyTimer)
      if (!this.disposed) {
        this.reapplyTimer = setTimeout(() => {
          this.write(async () => {}).catch((error: unknown) => {
            this.ctx.logger('file-sync').warn(`file-sync: applying the Syncthing configuration again failed: ${String(error)}`)
          })
        }, this.config.restartMs)
      }
    })
    return next
  }

  private async start(): Promise<void> {
    if (this.disposed || this.executable === undefined) return
    let started: Running | undefined
    try {
      const running = await this.launch(this.executable)
      started = running
      if (!this.live()) {
        running.handle.terminate()
        return
      }
      this.running = running
      void running.handle.done.then(() => { this.exited(running) }, () => { this.exited(running) })
      await this.configure(running)
      // Syncthing buffers a kind of event from the first request for it on, so later marks list every change.
      await running.rest.changedFiles('', 0)
      this.markReady(running)
      void this.followEvents(running)
    } catch (error) {
      // The supervisor owns the retry, so a process left running by a failed configuration is stopped first.
      if (started !== undefined && this.running === started) {
        this.running = undefined
        started.handle.terminate()
      }
      this.ctx.logger('file-sync').warn(`file-sync: starting Syncthing failed: ${String(error)}`)
      this.failReady(error)
      this.ready = this.pendingReady()
      this.scheduleRestart()
    }
  }

  private async launch(executable: string): Promise<Running> {
    const home = this.config.home
    const env = { STNODEFAULTFOLDER: '1', STNOUPGRADE: '1' }
    const stdio = { stdin: 'ignore', stdout: { maxBytes: 16_384 }, stderr: { maxBytes: 16_384 } } as const
    // The identity read runs `generate`, which creates the key and configuration once; a second run could race it.
    await this.peerId()
    const port = await freePort()
    const apiKey = randomBytes(24).toString('base64url')
    const handle = this.ctx.subprocess.spawn({
      argv: [
        executable, 'serve', `--home=${home}`, '--no-browser', '--no-restart', '--no-upgrade',
        `--gui-address=http://127.0.0.1:${String(port)}`, `--gui-apikey=${apiKey}`, '--log-level=WARN',
      ],
      cwd: home, stdio, env, graceMs: this.config.stopGraceMs,
    })
    const rest = new SyncthingRest(`http://127.0.0.1:${String(port)}`, apiKey, this.config.requestTimeoutMs)
    const deadline = Date.now() + this.config.startupTimeoutMs
    const child = { exited: false }
    void handle.done.finally(() => { child.exited = true })
    while (!(await rest.healthy())) {
      if (child.exited) throw new Error(`syncthing exited during startup: ${handle.collected.stderr?.readFrom(0).text ?? ''}`)
      if (Date.now() > deadline) {
        handle.terminate()
        throw new Error('syncthing did not answer its REST API in time')
      }
      await new Promise((resolve) => { setTimeout(resolve, 50) })
    }
    return { handle, rest, peer: brandString<FileSyncPeerId>(await rest.deviceId()), startedAt: Date.now() }
  }

  /**
   * Apply the process options, then this run's peers and folders. Devices a previous run configured but no current
   * account lists are removed, so a device taken off the account while the Host was stopped is not trusted again;
   * folders nothing has shared yet in this run are paused ({@link applyAll}).
   */
  private async configure(running: Running): Promise<void> {
    await running.rest.request('PATCH', '/rest/config/options', {
      listenAddresses: this.config.listenAddresses,
      globalAnnounceServers: this.config.discoveryServers,
      globalAnnounceEnabled: this.config.discoveryServers.length > 0,
      localAnnounceEnabled: this.config.localDiscovery,
      relaysEnabled: this.config.relays,
      natEnabled: true,
      urAccepted: -1,
      crashReportingEnabled: false,
      autoUpgradeIntervalH: 0,
      startBrowser: false,
      setLowPriority: true,
    })
    // A changed listen address or discovery setting applies only after a restart. The options are stored, so the
    // process the supervisor starts next comes up with them and needs no further restart.
    const restart = await running.rest.request('GET', '/rest/config/restart-required')
    if (typeof restart === 'object' && restart !== null && 'requiresRestart' in restart && restart.requiresRestart === true) {
      await running.rest.request('POST', '/rest/system/restart')
      throw new Error('syncthing restarts to apply its options')
    }
    await this.separateWatches(running)
    await this.applyAll(running)
  }

  /**
   * Turn off the watch of every folder inside another watched one, as earlier versions configured both. Syncthing
   * already started both, and on macOS ending the inner watch ends the outer one, so it then restarts.
   */
  private async separateWatches(running: Running): Promise<void> {
    if (this.platform !== 'darwin') return
    const watching = (await running.rest.folders())
      .filter(folder => folder.label.startsWith(LABEL_PREFIX) && folder.fsWatcherEnabled && !folder.paused)
    const inner = watching.filter(folder => watching.some(outer => reports(outer.path, folder.path, [])))
    if (inner.length === 0) return
    for (const folder of inner) {
      await running.rest.request('PATCH', `/rest/config/folders/${encodeURIComponent(folder.id)}`, { fsWatcherEnabled: false })
    }
    await running.rest.request('POST', '/rest/system/restart')
    throw new Error('syncthing restarts so that no two folders watch the same files')
  }

  /**
   * Make Syncthing's devices and folders what the maps list. A folder an earlier run shared and this one has not yet
   * shared is paused instead of removed: Syncthing forgets a removed folder's file versions, so sharing it again would
   * turn every file either side changed meanwhile into a conflict, and the older change could win. Its Consumer
   * resumes it by sharing it. A folder that was unshared, or whose directory is gone, is removed.
   */
  private async applyAll(running: Running): Promise<void> {
    for (const folder of await running.rest.folders()) {
      const id = brandString<FileSyncFolderId>(folder.id)
      if (!folder.label.startsWith(LABEL_PREFIX) || this.folders.has(id)) continue
      if (this.ended.has(id) || !await directoryExists(folder.path)) await this.removeFolder(running, id)
      else {
        this.left.add(id)
        if (!folder.paused) await running.rest.request('PATCH', `/rest/config/folders/${encodeURIComponent(folder.id)}`, { paused: true })
      }
    }
    await this.applyDevices(running)
    for (const folder of this.folders.values()) {
      await this.startOverIfReplaced(running, folder)
      await this.applyFolder(running, folder)
      await this.refreshStatus(running, folder.id)
    }
    this.unapplied = false
    this.applied = true
    clearTimeout(this.reapplyTimer)
  }

  /**
   * Remove a configured folder that now has another directory, or whose directory was emptied or made again, so the
   * next configuration starts it over. Syncthing marks a directory once and refuses one without the mark, so the
   * folder would otherwise stay stopped for good. Nothing is deleted on either side: a folder that starts over has no
   * record of files to miss, and receives what it lacks.
   */
  private async startOverIfReplaced(running: Running, folder: FileSyncFolder): Promise<void> {
    const configured = (await running.rest.folders()).find(candidate => candidate.id === folder.id)
    if (configured === undefined) return
    const marked = await stat(join(folder.path, FOLDER_MARKER)).then(() => true, (error: unknown) => (error as NodeJS.ErrnoException).code !== 'ENOENT')
    if (configured.path === folder.path && (marked || !await directoryExists(folder.path))) return
    await running.rest.request('DELETE', `/rest/config/folders/${encodeURIComponent(folder.id)}`)
  }

  private async removeFolder(running: Running, id: FileSyncFolderId): Promise<void> {
    await running.rest.request('DELETE', `/rest/config/folders/${encodeURIComponent(id)}`).catch((error: unknown) => {
      // Not configured: there is nothing to remove.
      if (!(error instanceof SyncthingRequestError) || error.status !== 404) throw error
    })
    this.ended.delete(id)
  }

  /** Make the configured devices exactly this device plus every account's listed peers. */
  private async applyDevices(running: Running): Promise<void> {
    const wanted = new Set(this.allPeers(running))
    // The cloud only ever receives encrypted folders, so it is an untrusted device.
    const clouds = new Map([...this.clouds.values()].map(cloud => [cloud.peer, cloud.addresses]))
    for (const device of await running.rest.devices()) {
      const id = brandString<FileSyncPeerId>(device.deviceID)
      if (device.deviceID === running.peer || wanted.has(id) || clouds.has(id)) continue
      if (device.name.startsWith(LABEL_PREFIX)) await running.rest.request('DELETE', `/rest/config/devices/${encodeURIComponent(device.deviceID)}`)
    }
    for (const peer of wanted) {
      await running.rest.request('PUT', `/rest/config/devices/${encodeURIComponent(peer)}`, {
        deviceID: peer, name: `${LABEL_PREFIX}${peer.slice(0, 7)}`, addresses: ['dynamic'],
        autoAcceptFolders: false, introducer: false, untrusted: false,
      })
    }
    for (const [peer, addresses] of clouds) {
      await running.rest.request('PUT', `/rest/config/devices/${encodeURIComponent(peer)}`, {
        deviceID: peer, name: `${LABEL_PREFIX}cloud`, addresses, autoAcceptFolders: false, introducer: false, untrusted: true,
      })
    }
  }

  /**
   * Register this device with the file cloud for an account, which makes the cloud a peer of every workspace folder
   * of the account. A missing access token or a failed request is tried again after `cloudRetryMs`, until it succeeds.
   */
  private registerCloud(owner: string): void {
    if (this.config.cloudUrl === '' || this.disposed || this.clouds.has(owner) || this.registering.has(owner)) return
    clearTimeout(this.cloudRetries.get(owner))
    this.cloudRetries.delete(owner)
    const retry = (): void => {
      if (this.disposed) return
      this.cloudRetries.set(owner, setTimeout(() => {
        this.cloudRetries.delete(owner)
        this.registerCloud(owner)
      }, this.config.cloudRetryMs))
    }
    const run = this.requestCloud(owner)
      .then(async (cloud) => {
        if (this.disposed) return
        if (cloud === undefined) {
          retry()
          return
        }
        this.clouds.set(owner, cloud)
        this.demand()
        await this.write(async (running) => {
          await this.applyDevices(running)
          for (const folder of this.folders.values()) {
            if (folder.owner === owner) await this.applyFolder(running, folder)
          }
        })
      })
      .catch((error: unknown) => {
        this.ctx.logger('file-sync').warn(`file-sync: registering with the file cloud failed: ${String(error)}`)
        if (!this.clouds.has(owner)) retry()
      })
      .finally(() => { this.registering.delete(owner) })
    this.registering.set(owner, run)
  }

  private async requestCloud(owner: string): Promise<FileCloud | undefined> {
    const credentials = this.ctx.get('credentials')
    if (credentials === undefined) return undefined
    const token = (await credentials.resolve(credentialRef(this.config.credentialRef), owner).catch(() => undefined))?.value
    if (token === undefined) return undefined
    const response = await fetch(`${this.config.cloudUrl}/devices`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ peer: await this.peerId() }),
      signal: AbortSignal.timeout(this.config.requestTimeoutMs),
    })
    if (!response.ok) throw new Error(`the file cloud answered ${String(response.status)}`)
    const parsed = fileCloudSchema.safeParse(await response.json())
    if (!parsed.success) throw new Error('the file cloud answered an unexpected body')
    return { peer: brandString<FileSyncPeerId>(parsed.data.peer), addresses: parsed.data.addresses }
  }

  private allPeers(running: Running): FileSyncPeerId[] {
    return [...new Set([...this.peers.values()].flat())].filter(peer => peer !== running.peer)
  }

  /** The ignore patterns of one folder: none for a folder that carries exactly its files. */
  private ignoresOf(folder: FileSyncFolder): string[] {
    if (folder.exact === true) return []
    return [...HOST_DIRECTORIES, ...this.ignoreSettings?.get().ignores ?? this.config.ignores]
  }

  private placeOf(folder: FileSyncFolder): string {
    return this.places.get(folder.id) ?? folder.path
  }

  /** The outermost shared folder that reports the changes inside another one ({@link passOn}). */
  private around(folder: FileSyncFolder): FileSyncFolder | undefined {
    if (folder.exact === true) return undefined
    let found: FileSyncFolder | undefined
    for (const outer of this.folders.values()) {
      if (outer.exact === true || this.pausedOwners.has(outer.owner)) continue
      if (!reports(this.placeOf(outer), this.placeOf(folder), this.ignoresOf(outer))) continue
      if (found === undefined || this.placeOf(outer).length < this.placeOf(found).length) found = outer
    }
    return found
  }

  /**
   * Whether a folder watches its files itself, and how often all of it is scanned. On macOS Syncthing 2 stops noticing
   * changes in a folder and in another one inside it once the inner one's watch ends, as whenever its configuration
   * changes, and reports no error; so of the two only the outer one watches, and one whose files the outer one ignores
   * is scanned often instead. The Consumer of an `exact` folder scans it after each change.
   */
  private watchOf(folder: FileSyncFolder): FolderWatch {
    const { rescanIntervalS, unwatchedRescanIntervalS } = this.config
    if (folder.exact === true || this.around(folder) !== undefined) return { fsWatcherEnabled: false, rescanIntervalS }
    const inside = this.platform === 'darwin' && [...this.folders.values()]
      .some(outer => !this.pausedOwners.has(outer.owner) && outer.exact !== true && reports(this.placeOf(outer), this.placeOf(folder), []))
    return inside ? { fsWatcherEnabled: false, rescanIntervalS: unwatchedRescanIntervalS } : { fsWatcherEnabled: true, rescanIntervalS }
  }

  /**
   * Turn the watches of configured folders on or off, and set how often they are scanned, where the shared folders
   * around them changed.
   * @param enabled - whether to start watches as well: the inner folders' watches end before an outer one starts.
   */
  private async turnWatches(running: Running, enabled: boolean): Promise<void> {
    for (const folder of this.folders.values()) {
      const watch = this.watchOf(folder)
      const before = this.watches.get(folder.id)
      if (before === undefined || (!enabled && watch.fsWatcherEnabled)) continue
      if (before.fsWatcherEnabled === watch.fsWatcherEnabled && before.rescanIntervalS === watch.rescanIntervalS) continue
      await running.rest.request('PATCH', `/rest/config/folders/${encodeURIComponent(folder.id)}`, watch)
      this.watches.set(folder.id, watch)
    }
  }

  /**
   * Scan what changed in an outer folder in each folder inside it that does not watch its files itself. Beside the
   * write queue, which a burst of changes would hold up.
   */
  private async passOn(running: Running, id: FileSyncFolderId, changed: readonly string[]): Promise<void> {
    const outer = this.folders.get(id)
    if (outer === undefined) return
    for (const folder of this.folders.values()) {
      if (this.around(folder) !== outer) continue
      const prefix = `${relativePath(this.placeOf(outer), this.placeOf(folder)).split(sep).join('/')}/`
      const paths = changed.map(name => name.replaceAll('\\', '/')).filter(name => name.startsWith(prefix)).map(name => name.slice(prefix.length))
      for (let start = 0; start < paths.length; start += SCAN_BATCH) {
        await requestScan(running, folder.id, paths.slice(start, start + SCAN_BATCH))
      }
    }
  }

  /** Write one folder's configuration and ignore patterns, shared with this device and its account's peers. */
  private async applyFolder(running: Running, folder: FileSyncFolder): Promise<void> {
    const only = folder.peers === undefined ? undefined : new Set(folder.peers)
    const peers = (this.peers.get(folder.owner) ?? []).filter(peer => peer !== running.peer && (only?.has(peer) ?? true))
    // A workspace folder also travels, encrypted under a password only the account's devices derive, to the cloud.
    const cloud = folder.peers === undefined ? this.clouds.get(folder.owner) : undefined
    const sync = this.ctx.get('sync')
    const encrypted = cloud === undefined || sync === undefined
      ? []
      : [{ deviceID: cloud.peer, encryptionPassword: sync.secret(folder.owner, `file-sync/folder/${folder.id}`) }]
    // The folders inside this one stop watching before it starts to.
    await this.turnWatches(running, false)
    const watch = this.watchOf(folder)
    await running.rest.request('PUT', `/rest/config/folders/${encodeURIComponent(folder.id)}`, {
      id: folder.id,
      label: `${LABEL_PREFIX}${folder.id}`,
      path: folder.path,
      type: 'sendreceive',
      devices: [...[running.peer, ...peers].map(deviceID => ({ deviceID })), ...encrypted],
      ...watch,
      fsWatcherDelayS: this.config.watcherDelayS,
      fsWatcherTimeoutS: this.config.watcherTimeoutS,
      pullerDelayS: this.config.pullerDelayS,
      ignorePerms: this.config.ignorePerms,
      // What a conversation just wrote arrives before an older backlog that is still downloading.
      order: 'newestFirst',
      // Syncthing keeps this many conflict copies of a file; with none, the newer change replaces the other.
      ...folder.derived === true ? { maxConflicts: 0 } : {},
      versioning: {
        type: 'staggered',
        params: { maxAge: String(this.config.versionRetentionDays * 86_400), cleanInterval: '3600' },
      },
      paused: this.pausedOwners.has(folder.owner),
    })
    this.watches.set(folder.id, watch)
    await running.rest.request('POST', `/rest/db/ignores?folder=${encodeURIComponent(folder.id)}`, { ignore: this.ignoresOf(folder) })
  }

  private async refreshStatus(running: Running, id: FileSyncFolderId): Promise<void> {
    try {
      this.statuses.set(id, folderStatus(await running.rest.folderStatus(id)))
      this.notifyFolder(id)
    } catch (error) {
      // A folder Syncthing has not started yet has no status; the next event reports it.
      if (!(error instanceof SyncthingRequestError)) throw error
    }
  }

  /** Follow folder events while this process runs; a failed poll ends with the process or retries. */
  private async followEvents(running: Running): Promise<void> {
    let since = 0
    while (!this.disposed && this.running === running) {
      let events: SyncthingEvent[]
      try {
        events = await running.rest.events(since, FOLDER_EVENTS, this.config.eventsWaitS)
      } catch (error) {
        if (!this.live() || this.running !== running) return
        this.ctx.logger('file-sync').debug(`file-sync: reading Syncthing events failed: ${String(error)}`)
        await new Promise((resolve) => { setTimeout(resolve, this.config.restartMs) })
        continue
      }
      for (const event of events) {
        since = Math.max(since, event.id)
        await this.applyEvent(running, event)
      }
    }
  }

  private async applyEvent(running: Running, event: SyncthingEvent): Promise<void> {
    const data = event.data
    if (typeof data !== 'object' || data === null || !('folder' in data) || typeof data.folder !== 'string') return
    const id = brandString<FileSyncFolderId>(data.folder)
    if (!this.folders.has(id)) return
    if (event.type === 'FolderSummary' && 'summary' in data) {
      const parsed = folderSummarySchema.safeParse(data.summary)
      if (!parsed.success) return
      this.statuses.set(id, folderStatus(parsed.data))
      this.notifyFolder(id)
      return
    }
    if (event.type === 'LocalIndexUpdated') {
      const parsed = localChangesSchema.safeParse(data)
      if (!parsed.success) return
      // Not awaited: a scan answers once it is done, and later events wait for this one.
      void this.passOn(running, id, parsed.data.filenames).catch((error: unknown) => {
        this.ctx.logger('file-sync').warn(`file-sync: passing on changes inside ${id} failed: ${String(error)}`)
      })
      return
    }
    // A state change or error list carries no sizes; reading the summary keeps both consistent.
    await this.refreshStatus(running, id)
  }

  /** Restart a process that exited while the plugin is live, backing off after repeated failures. */
  private exited(running: Running): void {
    if (this.running !== running) return
    this.running = undefined
    this.ready = this.pendingReady()
    if (this.disposed) return
    if (Date.now() - running.startedAt >= this.config.restartMaxMs) this.failures = 0
    this.ctx.logger('file-sync').warn('file-sync: Syncthing exited; restarting')
    this.scheduleRestart()
  }

  private scheduleRestart(): void {
    if (this.disposed) return
    const delay = Math.min(this.config.restartMs * 2 ** this.failures, this.config.restartMaxMs)
    this.failures += 1
    clearTimeout(this.restartTimer)
    this.restartTimer = setTimeout(() => { void this.start() }, delay)
  }
}

/** Have Syncthing read the named paths of a folder again; answers once it has. */
async function requestScan(running: Running, id: FileSyncFolderId, paths: readonly string[]): Promise<void> {
  const query = paths.map(path => `&sub=${encodeURIComponent(path)}`).join('')
  await running.rest.request('POST', `/rest/db/scan?folder=${encodeURIComponent(id)}${query}`)
}

/** Whether a directory exists; one that cannot be read counts as existing, so its folder is kept. */
async function directoryExists(path: string): Promise<boolean> {
  return stat(path).then(entry => entry.isDirectory(), (error: unknown) => (error as NodeJS.ErrnoException).code !== 'ENOENT')
}

/**
 * Whether a watched folder reports the changes inside another directory: the directory lies in it, and not in one that
 * never syncs.
 */
function reports(outer: string, inner: string, ignores: readonly string[]): boolean {
  const inside = relativePath(outer, inner)
  if (inside === '' || inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) return false
  const skipped = new Set([...SYNCTHING_DIRECTORIES, ...ignoredNames(ignores)])
  return !inside.split(sep).some(name => skipped.has(name))
}

/** A version's change counter per device, from Syncthing's `<device>:<value>` entries. */
function versionOf(counters: readonly string[] | null | undefined): FileSyncVersion {
  return Object.fromEntries((counters ?? []).map((counter): [string, number] => {
    const at = counter.lastIndexOf(':')
    return [counter.slice(0, at), Number(counter.slice(at + 1))]
  }))
}

/** Whether two optional peer restrictions name the same peers. */
function samePeers(left: readonly FileSyncPeerId[] | undefined, right: readonly FileSyncPeerId[] | undefined): boolean {
  if (left === undefined || right === undefined) return left === right
  return JSON.stringify([...left].sort()) === JSON.stringify([...right].sort())
}

/**
 * Whether a `/rest/db/file` answer describes a file the folder's devices hold and this device lacks or holds older: the
 * global entry exists and is not deleted, and the local entry is missing, deleted, or of another version.
 */
function wantedFromPeers(info: unknown): boolean {
  if (typeof info !== 'object' || info === null || !('global' in info)) return false
  const global = info.global as { deleted?: boolean; version?: unknown } | null | undefined
  if (global === null || global === undefined || global.deleted === true) return false
  const local = 'local' in info ? info.local as { deleted?: boolean; version?: unknown } | null | undefined : undefined
  return local === null || local === undefined || local.deleted === true || JSON.stringify(local.version) !== JSON.stringify(global.version)
}

/** The directory Syncthing makes in a folder when it first takes it, and requires on every later start. */
const FOLDER_MARKER = '.stfolder'

/** Directories Syncthing keeps in every folder for itself, which never sync. */
const SYNCTHING_DIRECTORIES = ['.stversions', FOLDER_MARKER]

/**
 * Directories a Host keeps in an account's folder for itself, which never sync whatever the user's ignore patterns
 * say: `.aeven-cli` holds the hosted agent CLIs' homes (`@aeven/llm-claude-code`, `@aeven/llm-antigravity`), with
 * their sign-ins, sessions and browser profiles, written by the jailed CLI user and unreadable to Syncthing.
 */
const HOST_DIRECTORIES = ['.aeven-cli']

/**
 * The plain names among ignore patterns: a pattern without wildcards or path separators matches a file or directory
 * of that name at any depth. A negated pattern can bring back a path under an ignored directory, so with one the
 * patterns name none.
 * @param patterns - Syncthing ignore patterns.
 * @returns the names.
 */
function ignoredNames(patterns: readonly string[]): string[] {
  if (patterns.some(pattern => pattern.replace(/^(?:\(\?[di]\))+/u, '').startsWith('!'))) return []
  return patterns.map(pattern => pattern.replace(/^(?:\(\?[di]\))+/u, '')).filter(name => name !== '' && !/[*?[\]{}/\\!#]/u.test(name))
}
