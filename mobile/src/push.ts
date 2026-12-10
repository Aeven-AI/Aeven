/**
 * The shell's side of notifications: the operating system's push token the page registers with the Aeven API, how
 * a notification shows while the app is open, and which chat a tapped notification opens.
 */

import * as Notifications from 'expo-notifications'
import { Platform } from 'react-native'

/** What the shell answers the page's `push-register` message with, in the `aeven:push-token` window event. */
export type PushTokenAnswer =
  | { readonly ok: true; readonly token: string; readonly environment: 'development' | 'production' }
  | { readonly ok: false; readonly reason: 'blocked' | 'unavailable' }

/** Window event the page awaits after `push-register`. */
const PUSH_TOKEN_EVENT = 'aeven:push-token'

/** Window event that asks `@aeven/client-ui-push` to open a chat. */
const PUSH_OPEN_EVENT = 'aeven:push-open'

// A notification that arrives while the app is open still shows: the Aeven API already held back the ones about
// the chat on screen.
Notifications.setNotificationHandler({
  handleNotification: () => Promise.resolve({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false,
  }),
})

/**
 * Ask for permission when it is still undecided, then read the device's push token.
 * @returns the token, or why there is none. Only iOS registers: Android needs a Firebase project this build lacks.
 */
export async function pushToken(): Promise<PushTokenAnswer> {
  if (Platform.OS !== 'ios') return { ok: false, reason: 'unavailable' }
  let permission = await Notifications.getPermissionsAsync()
  if (permission.status === 'undetermined') permission = await Notifications.requestPermissionsAsync()
  if (permission.status !== 'granted') return { ok: false, reason: 'blocked' }
  const token = await Notifications.getDevicePushTokenAsync()
  return { ok: true, token: String(token.data), environment: __DEV__ ? 'development' : 'production' }
}

/**
 * Script that hands the page the shell's answer.
 * @param answer - the token or the refusal.
 * @returns JavaScript for `injectJavaScript`.
 */
export function pushTokenScript(answer: PushTokenAnswer): string {
  return `window.dispatchEvent(new CustomEvent(${JSON.stringify(PUSH_TOKEN_EVENT)}, { detail: ${JSON.stringify(answer)} })); true;`
}

/**
 * Script that opens a chat in the loaded page.
 * @param sessionId - the chat.
 * @returns JavaScript for `injectJavaScript`.
 */
export function openSessionScript(sessionId: string): string {
  return `window.dispatchEvent(new CustomEvent(${JSON.stringify(PUSH_OPEN_EVENT)}, { detail: { sessionId: ${JSON.stringify(sessionId)} } })); true;`
}

/**
 * The chat a tapped notification names. The Aeven API puts `sessionId` beside `aps` in the payload.
 * @param response - the tap.
 * @returns the chat id, or undefined for a notification that names none.
 */
export function tappedSession(response: Notifications.NotificationResponse): string | undefined {
  const request = response.notification.request
  const fromData = (request.content.data as { sessionId?: unknown } | null)?.sessionId
  if (typeof fromData === 'string') return fromData
  const payload = (request.trigger as { payload?: { sessionId?: unknown } } | null)?.payload
  return typeof payload?.sessionId === 'string' ? payload.sessionId : undefined
}
