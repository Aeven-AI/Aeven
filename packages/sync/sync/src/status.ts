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
