/**
 * What an account's sync status allows a Consumer to do.
 */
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
