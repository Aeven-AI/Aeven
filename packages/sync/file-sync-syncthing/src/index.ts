/**
 * Syncthing Service Provider for file sync. One Syncthing process per Host, supervised through the subprocess
 * capability with its home under `$AVN_HOME/file-sync/syncthing`, keeps every shared folder in sync with the peers
 * each account lists. The provider configures it only through its loopback REST API under a random key, turns off
 * usage and crash reporting and automatic upgrades, and restarts it with backoff after it exits unexpectedly.
 * @module @aeven/file-sync-syncthing
 */
import { randomBytes } from 'node:crypto'
import { mkdir, readdir, realpath, rename, rm, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative as relativePath, resolve as resolvePath, sep } from 'node:path'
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
  folderSummarySchema, localChangesSchema, SyncthingRequestError, SyncthingRest,
  type FolderConfig, type FolderSummary, type SyncthingEvent,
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
  /**
   * Time between asking the process to stop and killing it, in milliseconds. Syncthing can wait 10 s for a connection,
   * while an application that quits gives all its plugins 5 s together; a killed Syncthing keeps its database.
   */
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

/** Events the provider follows: those that change a folder's status or files, and those that change who is connected. */
const FOLLOWED_EVENTS = [
  'StateChanged', 'FolderSummary', 'FolderErrors', 'LocalIndexUpdated', 'DeviceConnected', 'DeviceDisconnected',
] as const

/** The subject of the device events, among the folder ids the other events name. */
const CONNECTIONS = ''

/**
 * Longest an answer that a file is still missing, or who is connected, stands while Syncthing reports no event about
 * it, in milliseconds. An event ends it at once; this covers one that was lost.
 */
const ANSWER_STANDS_MS = 1_000

/** Requests of one kind in flight at once, such as one per file of a mark; more do not answer sooner over loopback. */
const REQUESTS_AT_ONCE = 8

/** When Syncthing was asked about a subject, and how many events about it had been reported by then. */
interface Asked {
  running: Running
  at: number
  events: number
}

/** A folder as the provider writes it to `/rest/config/folders`. */
interface WrittenFolder extends FolderWatch {
  id: FileSyncFolderId
  [field: string]: unknown
}

/** A device as the provider writes it to `/rest/config/devices`. */
interface WrittenDevice {
  deviceID: string
  paused: boolean
  [field: string]: unknown
}

