/**
 * The reader's agreement to how Æven's AI uses what they send, kept on this device for each account.
 *
 * Only a client whose store asks for it, the phone app, puts the question; a browser and the desktop app do not.
 * @module
 */

import { storage } from './session.ts'

/** The wording agreed to. Raise it when what the screen says about who receives data changes, so everyone is asked again. */
const WORDING = '1'

const key = (userId: string): string => `aeven.aiConsent.${userId}`

/**
 * Whether the reader agreed to the present wording on this device.
 * @param userId - the Aeven user id.
 * @returns true once they agreed and have not withdrawn it.
 */
export function aiConsentGiven(userId: string): boolean {
  return storage.getItem(key(userId)) === WORDING
}

/**
 * Keep the reader's agreement to the present wording.
 * @param userId - the Aeven user id.
 */
export function giveAiConsent(userId: string): void {
  storage.setItem(key(userId), WORDING)
}

/**
 * Take the reader's agreement back; the gate asks again before the application starts.
 * @param userId - the Aeven user id.
 */
export function withdrawAiConsent(userId: string): void {
  storage.removeItem(key(userId))
}
