/**
 * In-memory account sync for Consumer tests: devices on one network share documents and streams the way the
 * provider would, without keys or a relay. Each device keeps its own copy of every document it opened; a
 * change reaches the other devices' copies as a remote transaction and fires their `documentChanged`. An
 * offline device queues its changes until it comes back.
 */
import * as Y from 'yjs'
import type { DeviceId } from '@aeven/sync-vault'
import { collectable } from '../../sync-yjs/src/frames.ts'
import type { Sync, SyncDocument, SyncLease, SyncState, SyncStatus, SyncStreamBatch } from '../src/index.ts'

const REMOTE = Symbol('memory-sync-remote')

/** A document's version: its state vector, which changes with every update the document integrates. */
function versionOf(doc: Y.Doc): string {
  return Buffer.from(Y.encodeStateVector(doc)).toString('base64')
}

/** A shared network of devices of one account, and of the shared projects they join. */
export class MemorySyncNetwork {
  readonly devices: MemorySyncDevice[] = []
  readonly streams = new Map<string, SyncStreamBatch[]>()
  readonly leases = new Map<string, { holder: string; expiresAt: number }>()
  /** Stream subscribers by `device/name`, notified on the direct path a local network gives. */
  readonly streamWatchers = new Map<string, Set<(payload: Uint8Array) => void>>()
  /** Clock leases expire by. */
  now: () => number = Date.now
  private seq = 0

  /**
   * @param scoped - keep each account's documents, streams, leases, and local values apart, as the provider does for
   * devices signed in to different accounts; by default every account a device names shares one set. A shared
   * project's scope (`project-<id>`) is always kept apart.
   */
  constructor(readonly scoped = false) {}

  /**
   * The name a scope's document, stream, or lease is held under on this network.
   * @param owner - the account or project scope.
   * @param name - the logical name.
   * @returns the network-wide name.
   */
  key(owner: string, name: string): string {
    return this.scoped || owner.startsWith('project-') ? `${owner}/${name}` : name
  }

  /**
   * Add a device to the network.
   * @param state - its starting state.
   * @returns the device.
   */
  device(state: SyncState = 'online'): MemorySyncDevice {
    const device = new MemorySyncDevice(this, `device-${String(this.devices.length + 1)}`, state)
    this.devices.push(device)
    return device
  }

  /** @returns the next relay sequence number. */
  nextSeq(): number {
    return ++this.seq
  }

  /**
   * Deliver a document update to every other online device.
   * @param from - the device that made it.
   * @param name - the document.
   * @param update - the Yjs update.
   */
  broadcast(from: MemorySyncDevice, name: string, update: Uint8Array): void {
    for (const device of this.devices) if (device !== from) device.receive(name, update)
  }

  /**
   * Leave a document as two devices wrote one key while apart, with the earlier write shown and the later one hidden
   * behind it, for a device that opens the document afterwards.
   * @param owner - the account.
   * @param name - the document's logical name.
   * @param map - the root map.
   * @param key - the key both wrote.
   * @param writes - the two values.
   * @returns the document as a device that stays online holds it.
   */
  async writeApart(owner: string, name: string, map: string, key: string, writes: { later: unknown; earlier: unknown }): Promise<Y.Doc> {
    const devices = [this.device(), this.device()] as const
    const docs = await Promise.all(devices.map(async device => (await device.asSync().openDocument(owner, name)).doc))
    for (const device of devices) device.setState('offline')
    // Of two writes made apart, Yjs shows the one whose writer has the higher id.
    for (const [index, value] of [writes.later, writes.earlier].entries()) {
      const doc = docs[index] as Y.Doc
      doc.clientID = index + 1
      doc.getMap(map).set(key, value)
    }
    for (const device of devices) device.setState('online')
    return docs[0] as Y.Doc
  }

  /**
   * Deliver one stream batch to the subscribers of other devices linked on a local network.
   * @param from - the device that wrote the batch.
   * @param name - the stream's logical name.
   * @param payload - the batch.
   */
  broadcastStream(from: MemorySyncDevice, name: string, payload: Uint8Array): void {
    for (const device of this.devices) {
      if (device === from || !device.lan) continue
      for (const listener of this.streamWatchers.get(`${device.id}/${name}`) ?? []) listener(payload)
    }
  }
}

