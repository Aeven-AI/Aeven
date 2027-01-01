/**
 * Yjs Service Provider for account sync. Every account signed in on this Host syncs unless the user turned it off
 * on this device: it keeps a local store under `accounts/<hash>/sync/sync.db` and, while a client of that account
 * holds a session on this Host (so its Aeven access token resolves), one relay connection that reads the account
 * key state and exchanges encrypted frames with the account's other devices. The first connection opened with an
 * access token asks the relay for a sync grant bound to that sign-in, and later connections present the grant when no
 * access token resolves or the relay refused it, so sync stays signed in until the user signs out. The key is
 * the relay's, or one the user's passkey unwraps on this device. Devices of the account on the same local
 * network also link directly and send each other updates as they are made.
 *
 * A shared project syncs as its own scope, `project-<project id>`, once a member account signed in here joins it
 * ({@link YjsSync.joinProject}): a store under `projects/<project id>/sync.db`, documents encrypted under the project
 * key, and one relay connection opened with a joined member's credential and the `x-aeven-sync-scope` header. This
 * provider names no device in a project scope's device list and opens no local-network links for it; its changes
 * are announced by the `sync/project-*` events, and `sync/project-left` once the last member here leaves.
 * @module @aeven/sync-yjs
 */
import { existsSync, readdirSync, rmSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { Context, Service } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import { credentialRef, type CredentialRef } from '@aeven/credentials'
import { accountHomePath, avnHomePath, ACCOUNTS_DIR_NAME } from '@aeven/home-paths'
import {
  accountNow, devicePresent, opensDocuments, stateServerTime, Sync, type SyncDevice, type SyncDocument, type SyncLease, type SyncPasskey,
  type SyncStatus, type SyncStreamBatch,
} from '@aeven/sync'
import type { DeviceId, OpaqueId } from '@aeven/sync-vault'
import { SyncOffload } from './offload.ts'
import { LanTransport, localRoutes, MdnsDiscovery, type LanRoute } from './lan.ts'
import { RELAY_MAX_MESSAGE_BYTES, RelayConnection, type RelayCredential, RelayError } from './relay.ts'
import { SyncStore } from './store.ts'
import { AccountVault } from './vault.ts'

/** Provider configuration. */
export interface Config {
  /** WebSocket URL of the Aeven sync relay. */
  relayUrl: string
  /** Credential reference holding each account's Aeven access token. */
  credentialRef: string
  /** Wait before reconnecting after a dropped connection or while no token resolves, in milliseconds. */
  reconnectMs: number
  /** Longest a relay handshake may take, in milliseconds. */
  connectTimeoutMs: number
  /** Longest a relay request may wait for its answer before the connection is closed and opened again, in milliseconds. */
  requestTimeoutMs: number
  /**
   * Relay ping interval, which keeps middleboxes from forgetting an idle connection. `0` sends no pings and never
   * closes a silent connection.
   */
  heartbeatMs: number
  /**
   * Longest the relay may send nothing, its own pings included, before the connection is closed and opened again.
   * The Aeven relay pings an idle connection at least every 120 s, so a healthy connection is never this silent.
   */
  silenceTimeoutMs: number
  /**
   * Difference between this computer's clock and the relay's up to which the computer's clock counts as right; beyond it
   * the relay's decides which of two devices' changes is the later one. The relay states whole seconds.
   */
  clockToleranceMs: number
  /** How often each account's relay traffic is checked against {@link trafficReportBytes}, in milliseconds; `0` never checks. */
  trafficReportMs: number
  /** Bytes the relay may send one account's connection within {@link trafficReportMs} before a warning itemizes them. */
  trafficReportBytes: number
  /** Most queued frames one publish request carries. */
  publishFrames: number
  /** Maximum complete publish request bytes, including base64url and JSON. */
  publishBytes: number
  /** Name this device shows the account's other devices; the host name unless configured. */
  deviceName: string
  /** Stored updates per document before they are merged into one. */
  compactAfter: number
  /** Stored updates above which a closed document is merged on the sync worker before it is opened. */
  openCompactAfter: number
  /** Bytes of updates a document may accumulate since its last merge before they are merged into one. */
  compactBytes: number
  /** Frames per document since its last snapshot before the device whose own update crosses the count queues a new one. */
  snapshotAfter: number
  /** Updates one document may take within `churnWindowMs` before this device warns that it is being rewritten. */
  churnUpdates: number
  /** The period `churnUpdates` is counted over, in milliseconds. */
  churnWindowMs: number
  /** Share of an account store's file that free pages may take before the file is rewritten without them. */
  reclaimFreeRatio: number
  /** How long after a store opens its free pages are considered, and after that again while the account is busy, in milliseconds. */
  reclaimDelayMs: number
  /** Received frames opened on the sync worker and stored in one transaction per batch. */
  applyFrames: number
  /** Pause between two batches while a backlog waits, in milliseconds; it bounds the CPU and disk share of catch-up. */
  applyPauseMs: number
  /** Frames one catch-up page asks the relay for. */
  pageFrames: number
  /** Shortest interval between two status notifications, in milliseconds. */
  statusMs: number
  /** Whether the account's devices on the same local network link directly. */
  lan: boolean
  /** Port this device accepts local-network links on; 0 picks a free one. */
  lanPort: number
  /** Wait before linking again to a device on the local network whose link closed, in milliseconds. */
  lanRetryMs: number
  /** Largest message a local-network link accepts, in bytes. */
  lanMaxBytes: number
  /**
   * Whether this Host is always on, serving an account's browser sessions: it stamps no `seenAt` presence on its
   * device entry, since the account's desktops read an always-on device as present. Every Host keeps its accounts
   * connected through the sync grant its first signed-in connection received.
   */
  keepConnected: boolean
  /**
   * How often a device without `keepConnected` stamps `seenAt` on its device entry while its relay connection is
   * open, so the account's always-on device can tell a desktop that is on from one that is asleep or closed.
   */
  presenceMs: number
  /**
   * How recent another device's `seenAt` must be for this device to dial the routes it advertises; a device that
   * stamped longer ago, or marked itself offline, is not dialed by route.
   */
  routeWindowMs: number
  /**
   * How long a device without `keepConnected` waits, when it shuts down cleanly, for its `offline` mark to reach the
   * relay before it closes the connection anyway.
   */
  leaveMs: number
  /**
   * Logical names of documents fetched before the rest of a catch-up when this device holds no state for them, so
   * a new device shows the account's conversation and workspace lists before the long tail arrives. A document this
   * device retired is never fetched. Defaults to none, so every document arrives in relay order.
   */
  firstDocuments: string[]
}

const STORE_SEGMENTS = ['sync', 'sync.db'] as const

/** A shared project's id, as servers/node names it. */
const PROJECT_ID = /^[0-9a-f]{32}$/
/** Home-relative directory holding one store per shared project this device syncs. */
const PROJECTS_DIR_NAME = 'projects'

/** The document holding each device's name, keyed by device id. */
const DEVICES = 'devices'

/** One device's entry in the devices document. */
interface DeviceName {
  name: string
  /** Set by a device that stays connected without a client, such as Aeven Cloud. */
  alwaysOn?: boolean
  /** When a device without `alwaysOn` last stamped its open relay connection, in milliseconds since the Unix epoch. */
  seenAt?: number
  /** Set by a device without `alwaysOn` that shut down cleanly; its next stamp removes it. */
  offline?: true
  /** Addresses a device without `alwaysOn` accepts local-network links on, rewritten with each stamp. */
  routes?: LanRoute[]
}

/**
 * Whether a value another device wrote is a usable route; the devices document crosses a durable boundary.
 * @param value - the value.
 * @returns whether it names an IPv4 host and a port.
 */
function isRoute(value: unknown): value is LanRoute {
  const route = value as Partial<LanRoute> | null
  return typeof route === 'object' && route !== null && typeof route.host === 'string'
    && typeof route.port === 'number' && Number.isInteger(route.port) && route.port > 0 && route.port <= 65_535
}

interface Account {
  store: SyncStore
  loop?: Promise<void>
  vault: AccountVault
  /** The open relay connection, if any. */
  relay?: RelayConnection
  /** Ends the connection loop's current wait early, such as after the user turned sync back on. */
  wake: () => void
  /** Runs until the store's free pages are considered. */
  reclaimTimer?: NodeJS.Timeout
  /** The rewrite of the store's file, running or ended. */
  reclaiming?: Promise<void>
  /** An access token the relay refused; it is not presented again, and a newer one replaces it. */
  refusedBearer?: string
  /** The local-network links while this device holds the account key; undefined when they failed to start. */
  lan?: Promise<LanTransport | undefined>
  /** The started links' port, which this device advertises with its routes. */
  lanPort?: number
  /**
   * Set for a shared project's scope: the member accounts on this device that joined it, and the project key.
   */
  project?: { members: Set<string>; key: Uint8Array }
}

/** Yjs account sync provider. */
export default class YjsSync extends Sync {
  static inject = ['credentials']

  static Config: Schema<Config> = Schema.object({
    relayUrl: Schema.string().required(),
    credentialRef: Schema.string().default('AEVEN_TOKEN'),
    reconnectMs: Schema.natural().min(100).default(5_000),
    connectTimeoutMs: Schema.natural().min(100).default(10_000),
    requestTimeoutMs: Schema.natural().min(100).default(60_000),
    heartbeatMs: Schema.natural().default(60_000),
    silenceTimeoutMs: Schema.natural().min(1_000).default(300_000),
    clockToleranceMs: Schema.natural().min(1_000).default(5_000),
    trafficReportMs: Schema.natural().default(600_000),
    trafficReportBytes: Schema.natural().min(1).default(100 * 1024 * 1024),
    publishFrames: Schema.natural().min(1).default(100),
    publishBytes: Schema.natural().min(1_024).max(RELAY_MAX_MESSAGE_BYTES).default(2_097_152),
    deviceName: Schema.string().min(1).default(hostname()),
    compactAfter: Schema.natural().min(1).default(200),
    openCompactAfter: Schema.natural().min(1).default(32),
    compactBytes: Schema.natural().min(1_024).default(8 * 1024 * 1024),
    snapshotAfter: Schema.natural().min(1).default(500),
    churnUpdates: Schema.natural().min(1).default(10_000),
    churnWindowMs: Schema.natural().min(1_000).default(3_600_000),
    reclaimFreeRatio: Schema.number().min(0).max(1).default(0.5),
    reclaimDelayMs: Schema.natural().default(120_000),
    applyFrames: Schema.natural().min(1).default(200),
    applyPauseMs: Schema.natural().default(16),
    pageFrames: Schema.natural().min(1).default(500),
    statusMs: Schema.natural().default(250),
    lan: Schema.boolean().default(true),
    lanPort: Schema.natural().max(65_535).default(0),
    lanRetryMs: Schema.natural().min(100).default(5_000),
    lanMaxBytes: Schema.natural().min(1_024).default(8_388_608),
    keepConnected: Schema.boolean().default(false),
    presenceMs: Schema.natural().min(1_000).default(60_000),
    leaveMs: Schema.natural().default(1_500),
    routeWindowMs: Schema.natural().min(1_000).default(150_000),
    firstDocuments: Schema.array(Schema.string()).default([]),
  })

  private readonly accounts = new Map<string, Account>()
  /** Each account's last status published to `sync/status` listeners, serialized. */
  private readonly published = new Map<string, string>()
  private readonly tokenRef: CredentialRef
  /** One worker thread, shared by every account, opens received frames and merges document updates. */
  private readonly offload = new SyncOffload()
  /** The rewrites of store files, one after another. */
  private reclaims: Promise<void> = Promise.resolve()
  private disposed = false

  /**
   * @param ctx - context providing `credentials`.
   * @param config - relay endpoint, credential reference, and tuning.
   */
  constructor(ctx: Context, private readonly config: Config) {
    super(ctx)
    this.tokenRef = credentialRef(config.credentialRef)
  }

  /** Open every stored account's store, start its connection loop, and start an account once one of its clients signs in. */
  [Service.init](): void {
    this.ctx.effect(() => async () => {
      // A desktop that shuts down cleanly says so first, so the always-on device stops sending it new conversations.
      await Promise.all([...this.accounts.values()].map(account => this.leave(account)))
      this.disposed = true
      for (const account of this.accounts.values()) {
        account.relay?.close()
        account.wake()
      }
      await Promise.all([...this.accounts.values()].map(async (account) => {
        await account.loop
        await (await account.lan)?.close()
        await account.vault.dispose()
        await this.endReclaim(account)
        account.store.close()
      }))
      this.accounts.clear()
      this.published.clear()
      await this.offload.dispose()
    }, 'sync-yjs: accounts')
    // An account syncs from the moment one of its clients signs in on this Host.
    // A machine about to sleep reads as away at once, rather than after its presence stamp goes stale.
    this.ctx.on('sync/suspend', () => {
      for (const account of this.accounts.values()) {
        void this.leave(account).catch((error: unknown) => {
          this.ctx.logger.warn(`sync: marking this device away failed: ${String(error)}`)
        })
      }
    })
    this.ctx.on('sync/resume', () => {
      for (const [owner, account] of this.accounts) if (this.live(owner, account)) this.nameDevice(owner, account)
    })
    this.ctx.on('credentials/session-updated', (ref, user) => {
      if (ref !== this.tokenRef || this.disposed) return
      this.account(user).wake()
      for (const account of this.accounts.values()) if (account.project?.members.has(user) === true) account.wake()
    })
    const root = avnHomePath(ACCOUNTS_DIR_NAME)
    if (!existsSync(root)) return
    for (const directory of readdirSync(root)) {
      const path = join(root, directory, ...STORE_SEGMENTS)
      if (!existsSync(path)) continue
      // One account's store that cannot be opened, such as a damaged file, leaves that account unsynced here until it
      // signs in again; the Host and every other account's sync still start.
      try {
        const owner = SyncStore.ownerOf(path)
        if (owner !== undefined) this.account(owner)
      } catch (error: unknown) {
        this.ctx.logger.error(`sync: the store '${path}' could not be opened, so its account does not sync here: ${String(error)}`)
      }
    }
  }

  private account(owner: string, project?: Account['project']): Account {
    let account = this.accounts.get(owner)
    if (account !== undefined) return account
    const path = project === undefined ? accountHomePath(owner, ...STORE_SEGMENTS) : this.projectPath(owner)
    const store = new SyncStore(path, owner)
    const vault = new AccountVault(
      store,
      {
        compactAfter: this.config.compactAfter,
        openCompactAfter: this.config.openCompactAfter,
        compactBytes: this.config.compactBytes,
        snapshotAfter: this.config.snapshotAfter,
        churnUpdates: this.config.churnUpdates,
        churnWindowMs: this.config.churnWindowMs,
        applyFrames: this.config.applyFrames,
        applyPauseMs: this.config.applyPauseMs,
        pageFrames: this.config.pageFrames,
        statusMs: this.config.statusMs,
        publishFrames: this.config.publishFrames,
        publishBytes: this.config.publishBytes,
        firstDocuments: this.config.firstDocuments,
      },
      () => {
        this.updateLan(owner)
        // The vault reports every possible change, such as a frame queued and acknowledged within one throttle
        // window; listeners only hear a status that differs from the one they last read.
        const status = JSON.stringify(vault.status())
        if (this.published.get(owner) === status) return
        this.published.set(owner, status)
        if (project === undefined) this.notifyStatus(owner)
        else this.ctx.emit('sync/project-status', owner)
      },
      (id) => {
        if (project !== undefined) {
          this.ctx.emit('sync/project-document', owner, id)
          return
        }
        this.notifyDocument(owner, id)
        if (vault.ready() && id === vault.documentId(DEVICES)) {
          this.routeLan(owner)
          this.ctx.emit('sync/devices', owner)
        }
      },
      (message, error) => {
        this.ctx.logger.warn(message)
        if (error !== undefined) this.ctx.logger.warn(error)
      },
      this.offload,
      () => {
        if (project === undefined) this.notifyReset(owner)
        else this.ctx.emit('sync/project-reset', owner)
      },
      project === undefined ? undefined : () => project.key,
    )
    account = { store, vault, wake: () => {}, ...project === undefined ? {} : { project } }
    this.accounts.set(owner, account)
    account.loop = this.connectLoop(owner, account)
    this.reclaimLater(owner, account)
    this.updateLan(owner)
    return account
  }

  /** Rewrite the account's store without its free pages once the account is idle, one store of this Host at a time. */
  private reclaimLater(owner: string, account: Account): void {
    account.reclaimTimer = setTimeout(() => {
      if (!account.vault.idle()) {
        this.reclaimLater(owner, account)
        return
      }
      if (!account.store.reclaimable(this.config.reclaimFreeRatio)) return
      this.reclaims = this.reclaims.then(() => {
        if (!this.live(owner, account)) return
        account.reclaiming = this.reclaim(owner, account)
        return account.reclaiming
      })
    }, this.config.reclaimDelayMs)
    account.reclaimTimer.unref()
  }

  /**
   * Copy one store without its free pages on a worker of its own and put the copy in place of the file. The store is
   * read and written as usual meanwhile; a write makes the copy outdated, and the store is considered again later.
   */
  private async reclaim(owner: string, account: Account): Promise<void> {
    const { store } = account
    const worker = new SyncOffload()
    const copy = `${store.path}.compact`
    try {
      const mark = store.writeMark()
      await worker.copy(store.path, copy)
      await this.offload.release(store.path)
      // From here to the replaced file nothing else runs on this thread, so the shared worker receives no request either.
      if (this.offload.serves(store.path) || !store.replaceFile(copy, mark)) {
        if (this.live(owner, account)) this.reclaimLater(owner, account)
      }
    } catch (error) {
      this.ctx.logger.warn('sync: recovering the free space of %s failed: %s', store.path, error)
    } finally {
      rmSync(copy, { force: true })
      await worker.dispose()
    }
  }

  /** Stop recovering free space for an account whose store closes next; a rewrite already running ends first. */
  private async endReclaim(account: Account): Promise<void> {
    clearTimeout(account.reclaimTimer)
    await account.reclaiming
  }

  /** Start the account's local-network links once this device holds the account key, and stop them when it stops syncing. */
  private updateLan(owner: string): void {
    const account = this.accounts.get(owner)
    if (!this.config.lan || account === undefined || account.project !== undefined) return
    const { vault } = account
    const ready = vault.ready() && !this.disposed
    if (ready && account.lan === undefined) {
      account.lan = LanTransport.start({
        tag: () => vault.lanTag(),
        device: () => vault.deviceId(),
        sign: data => vault.signLan(data),
        verify: (device, data, signature) => vault.verifyLan(device, data, signature),
        receive: (frame) => { vault.receiveLanFrame(frame) },
      }, new MdnsDiscovery(), {
        port: this.config.lanPort,
        handshakeMs: this.config.connectTimeoutMs,
        retryMs: this.config.lanRetryMs,
        maxBytes: this.config.lanMaxBytes,
      }).then((transport) => {
        vault.setLanSender(transport)
        account.lanPort = transport.port()
        this.nameDevice(owner, account)
        this.routeLan(owner, transport)
        return transport
      }, (error: unknown) => {
        this.ctx.logger.warn('sync: local-network links for %s could not start: %s', owner, error)
        return undefined
      })
    } else if (!ready && account.lan !== undefined) {
      const stopping = account.lan
      delete account.lan
      delete account.lanPort
      vault.setLanSender(undefined)
      void stopping.then(transport => transport?.close())
    } else {
      void account.lan?.then((transport) => { transport?.refresh() })
    }
  }

  /**
   * What the account's next connection authenticates with: a signed-in user's access token, else this device's
   * sync grant when the Host keeps accounts connected.
   * @param owner - the account.
   * @param account - its store.
   * @returns the credential, or undefined while neither is available.
   */
  private async credential(owner: string, account: Account): Promise<RelayCredential | undefined> {
    if (account.project !== undefined) return await this.projectCredential(owner, account.project)
    const token = (await this.ctx.credentials.resolve(this.tokenRef, owner).catch(() => undefined))?.value
    if (token !== undefined && token !== account.refusedBearer) return { scheme: 'Bearer', token }
    const grant = account.store.relayGrant()
    return grant === undefined ? undefined : { scheme: 'Grant', token: grant }
  }

  /**
   * What a shared project's next connection authenticates with: the first joined member whose own account has a
   * credential, with the project's scope.
   * @param scope - the project's sync scope.
   * @param project - the project's members on this device.
   * @returns the credential, or undefined while no member has one.
   */
  private async projectCredential(scope: string, project: NonNullable<Account['project']>): Promise<RelayCredential | undefined> {
    for (const member of project.members) {
      const account = this.accounts.get(member)
      const credential = account === undefined ? undefined : await this.credential(member, account)
      if (credential === undefined) continue
      return { ...credential, scope }
    }
    return undefined
  }

  /**
   * Ask the relay for a sync grant over a connection a user's access token opened, when the account holds none. The
   * relay binds it to that sign-in, so it lasts until the user signs out. A relay without grants refuses, and the
   * account then connects only while a client is signed in.
   * @param owner - the account.
   * @param account - its store.
   * @param relay - the connection.
   */
  private async takeGrant(owner: string, account: Account, relay: RelayConnection): Promise<void> {
    if (account.store.relayGrant() !== undefined) return
    try {
      const answer = await relay.request('grant.issue', { device: account.store.deviceId() })
      if (typeof answer.token === 'string') account.store.setRelayGrant(answer.token)
    } catch (error) {
      this.ctx.logger.debug('sync: no sync grant for %s: %s', owner, error)
    }
  }

  private wait(account: Account): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(done, this.config.reconnectMs)
      function done(): void {
        clearTimeout(timer)
        account.wake = () => {}
        resolve()
      }
      account.wake = done
    })
  }

  private open(credential: RelayCredential, owner: string, account: Account): Promise<RelayConnection> {
    return RelayConnection.open(this.config.relayUrl, credential, {
      frame: (seq, frame) => { account.vault.receiveFrame(seq, frame) },
      closed: () => { account.vault.detach() },
      time: (serverTime) => { stateServerTime(serverTime, this.config.clockToleranceMs) },
      ...account.project === undefined ? { projects: () => { this.ctx.emit('sync/projects', owner) } } : {},
    }, this.config.connectTimeoutMs, this.config.requestTimeoutMs, this.config.heartbeatMs, this.config.silenceTimeoutMs)
  }

  /** Record this device's name in the account's devices document once it holds the account key. */
  private nameDevice(owner: string, account: Account): void {
    const device = account.vault.status().device
    if (!account.vault.ready() || device === undefined || account.project !== undefined) return
    const names = account.vault.openDocument(DEVICES)
    const map = names.doc.getMap<DeviceName>('names')
    const current = map.get(device)
    // A device that stays connected without a client, such as Aeven Cloud, says so; older builds read only `name`.
    // Any other device stamps when it was last connected, which the always-on device reads as presence.
    const changed = current?.name !== this.config.deviceName || (current.alwaysOn === true) !== this.config.keepConnected
    if (changed || !this.config.keepConnected) {
      // Only a device without `keepConnected` advertises routes: an always-on server's addresses are not on the
      // account's networks.
      const port = this.config.keepConnected ? undefined : account.lanPort
      map.set(device, {
        name: this.config.deviceName,
        ...this.config.keepConnected ? { alwaysOn: true } : { seenAt: accountNow() },
        ...port === undefined ? {} : { routes: localRoutes(port) },
      })
      // A new presence stamp changes this device's entry too, which the projects it syncs list.
      this.ctx.emit('sync/devices', owner)
    }
    names.close()
  }

  /**
   * Hand the local-network links the routes of the account's present devices, so they dial the ones mDNS missed.
   * @param owner - the account.
   * @param started - the links, when the caller already holds them.
   */
  private routeLan(owner: string, started?: LanTransport): void {
    const account = this.accounts.get(owner)
    if (this.config.keepConnected || account === undefined || account.project !== undefined || !account.vault.ready()) return
    const names = account.vault.openDocument(DEVICES)
    const routes = new Map<string, LanRoute[]>()
    for (const [device, entry] of names.doc.getMap<DeviceName>('names').entries()) {
      if (devicePresent(entry, this.config.routeWindowMs) && Array.isArray(entry.routes)) routes.set(device, entry.routes.filter(isRoute))
    }
    names.close()
    if (started !== undefined) started.setRoutes(routes)
    else void account.lan?.then((transport) => { transport?.setRoutes(routes) })
  }

  /**
   * Mark this device offline on its device entry and wait, at most `leaveMs`, for the mark to reach the relay. The
   * next presence stamp rewrites the entry without it.
   * @param account - an account whose relay connection may be open.
   */
  private async leave(account: Account): Promise<void> {
    const device = account.vault.status().device
    if (this.config.keepConnected || account.project !== undefined) return
    if (account.relay === undefined || !account.vault.ready() || device === undefined) return
    const names = account.vault.openDocument(DEVICES)
    const map = names.doc.getMap<DeviceName>('names')
    const current = map.get(device)
    map.set(device, { name: this.config.deviceName, ...current?.seenAt === undefined ? {} : { seenAt: current.seenAt }, offline: true })
    names.close()
    let timer: NodeJS.Timeout | undefined
    await Promise.race([
      account.vault.flush(),
      new Promise<void>((resolve) => { timer = setTimeout(resolve, this.config.leaveMs) }),
    ])
    clearTimeout(timer)
  }

  private live(owner: string, account: Account): boolean {
    return !this.disposed && this.accounts.get(owner) === account
  }

  private async connectLoop(owner: string, account: Account): Promise<void> {
    while (this.live(owner, account)) {
      const credential = account.vault.enabled() ? await this.credential(owner, account) : undefined
      if (credential !== undefined && this.live(owner, account)) await this.session(owner, credential, account)
      if (!this.live(owner, account)) return
      await this.wait(account)
    }
  }

  private async session(owner: string, credential: RelayCredential, account: Account): Promise<void> {
    let relay: RelayConnection
    try {
      relay = await this.open(credential, owner, account)
    } catch (error) {
      this.ctx.logger.debug('sync: relay connection for %s failed: %s', owner, error)
      // A project connection is refused when its member left or was removed; the member's own credential stands.
      if (error instanceof RelayError && error.code === 'refused' && account.project === undefined) {
        // A refused access token expired or was revoked and is not presented again; a refused grant ended with the
        // sign-in it belonged to, and the next sign-in issues a new one.
        if (credential.scheme === 'Bearer') account.refusedBearer = credential.token
        else account.store.setRelayGrant(undefined)
        if (await this.credential(owner, account) === undefined) {
          this.ctx.logger.warn('sync: the relay refused every credential of %s; sync resumes when a client signs in', owner)
          account.vault.setSignInNeeded(true)
        }
      }
      return
    }
    account.vault.setSignInNeeded(false)
    if (!this.live(owner, account)) {
      relay.close()
      return
    }
    account.relay = relay
    try {
      await account.vault.attach(relay)
      this.nameDevice(owner, account)
      if (credential.scheme === 'Bearer' && account.project === undefined) void this.takeGrant(owner, account, relay)
    } catch (error) {
      this.ctx.logger.warn('sync: catching up with the relay failed for %s', owner)
      this.ctx.logger.warn(error)
      relay.close()
    }
    // The user turned sync off while the connection opened.
    if (!account.vault.enabled()) relay.close()
    const presence = this.config.keepConnected || account.project !== undefined
      ? undefined
      : setInterval(() => {
        if (!this.live(owner, account)) return
        this.nameDevice(owner, account)
        this.routeLan(owner)
      }, this.config.presenceMs)
    presence?.unref()
    const report = this.config.trafficReportMs === 0
      ? undefined
      : setInterval(() => { this.reportTraffic(owner, relay, this.config.trafficReportMs) }, this.config.trafficReportMs)
    report?.unref()
    const opened = Date.now()
    await relay.closed
    clearInterval(presence)
    clearInterval(report)
    this.reportTraffic(owner, relay, Date.now() - opened)
    delete account.relay
  }

  /**
   * Warn with an itemized account of what the relay sent one account's connection when it exceeds
   * {@link Config.trafficReportBytes}: the five largest labels by bytes, with their message counts.
   */
  private reportTraffic(owner: string, relay: RelayConnection, elapsedMs: number): void {
    const traffic = [...relay.takeTraffic()].sort((left, right) => right[1].bytes - left[1].bytes)
    const total = traffic.reduce((sum, [, counted]) => sum + counted.bytes, 0)
    if (this.config.trafficReportMs === 0 || total < this.config.trafficReportBytes) return
    const mb = (bytes: number): string => (bytes / 1_048_576).toFixed(1)
    const items = traffic.slice(0, 5).map(([label, counted]) => `${label} ${mb(counted.bytes)} MB (${String(counted.messages)})`)
    this.ctx.logger.warn('sync: the relay sent %s MB to %s in %s s: %s', mb(total), owner, String(Math.round(elapsedMs / 1000)), items.join(', '))
  }

  private projectPath(scope: string): string {
    return avnHomePath(PROJECTS_DIR_NAME, scope.slice('project-'.length), 'sync.db')
  }

  /** @inheritdoc */
  override joinProject(projectId: string, member: string, key: Uint8Array): string {
    if (!PROJECT_ID.test(projectId)) throw new Error('a shared project id is 32 lowercase hex characters')
    if (key.length !== 32) throw new Error('a project key is 32 bytes')
    if (this.disposed) throw new Error('sync has stopped on this device')
    const scope = `project-${projectId}`
    const joined = this.accounts.get(scope)?.project
    if (joined === undefined) {
      this.account(scope, { members: new Set([member]), key: new Uint8Array(key) })
      return scope
    }
    joined.members.add(member)
    const rekeyed = !Buffer.from(joined.key).equals(Buffer.from(key))
    if (rekeyed) joined.key = new Uint8Array(key)
    // The next connection reads the key state again and takes the new key, or waits locked when the relay names another.
    if (rekeyed) this.accounts.get(scope)?.relay?.close()
    this.accounts.get(scope)?.wake()
    return scope
  }

  /** @inheritdoc */
  override projectMembers(projectId: string): ReadonlySet<string> {
    return new Set(this.accounts.get(`project-${projectId}`)?.project?.members)
  }

  /** @inheritdoc */
  override projectOf(scope: string): string | undefined {
    return this.accounts.get(scope)?.project === undefined ? undefined : scope.slice('project-'.length)
  }

  /** @inheritdoc */
  override async leaveProject(projectId: string, member: string): Promise<void> {
    const scope = `project-${projectId}`
    const account = this.accounts.get(scope)
    if (account?.project === undefined) return
    account.project.members.delete(member)
    if (account.project.members.size > 0) return
    // Listeners still read the scope's documents while they stop; a member who joined meanwhile keeps the scope.
    await this.ctx.parallel('sync/project-left', scope)
    if (account.project.members.size > 0 || this.accounts.get(scope) !== account) return
    this.accounts.delete(scope)
    this.published.delete(scope)
    account.relay?.close()
    account.wake()
    await account.loop
    await account.vault.dispose()
    await this.endReclaim(account)
    account.store.close()
    rmSync(join(this.projectPath(scope), '..'), { recursive: true, force: true })
  }

  /** @inheritdoc */
  status(owner: string): SyncStatus {
    return this.accounts.get(owner)?.vault.status() ?? { state: 'starting', pending: 0, queued: 0 }
  }

  /** @inheritdoc */
  setEnabled(owner: string, enabled: boolean): void {
    const account = this.account(owner)
    account.vault.setEnabled(enabled)
    if (enabled) {
      if (account.vault.status().error !== undefined) account.relay?.close()
      account.wake()
    }
  }

  private vaultOf(owner: string): AccountVault {
    const vault = this.accounts.get(owner)?.vault
    if (vault === undefined) throw new Error('this device does not sync the account')
    return vault
  }

  /** @inheritdoc */
  override async protect(owner: string, passkey: SyncPasskey): Promise<void> {
    await this.vaultOf(owner).protect(passkey)
    this.nameAfterKey(owner)
  }

  /** @inheritdoc */
  override async addPasskey(owner: string, passkey: SyncPasskey): Promise<void> {
    await this.vaultOf(owner).addPasskey(passkey)
  }

  /** @inheritdoc */
  override async removePasskey(owner: string, credentialId: string): Promise<void> {
    await this.vaultOf(owner).removePasskey(credentialId)
  }

  /** @inheritdoc */
  override async unlock(owner: string, passkey: SyncPasskey): Promise<void> {
    this.vaultOf(owner).unlock(passkey)
    this.nameAfterKey(owner)
    await Promise.resolve()
  }

  /** @inheritdoc */
  override async renamePasskey(owner: string, id: string, name: string): Promise<void> {
    await this.vaultOf(owner).renamePasskey(id, name)
  }

  override async unprotect(owner: string): Promise<void> {
    await this.vaultOf(owner).unprotect()
    this.nameAfterKey(owner)
  }

  /** @inheritdoc */
  override async acceptServerKey(owner: string): Promise<void> {
    this.vaultOf(owner).acceptServerKey()
    this.nameAfterKey(owner)
    await Promise.resolve()
  }

  /** A key this device took outside a connection's start still needs this device's name in the new documents. */
  private nameAfterKey(owner: string): void {
    const account = this.accounts.get(owner)
    if (account !== undefined) this.nameDevice(owner, account)
  }

  /** @inheritdoc */
  async devices(owner: string): Promise<SyncDevice[]> {
    const vault = this.openVault(owner)
    const current = vault.deviceId()
    const names = vault.openDocument(DEVICES)
    try {
      const map = names.doc.getMap<{ name: string }>('names')
      const ids = [current, ...[...map.keys()].filter(id => id !== current)] as DeviceId[]
      return ids.map(id => ({ id, name: map.get(id)?.name ?? '', current: id === current }))
    } finally {
      names.close()
      await Promise.resolve()
    }
  }

  /** @inheritdoc */
  async removeDevice(owner: string, device: DeviceId): Promise<void> {
    const vault = this.openVault(owner)
    if (device === vault.deviceId()) throw new Error('this device cannot remove itself from the account')
    const names = vault.openDocument(DEVICES)
    try {
      names.doc.getMap<{ name: string }>('names').delete(device)
      this.ctx.emit('sync/devices', owner)
    } finally {
      names.close()
      await Promise.resolve()
    }
  }

  /** The vault of an account whose documents open here, also while the user has sync off: what is written waits in its outbox. */
  private openVault(owner: string): AccountVault {
    const vault = this.accounts.get(owner)?.vault
    if (vault === undefined || !opensDocuments(vault.status())) throw new Error('this device does not sync the account')
    return vault
  }

  private leaseConnection(owner: string): { relay: RelayConnection; device: DeviceId; vault: AccountVault } {
    const account = this.accounts.get(owner)
    const status = account?.vault.status()
    if (account?.relay === undefined || status?.state !== 'online' || status.device === undefined) {
      throw new Error('exclusive sync work needs the account connected to the relay')
    }
    return { relay: account.relay, device: status.device, vault: account.vault }
  }

  /** @inheritdoc */
  override async synchronize(owner: string): Promise<void> {
    await this.openVault(owner).synchronize()
  }

  /** @inheritdoc */
  override async receive(owner: string): Promise<void> {
    await this.accounts.get(owner)?.vault.receive()
  }

  /** @inheritdoc */
  async acquireLease(owner: string, name: string, ttlMs: number): Promise<SyncLease> {
    const { relay, device, vault } = this.leaseConnection(owner)
    const result = await relay.request('lease.acquire', { name: vault.documentId(`leases/${name}`), device, ttlMs })
    if (typeof result.granted !== 'boolean' || typeof result.holder !== 'string' ||
      !Number.isSafeInteger(result.expiresAt) || (result.granted && result.holder !== device)) {
      throw new Error('the relay returned an invalid lease')
    }
    return { granted: result.granted, holder: result.holder as DeviceId, expiresAt: result.expiresAt as number }
  }

  /** @inheritdoc */
  async releaseLease(owner: string, name: string): Promise<void> {
    const { relay, device, vault } = this.leaseConnection(owner)
    await relay.request('lease.release', { name: vault.documentId(`leases/${name}`), device })
  }

  /** @inheritdoc */
  async appendStream(owner: string, name: string, payload: Uint8Array): Promise<void> {
    this.openVault(owner).appendStream(name, payload)
    await Promise.resolve()
  }

  /** @inheritdoc */
  override async linked(owner: string): Promise<number> {
    const transport = await this.accounts.get(owner)?.lan
    return transport?.peers().length ?? 0
  }

  /** @inheritdoc */
  override watchStream(owner: string, name: string, listener: (payload: Uint8Array) => void): () => void {
    return this.openVault(owner).watchStream(name, listener)
  }

  /** @inheritdoc */
  async readStream(owner: string, name: string, after: number): Promise<{ batches: SyncStreamBatch[]; more: boolean }> {
    return await this.openVault(owner).readStream(name, after)
  }

  /** @inheritdoc */
  storedDocuments(owner: string): ReadonlyMap<string, string> {
    const account = this.accounts.get(owner)
    if (account === undefined) throw new Error('this device does not sync the account')
    return account.store.storedDocuments()
  }

  /** @inheritdoc */
  documentVersion(owner: string, id: string): string | undefined {
    const account = this.accounts.get(owner)
    if (account === undefined) throw new Error('this device does not sync the account')
    return account.store.documentVersion(id as OpaqueId)
  }

  /** @inheritdoc */
  localValue(owner: string, key: string): string | undefined {
    const account = this.accounts.get(owner)
    if (account === undefined) throw new Error('this device does not sync the account')
    return account.store.localValue(key)
  }

  /** @inheritdoc */
  setLocalValue(owner: string, key: string, value: string): void {
    const account = this.accounts.get(owner)
    if (account === undefined) throw new Error('this device does not sync the account')
    account.store.setLocalValue(key, value)
  }

  /** @inheritdoc */
  documentId(owner: string, name: string): string {
    const account = this.accounts.get(owner)
    if (account === undefined) throw new Error('this device does not sync the account')
    return account.vault.documentId(name)
  }

  /** @inheritdoc */
  secret(owner: string, label: string): string {
    const account = this.accounts.get(owner)
    if (account === undefined) throw new Error('this device does not sync the account')
    return account.vault.secret(label)
  }

  /** @inheritdoc */
  documentEntries(owner: string, name: string, maps: readonly string[]): Promise<Record<string, Record<string, unknown[]>>> {
    return this.openVault(owner).documentEntries(name, maps)
  }

  /** @inheritdoc */
  retireDocument(owner: string, name: string): Promise<void> {
    this.openVault(owner).retireDocument(name)
    return Promise.resolve()
  }

  /** @inheritdoc */
  async openDocument(owner: string, name: string): Promise<SyncDocument> {
    const vault = this.openVault(owner)
    await vault.settleDocument(name)
    return vault.openDocument(name)
  }
}
