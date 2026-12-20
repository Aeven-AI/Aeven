/**
 * The time of a synced write, by which every device keeps the later of two writes.
 */
import { accountNow } from './clock.ts'

/**
 * A time for a write that replaces one made at `previous`: now, or just after `previous` when the clock of the device
 * that wrote it is ahead of this one's, so a write made after seeing another always counts as the later one.
 * @param previous - when the replaced state was written, in milliseconds since the Unix epoch; absent for a first write.
 * @param at - when the change was made, for one published after the fact; now when absent.
 * @returns milliseconds since the Unix epoch.
 */
export function laterThan(previous: number | undefined, at: number = accountNow()): number {
  return Math.max(at, (previous ?? 0) + 1)
}
