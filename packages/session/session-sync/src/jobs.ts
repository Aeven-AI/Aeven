/**
 * The account's shared background jobs: each device writes one entry per session it runs jobs of into the synced
 * `sessions/jobs` document, and reads the entries the other devices wrote. A device confirms all its entries at once
 * with one timestamp in the `seen` map; entries whose device stopped confirming them within the lease, or shut down,
 * stop reading as current. Requests for a job, such as a stop, go to the device that runs it through the same
 * document and are read once.
 * @module @aeven/session-sync/jobs
 */

import { randomUUID } from 'node:crypto'
import type { Map as YMap, YMapEvent, Transaction } from 'yjs'
import type { SessionId } from '@aeven/session'
import type { SharedDeviceJobs } from '@aeven/session-handoff'
import { accountNow, type SyncDocument } from '@aeven/sync'

/** The document the account's devices share their background jobs in. */
export const JOBS = 'sessions/jobs'

/** One device's jobs of one session. */
interface JobsEntry {
  /** The device running them. */
  device: string
  session: string
  /** The jobs, in the publishing Consumer's vocabulary. */
  jobs: unknown
}

/** One request for a job, addressed to the device that runs it. */
interface JobRequestEntry {
  /** The device the request is for. */
  device: string
  session: string
  /** The request, in the asking Consumer's vocabulary. */
  request: unknown
  /** When it was made, in milliseconds since the Unix epoch. */
  at: number
}

/** How the shared jobs read the account's devices and report changes. */
export interface SharedJobsHost {
  /** @returns this device's id, or undefined before the sync provider named it. */
  device(): string | undefined
  /**
   * @param device - a device id.
   * @returns its name and whether it shut down cleanly, or undefined while the device list does not name it.
   */
  deviceEntry(device: string): { readonly name: string; readonly offline?: boolean } | undefined
  /** How long a share stays current without its device confirming it, in milliseconds; Infinity when it never lapses. */
  readonly ttlMs: number
  /** Receives a session whose jobs another device shares changed, or whose share lapsed. */
  changed(sessionId: SessionId): void
  /** Receives a request another device made for a job of a session this device runs. */
  requested(sessionId: SessionId, request: unknown): void
}

/** This device's view of the synced `sessions/jobs` document. */
export class SharedJobs {
  /** Per other device, the timer that reports its shares again once its confirmation lapses. */
  private readonly lapses = new Map<string, ReturnType<typeof setTimeout>>()
  private closed = false

  /**
   * @param handle - the open `sessions/jobs` document.
   * @param host - device identity, presence, lease, and change reporting.
   */
  constructor(private readonly handle: SyncDocument, private readonly host: SharedJobsHost) {}

  private entries(): YMap<JobsEntry> {
    return this.handle.doc.getMap<JobsEntry>('jobs')
  }

  private seen(): YMap<number> {
    return this.handle.doc.getMap<number>('seen')
  }

  private requests(): YMap<JobRequestEntry> {
    return this.handle.doc.getMap<JobRequestEntry>('requests')
  }

  /**
   * Withdraw what an earlier run of this device left, since its jobs ended with it, and start reading the other
   * devices' shares and the requests for this device.
   */
  start(): void {
    const me = this.host.device()
    if (me !== undefined) {
      this.handle.doc.transact(() => {
        for (const [key, entry] of [...this.entries().entries()]) if (entry.device === me) this.entries().delete(key)
        for (const [key, entry] of [...this.requests().entries()]) if (entry.device === me) this.requests().delete(key)
        this.seen().delete(me)
      })
    }
    this.entries().observe((event: YMapEvent<JobsEntry>, transaction: Transaction) => {
      if (transaction.local) return
      const sessions = new Set<string>()
      for (const [key, change] of event.changes.keys) {
        const entry = this.entries().get(key) ?? change.oldValue as JobsEntry | undefined
        if (entry !== undefined) sessions.add(entry.session)
      }
      for (const session of sessions) this.host.changed(session as SessionId)
    })
    this.seen().observe((event: YMapEvent<number>, transaction: Transaction) => {
      if (transaction.local) return
      for (const device of event.keysChanged as Set<string>) this.watchLapse(device)
    })
    this.requests().observe((event: YMapEvent<JobRequestEntry>, transaction: Transaction) => {
      if (transaction.local) return
      for (const [key, change] of event.changes.keys) {
        if (change.action === 'delete') continue
        this.take(key)
      }
    })
    for (const device of this.seen().keys()) this.watchLapse(device)
  }

