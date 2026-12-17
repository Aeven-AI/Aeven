/**
 * The shell's side of notifications: the reader's permission and the operating system's push token the page registers
 * with the Aeven API, how
 * a notification shows while the app is open, and which chat or invitation a tapped notification opens.
 */

import * as Notifications from 'expo-notifications'
import { Platform } from 'react-native'

/**
 * What the shell answers the page's `push-register` message with, in the `aeven:push-token` window event. `kind` names
 * the push service that issued the token: `apns` on iOS, `fcm` (Firebase Cloud Messaging) on Android.
 */
export type PushTokenAnswer =
  | { readonly ok: true; readonly kind: 'apns' | 'fcm'; readonly token: string; readonly environment: 'development' | 'production' }
  | { readonly ok: false; readonly reason: 'blocked' | 'unavailable' }

/** Window event the page awaits after `push-register`. */
const PUSH_TOKEN_EVENT = 'aeven:push-token'

/** Window event that asks `@aeven/client-ui-push` to open a chat or an invitation. */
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
 * The Android notification channel every notification shows in; `app.config.ts` names it the default channel, which
 * Firebase uses for a notification that names none.
 */
export const ANDROID_CHANNEL = 'default'

/**
 * Answer the page's `push-register` message: ask for permission when it is still undecided, tell the page the
 * answer at once, then read the device's push token.
 * @param inject - runs a script in the page.
 */
export async function answerPushRegister(inject: (script: string) => void): Promise<void> {
  const kind = Platform.OS === 'ios' ? 'apns' : Platform.OS === 'android' ? 'fcm' : undefined
  if (kind === undefined) {
    inject(pushTokenScript({ ok: false, reason: 'unavailable' }))
    return
  }
  // Android 13 and later asks for the notification permission only once the app has a channel.
  if (kind === 'fcm') {
    await Notifications.setNotificationChannelAsync(ANDROID_CHANNEL, { name: 'Æven', importance: Notifications.AndroidImportance.HIGH })
  }
  let permission = await Notifications.getPermissionsAsync()
  // Android reports a permission it never asked for as `denied` that it can still ask for, not as `undetermined`.
  if (permission.status !== 'granted' && permission.canAskAgain) permission = await Notifications.requestPermissionsAsync()
  const granted = permission.status === 'granted'
  inject(`window.dispatchEvent(new CustomEvent(${JSON.stringify(PUSH_PERMISSION_EVENT)}, { detail: { granted: ${String(granted)} } })); true;`)
  if (!granted) {
    inject(pushTokenScript({ ok: false, reason: 'blocked' }))
    return
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<undefined>((resolve) => { timer = setTimeout(() => { resolve(undefined) }, TOKEN_WAIT_MS) })
  // An Android build without `google-services.json` has no Firebase app, and the token request rejects.
  const token = await Promise.race([Notifications.getDevicePushTokenAsync().catch(() => undefined), timeout])
    .finally(() => { clearTimeout(timer) })
  inject(pushTokenScript(token === undefined
    ? { ok: false, reason: 'unavailable' }
    : { ok: true, kind, token: String(token.data), environment: __DEV__ ? 'development' : 'production' }))
}

/**
 * Script that hands the page the shell's answer.
 * @param answer - the token or the refusal.
 * @returns JavaScript for `injectJavaScript`.
 */
export function pushTokenScript(answer: PushTokenAnswer): string {
  return `window.dispatchEvent(new CustomEvent(${JSON.stringify(PUSH_TOKEN_EVENT)}, { detail: ${JSON.stringify(answer)} })); true;`
}

/** What a tapped notification opens: a chat, or an invitation to a shared workspace or chat. */
export type PushTarget = { readonly sessionId: string } | { readonly invitationId: string }

/** A conversation id as the Host mints them. */
export const SESSION_ID = /^[0-9A-Za-z_-]{8,64}$/u

/** An invitation's id as the Aeven API assigns it. */
const INVITATION_ID = /^[0-9a-f]{32}$/u

/**
 * Script that opens a tapped notification's chat or invitation in the loaded page.
 * @param target - what it opens.
 * @returns JavaScript for `injectJavaScript`.
 */
export function openTargetScript(target: PushTarget): string {
  return `window.dispatchEvent(new CustomEvent(${JSON.stringify(PUSH_OPEN_EVENT)}, { detail: ${JSON.stringify(target)} })); true;`
}

/**
 * The address that opens a tapped notification's chat or invitation when no page is loaded yet.
 * @param target - what it opens.
 * @returns the path and query on the app's origin.
 */
export function targetPath(target: PushTarget): string {
  return 'invitationId' in target ? `/invite/${target.invitationId}?review` : `/c/${target.sessionId}`
}

/** The ids the Aeven API puts in a notification. */
interface PushIds {
  readonly sessionId?: unknown
  readonly invitationId?: unknown
}

/**
 * What a tapped notification names. The Aeven API puts `sessionId` or `invitationId` beside `aps` in an APNs payload
 * and in the `data` of a Firebase message.
 * @param response - the tap.
 * @returns the chat or the invitation, or undefined for a notification that names neither.
 */
export function tappedTarget(response: Notifications.NotificationResponse): PushTarget | undefined {
  const request = response.notification.request
  const trigger = request.trigger as { payload?: PushIds | null; remoteMessage?: { data?: PushIds | null } | null } | null
  for (const ids of [request.content.data as PushIds | null, trigger?.payload, trigger?.remoteMessage?.data]) {
    if (typeof ids?.invitationId === 'string' && INVITATION_ID.test(ids.invitationId)) return { invitationId: ids.invitationId }
    if (typeof ids?.sessionId === 'string' && SESSION_ID.test(ids.sessionId)) return { sessionId: ids.sessionId }
  }
  return undefined
}