/** One device; pass `asSync()` where a Consumer expects `ctx.sync`. */
export class MemorySyncDevice {
  /** Called with the opaque id of a document another device changed. */
  documentChanged: ((id: string) => void) | undefined
  /** Whether this device is linked to the account's other devices on a local network. */
  lan = false
  /** Whether the relay serves this device; false models a local network with no server reachable. */
  relay = true
  /** Whether this device still receives what the others wrote while it was away. */
  catchingUp = false
  /** Whether it holds the account's key while `disabled`, so documents open and their changes wait. */
  keyHeld = false
  private readonly docs = new Map<string, Y.Doc>()
  private readonly local = new Map<string, string>()
  private readonly outbox: Array<{ name: string; update: Uint8Array }> = []
  private readonly inbox: Array<{ name: string; update: Uint8Array }> = []
  /** The shared projects member accounts on this device joined, by project id. */
  readonly projects = new Map<string, Set<string>>()

  /**
   * @param network - the shared network.
   * @param id - the device id.
   * @param state - the starting state.
   */
  constructor(private readonly network: MemorySyncNetwork, readonly id: string, public state: SyncState) {}

  private docOf(name: string): Y.Doc {
    let doc = this.docs.get(name)
    if (doc === undefined) {
      doc = new Y.Doc({ gcFilter: collectable })
      doc.on('update', (update: Uint8Array, origin: unknown) => {
        if (origin === REMOTE) return
        if (this.state === 'online') this.network.broadcast(this, name, update)
        else this.outbox.push({ name, update })
      })
      this.docs.set(name, doc)
      // Like the relay's backlog, a document opened late starts from what online devices already hold.
      if (this.state === 'online') {
        for (const other of this.network.devices) {
          const held = other.state === 'online' ? other.docs.get(name) : undefined
          if (other !== this && held !== undefined) Y.applyUpdate(doc, Y.encodeStateAsUpdate(held), REMOTE)
        }
      }
    }
    return doc
  }

  /**
   * Apply another device's update, or hold it while offline.
   * @param name - the document.
   * @param update - the update.
   */
  receive(name: string, update: Uint8Array): void {
    if (this.state !== 'online') {
      this.inbox.push({ name, update })
      return
    }
    Y.applyUpdate(this.docOf(name), update, REMOTE)
    this.documentChanged?.(`id:${name}`)
  }

  /**
   * Change connectivity; coming online exchanges everything held meanwhile.
   * @param state - the new state.
   */
  setState(state: SyncState): void {
    this.state = state
    if (state !== 'online') return
    for (const { name, update } of this.outbox.splice(0)) this.network.broadcast(this, name, update)
    for (const { name, update } of this.inbox.splice(0)) this.receive(name, update)
  }

  /**
   * This device's id in a scope: a shared project's scope has its own, as the provider's project store does.
   * @param owner - the account or project scope.
   * @returns the device id.
   */
  deviceIn(owner: string): string {
    return owner.startsWith('project-') ? `${this.id}/${owner}` : this.id
  }

