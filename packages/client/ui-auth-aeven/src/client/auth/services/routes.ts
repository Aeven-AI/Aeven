/**
 * The authentication routes, and moving between them.
 *
 * The paths match the Aeven client exactly, so a link into either client
 * resolves in the other.
 * @module
 */

/** Every path the authentication surface answers on. */
export const AUTH_ROUTES = {
  home: '/',
  signIn: '/sign-in',
  signInSub: '/sign-in/:authType',
  signUp: '/sign-up',
  signUpSub: '/sign-up/:authType',
  oAuthResult: '/oauth-result/:error',
  oAuthResultSession: '/oauth-result/:oAuthSession/:oAuthChallenge',
} as const

/**
 * History state of the entry a screen leaves for when the sign-in finished
 * outside this page, so the screen reports its exit as `elsewhere`.
 */
export const AUTH_EXIT_ELSEWHERE = { authExit: 'elsewhere' } as const

/**
 * The page an app site sends a reader to for signing in with their Aeven account. It is not an authentication screen:
 * the gate shows it once a session exists, in place of the application.
 */
export const APP_AUTHORIZE_ROUTE = '/apps/authorize'

/**
 * Whether a path is the app sign-in page.
 * @param pathname - the path to test.
 * @returns true for {@link APP_AUTHORIZE_ROUTE}, with or without a trailing slash.
 */
export function isAppAuthorizeRoute(pathname: string): boolean {
  return pathname.replace(/\/+$/, '') === APP_AUTHORIZE_ROUTE
}

/** The address an invitation mail links to, followed by the invitation's id. */
export const INVITE_ROUTE = '/invite'

/** An invitation's id as the Aeven API assigns it. */
const INVITATION_ID = /^[0-9a-f]{32}$/

/**
 * The invitation a path names.
 * @param pathname - the path to test.
 * @returns the invitation's id for `/invite/<id>`, with or without a trailing slash, else undefined.
 */
export function invitationOf(pathname: string): string | undefined {
  if (!pathname.startsWith(`${INVITE_ROUTE}/`)) return undefined
  const id = pathname.slice(INVITE_ROUTE.length + 1).replace(/\/+$/, '')
  return INVITATION_ID.test(id) ? id : undefined
}

/** The prefixes the Host must resolve to the application index. */
export const AUTH_ROUTE_PREFIXES = ['/sign-in', '/sign-up', '/oauth-result'] as const

/**
 * Whether a path belongs to the authentication surface.
 * @param pathname - the path to test.
 * @returns true when an authentication screen owns it.
 */
export function isAuthRoute(pathname: string): boolean {
  return AUTH_ROUTE_PREFIXES.some(prefix => pathname === prefix || pathname.startsWith(`${prefix}/`))
}

/**
 * Move to a path within the SPA.
 *
 * `pushState` notifies nothing on its own, so the event a Back or Forward would
 * raise is dispatched here and the application observes one thing either way.
 * @param path - the path to move to.
 * @param state - history state for the new entry, such as {@link AUTH_EXIT_ELSEWHERE}.
 */
export function navigateRoute(path: string, state: unknown = null): void {
  if (path === '' || window.location.pathname === path) return
  window.history.pushState(state, '', path)
  window.dispatchEvent(new PopStateEvent('popstate'))
}
