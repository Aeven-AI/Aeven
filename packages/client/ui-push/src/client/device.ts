/**
 * This device's side of notifications: the id the Aeven API files it under, how it receives notifications, and the
 * per-account switch the reader sets on it.
 */

import type { AevenReader } from '@aeven/client-ui-auth-aeven'

/** Page global the authentication gate states the reader on. */
interface ReaderScope {
  __AVN_AEVEN_READER__?: AevenReader
}

/**
 * The signed-in reader.
 * @returns the reader, or undefined when nobody is signed in.
 */
export function signedInReader(): AevenReader | undefined {
  return (globalThis as ReaderScope).__AVN_AEVEN_READER__
}

/** Storage key of this browser profile's device id. */
const DEVICE_KEY = 'aeven.push.device'

/**
 * This browser profile's device id, created on first use. One id serves presence and push registration, so a device
 * with notifications off still holds back pushes while it shows a chat.
 * @returns 22 base64url characters.
 */
export function deviceId(): string {
  const stored = localStorage.getItem(DEVICE_KEY)
  if (stored !== null && /^[A-Za-z0-9_-]{16,64}$/u.test(stored)) return stored
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  const id = btoa(String.fromCharCode(...bytes)).replace(/\+/gu, '-').replace(/\//gu, '_').replace(/=+$/u, '')
  localStorage.setItem(DEVICE_KEY, id)
  return id
}

/**
 * Storage key of one account's switch on this device.
 * @param userId - the account.
 * @returns the key.
 */
function enabledKey(userId: string): string {
  return `aeven.push.enabled:${userId}`
}

/**
 * Whether the account turned notifications on for this device.
 * @param userId - the account.
 * @returns the stored switch; off until the reader turns it on.
 */
export function readEnabled(userId: string): boolean {
  return localStorage.getItem(enabledKey(userId)) === '1'
}

/**
 * Store the account's switch for this device.
 * @param userId - the account.
 * @param enabled - the new switch.
 */
export function writeEnabled(userId: string, enabled: boolean): void {
  if (enabled) localStorage.setItem(enabledKey(userId), '1')
  else localStorage.removeItem(enabledKey(userId))
}

/** The desktop shell's preload carrier, as far as notifications use it. */
export interface DesktopCarrier {
  readonly window?: { readonly focus?: () => Promise<void> }
}

/** The mobile shell's page marker (`window.avnMobile`), as far as notifications use it. */
export interface MobileMarker {
  readonly platform: string
  readonly capabilities: readonly string[]
}

/**
 * How this device receives notifications.
 *
 * - `desktop`: the desktop app shows them while it runs, from the Aeven API's stream.
 * - `shell`: the mobile app registers its operating system's push token.
 * - `web`: the browser's push service delivers to the service worker.
 */
export type PushChannel = 'desktop' | 'shell' | 'web'

/**
 * The channel this page can use, before asking the Aeven API what it offers.
 * @returns the channel, or undefined where notifications cannot reach this page, such as an iPhone browser tab
 * that was not added to the Home Screen.
 */
export function pageChannel(): PushChannel | undefined {
  const scope = window as { avnDesktop?: DesktopCarrier; avnMobile?: MobileMarker }
  if (scope.avnDesktop !== undefined) return typeof Notification === 'undefined' ? undefined : 'desktop'
  if (scope.avnMobile !== undefined) return scope.avnMobile.capabilities.includes('push') ? 'shell' : undefined
  if (typeof Notification === 'undefined' || !('serviceWorker' in navigator) || !('PushManager' in window)) return undefined
  return 'web'
}

/**
 * The desktop carrier, when this page runs in the desktop app.
 * @returns the carrier, or undefined elsewhere.
 */
export function desktopCarrier(): DesktopCarrier | undefined {
  return (window as { avnDesktop?: DesktopCarrier }).avnDesktop
}
