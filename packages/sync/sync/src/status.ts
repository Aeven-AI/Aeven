/**
 * What an account's sync status allows a Consumer to do.
 */
import { accountNow } from './clock.ts'
import type { SyncStatus } from './index.ts'

/**
 * Whether an account's documents open on this device: it holds the account's key, whether or not it exchanges changes
 * now. A Consumer that mirrors records into a document opens it whenever this holds, so a change made while the user
 * has sync off waits in the document instead of being lost.
 * @param status - the account's status, or undefined without account sync.
 * @returns whether `openDocument` serves the account.
 */
export function opensDocuments(status: SyncStatus | undefined): boolean {
  return status !== undefined && status.state !== 'starting' && (status.state !== 'disabled' || status.documents === true)
}

/**
 * Whether this device is connected and holds everything the account's other devices had sent. Documents open and change
 * before that, so a Consumer asks this before it acts on what a document lacks, such as publishing an old local record
 * the account does not name, and asks again at the next `sync/status`, which follows when the rest arrived. A change the
 * person makes is published without asking.
 * @param status - the account's status, or undefined without account sync.
 * @returns whether what a document lacks is missing from the account.
 */
export function caughtUp(status: SyncStatus | undefined): boolean {
  return status !== undefined && status.state === 'online' && status.catchingUp !== true
}

/** What a device entry says about the device's connection. */
export interface DevicePresence {
  /** When the device last stamped its entry, in milliseconds since the Unix epoch; absent for one that never did. */
  readonly seenAt?: number
  /** The device said that it leaves. Its next stamp removes the mark. */
  readonly offline?: boolean
  /** The device serves browser sessions and is always on, so it stamps no presence. */
  readonly alwaysOn?: boolean
}

/**
 * Whether a device that stamps its presence did so recently and has not said that it leaves.
 * @param entry - the device's entry.
 * @param windowMs - how long a stamp counts.
 * @returns whether the device is connected; false for an always-on device, which stamps nothing.
 */
export function devicePresent(entry: DevicePresence | undefined, windowMs: number): boolean {
  return entry?.seenAt !== undefined && entry.alwaysOn !== true && entry.offline !== true && accountNow() - entry.seenAt <= windowMs
}

/**
 * Whether a device is known to be gone: it said that it leaves, or its last stamp is too old. A device that never
 * stamped its presence is neither gone nor present.
 * @param entry - the device's entry.
 * @param windowMs - how long a stamp counts.
 * @returns whether the device is gone.
 */
export function deviceGone(entry: DevicePresence | undefined, windowMs: number): boolean {
  if (entry?.offline === true) return true
  return entry?.seenAt !== undefined && entry.alwaysOn !== true && accountNow() - entry.seenAt > windowMs
}
