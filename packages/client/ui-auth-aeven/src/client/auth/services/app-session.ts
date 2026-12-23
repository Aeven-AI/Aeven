/**
 * The session a sign-in to an app site runs in, held by this tab alone.
 *
 * An app's sign-in never uses the account the browser is signed in to Aeven with, and never changes it: the reader
 * signs in, or up, for the app, and the browser's own session stays as it was. While one runs, the page keeps its
 * credential in `sessionStorage` instead of `localStorage` and its requests carry no cookie. It ends once the page
 * returns to the app. Under the `window` provider flow a sign-in finishes in another window, which this tab's storage
 * does not reach, so it runs only under `redirect`.
 * @module
 */
import { oauthFlow } from './config.ts'
import { isAppAuthorizeRoute, isAuthRoute } from './routes.ts'

/** `sessionStorage` key naming the sign-in this tab runs, by its `client_id` and `state`. */
const RUNNING_KEY = 'aeven.appSignIn'

/** What every other key of a running sign-in starts with, so its end removes them all. */
const PREFIX = `${RUNNING_KEY}:`

/** `localStorage` key of the sign-in that last left for a provider, whose app may return it to another tab. */
const LEFT_KEY = 'aeven.appSignIn.left'

/** How long a provider may take; the server keeps a handed-off sign-in as long. */
const LEFT_TTL_MS = 10 * 60 * 1000

/** A sign-in that left for a provider. */
interface LeftSignIn {
  /** The app sign-in page's path and query. */
  readonly address: string
  readonly until: number
}

/** Run one storage access; a browser that refuses storage holds nothing, and the app's sign-in then uses the page. */
function attempt<T>(access: () => T): T | undefined {
  try {
    return access()
  } catch {
    // Private modes and blocked site data throw on access.
    return undefined
  }
}

/**
 * Whether this tab signs a reader in to an app.
 * @returns true from the app's request until the page returns to the app.
 */
export function appSignInRunning(): boolean {
  return attempt(() => window.sessionStorage.getItem(RUNNING_KEY)) != null
}

/**
 * The key a value of the running sign-in is kept under in `sessionStorage`.
 * @param key - the key the value has in `localStorage` outside a sign-in to an app.
 * @returns the prefixed key.
 */
export function appSessionKey(key: string): string {
  return PREFIX + key
}

/** Remove everything the running sign-in kept. */
export function clearAppSignIn(): void {
  attempt(() => {
    for (const key of Object.keys(window.sessionStorage)) {
      if (key === RUNNING_KEY || key.startsWith(PREFIX)) window.sessionStorage.removeItem(key)
    }
    window.localStorage.removeItem(LEFT_KEY)
  })
}

/** Start the sign-in an app sign-in page's query names, with nobody signed in. */
function start(search: string): void {
  clearAppSignIn()
  attempt(() => { window.sessionStorage.setItem(RUNNING_KEY, signInOf(search)) })
}

/** What tells one sign-in from another: the app and the `state` it drew. */
function signInOf(search: string): string {
  const query = new URLSearchParams(search)
  return `${query.get('client_id') ?? ''} ${query.get('state') ?? ''}`
}

/** Whether a path is a provider's answer for a page of this client: `/oauth-result/<session>/<challenge>`. */
function isProviderAnswer(pathname: string): boolean {
  const [root, session, challenge] = pathname.split('/').filter(Boolean)
  return root === 'oauth-result' && session !== 'desktop' && challenge !== undefined
}

/**
 * Remember, or forget, that this page leaves for a provider. A phone's X app can finish in another tab of this
 * browser, which then continues the app's sign-in; a sign-in to Aeven itself takes the memory's place.
 * @param address - the page the sign-in returns to, with its query.
 */
export function noteProviderStart(address: string): void {
  attempt(() => {
    if (!appSignInRunning()) window.localStorage.removeItem(LEFT_KEY)
    else window.localStorage.setItem(LEFT_KEY, JSON.stringify({ address, until: Date.now() + LEFT_TTL_MS } satisfies LeftSignIn))
  })
}

/** The unexpired sign-in that left for a provider last. */
function leftSignIn(): LeftSignIn | undefined {
  const left = attempt(() => JSON.parse(window.localStorage.getItem(LEFT_KEY) ?? 'null') as LeftSignIn | null)
  return left == null || left.until < Date.now() ? undefined : left
}

/**
 * Start, continue or end this tab's sign-in to an app, by the page it is on. The gate calls it before it reads the
 * session, since it decides which session that is.
 * @param page - the page's address.
 * @returns true when the session this document held no longer applies.
 */
export function followAppSignIn(page: { readonly pathname: string; readonly search: string }): boolean {
  if (oauthFlow() !== 'redirect') return false
  const running = attempt(() => window.sessionStorage.getItem(RUNNING_KEY)) ?? undefined
  if (isAppAuthorizeRoute(page.pathname)) {
    if (running === signInOf(page.search)) return false
    start(page.search)
    return true
  }
  if (running !== undefined) {
    if (isAuthRoute(page.pathname)) return false
    clearAppSignIn()
    return true
  }
  const left = isProviderAnswer(page.pathname) ? leftSignIn() : undefined
  if (left === undefined) return false
  start(new URL(left.address, window.location.origin).search)
  attempt(() => { window.sessionStorage.setItem(appSessionKey('authReferrer'), left.address) })
  return true
}
