/**
 * The requests a page sends before its client code has loaded.
 *
 * The page's HTML carries this file as an inline script, so it imports nothing. A signed-in page repeats the reads
 * its last visit began with, under the bearer the browser holds, and the client takes each answer in place of sending
 * the request again ({@link ./early-answers.ts}). Only requests are kept between visits, never their answers. Where a
 * service worker controls the page, it sends the same requests when the page is requested and answers this script's
 * with them ({@link ./early-worker.ts}).
 * @module @aeven/client-ui-auth-aeven/src/client/early-requests
 */

/** `localStorage` key of the account the browser is signed in as. */
export const USER_ID_KEY = 'userId'
/** `localStorage` key of the bearer tokens, by account id. */
export const BEARERS_KEY = 'appBearers'
/** `sessionStorage` key present while the tab signs a reader in to an app, whose session is not the browser's. */
export const APP_SIGN_IN_KEY = 'aeven.appSignIn'
/** `localStorage` key of the reads each account's last visit began with, by account id. */
export const EARLY_NOTES_KEY = 'aevenEarlyReads'
/** Seconds before its expiry at which a bearer is renewed instead of sent. */
export const EXPIRY_MARGIN_SECONDS = 120
/** The RPC channel the reads are posted to. */
export const EARLY_CHANNEL = '/api'

/** Request header marking a read the inline script sent, which is the only kind a service worker answers early. */
export const EARLY_MARK_HEADER = 'x-aeven-early'

/** A read a page may send early: one that changes nothing on the Host. */
export interface EarlyRead {
  /** The Remote endpoint, such as `session/list`. */
  readonly endpoint: string
  /** Set when the request depends on the page address, so only a visit to the same address repeats it. */
  readonly perAddress?: true
}

/** A read one visit began with, kept for the next. */
export interface EarlyNote {
  readonly endpoint: string
  /** JSON text of the request payload. */
  readonly payload: string
  /** The page path the request was sent from, for a read that depends on the address. */
  readonly path?: string
}

/** A request sent early, and its answer. */
export interface EarlyRequest {
  readonly endpoint: string
  /** JSON text of the request payload. */
  readonly payload: string
  /** The id the request was sent under, which its answer repeats. */
  readonly rpcId: string
  readonly response: Promise<Response>
}

/** What the inline script leaves for the client: the requests, and whose they are. */
export interface SentEarly {
  readonly userId: string
  readonly bearer: string
  readonly requests: EarlyRequest[]
}

/** The parts of a browser window the early requests use. */
export interface EarlyPage {
  readonly localStorage: Pick<Storage, 'getItem'>
  readonly sessionStorage: Pick<Storage, 'getItem'>
  readonly location: { readonly origin: string; readonly pathname: string }
  readonly crypto: { randomUUID?: () => string }
  fetch(input: string, init: RequestInit): Promise<Response>
  atob(data: string): string
  __AVN_EARLY__?: SentEarly
}

/** One early read as it is sent: everything of the request except the id it is sent under. */
export interface EarlyRequestParts {
  /** The request path, such as `/api/session/list`. */
  readonly url: string
  readonly headers: Record<string, string>
  /** The request body up to the JSON text of its id. */
  readonly before: string
  /** The request body after the JSON text of its id. */
  readonly after: string
}

/**
 * The time until which a bearer is worth sending.
 * @param atob - the window's base64 decoder.
 * @param bearer - the token.
 * @param userId - the account it must name.
 * @returns the epoch milliseconds at which it is renewed instead of sent, or undefined when it names another account
 *   or carries no expiry.
 */
export function bearerUsableUntil(atob: (data: string) => string, bearer: string, userId: string): number | undefined {
  const payload = bearer.split('.')[1]
  if (payload === undefined) return undefined
  const claims = JSON.parse(atob(payload)) as { exp?: unknown; userId?: unknown } | null
  if (typeof claims?.exp !== 'number' || claims.userId !== userId) return undefined
  return (claims.exp - EXPIRY_MARGIN_SECONDS) * 1000
}

/**
 * How one kept read is sent under a bearer.
 * @param bearer - the token.
 * @param note - the kept read.
 * @returns the request's path, headers, and body around its id.
 */
