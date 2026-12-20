/**
 * The provider an app site's own button named, such as "Continue with Google": the app sends the reader to the app
 * sign-in page with it, and a reader without a session goes on to that provider instead of choosing it again.
 * @module
 */
import { isAppAuthorizeRoute } from './routes.ts'
import { storage } from './session.ts'

/** The providers an app may name. */
export type AppProvider = 'google' | 'x' | 'apple'

const PROVIDERS: ReadonlySet<string> = new Set<AppProvider>(['google', 'x', 'apple'])

/** Where the sign-in whose provider was started last is kept, by its `state`. */
const STARTED_KEY = 'authAppProvider'

/**
 * Take the provider an app's sign-in named. Each sign-in answers it once, so a reader who comes back from the provider
 * without finishing gets the sign-in screen with every way in.
 * @param referrer - the page the sign-in returns to, with its query.
 * @returns the provider to start, or undefined for any other page and for a sign-in that started one before.
 */
export function takeAppProvider(referrer: string): AppProvider | undefined {
  const url = new URL(referrer, window.location.origin)
  const provider = url.searchParams.get('provider')
  if (!isAppAuthorizeRoute(url.pathname) || provider === null || !PROVIDERS.has(provider)) return undefined
  const signIn = `${url.searchParams.get('client_id') ?? ''} ${url.searchParams.get('state') ?? ''}`
  if (storage.getItem(STARTED_KEY) === signIn) return undefined
  storage.setItem(STARTED_KEY, signIn)
  return provider as AppProvider
}
