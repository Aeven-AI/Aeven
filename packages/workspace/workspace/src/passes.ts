/**
 * Reconciling passes that run one at a time per account.
 * @module
 */

/**
 * Runs each account's passes one after another. Requests made before a waiting pass starts share that pass, since it
 * reads every change made until then, so a burst of changes runs one pass after the current one.
 */
export class AccountPasses {
  /** Each account's latest pass, which the next one starts after. */
  private readonly latest = new Map<string, Promise<void>>()
  /** Each account's pass that has not started yet. */
  private readonly queued = new Map<string, Promise<void>>()

  /**
   * @param pass - runs one pass of an account; it handles its own failure, and a rejection reaches the callers of `run`.
   * @param ready - what every account's first pass waits for; it must not reject.
   */
  constructor(
    private readonly pass: (owner: string) => Promise<void>,
    private readonly ready: Promise<void> = Promise.resolve(),
  ) {}

  /**
   * Run a pass of an account that reads every change made before this call.
   * @param owner - the account.
   * @returns once that pass ended.
   */
  run(owner: string): Promise<void> {
    const waiting = this.queued.get(owner)
    if (waiting !== undefined) return waiting
    const next = (): Promise<void> => {
      this.queued.delete(owner)
      return this.pass(owner)
    }
    const pass = (this.latest.get(owner) ?? this.ready).then(next, next)
    this.queued.set(owner, pass)
    this.latest.set(owner, pass)
    return pass
  }

  /**
   * Wait for the passes requested so far, whether they succeed or fail.
   * @returns once every one of them ended.
   */
  async settled(): Promise<void> {
    await Promise.allSettled(this.latest.values())
  }
}
