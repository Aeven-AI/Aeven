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
 * What the account chose for this device.
 * @param userId - the account.
 * @returns `on` or `off` once the reader set the switch or answered the operating system, undefined before.
 */
export function readChoice(userId: string): 'on' | 'off' | undefined {
  const stored = localStorage.getItem(enabledKey(userId))
  return stored === '1' ? 'on' : stored === '0' ? 'off' : undefined
}

/**
 * Whether the account turned notifications on for this device.
 * @param userId - the account.
 * @returns the stored switch; off until the reader turns it on.
 */
export function readEnabled(userId: string): boolean {
  return readChoice(userId) === 'on'
}

/**
 * Store the account's switch for this device; either value counts as the reader's choice, which ends the question
 * after sign-in.
 * @param userId - the account.
 * @param enabled - the new switch.
 */
export function writeEnabled(userId: string, enabled: boolean): void {
  localStorage.setItem(enabledKey(userId), enabled ? '1' : '0')
}

/**
 * Storage key of how often one account closed the notifications question on this device.
 * @param userId - the account.
 * @returns the key.
 */
function dismissalsKey(userId: string): string {
  return `aeven.push.dismissed:${userId}`
}

/**
 * How often the account closed the notifications question on this device without answering it.
 * @param userId - the account.
 * @returns the count; 0 before the first dismissal.
 */
export function readDismissals(userId: string): number {
  const count = Number(localStorage.getItem(dismissalsKey(userId)))
  return Number.isInteger(count) && count > 0 ? count : 0
}

/**
 * Count one more dismissal of the notifications question.
 * @param userId - the account.
 */
export function countDismissal(userId: string): void {
  localStorage.setItem(dismissalsKey(userId), String(readDismissals(userId) + 1))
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
 * @returns the channel, or undefined where notifications cannot reach this page, such as an iPhone or iPad page
 * outside a Home Screen web app: a Safari tab, or the overlay a Home Screen web app shows another site in, where
 * `Notification` can exist and every permission request is refused.
 */
export function pageChannel(): PushChannel | undefined {
  const scope = window as { avnDesktop?: DesktopCarrier; avnMobile?: MobileMarker }
  if (scope.avnDesktop !== undefined) return typeof Notification === 'undefined' ? undefined : 'desktop'
  if (scope.avnMobile !== undefined) return scope.avnMobile.capabilities.includes('push') ? 'shell' : undefined
  if (typeof Notification === 'undefined' || !('serviceWorker' in navigator) || !('PushManager' in window)) return undefined
  // `standalone` exists only in Safari on iOS and iPadOS; a Mac has no touch points.
  if ((navigator as { standalone?: unknown }).standalone === false && navigator.maxTouchPoints > 1) return undefined
  return 'web'
}

/**
 * The desktop carrier, when this page runs in the desktop app.
 * @returns the carrier, or undefined elsewhere.
 */
export function desktopCarrier(): DesktopCarrier | undefined {
  return (window as { avnDesktop?: DesktopCarrier }).avnDesktop
}