export function earlyRequestParts(bearer: string, note: Pick<EarlyNote, 'endpoint' | 'payload'>): EarlyRequestParts {
  return {
    url: `${EARLY_CHANNEL}/${note.endpoint}`,
    headers: { 'content-type': 'application/json', Authorization: `Bearer ${bearer}`, [EARLY_MARK_HEADER]: '1' },
    before: '{"type":"client-request","rpcId":',
    after: `,"method":${JSON.stringify(note.endpoint)},"payload":${note.payload}}`,
  }
}

/**
 * The bearer the browser holds for an account, when it is still worth sending.
 * @param page - the window.
 * @param userId - the account.
 * @returns the token, or undefined when none is held, it is near its expiry, or it names another account.
 */
function usableBearer(page: EarlyPage, userId: string): string | undefined {
  const bearers = JSON.parse(page.localStorage.getItem(BEARERS_KEY) ?? '{}') as Record<string, unknown> | null
  const bearer = bearers?.[userId]
  if (typeof bearer !== 'string') return undefined
  const until = bearerUsableUntil(data => page.atob(data), bearer, userId)
  return until !== undefined && until > Date.now() ? bearer : undefined
}

/**
 * The kept reads this visit may repeat.
 * @param page - the window.
 * @param userId - the account they were kept for.
 * @param reads - the reads a page may send early.
 * @returns at most one note per allowed endpoint, each with a payload that parses.
 */
function notesToRepeat(page: EarlyPage, userId: string, reads: readonly EarlyRead[]): EarlyNote[] {
  const kept = JSON.parse(page.localStorage.getItem(EARLY_NOTES_KEY) ?? '{}') as Record<string, unknown> | null
  const notes = kept?.[userId]
  if (!Array.isArray(notes)) return []
  const repeat: EarlyNote[] = []
  for (const read of reads) {
    const note = (notes as (Partial<EarlyNote> | null)[]).find(item => item?.endpoint === read.endpoint)
    if (note === undefined || note === null || typeof note.payload !== 'string') continue
    if (read.perAddress === true && note.path !== page.location.pathname) continue
    JSON.parse(note.payload)
    repeat.push({ endpoint: read.endpoint, payload: note.payload })
  }
  return repeat
}

/**
 * Send the reads the signed-in account's last visit began with.
 * @param page - the window.
 * @param reads - the reads a page may send early.
 * @returns the requests under way, or undefined when the page holds no usable bearer or nothing to repeat.
 */
function sendEarly(page: EarlyPage, reads: readonly EarlyRead[]): SentEarly | undefined {
  if (page.crypto.randomUUID === undefined || page.sessionStorage.getItem(APP_SIGN_IN_KEY) !== null) return undefined
  const userId = page.localStorage.getItem(USER_ID_KEY)
  if (userId === null || userId === '') return undefined
  const bearer = usableBearer(page, userId)
  if (bearer === undefined) return undefined
  const notes = notesToRepeat(page, userId, reads)
  if (notes.length === 0) return undefined
  const requests = notes.map((note): EarlyRequest => {
    const rpcId = page.crypto.randomUUID?.() ?? ''
    const parts = earlyRequestParts(bearer, note)
    const response = page.fetch(`${page.location.origin}${parts.url}`, {
      method: 'POST',
      headers: parts.headers,
      body: `${parts.before}${JSON.stringify(rpcId)}${parts.after}`,
    })
    // An answer nobody takes may fail unobserved; the client that takes it handles the failure itself.
    response.catch(() => undefined)
    return { endpoint: note.endpoint, payload: note.payload, rpcId, response }
  })
  return { userId, bearer, requests }
}

/**
 * Send the early reads and leave them on the window for the client.
 * @param page - the window.
 * @param reads - the reads a page may send early.
 */
export function startEarlyRequests(page: EarlyPage, reads: readonly EarlyRead[]): void {
  let sent: SentEarly | undefined
  try {
    sent = sendEarly(page, reads)
  } catch {
    // Storage a browser refuses to open, or a kept value that will not parse: the client sends every request itself.
    return
  }
  if (sent !== undefined) page.__AVN_EARLY__ = sent
}
