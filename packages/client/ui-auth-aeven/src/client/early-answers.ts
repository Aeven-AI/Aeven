/**
 * The client's side of the requests a page sent before its code had loaded ({@link ./early-requests.ts}).
 * @module @aeven/client-ui-auth-aeven/src/client/early-answers
 */
import { EARLY_NOTES_KEY, type EarlyNote, type EarlyRead, type EarlyRequest, type SentEarly } from './early-requests.ts'
import { storage } from './auth/services/session.ts'
import { tellEarlyWorker } from './early-worker.ts'

/** The answers a page's first requests may take, until the page has drawn its first data. */
export interface EarlyAnswers {
  /**
   * Take the answer to a request the page sent early, and note the request for the next visit to send early.
   * @param endpoint - the Remote endpoint.
   * @param payload - the request payload.
   * @returns the id the request was sent under and its answer, or undefined when the page sent no such request.
   */
  take(endpoint: string, payload: unknown): Pick<EarlyRequest, 'rpcId' | 'response'> | undefined
  /**
   * Stop taking and noting, drop the answers nobody took, keep the noted requests for the next visit, and tell the
   * page's service worker of them.
   */
  close(): void
}

/**
 * The kept notes of every account, as stored.
 * @returns the notes by account id; none when storage holds nothing that parses.
 */
export function keptNotes(): Record<string, EarlyNote[]> {
  try {
    return JSON.parse(storage.getItem(EARLY_NOTES_KEY) ?? '{}') as Record<string, EarlyNote[]>
  } catch {
    // Unparsable storage holds no notes; the next close replaces it.
    return {}
  }
}

/**
 * Discard the reads kept for one account, so a signed-out browser holds nothing about it.
 * @param userId - the account to forget.
 */
export function forgetEarlyReads(userId: string | null): void {
  if (userId === null) return
  const { [userId]: removed, ...rest } = keptNotes()
  if (removed !== undefined) storage.setItem(EARLY_NOTES_KEY, JSON.stringify(rest))
}

/**
 * Hand the page's service worker an account's kept reads under a bearer the page just received, so the worker never
 * sends them under the one it replaced.
 * @param userId - the account.
 * @param bearer - its new bearer.
 */
export function renewEarlyReads(userId: string, bearer: string): void {
  tellEarlyWorker(userId, bearer, keptNotes()[userId] ?? [])
}

/**
 * Take over the requests the inline script sent, for the account and bearer the page runs as.
 *
 * Requests sent as another account, or under a bearer the page no longer holds, are dropped unread.
 * @param page - the window the inline script wrote to.
 * @param page.__AVN_EARLY__ - what the inline script left.
 * @param page.location - the page address, noted with a read that depends on it.
 * @param page.location.pathname - its path.
 * @param held - the account the page restored and the bearer it holds.
 * @param held.userId - the account.
 * @param held.bearer - its bearer, or undefined when the page holds none.
 * @param reads - the reads a page may send early.
 * @returns the answers to take.
 */
export function adoptEarlyRequests(
  page: { __AVN_EARLY__?: SentEarly; readonly location: { readonly pathname: string } },
  held: { readonly userId: string; readonly bearer: string | undefined },
  reads: readonly EarlyRead[],
): EarlyAnswers {
  const sent = page.__AVN_EARLY__
  delete page.__AVN_EARLY__
  const requests = sent !== undefined && sent.userId === held.userId && sent.bearer === held.bearer ? [...sent.requests] : []
  const notes = new Map<string, EarlyNote>()
  let open = true
  return {
    take(endpoint, payload) {
      const read = open ? reads.find(item => item.endpoint === endpoint) : undefined
      if (read === undefined) return undefined
      const text = JSON.stringify(payload)
      if (!notes.has(endpoint)) {
        notes.set(endpoint, { endpoint, payload: text, ...read.perAddress === true ? { path: page.location.pathname } : {} })
      }
      const index = requests.findIndex(item => item.endpoint === endpoint && item.payload === text)
      return index === -1 ? undefined : requests.splice(index, 1)[0]
    },
    close() {
      if (!open) return
      open = false
      requests.length = 0
      const kept = keptNotes()
      // A read this visit did not make, such as the chat of another address, stays kept for a visit that does.
      const before = (kept[held.userId] ?? []).filter(note => reads.some(read => read.endpoint === note.endpoint))
      const after = [...before.filter(note => !notes.has(note.endpoint)), ...notes.values()]
      if (JSON.stringify(after) !== JSON.stringify(kept[held.userId] ?? [])) {
        storage.setItem(EARLY_NOTES_KEY, JSON.stringify({ ...kept, [held.userId]: after }))
      }
      if (held.bearer !== undefined) tellEarlyWorker(held.userId, held.bearer, after)
    },
  }
}
