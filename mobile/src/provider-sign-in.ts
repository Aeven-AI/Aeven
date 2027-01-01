/**
 * Provider sign-in in the system browser.
 *
 * Providers refuse sign-in inside an embedded WebView, so the shell opens the provider route of the Æven site
 * in the system's in-app browser and collects the finished sign-in from the site's `/oauth/desktop/claim`, as
 * the desktop shell does (`apps/desktop/src/oauth-browser.ts`): only the SHA-256 of a verifier travels on the
 * start URL, and the verifier itself collects the result.
 */

import * as Crypto from 'expo-crypto'
import * as WebBrowser from 'expo-web-browser'
import { AppState, Platform } from 'react-native'
import { trace } from './trace'

/** How long a sign-in is collected before the shell gives up; the site keeps a result as long. */
const SIGN_IN_TIMEOUT_MS = 10 * 60 * 1000

/** Pause between two collection attempts while the reader is still at the provider. */
const CLAIM_INTERVAL_MS = 1000

/** The pair a finished sign-in is exchanged with. */
export interface ProviderLanding {
  readonly session: string
  readonly challenge: string
}

/** Stops the one sign-in in flight, which then ends as `replaced`. */
let cancelActive: (() => void) | undefined

/** Rewrite standard base64 as unpadded base64url. */
function base64Url(base64: string): string {
  return base64.replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '')
}

/**
 * Whether an address is one of the deployment's provider sign-in routes. The fragment is left out of the
 * comparison: the passkey route carries its unlock parameters there.
 * @param oauthUrls - the provider routes the page states.
 * @param url - the address the page navigates to or opens.
 * @returns true when the address names a sign-in route.
 */
export function isSignInAddress(oauthUrls: readonly string[], url: string): boolean {
  const comparable = (address: string): string => {
    if (!URL.canParse(address)) return address
    const parsed = new URL(address)
    parsed.hash = ''
    return parsed.href
  }
  const asked = comparable(url)
  return oauthUrls.some(route => comparable(route) === asked)
}

/**
 * Make one collection attempt. A network failure or a server error is an attempt that found nothing.
 * @returns the pair, `pending` while the sign-in is unfinished, or `refused` when it produced no session.
 */
async function collect(claimUrl: string, verifier: string, signal: AbortSignal): Promise<ProviderLanding | 'pending' | 'refused'> {
  let response: Response
  try {
    response = await fetch(claimUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ verifier }),
      signal,
    })
  } catch {
    // The request did not complete: offline, or aborted with the sign-in, which the caller's loop observes.
    return 'pending'
  }
  if (response.status !== 202) trace('claim answered', String(response.status))
  if (response.status === 202 || response.status >= 500) return 'pending'
  if (response.status !== 200) return 'refused'
  let body: { session?: unknown; challenge?: unknown } | null
  try {
    body = await response.json() as typeof body
  } catch {
    // The answer was cut short on its way, or is not the site's; the site keeps the result, so the next attempt asks again.
    return 'pending'
  }
  return typeof body?.session === 'string' && typeof body.challenge === 'string'
    ? { session: body.session, challenge: body.challenge }
    : 'refused'
}

/**
 * Run one provider sign-in in the system browser. Starting another ends the one in flight.
 *
 * On Android nothing says whether the browser's tab was closed, and a reader who comes back to the app can still
 * finish in the tab, so the collection goes on there. The page gives its form back by itself when the reader returns.
 * @param providerUrl - the provider route the page asked for.
 * @returns the pair to exchange, `replaced` when a newer sign-in ended this one, or undefined when it ended without one.
 */
export async function runProviderSignIn(providerUrl: string): Promise<ProviderLanding | 'replaced' | undefined> {
  cancelActive?.()
  const controller = new AbortController()
  const { signal } = controller
  let replaced = false
  const cancel = (): void => { replaced = true; controller.abort() }
  cancelActive = cancel
  const timer = setTimeout(() => { controller.abort() }, SIGN_IN_TIMEOUT_MS)

  const verifier = base64Url(btoa(String.fromCharCode(...Crypto.getRandomBytes(32))))
  const nonce = base64Url(await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, verifier, {
    encoding: Crypto.CryptoEncoding.BASE64,
  }))
  const startUrl = new URL(providerUrl)
  startUrl.searchParams.set('app', 'desktop')
  startUrl.searchParams.set('nonce', nonce)
  const claimUrl = new URL('/oauth/desktop/claim', providerUrl).href

  /** Ends the pause before the next collection attempt. */
  let collectSoon: (() => void) | undefined
  // On iOS the promise settles when the browser sheet closes; on Android it settles as soon as the tab opens.
  let closed = false
  const close = (): void => { closed = true; collectSoon?.() }
  void WebBrowser.openBrowserAsync(startUrl.href).then(
    (result) => { trace('browser sheet settled', result.type); if (Platform.OS === 'ios') close() },
    (error: unknown) => { trace('browser sheet failed', String(error)); close() },
  )
  // Returning to the app is the moment a finished sign-in is most likely waiting.
  const appState = AppState.addEventListener('change', (state) => { if (state === 'active') collectSoon?.() })

  try {
    while (!signal.aborted) {
      const lastAttempt = closed
      const result = await collect(claimUrl, verifier, signal)
      if (replaced) return 'replaced'
      if (typeof result === 'object') return result
      if (result === 'refused' || lastAttempt) return undefined
      await new Promise<void>((resolve) => {
        const wake = (): void => {
          clearTimeout(pause)
          signal.removeEventListener('abort', wake)
          collectSoon = undefined
          resolve()
        }
        const pause = setTimeout(wake, CLAIM_INTERVAL_MS)
        collectSoon = wake
        signal.addEventListener('abort', wake, { once: true })
      })
    }
    return replaced ? 'replaced' : undefined
  } finally {
    clearTimeout(timer)
    appState.remove()
    if (cancelActive === cancel) cancelActive = undefined
    if (Platform.OS === 'ios' && !closed) void WebBrowser.dismissBrowser()
  }
}
