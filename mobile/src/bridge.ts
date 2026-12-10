/**
 * The page side of the shell: the `window.avnMobile` marker the web client can feature-detect, and the JSON
 * messages the page and the shell exchange through `ReactNativeWebView.postMessage`.
 *
 * `capabilities` lists what this binary can do, so a web deploy newer than the binary hides what is missing
 * instead of comparing versions.
 */

import { Platform } from 'react-native'
import { parseBrowserMessage, type BrowserMessage } from './browser'

/** Version of the message protocol below; raised only for an incompatible change. */
export const PROTOCOL_VERSION = 1

/** What this binary offers the page. */
export const CAPABILITIES = ['provider-sign-in', 'open-external', 'push', 'haptics', 'browser'] as const

/** The Æven deployment facts the page states in `__AVN_AEVEN__`, as far as the shell reads them. */
export interface PageConfig {
  readonly apiUrl: string
  readonly oauthUrls: readonly string[]
  readonly oauthFlow: string | undefined
}

/** A message the page sends the shell. */
export type PageMessage =
  | ({ readonly type: 'config' } & PageConfig)
  | { readonly type: 'sign-in-exchanged'; readonly ok: boolean }
  | { readonly type: 'push-register' }
  | { readonly type: 'haptic' }
  | { readonly type: 'browser'; readonly message: BrowserMessage }
  | { readonly type: 'probe'; readonly report: unknown }

/** Window events `@aeven/client-ui-auth-aeven` follows while a provider sign-in runs outside the page. */
export const PROVIDER_SIGN_IN_EVENTS = {
  'signed-in': 'aeven:provider-signed-in',
  ended: 'aeven:provider-sign-in-ended',
} as const

/** Statement that posts one message from the page to the shell. */
const POST = 'window.ReactNativeWebView.postMessage(JSON.stringify(message))'

/**
 * Script the WebView runs before the page's own: it defines `window.avnMobile` and reports the page's
 * sign-in endpoints once the document has parsed.
 */
export const BEFORE_CONTENT_SCRIPT = `(() => {
  Object.defineProperty(window, 'avnMobile', {
    value: Object.freeze({
      protocolVersion: ${String(PROTOCOL_VERSION)},
      platform: ${JSON.stringify(Platform.OS)},
      capabilities: Object.freeze(${JSON.stringify(CAPABILITIES)}),
    }),
  })
  document.addEventListener('DOMContentLoaded', () => {
    const config = globalThis.__AVN_AEVEN__
    if (typeof config !== 'object' || config === null || typeof config.apiUrl !== 'string') return
    const message = {
      type: 'config',
      apiUrl: config.apiUrl,
      oauthUrls: [config.xOAuthUrl, config.appleOAuthUrl, config.googleOAuthUrl, config.passkeyOAuthUrl]
        .filter(url => typeof url === 'string'),
      oauthFlow: config.oauthFlow,
    }
    ${POST}
  })
})(); true;`

/**
 * Script for development builds that reports what this WebView supports, which is what the spike measures.
 */
export const PROBE_SCRIPT = `(async () => {
  const inset = side => {
    const probe = document.createElement('div')
    probe.style.cssText = 'position:fixed;visibility:hidden;height:env(safe-area-inset-' + side + ')'
    document.documentElement.append(probe)
    const height = probe.getBoundingClientRect().height
    probe.remove()
    return height
  }
  const credentials = typeof PublicKeyCredential === 'undefined' ? undefined : PublicKeyCredential
  const report = {
    userAgent: navigator.userAgent,
    serviceWorker: 'serviceWorker' in navigator,
    serviceWorkerControlled: 'serviceWorker' in navigator && navigator.serviceWorker.controller !== null,
    webAuthn: credentials !== undefined,
    webAuthnCapabilities: typeof credentials?.getClientCapabilities === 'function'
      ? await credentials.getClientCapabilities().catch(error => String(error))
      : undefined,
    mediaDevices: typeof navigator.mediaDevices?.getUserMedia === 'function',
    displayMedia: typeof navigator.mediaDevices?.getDisplayMedia === 'function',
    notifications: typeof Notification !== 'undefined',
    share: typeof navigator.share === 'function',
    safeArea: { top: inset('top'), bottom: inset('bottom') },
    viewport: { width: innerWidth, height: innerHeight },
  }
  const message = { type: 'probe', report }
  ${POST}
})(); true;`

/**
 * Read one message the page posted.
 * @param data - the posted string.
 * @returns the message, or undefined for anything this protocol does not define.
 */
export function parsePageMessage(data: string): PageMessage | undefined {
  let value: unknown
  try {
    value = JSON.parse(data)
  } catch {
    // Not JSON: some other script on the page posted it, and it is not ours to read.
    return undefined
  }
  if (typeof value !== 'object' || value === null) return undefined
  const message = value as Record<string, unknown>
  switch (message.type) {
    case 'config': {
      const { apiUrl, oauthUrls, oauthFlow } = message
      if (typeof apiUrl !== 'string' || !Array.isArray(oauthUrls)) return undefined
      return {
        type: 'config',
        apiUrl,
        oauthUrls: oauthUrls.filter((url): url is string => typeof url === 'string'),
        oauthFlow: typeof oauthFlow === 'string' ? oauthFlow : undefined,
      }
    }
    case 'sign-in-exchanged':
      return typeof message.ok === 'boolean' ? { type: 'sign-in-exchanged', ok: message.ok } : undefined
    case 'probe':
      return { type: 'probe', report: message.report }
    case 'push-register':
      return { type: 'push-register' }
    case 'haptic':
      return { type: 'haptic' }
    case 'browser': {
      const browser = parseBrowserMessage(message)
      return browser === undefined ? undefined : { type: 'browser', message: browser }
    }
    default:
      return undefined
  }
}

/**
 * Script that dispatches a provider sign-in report on the page's `window`.
 * @param state - how the sign-in ended.
 * @returns the script to inject.
 */
export function providerSignInReportScript(state: keyof typeof PROVIDER_SIGN_IN_EVENTS): string {
  return `window.dispatchEvent(new Event(${JSON.stringify(PROVIDER_SIGN_IN_EVENTS[state])})); true;`
}

/**
 * Script that spends a provider landing's pair from inside the page, so the session cookie the API answers
 * with is stored where the page's own requests present it.
 * @param apiUrl - the Æven API URL the page states.
 * @param pair - the session and challenge the finished sign-in collected.
 * @returns the script to inject; the page answers with a `sign-in-exchanged` message.
 */
export function exchangeScript(apiUrl: string, pair: { readonly session: string; readonly challenge: string }): string {
  const base = new URL(apiUrl)
  const url = new URL(`${base.pathname.replace(/\/+$/u, '')}/check-oauth-token`, base).href
  return `fetch(${JSON.stringify(url)}, {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: ${JSON.stringify(JSON.stringify(pair))},
  }).then(response => response.ok, () => false).then((ok) => {
    const message = { type: 'sign-in-exchanged', ok }
    ${POST}
  }); true;`
}
