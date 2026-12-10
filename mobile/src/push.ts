/**
 * The shell's side of notifications: the reader's permission and the operating system's push token the page registers
 * with the Aeven API, how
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

/** Window event that tells the page whether the reader allowed notifications, before the token arrives. */
const PUSH_PERMISSION_EVENT = 'aeven:push-permission'

/** Longest wait for the operating system's push token; a device without APNs (the simulator) never answers. */
const TOKEN_WAIT_MS = 20_000

/**
 * Answer the page's `push-register` message: ask for permission when it is still undecided, tell the page the
 * answer at once, then read the device's push token.
 * @param inject - runs a script in the page.
 */
export async function answerPushRegister(inject: (script: string) => void): Promise<void> {
  // Only iOS registers: Android needs a Firebase project this build lacks.
  if (Platform.OS !== 'ios') {
    inject(pushTokenScript({ ok: false, reason: 'unavailable' }))
    return
  }
  let permission = await Notifications.getPermissionsAsync()
  if (permission.status === 'undetermined') permission = await Notifications.requestPermissionsAsync()
  const granted = permission.status === 'granted'
  inject(`window.dispatchEvent(new CustomEvent(${JSON.stringify(PUSH_PERMISSION_EVENT)}, { detail: { granted: ${String(granted)} } })); true;`)
  if (!granted) {
    inject(pushTokenScript({ ok: false, reason: 'blocked' }))
    return
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<undefined>((resolve) => { timer = setTimeout(() => { resolve(undefined) }, TOKEN_WAIT_MS) })
  const token = await Promise.race([Notifications.getDevicePushTokenAsync(), timeout]).finally(() => { clearTimeout(timer) })
  inject(pushTokenScript(token === undefined
    ? { ok: false, reason: 'unavailable' }
    : { ok: true, token: String(token.data), environment: __DEV__ ? 'development' : 'production' }))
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
