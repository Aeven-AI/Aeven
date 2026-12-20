/**
 * Keeps one device's claim on exclusive work of an account. A lease belongs to the device, so several Consumers
 * on one Host may hold the same name; on different devices only one holds it at a time.
 */
import type { Sync } from './index.ts'

/** Timing a Consumer configures. */
export interface LeaseHolderTiming {
  /** Lifetime requested on each renewal, in milliseconds. */
  ttlMs: number
  /** Interval between renewals, in milliseconds; shorter than {@link ttlMs}. */
  renewMs: number
}

/** Optional collaborators of a {@link LeaseHolder}. */
export interface LeaseHolderOptions {
  /** Clock the lease's local expiry is kept by; `Date.now` unless given. */
  now?: () => number
  /**
   * Called when whether this device holds the lease differs from the last state reported, including a lease
   * that expired between renewals, and when the relay newly gives a lease this device no longer holds to another
   * device: a lease that lapsed while the relay was unreachable is reported once as not held, then again once the
   * relay answers that another device holds it, which {@link LeaseHolder.refused} then reads true.
   */
  changed?: (held: boolean) => void
}

/** One account's claim on one kind of exclusive work. */
export class LeaseHolder {
  private expiresAt = 0
  private timer: ReturnType<typeof setInterval> | undefined
  private renewing: Promise<void> | undefined
  private readonly now: () => number
  /** The state {@link LeaseHolderOptions.changed} last received. */
  private reported: boolean
  /** Whether the relay's last answer gave the lease to another device. */
  private lostToOther = false
  /** Whether this device held the lease since the last report of another device taking it. */
  private heldSinceRefusal = false
  /** Set once another holder of this device replaced this one; it renews and reports nothing more. */
  private retired = false
  /** Set by {@link dispose} and {@link retire}: a late {@link start}, as of a turn that begins while its Host stops, does nothing. */
  private ended = false

  /**
   * @param sync - the account sync service.
   * @param owner - the account.
   * @param name - logical name of the work, hidden from the relay.
   * @param timing - requested lifetime and renewal interval.
   * @param options - clock and change listener.
   */
  constructor(
    private readonly sync: Sync,
    private readonly owner: string,
    private readonly name: string,
    private readonly timing: LeaseHolderTiming,
    private readonly options: LeaseHolderOptions = {},
  ) {
    this.now = options.now ?? Date.now
    this.reported = this.held()
  }

  /**
   * Whether this device may do the work now: always while sync does not serve the account, and otherwise only
   * while this device holds an unexpired lease.
   * @returns whether to run the work.
   */
  held(): boolean {
    const state = this.sync.status(this.owner).state
    if (state === 'disabled' || state === 'starting') return true
    return this.now() < this.expiresAt
  }

  /**
   * Whether the relay's last answer gave the lease to another device. An unreachable relay leaves the answer
   * before it in place, so a lease that only expired between failed renewals reads false.
   * @returns whether another device holds the lease.
   */
  refused(): boolean {
    return this.lostToOther
  }

  /** Take the lease when free and keep renewing it until {@link pause}; after {@link dispose} or {@link retire} this does nothing. */
  start(): void {
    if (this.ended || this.timer !== undefined) return
    this.timer = setInterval(() => { void this.renew() }, this.timing.renewMs)
    void this.renew()
  }

  /**
   * Try once to take or renew the lease. A failure keeps the previous local expiry, so the work stops when it
   * passes.
   * @returns when this attempt ends.
   */
  renew(): Promise<void> {
    this.renewing ??= (async () => {
      const requested = this.now()
      try {
        const lease = await this.sync.acquireLease(this.owner, this.name, this.timing.ttlMs)
        this.expiresAt = lease.granted ? requested + this.timing.ttlMs : 0
        this.lostToOther = !lease.granted
      } catch {
        // An unreachable relay keeps the previous expiry; held() turns false once it passes.
      }
      if (this.retired) return
      const after = this.held()
      if (after) this.heldSinceRefusal = true
      // A lease that lapsed is reported as not held, and again once another device turns out to hold it.
      const takenOver = !after && this.lostToOther && this.heldSinceRefusal
      if (takenOver) this.heldSinceRefusal = false
      if (after === this.reported && !takenOver) return
      this.reported = after
      this.options.changed?.(after)
    })().finally(() => { this.renewing = undefined })
    return this.renewing
  }

  /**
   * Stop renewing and give the lease up until {@link start} runs again, such as for a machine about to sleep.
   * @returns when the release attempt ends.
   */
  async pause(): Promise<void> {
    if (this.timer !== undefined) clearInterval(this.timer)
    this.timer = undefined
    await this.renewing
    if (this.expiresAt === 0) return
    this.expiresAt = 0
    await this.sync.releaseLease(this.owner, this.name).catch(() => {
      // The relay lets an unreleased lease expire on its own.
    })
  }

  /**
   * Stop renewing without giving the lease up, for a holder that another holder of this device replaces: the relay
   * names a lease by device and name, so a release from this one would give up its replacement's lease too.
   * @returns when a renewal in flight ends.
   */
  async retire(): Promise<void> {
    this.retired = true
    this.ended = true
    if (this.timer !== undefined) clearInterval(this.timer)
    this.timer = undefined
    await this.renewing
    this.expiresAt = 0
    this.lostToOther = false
  }

  /**
   * End the holder: stop renewing for good and give the lease up so another device can take it.
   * @returns when the release attempt ends.
   */
  async dispose(): Promise<void> {
    this.ended = true
    await this.pause()
    this.lostToOther = false
  }
}