  /** Apply a request addressed to this device and remove it, so it is applied once. */
  private take(key: string): void {
    const entry = this.requests().get(key)
    if (entry === undefined || entry.device !== this.host.device()) return
    this.requests().delete(key)
    this.host.requested(entry.session as SessionId, entry.request)
  }

  /** Report another device's shares again once its confirmation lapses, so they stop showing. */
  private watchLapse(device: string): void {
    clearTimeout(this.lapses.get(device))
    this.lapses.delete(device)
    const at = this.seen().get(device)
    if (at === undefined || device === this.host.device() || !Number.isFinite(this.host.ttlMs)) return
    this.lapses.set(device, setTimeout(() => {
      this.lapses.delete(device)
      if (this.closed) return
      for (const entry of this.entries().values()) if (entry.device === device) this.host.changed(entry.session as SessionId)
    }, Math.max(0, at + this.host.ttlMs - accountNow()) + 1))
  }

  /**
   * Share this device's jobs of a session, or withdraw the share.
   * @param sessionId - the session.
   * @param jobs - the jobs, or undefined to withdraw them.
   */
  publish(sessionId: SessionId, jobs: unknown): void {
    const me = this.host.device()
    if (me === undefined || this.closed) return
    const key = `${me}:${sessionId}`
    if (jobs === undefined) {
      if (this.entries().has(key)) this.entries().delete(key)
      return
    }
    this.handle.doc.transact(() => {
      this.entries().set(key, { device: me, session: sessionId, jobs })
      this.seen().set(me, accountNow())
    })
  }

  /**
   * The current shares of the other devices for a session.
   * @param sessionId - the session.
   * @returns one entry per device that shares jobs of it, is not shut down, and confirmed them within the lease.
   */
  of(sessionId: SessionId): readonly SharedDeviceJobs[] {
    const me = this.host.device()
    const now = accountNow()
    const shared: SharedDeviceJobs[] = []
    for (const entry of this.entries().values()) {
      if (entry.session !== sessionId || entry.device === me) continue
      const at = this.seen().get(entry.device)
      if (at === undefined || at + this.host.ttlMs < now) continue
      const device = this.host.deviceEntry(entry.device)
      if (device?.offline === true) continue
      shared.push({ runner: { device: entry.device, name: device?.name ?? '' }, jobs: entry.jobs })
    }
    return shared
  }

  /**
   * Address a request to the device that runs a job.
   * @param sessionId - the session.
   * @param device - that device's id.
   * @param request - the request.
   */
  request(sessionId: SessionId, device: string, request: unknown): void {
    if (this.closed) return
    this.requests().set(randomUUID(), { device, session: sessionId, request, at: accountNow() })
  }

  /** Confirm this device's shares, and drop requests no device read within the lease. */
  renew(): void {
    const me = this.host.device()
    if (me === undefined || this.closed) return
    const now = accountNow()
    this.handle.doc.transact(() => {
      if ([...this.entries().values()].some(entry => entry.device === me)) this.seen().set(me, now)
      for (const [key, entry] of [...this.requests().entries()]) {
        if (entry.at + this.host.ttlMs < now) this.requests().delete(key)
      }
    })
  }

  /** Withdraw this device's shares, whose jobs end with this process, and stop reading. */
  dispose(): void {
    if (this.closed) return
    this.closed = true
    for (const timer of this.lapses.values()) clearTimeout(timer)
    this.lapses.clear()
    const me = this.host.device()
    if (me !== undefined) {
      this.handle.doc.transact(() => {
        for (const [key, entry] of [...this.entries().entries()]) if (entry.device === me) this.entries().delete(key)
        this.seen().delete(me)
      })
    }
    this.handle.close()
  }
}