/** What the shared folders around one say about its files. */
interface Surroundings {
  /** The outermost folder that reports the changes inside this one; undefined where none does, as for an `exact` one. */
  readonly reportedBy: FileSyncFolder | undefined
  /** Whether this one lies in a folder that watches its files, including where that one ignores them. */
  readonly inside: boolean
}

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
    stopGraceMs: Schema.natural().min(100).default(3_000),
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
  /**
   * What surrounds each shared folder ({@link surroundings}), kept because every batch of changes reads it. Undefined
   * after the shared folders, the paused accounts or the ignore patterns changed.
   */
  private layout: ReadonlyMap<FileSyncFolderId, Surroundings> | undefined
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
  /** Each folder's configuration as last written to the running process, so an unchanged one is not written again. */
  private readonly written = new Map<FileSyncFolderId, WrittenFolder>()
  /** Folders written before a device was added, which are written again even when their own configuration is the same. */
  private readonly outdated = new Set<FileSyncFolderId>()
  /** Each folder's ignore patterns as last written to the running process; writing them scans the whole folder. */
  private readonly writtenIgnores = new Map<FileSyncFolderId, string>()
  /** Each device's configuration as last written to the running process. */
  private readonly writtenDevices = new Map<string, string>()
  /** The process whose events {@link followEvents} receives; while it receives none, every answer is asked for again. */
  private followed: Running | undefined
  /** Events reported per folder, and under {@link CONNECTIONS} for devices. */
  private readonly reported = new Map<string, number>()
  /** Each mark {@link holds} found incomplete: its files, those missing or not checked yet before those held. */
  private readonly incomplete = new WeakMap<FileSyncMark, Asked & { order: string[] }>()
  /** Files {@link prioritize} found on their way, by folder and path. */
  private readonly onTheWay = new Map<string, Asked>()
  /** The connected devices as last read. */
  private connections: Asked & { devices: Set<string> } | undefined
  /** Accounts whose sync connection was down when last announced; their devices are dialed once it is back. */
  private readonly offline = new Set<string>()
  /** Accounts that came back online, whose unconnected devices the next {@link redial} dials. */
  private readonly returned = new Set<string>()
  /** Whether {@link redial} turned address lookups off and has not turned them on again. */
  private lookupsOff = false
  /** Each shared folder's directory in the form {@link folderAt} compares. */
  private readonly roots = new WeakMap<FileSyncFolder, string>()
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
      this.layout = undefined
      const stop = scope.watch(() => { this.ignoresChanged() })
      settingsCtx.effect(() => () => {
        stop()
        this.ignoreSettings = undefined
        this.layout = undefined
      }, 'file-sync-syncthing: ignore settings')
    })
    this.ctx.on('sync/status', (owner) => { this.followNetwork(owner) })
    this.demand()
  }

  /** Dial an account's devices again once its sync connection, and so this device's network, is back. */
  private followNetwork(owner: string): void {
    if (this.ctx.get('sync')?.status(owner).state !== 'online') {
      this.offline.add(owner)
      return
    }
    if (!this.offline.delete(owner)) return
    this.returned.add(owner)
    this.write(running => this.redial(running)).catch((error: unknown) => {
      this.ctx.logger('file-sync').warn(`file-sync: dialing the devices of an account that is back online failed: ${String(error)}`)
    })
  }

  /**
   * Have Syncthing dial the unconnected devices of the accounts that came back online now. By itself it asks for an
   * address again a minute after a lookup failed, and dials a known address again at its next interval. Lookups turned
   * off and on forget the failed ones, and a device that was paused is dialed as soon as it is not.
   */
  private async redial(running: Running): Promise<void> {
    const owners = [...this.returned]
    this.returned.clear()
    if (owners.length === 0) return
    const connected = await running.rest.connectedDevices()
    const wanted = new Set<string | undefined>(owners.flatMap(owner => [...this.peers.get(owner) ?? [], this.clouds.get(owner)?.peer]))
    const devices = [...this.deviceConfigs(running).values()].filter(({ deviceID }) => wanted.has(deviceID) && !connected.has(deviceID))
    if (devices.length === 0) return
    if (this.config.discoveryServers.length > 0) {
      this.lookupsOff = true
      await running.rest.request('PATCH', '/rest/config/options', { globalAnnounceEnabled: false })
    }
    await writeConfig(running, 'devices', devices.map(device => ({ ...device, paused: true })), device => device.deviceID)
    await this.turnLookupsOn(running)
    await writeConfig(running, 'devices', devices, device => device.deviceID)
  }

  private async turnLookupsOn(running: Running): Promise<void> {
    if (!this.lookupsOff) return
    await running.rest.request('PATCH', '/rest/config/options', { globalAnnounceEnabled: true })
    this.lookupsOff = false
  }

  /** @inheritdoc */
  async setPaused(owner: string, paused: boolean): Promise<void> {
    if (!this.unapplied && this.pausedOwners.has(owner) === paused) return
    if (paused) this.pausedOwners.add(owner)
    else this.pausedOwners.delete(owner)
    this.layout = undefined
    await this.write(async (running) => {
      await this.applyFolders(running, this.foldersOf(owner))
      await this.turnWatches(running, true)
    })
  }

  /**
   * Apply changed ignore patterns to every folder. A Syncthing that refuses them is reported, and the next change or
   * restart applies them again.
   */
  private ignoresChanged(): void {
    this.layout = undefined
    void this.reapplyFolders().catch((error: unknown) => {
      this.ctx.logger('file-sync').warn(`file-sync: applying the changed ignore patterns failed: ${String(error)}`)
    })
  }

  private async reapplyFolders(): Promise<void> {
    await this.write(running => this.applyFolders(running, [...this.folders.values()]))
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
      await this.applyFolders(running, this.foldersOf(owner))
    })
  }

  private foldersOf(owner: string): FileSyncFolder[] {
    return [...this.folders.values()].filter(folder => folder.owner === owner)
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
    if (this.connections !== undefined && this.stands(running, CONNECTIONS, this.connections)) return this.connections.devices
    try {
      const asked = this.asking(running, CONNECTIONS)
      const devices = await running.rest.connectedDevices()
      this.connections = { ...asked, devices }
      return devices
    } catch (error) {
      // A process that stopped or restarts answers no request, and holds no connection either.
      if (error instanceof SyncthingRequestError) return new Set()
      throw error
    }
  }

  /** Note that Syncthing is asked about a folder, or about {@link CONNECTIONS}, now. */
  private asking(running: Running, subject: string): Asked {
    return { running, at: Date.now(), events: this.reported.get(subject) ?? 0 }
  }

  /** Whether an answer still stands: events are followed, none about its subject came since, and it is recent. */
  private stands(running: Running, subject: string, asked: Asked): boolean {
    return this.followed === running && asked.running === running && asked.events === (this.reported.get(subject) ?? 0)
      && Date.now() - asked.at < ANSWER_STANDS_MS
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
    // Recorded only once its directory is there: a share that failed on it is not taken for done when asked for again.
    await mkdir(folder.path, { recursive: true })
    const place = await realpath(folder.path)
    this.folders.set(folder.id, { ...folder, ...folder.peers === undefined ? {} : { peers: [...folder.peers] } })
    this.places.set(folder.id, place)
    this.layout = undefined
    this.ended.delete(folder.id)
    this.left.delete(folder.id)
    this.demand()
    await this.write(async (running) => {
      await this.startOverIfReplaced(running, folder, (await running.rest.folders()).find(candidate => candidate.id === folder.id))
      await this.applyFolders(running, [folder])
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
    this.layout = undefined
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
    const { folders, roots } = this
    const at = comparable(path)
    let found: { folder: FileSyncFolder; root: string } | undefined
    for (const folder of folders.values()) {
      let root = roots.get(folder)
      if (root === undefined) roots.set(folder, root = comparable(folder.path))
      if (!at.startsWith(root) || (at.length > root.length && !root.endsWith(sep) && at[root.length] !== sep)) continue
      if (found === undefined || root.length > found.root.length) found = { folder, root }
    }
    if (found === undefined) return undefined
    const { id, owner, path: directory } = found.folder
    return { id, owner, relative: relativePath(directory, path).split(sep).join('/') }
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
    if (changed === undefined) return mark
    // Each device's Syncthing makes its own in a folder shared inside this one, so another device's may never arrive.
    const names = [...changed].filter(path => !path.split('/').some(name => name === IGNORE_FILE || SYNCTHING_DIRECTORIES.includes(name)))
    if (names.length > this.config.markFiles) return mark
    const files: Record<string, FileSyncVersion> = {}
    const entries = await eachOf(names, path => running.rest.file(id, path))
    for (const [index, path] of names.entries()) {
      const local = entries[index]?.local
      if (local !== null && local !== undefined) files[path] = versionOf(local.version)
    }
    return { ...mark, files }
  }

  /** @inheritdoc */
  async holds(id: FileSyncFolderId, mark: FileSyncMark): Promise<boolean> {
    const running = this.running
    if (!this.folders.has(id) || running === undefined || mark.peer === running.peer) return true
    const before = this.incomplete.get(mark)
    if (before !== undefined && this.stands(running, id, before)) return false
    const asked = this.asking(running, id)
    const { files } = mark
    if (files === undefined) {
      const status = await running.rest.folderStatus(id)
      if ((status.remoteSequence?.[mark.peer] ?? 0) >= mark.sequence && status.needFiles <= (status.pullErrors ?? 0)) return true
      this.incomplete.set(mark, { ...asked, order: [] })
      return false
    }
    // What was missing is asked for first, and every file again before the mark counts as held.
    const order = before?.order ?? Object.keys(files)
    let heard: Promise<boolean> | undefined
    for (let start = 0; start < order.length; start += REQUESTS_AT_ONCE) {
      const batch = order.slice(start, start + REQUESTS_AT_ONCE)
      const held = await eachOf(batch, async (path) => {
        const entry = await running.rest.file(id, path)
        const here = versionOf(entry?.local?.version)
        const marked = files[path] ?? {}
        if (includes(here, marked)) return true
        // Syncthing records no deletion of a file this device never had, so the version the folder agreed on counts.
        const agreed = versionOf(entry?.global?.version)
        const gone = entry?.global?.deleted === true && (entry.local?.deleted === true || Object.keys(here).length === 0)
        if (!gone && !sameVersion(here, agreed)) return false
        if (includes(agreed, marked)) return true
        // Two devices changed the file at once and Syncthing kept the other change, so the marked version never arrives.
        // That is settled once this device has heard of the marked one.
        if (includes(marked, agreed)) return false
        heard ??= running.rest.folderStatus(id).then(status => (status.remoteSequence?.[mark.peer] ?? 0) >= mark.sequence)
        return await heard
      })
      if (held.every(Boolean)) continue
      this.incomplete.set(mark, {
        ...asked,
        order: [
          ...batch.filter((_, index) => held[index] === false), ...order.slice(start + REQUESTS_AT_ONCE),
          ...batch.filter((_, index) => held[index] === true), ...order.slice(0, start),
        ],
      })
      return false
    }
    return true
  }

  /** @inheritdoc */
  async prioritize(id: FileSyncFolderId, path: string): Promise<boolean> {
    if (!this.folders.has(id) || !this.started) return false
    const running = await this.ready
    const file = `folder=${encodeURIComponent(id)}&file=${encodeURIComponent(path)}`
    const found = this.onTheWay.get(file)
    if (found !== undefined && this.stands(running, id, found)) return true
    const asked = this.asking(running, id)
    this.onTheWay.delete(file)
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
    for (const [other, earlier] of this.onTheWay) if (asked.at - earlier.at >= ANSWER_STANDS_MS) this.onTheWay.delete(other)
    this.onTheWay.set(file, asked)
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
    const inner = watching.filter(folder => watching.some(outer => reports(outer.path, folder.path)))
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
    // Nothing written before counts: the process may be a new one, or have refused a write.
    this.written.clear()
    this.writtenIgnores.clear()
    this.writtenDevices.clear()
    const configured = new Map((await running.rest.folders()).map(folder => [folder.id, folder]))
    for (const folder of configured.values()) {
      const id = brandString<FileSyncFolderId>(folder.id)
      if (!folder.label.startsWith(LABEL_PREFIX) || this.folders.has(id)) continue
      if (this.ended.has(id) || !await directoryExists(folder.path)) await this.removeFolder(running, id)
      else {
        this.left.add(id)
        if (!folder.paused) await running.rest.request('PATCH', `/rest/config/folders/${encodeURIComponent(folder.id)}`, { paused: true })
      }
    }
    await this.turnLookupsOn(running)
    await this.applyDevices(running)
    const folders = [...this.folders.values()]
    const kept = new Set<FileSyncFolderId>()
    for (const folder of folders) {
      if (await this.startOverIfReplaced(running, folder, configured.get(folder.id))) kept.add(folder.id)
    }
    await this.applyFolders(running, folders, kept)
    await eachOf(folders, folder => this.refreshStatus(running, folder.id))
    this.unapplied = false
    this.applied = true
    clearTimeout(this.reapplyTimer)
  }

  /**
   * Remove a configured folder that now has another directory, or whose directory was emptied or made again, so the
   * next configuration starts it over. Syncthing marks a directory once and refuses one without the mark, so the
   * folder would otherwise stay stopped for good. Nothing is deleted on either side: a folder that starts over has no
   * record of files to miss, and receives what it lacks.
   * @param configured - the folder as Syncthing has it, or undefined when it has none.
   * @returns whether Syncthing keeps the folder it has.
   */
  private async startOverIfReplaced(running: Running, folder: FileSyncFolder, configured: FolderConfig | undefined): Promise<boolean> {
    if (configured === undefined) return false
    const marked = await stat(join(folder.path, FOLDER_MARKER)).then(() => true, (error: unknown) => (error as NodeJS.ErrnoException).code !== 'ENOENT')
    if (configured.path === folder.path && (marked || !await directoryExists(folder.path))) return true
    await running.rest.request('DELETE', `/rest/config/folders/${encodeURIComponent(folder.id)}`)
    this.forgetWritten(folder.id)
    return false
  }

  /** Have a folder's configuration and ignore patterns written again the next time it is applied. */
  private forgetWritten(id: FileSyncFolderId): void {
    this.written.delete(id)
    this.writtenIgnores.delete(id)
  }

  private async removeFolder(running: Running, id: FileSyncFolderId): Promise<void> {
    await running.rest.request('DELETE', `/rest/config/folders/${encodeURIComponent(id)}`).catch((error: unknown) => {
      // Not configured: there is nothing to remove.
      if (!(error instanceof SyncthingRequestError) || error.status !== 404) throw error
    })
    this.forgetWritten(id)
    this.ended.delete(id)
  }

  /** The configuration of every account's listed peers and file clouds, by device id. */
  private deviceConfigs(running: Running): Map<string, WrittenDevice> {
    // The cloud only ever receives encrypted folders, so it is an untrusted device.
    const clouds = new Map([...this.clouds.values()].map(cloud => [cloud.peer, cloud.addresses]))
    return new Map([
      ...this.allPeers(running).map(peer => ({
        deviceID: peer, name: `${LABEL_PREFIX}${peer.slice(0, 7)}`, addresses: ['dynamic'],
        autoAcceptFolders: false, introducer: false, untrusted: false, paused: false,
      })),
      ...[...clouds].map(([peer, addresses]) => ({
        deviceID: peer, name: `${LABEL_PREFIX}cloud`, addresses, autoAcceptFolders: false, introducer: false, untrusted: true, paused: false,
      })),
    ].map(device => [device.deviceID, device]))
  }

  /** Make the configured devices exactly this device plus every account's listed peers. */
  private async applyDevices(running: Running): Promise<void> {
    const devices = this.deviceConfigs(running)
    const changed = [...devices.values()].filter(device => this.writtenDevices.get(device.deviceID) !== JSON.stringify(device))
    if (changed.length === 0 && devices.size === this.writtenDevices.size) return
    // Syncthing takes a device it does not know out of the folders it is given, so they are written again after it.
    for (const id of this.written.keys()) this.outdated.add(id)
    for (const device of await running.rest.devices()) {
      if (device.deviceID === running.peer || devices.has(device.deviceID)) continue
      if (device.name.startsWith(LABEL_PREFIX)) await running.rest.request('DELETE', `/rest/config/devices/${encodeURIComponent(device.deviceID)}`)
    }
    await writeConfig(running, 'devices', changed, device => device.deviceID)
    this.writtenDevices.clear()
    for (const [peer, device] of devices) this.writtenDevices.set(peer, JSON.stringify(device))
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
          await this.applyFolders(running, this.foldersOf(owner))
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
    return folder.exact === true ? [] : this.sharedIgnores()
  }

  /** The ignore patterns of every folder that is not `exact`. */
  private sharedIgnores(): string[] {
    return [...HOST_DIRECTORIES, ...this.ignoreSettings?.get().ignores ?? this.config.ignores]
  }

  private placeOf(folder: FileSyncFolder): string {
    return this.places.get(folder.id) ?? folder.path
  }

  /** What surrounds each shared folder. */
  private surroundings(): ReadonlyMap<FileSyncFolderId, Surroundings> {
    return this.layout ??= this.layOut()
  }

  /**
   * Look up the directories above every shared folder among the shared ones. An `exact` folder, or one whose account
   * is paused, reports nothing; of several folders with one directory the first shared reports.
   */
  private layOut(): ReadonlyMap<FileSyncFolderId, Surroundings> {
    const { pausedOwners } = this
    const folders = [...this.folders.values()].map(folder => ({ folder, place: resolvePath(this.placeOf(folder)) }))
    const reporting = new Map<string, FileSyncFolder>()
    const ignored = new Set(ignoredNames(this.sharedIgnores()))
    for (const { folder, place } of folders) {
      const at = comparable(place)
      if (folder.exact !== true && !pausedOwners.has(folder.owner) && !reporting.has(at)) reporting.set(at, folder)
    }
    return new Map(folders.map(({ folder, place }) => {
      let reportedBy: FileSyncFolder | undefined
      let inside = false
      let skipped = false
      for (let path = place; path !== dirname(path) && !SYNCTHING_DIRECTORIES.includes(basename(path)); path = dirname(path)) {
        skipped ||= ignored.has(basename(path))
        const outer = reporting.get(comparable(dirname(path)))
        if (outer === undefined) continue
        inside = true
        if (!skipped) reportedBy = outer
      }
      return [folder.id, { reportedBy: folder.exact === true ? undefined : reportedBy, inside }]
    }))
  }

  /**
   * Whether a folder watches its files itself, and how often all of it is scanned. On macOS Syncthing 2 stops noticing
   * changes in a folder and in another one inside it once the inner one's watch ends, as whenever its configuration
   * changes, and reports no error; so of the two only the outer one watches, and one whose files the outer one ignores
   * is scanned often instead. The Consumer of an `exact` folder scans it after each change.
   */
  private watchOf(folder: FileSyncFolder): FolderWatch {
    const { rescanIntervalS, unwatchedRescanIntervalS } = this.config
    const around = this.surroundings().get(folder.id)
    if (folder.exact === true || around?.reportedBy !== undefined) return { fsWatcherEnabled: false, rescanIntervalS }
    return this.platform === 'darwin' && around?.inside === true ? { fsWatcherEnabled: false, rescanIntervalS: unwatchedRescanIntervalS } : { fsWatcherEnabled: true, rescanIntervalS }
  }

  /**
   * Turn the watches of configured folders on or off, and set how often they are scanned, where the shared folders
   * around them changed.
   * @param enabled - whether to start watches as well: the inner folders' watches end before an outer one starts.
   */
  private async turnWatches(running: Running, enabled: boolean): Promise<void> {
    const turned: WrittenFolder[] = []
    for (const folder of this.folders.values()) {
      const watch = this.watchOf(folder)
      const before = this.watches.get(folder.id)
      if (before === undefined || (!enabled && watch.fsWatcherEnabled)) continue
      if (before.fsWatcherEnabled === watch.fsWatcherEnabled && before.rescanIntervalS === watch.rescanIntervalS) continue
      const written = this.written.get(folder.id)
      if (written === undefined) await running.rest.request('PATCH', `/rest/config/folders/${encodeURIComponent(folder.id)}`, watch)
      else turned.push({ ...written, ...watch })
      this.watches.set(folder.id, watch)
    }
    await this.writeFolders(running, turned)
  }

  /**
   * Scan what changed in an outer folder in each folder inside it that does not watch its files itself. Beside the
   * write queue, which a burst of changes would hold up.
   */
  private async passOn(running: Running, id: FileSyncFolderId, changed: readonly string[]): Promise<void> {
    const outer = this.folders.get(id)
    if (outer === undefined) return
    for (const folder of this.folders.values()) {
      if (this.surroundings().get(folder.id)?.reportedBy !== outer) continue
      const prefix = `${relativePath(this.placeOf(outer), this.placeOf(folder)).split(sep).join('/')}/`
      const paths = changed.map(name => name.replaceAll('\\', '/')).filter(name => name.startsWith(prefix)).map(name => name.slice(prefix.length))
      for (let start = 0; start < paths.length; start += SCAN_BATCH) {
        await requestScan(running, folder.id, paths.slice(start, start + SCAN_BATCH))
      }
    }
  }

  /**
   * Write what changed of some folders' configuration and ignore patterns. Folders Syncthing has already take one write
   * for those that do not watch their files and then one for those that do, so the watches of inner folders end before
   * an outer one starts. A folder it does not have yet gets its ignore patterns right after its own write, since
   * Syncthing starts to read it at once.
   * @param kept - the folders Syncthing has, by default those written to the running process.
   */
  private async applyFolders(
    running: Running, folders: readonly FileSyncFolder[], kept: ReadonlySet<FileSyncFolderId> = new Set(this.writtenIgnores.keys()),
  ): Promise<void> {
    // The folders inside these stop watching before these start to.
    await this.turnWatches(running, false)
    const configs = new Map(folders.map(folder => [folder.id, this.folderConfig(running, folder)]))
    const known = [...configs.values()].filter(config => kept.has(config.id))
    await this.writeFolders(running, known.filter(config => !config.fsWatcherEnabled))
    await this.writeFolders(running, known.filter(config => config.fsWatcherEnabled))
    await eachOf(folders.filter(folder => kept.has(folder.id)), folder => this.applyIgnores(running, folder))
    for (const folder of folders) {
      const config = configs.get(folder.id)
      if (kept.has(folder.id) || config === undefined) continue
      await this.writeFolders(running, [config])
      await this.applyIgnores(running, folder)
    }
  }

  /** Write the configurations that differ from those last written, in one write. */
  private async writeFolders(running: Running, configs: readonly WrittenFolder[]): Promise<void> {
    const changed = configs.filter(config => this.outdated.has(config.id)
      || JSON.stringify(this.written.get(config.id)) !== JSON.stringify(config))
    await writeConfig(running, 'folders', changed, config => config.id)
    for (const config of configs) {
      this.outdated.delete(config.id)
      this.written.set(config.id, config)
      this.watches.set(config.id, { fsWatcherEnabled: config.fsWatcherEnabled, rescanIntervalS: config.rescanIntervalS })
    }
  }

  private async applyIgnores(running: Running, folder: FileSyncFolder): Promise<void> {
    const ignore = this.ignoresOf(folder)
    const patterns = JSON.stringify(ignore)
    if (this.writtenIgnores.get(folder.id) === patterns) return
    await running.rest.request('POST', `/rest/db/ignores?folder=${encodeURIComponent(folder.id)}`, { ignore })
    this.writtenIgnores.set(folder.id, patterns)
  }

  /** One folder's configuration, shared with this device and its account's peers. */
  private folderConfig(running: Running, folder: FileSyncFolder): WrittenFolder {
    const only = folder.peers === undefined ? undefined : new Set(folder.peers)
    const peers = (this.peers.get(folder.owner) ?? []).filter(peer => peer !== running.peer && (only?.has(peer) ?? true))
    // A workspace folder also travels, encrypted under a password only the account's devices derive, to the cloud.
    const cloud = folder.peers === undefined ? this.clouds.get(folder.owner) : undefined
    const sync = this.ctx.get('sync')
    const encrypted = cloud === undefined || sync === undefined
      ? []
      : [{ deviceID: cloud.peer, encryptionPassword: sync.secret(folder.owner, `file-sync/folder/${folder.id}`) }]
    return {
      id: folder.id,
      label: `${LABEL_PREFIX}${folder.id}`,
      path: folder.path,
      type: 'sendreceive',
      devices: [...[running.peer, ...peers].map(deviceID => ({ deviceID })), ...encrypted],
      ...this.watchOf(folder),
      fsWatcherDelayS: this.config.watcherDelayS,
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
    }
  }

  private async refreshStatus(running: Running, id: FileSyncFolderId): Promise<void> {
    try {
      const status = folderStatus(await running.rest.folderStatus(id))
      if (!this.folders.has(id)) return
      this.statuses.set(id, status)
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
        // The first request answers at once: Syncthing reports every event after it, so later silence means no change.
        events = await running.rest.events(since, FOLLOWED_EVENTS, this.followed === running ? this.config.eventsWaitS : 0)
        this.followed = running
      } catch (error) {
        this.followed = undefined
        if (!this.live() || this.running !== running) return
        this.ctx.logger('file-sync').debug(`file-sync: reading Syncthing events failed: ${String(error)}`)
        await new Promise((resolve) => { setTimeout(resolve, this.config.restartMs) })
        continue
      }
      // Before any is handled, so a wait for a file sees its arrival while an earlier event is still being handled.
      for (const event of events) this.noteEvent(event)
      for (const event of events) {
        since = Math.max(since, event.id)
        await this.applyEvent(running, event)
      }
    }
  }

  /** End the answers an event may have changed. */
  private noteEvent(event: SyncthingEvent): void {
    const { data } = event
    const subject = event.type.startsWith('Device')
      ? CONNECTIONS
      : typeof data === 'object' && data !== null && 'folder' in data && typeof data.folder === 'string' ? data.folder : undefined
    if (subject !== undefined) this.reported.set(subject, (this.reported.get(subject) ?? 0) + 1)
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

/**
 * Run one request per item, {@link REQUESTS_AT_ONCE} at a time. A failure is thrown once the requests sent with it
 * have ended, so none of them reaches Syncthing beside a later write.
 */
async function eachOf<T, R>(items: readonly T[], run: (item: T) => Promise<R>): Promise<R[]> {
  const results: R[] = []
  for (let start = 0; start < items.length; start += REQUESTS_AT_ONCE) {
    for (const outcome of await Promise.allSettled(items.slice(start, start + REQUESTS_AT_ONCE).map(run))) {
      if (outcome.status === 'rejected') throw outcome.reason
      results.push(outcome.value)
    }
  }
  return results
}

/**
 * Add folders or devices to Syncthing's configuration, or replace those of the same id, in one write: Syncthing saves
 * and applies its whole configuration once per write, and restarts only the folders that changed.
 */
async function writeConfig<T>(running: Running, kind: 'folders' | 'devices', entries: readonly T[], id: (entry: T) => string): Promise<void> {
  const [only] = entries
  if (only === undefined) return
  if (entries.length > 1) await running.rest.request('PUT', `/rest/config/${kind}`, entries)
  else await running.rest.request('PUT', `/rest/config/${kind}/${encodeURIComponent(id(only))}`, only)
}

/** A path as two are compared: absolute, and on Windows without letter case, which names the same file there. */
function comparable(path: string): string {
  const absolute = resolvePath(path)
  return sep === '\\' ? absolute.toLowerCase() : absolute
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
function reports(outer: string, inner: string): boolean {
  const inside = relativePath(outer, inner)
  if (inside === '' || inside === '..' || inside.startsWith(`..${sep}`) || isAbsolute(inside)) return false
  return !inside.split(sep).some(name => SYNCTHING_DIRECTORIES.includes(name))
}

/** A version's change counter per device, from Syncthing's `<device>:<value>` entries. */
function versionOf(counters: readonly string[] | null | undefined): FileSyncVersion {
  return Object.fromEntries((counters ?? []).map((counter): [string, number] => {
    const at = counter.lastIndexOf(':')
    return [counter.slice(0, at), Number(counter.slice(at + 1))]
  }))
}

/** Whether a version holds every change of another one. */
function includes(version: FileSyncVersion, other: FileSyncVersion): boolean {
  return Object.entries(other).every(([device, count]) => (version[device] ?? 0) >= count)
}

/** Whether two versions hold the same changes. */
function sameVersion(left: FileSyncVersion, right: FileSyncVersion): boolean {
  return includes(left, right) && includes(right, left)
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

/** The file in which Syncthing keeps a folder's ignore patterns. */
const IGNORE_FILE = '.stignore'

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