  /** @returns this device as the `ctx.sync` surface Consumers use. */
  asSync(): Sync {
    const key = (owner: string, name: string): string => this.network.key(owner, name)
    const joined = (owner: string): boolean => !owner.startsWith('project-') || this.projects.has(owner.slice('project-'.length))
    const surface = {
      status: (owner: string): SyncStatus => {
        // Documents keep travelling the local network, so only the relay's reachability decides the state.
        if (!joined(owner)) return { state: 'starting', pending: 0, queued: 0 }
        const state: SyncState = this.relay ? this.state : 'offline'
        const status: SyncStatus = { state, pending: this.outbox.length, queued: this.outbox.length }
        if (state === 'disabled') return this.keyHeld ? { ...status, documents: true } : status
        return { ...status, device: this.deviceIn(owner) as DeviceId, ...this.catchingUp ? { catchingUp: true } : {} }
      },
      joinProject: (projectId: string, member: string, _key: Uint8Array): string => {
        const members = this.projects.get(projectId) ?? new Set<string>()
        members.add(member)
        this.projects.set(projectId, members)
        return `project-${projectId}`
      },
      projectMembers: (projectId: string): ReadonlySet<string> => new Set(this.projects.get(projectId)),
      projectOf: (scope: string): string | undefined => {
        const id = scope.startsWith('project-') ? scope.slice('project-'.length) : undefined
        return id !== undefined && this.projects.has(id) ? id : undefined
      },
      leaveProject: (projectId: string, member: string): Promise<void> => {
        const members = this.projects.get(projectId)
        members?.delete(member)
        if (members?.size === 0) this.projects.delete(projectId)
        return Promise.resolve()
      },
      synchronize: (): Promise<void> => this.state === 'online' && this.relay ? Promise.resolve() : Promise.reject(new Error('offline')),
      documentId: (owner: string, name: string): string => `id:${key(owner, name)}`,
      openDocument: (owner: string, name: string): Promise<SyncDocument> =>
        Promise.resolve({ doc: this.docOf(key(owner, name)), close: () => {} }),
      documentEntries: (owner: string, name: string, maps: readonly string[]): Promise<Record<string, Record<string, unknown[]>>> =>
        Promise.resolve(Object.fromEntries(maps.map(map => [map, Object.fromEntries(
          [...(this.docs.get(key(owner, name))?.getMap(map).entries() ?? [])].map(([entry, value]) => [entry, [value]]),
        )]))),
      retireDocument: (owner: string, name: string): Promise<void> => {
        this.docs.delete(key(owner, name))
        return Promise.resolve()
      },
      storedDocuments: (): ReadonlyMap<string, string> => new Map([...this.docs].map(([name, doc]) => [`id:${name}`, versionOf(doc)])),
      documentVersion: (_owner: string, id: string): string | undefined => {
        const doc = this.docs.get(id.replace(/^id:/, ''))
        return doc === undefined ? undefined : versionOf(doc)
      },
      localValue: (owner: string, name: string): string | undefined => this.local.get(key(owner, name)),
      setLocalValue: (owner: string, name: string, value: string): void => { this.local.set(key(owner, name), value) },
      appendStream: (owner: string, name: string, payload: Uint8Array): Promise<void> => {
        const stream = key(owner, name)
        const batches = this.network.streams.get(stream) ?? []
        batches.push({ seq: this.network.nextSeq(), payload })
        this.network.streams.set(stream, batches)
        this.network.broadcastStream(this, stream, payload)
        return Promise.resolve()
      },
      linked: (): Promise<number> => Promise.resolve(this.lan ? this.network.devices.length - 1 : 0),
      watchStream: (owner: string, name: string, listener: (payload: Uint8Array) => void): (() => void) => {
        const watched = `${this.id}/${key(owner, name)}`
        const listeners = this.network.streamWatchers.get(watched) ?? new Set()
        this.network.streamWatchers.set(watched, listeners)
        listeners.add(listener)
        return () => {
          listeners.delete(listener)
          if (listeners.size === 0) this.network.streamWatchers.delete(watched)
        }
      },
      acquireLease: (owner: string, name: string, ttlMs: number): Promise<SyncLease> => {
        if (this.state !== 'online' || !this.relay) return Promise.reject(new Error('exclusive sync work needs a connection'))
        const lease = key(owner, name)
        const device = this.deviceIn(owner)
        const held = this.network.leases.get(lease)
        const now = this.network.now()
        if (held !== undefined && held.holder !== device && held.expiresAt > now) {
          return Promise.resolve({ granted: false, holder: held.holder as DeviceId, expiresAt: held.expiresAt })
        }
        this.network.leases.set(lease, { holder: device, expiresAt: now + ttlMs })
        return Promise.resolve({ granted: true, holder: device as DeviceId, expiresAt: now + ttlMs })
      },
      releaseLease: (owner: string, name: string): Promise<void> => {
        if (this.state !== 'online' || !this.relay) return Promise.reject(new Error('exclusive sync work needs a connection'))
        const lease = key(owner, name)
        if (this.network.leases.get(lease)?.holder === this.deviceIn(owner)) this.network.leases.delete(lease)
        return Promise.resolve()
      },
      readStream: (owner: string, name: string, after: number): Promise<{ batches: SyncStreamBatch[]; more: boolean }> => {
        if (this.state !== 'online' || !this.relay) return Promise.reject(new Error('reading a stream needs a connection to the relay'))
        const pending = (this.network.streams.get(key(owner, name)) ?? []).filter(batch => batch.seq > after)
        return Promise.resolve({ batches: pending.slice(0, 2), more: pending.length > 2 })
      },
    }
    return surface as unknown as Sync
  }
}
