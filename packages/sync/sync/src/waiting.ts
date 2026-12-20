/**
 * Remembers what changed here while an account's document could not open, for a Consumer that publishes it later.
 */
import type { Context } from '@deepseek-ai/cordis'

/**
 * The keys of one document changed here while it could not open, each with the time of the change, so a change
 * published afterwards still counts from when it was made. They are kept as device-local values and survive a restart;
 * while sync knows nothing of the account yet, they stay in memory.
 */
export class WaitingKeys {
  private readonly keys = new Map<string, Map<string, number | undefined>>()

  /**
   * @param ctx - the Consumer's context; `sync` is read optionally.
   * @param document - names the keys among the account's device-local values: `<document>/waiting` holds them as a JSON
   * array, and `<document>/waiting-times` their times as a JSON object.
   */
  constructor(private readonly ctx: Context, private readonly document: string) {}

  /**
   * Remember a change; a later change of the same key replaces its time.
   * @param owner - the account.
   * @param key - the changed key.
   * @param at - when it changed, in milliseconds since the Unix epoch.
   */
  add(owner: string, key: string, at: number): void {
    this.held(owner).set(key, at)
    this.keep(owner)
  }

  /**
   * The account's waiting keys, with those an earlier run of this Host left.
   * @param owner - the account.
   * @returns when each key changed; undefined for a key that an earlier build left without its time.
   */
  of(owner: string): ReadonlyMap<string, number | undefined> {
    return this.held(owner)
  }

  /**
   * Forget the account's waiting keys once they are published.
   * @param owner - the account.
   */
  clear(owner: string): void {
    if (this.held(owner).size === 0) return
    this.held(owner).clear()
    this.keep(owner)
  }

  private held(owner: string): Map<string, number | undefined> {
    let held = this.keys.get(owner)
    if (held === undefined) {
      const keys = this.stored(owner, 'waiting')
      const times = this.stored(owner, 'waiting-times') as Record<string, unknown> | null | undefined
      held = new Map((Array.isArray(keys) ? keys : []).filter(key => typeof key === 'string').map((key) => {
        const at = times?.[key]
        return [key, typeof at === 'number' ? at : undefined]
      }))
      this.keys.set(owner, held)
    }
    return held
  }

  private stored(owner: string, name: string): unknown {
    try {
      return JSON.parse(this.ctx.get('sync')?.localValue(owner, `${this.document}/${name}`) ?? 'null')
    } catch {
      // Sync holds nothing for the account yet, so no earlier run left a key.
      return null
    }
  }

  private keep(owner: string): void {
    const sync = this.ctx.get('sync')
    const held = this.held(owner)
    try {
      sync?.setLocalValue(owner, `${this.document}/waiting`, JSON.stringify([...held.keys()]))
      sync?.setLocalValue(owner, `${this.document}/waiting-times`, JSON.stringify(Object.fromEntries(held)))
    } catch {
      // Sync holds nothing for the account yet; the keys stay in memory until it does.
    }
  }
}
