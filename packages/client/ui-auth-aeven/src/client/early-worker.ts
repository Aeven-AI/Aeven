/**
 * What the page tells Aeven Web's service worker about the reads a visit begins with.
 *
 * The worker sees a page request before the document arrives, so it sends the kept reads then and answers the inline
 * script's requests ({@link ./early-requests.ts}) with them. It cannot read the page's storage: the page hands it the
 * requests ready to send, bearer included, after each visit's first data and after each bearer renewal. The worker
 * drops them when the page names another account or a sign-out to its file cache.
 * @module @aeven/client-ui-auth-aeven/src/client/early-worker
 */
import { appSignInRunning } from './auth/services/app-session.ts'
import { bearerUsableUntil, earlyRequestParts, type EarlyNote, type EarlyRequestParts } from './early-requests.ts'

/** The `type` of the message under which the service worker keeps early reads. */
export const EARLY_READS_KEPT = 'aeven-early-reads/kept'

/** One read as the worker keeps it: the request, and the page path it belongs to when it depends on the address. */
export interface WorkerEarlyRead extends Omit<EarlyRequestParts, 'headers'> {
  readonly path?: string
}

/** The message: one account's reads, the headers they are sent with, and the time until which the bearer is sent. */
export interface EarlyWorkerMessage {
  readonly type: typeof EARLY_READS_KEPT
  readonly account: string
  readonly usableUntil: number
  readonly headers: Record<string, string>
  readonly reads: readonly WorkerEarlyRead[]
}

/**
 * The message naming an account's kept reads under a bearer.
 * @param userId - the account.
 * @param bearer - its bearer.
 * @param notes - the reads kept for it.
 * @returns the message, or undefined when the bearer names another account or will not parse.
 */
export function earlyWorkerMessage(userId: string, bearer: string, notes: readonly EarlyNote[]): EarlyWorkerMessage | undefined {
  let usableUntil: number | undefined
  try {
    usableUntil = bearerUsableUntil(data => atob(data), bearer, userId)
  } catch {
    // A bearer whose claims are not base64 JSON is not sent early; the client sends every request itself.
    return undefined
  }
  if (usableUntil === undefined) return undefined
  const first = notes[0]
  return {
    type: EARLY_READS_KEPT,
    account: userId,
    usableUntil,
    headers: first === undefined ? {} : earlyRequestParts(bearer, first).headers,
    reads: notes.map((note) => {
      const { url, before, after } = earlyRequestParts(bearer, note)
      return { url, before, after, ...note.path === undefined ? {} : { path: note.path } }
    }),
  }
}

/**
 * Hand the page's service worker, where one is registered, the reads an account's next visit begins with. The account
 * that signs in to an app is not the browser's, so its page tells the worker nothing.
 * @param userId - the signed-in account.
 * @param bearer - the bearer the page holds for it.
 * @param notes - the reads kept for it.
 */
export function tellEarlyWorker(userId: string, bearer: string, notes: readonly EarlyNote[]): void {
  if (appSignInRunning()) return
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return
  const message = earlyWorkerMessage(userId, bearer, notes)
  if (message === undefined) return
  void navigator.serviceWorker.getRegistration().then((registration) => {
    const worker = registration?.active ?? registration?.waiting ?? registration?.installing
    worker?.postMessage(message)
  }, () => {
    // A browser that refuses service workers sends no reads from one; there is nothing to tell.
  })
}
