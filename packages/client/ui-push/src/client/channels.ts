/**
 * Registering this device with the Aeven API's `/api/cloud/push` routes, one way per channel, and the desktop app's
 * notification stream.
 */

import type { AevenReader } from '@aeven/client-ui-auth-aeven'
import { deviceId, desktopCarrier, type PushChannel } from './device.ts'

/** `GET /api/cloud/push/config`. */
interface PushConfig {
  readonly webPush: { readonly publicKey: string } | null
  readonly apns: boolean
  readonly fcm: boolean
}

/** What a notification opens: a chat, or an invitation to a shared workspace or chat. */
export interface PushTarget {
  readonly sessionId?: string
  readonly invitationId?: string
}

/** One notification as the Aeven API delivers it. */
export interface PushPayload extends PushTarget {
  readonly id: string
  readonly kind: string
  readonly title: string
  readonly body: string
}

/**
 * Why a device could not be registered: the operating system refuses notifications, no channel serves this device,
 * or Brave refuses web push while its "Use Google services for push messaging" setting is off.
 */
export type RegisterRefusal = 'blocked' | 'unavailable' | 'brave'

/** Window event the mobile shell answers a `push-register` message with. */
export const SHELL_PUSH_TOKEN_EVENT = 'aeven:push-token'

/** Window event the mobile shell sends once the reader answered the permission question, ahead of the token. */
const SHELL_PUSH_PERMISSION_EVENT = 'aeven:push-permission'

/**
 * What the mobile shell answers. `kind` names the push service that issued the token; an iOS app built before Android
 * push answers without it, and its token is an APNs token.
 */
type ShellPushAnswer =
  | { readonly ok: true; readonly kind?: 'apns' | 'fcm'; readonly token: string; readonly environment: 'development' | 'production' }
  | { readonly ok: false; readonly reason: RegisterRefusal }

/**
 * Decode a VAPID public key for `PushManager.subscribe`.
 * @param key - base64url text.
 * @returns the key's bytes.
 */
function keyBytes(key: string): Uint8Array<ArrayBuffer> {
  const padded = key.replace(/-/gu, '+').replace(/_/gu, '/').padEnd(Math.ceil(key.length / 4) * 4, '=')
  return Uint8Array.from(atob(padded), char => char.charCodeAt(0))
}

/**
 * Ask the mobile shell for its operating system's push token; the shell asks the reader for permission first.
 * @param allowed - called once the reader allows notifications, before the token arrives.
 * @returns the shell's answer; a shell that does not answer within a minute is unavailable.
 */
function shellToken(allowed: () => void): Promise<ShellPushAnswer> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => { done({ ok: false, reason: 'unavailable' }) }, 60_000)
    const listener = (event: Event): void => { done((event as CustomEvent<ShellPushAnswer>).detail) }
    const onPermission = (event: Event): void => {
      if ((event as CustomEvent<{ granted?: unknown } | null>).detail?.granted === true) allowed()
    }
    function done(answer: ShellPushAnswer): void {
      clearTimeout(timer)
      window.removeEventListener(SHELL_PUSH_TOKEN_EVENT, listener)
      window.removeEventListener(SHELL_PUSH_PERMISSION_EVENT, onPermission)
      resolve(answer)
    }
    window.addEventListener(SHELL_PUSH_TOKEN_EVENT, listener)
    window.addEventListener(SHELL_PUSH_PERMISSION_EVENT, onPermission)
    const bridge = (window as { ReactNativeWebView?: { postMessage: (message: string) => void } }).ReactNativeWebView
    if (bridge === undefined) done({ ok: false, reason: 'unavailable' })
    else bridge.postMessage(JSON.stringify({ type: 'push-register' }))
  })
}

/**
 * Whether this device can register now. A browser subscribes with the deployment's Web Push key, so it cannot
 * register while the deployment has none; the mobile app's token and the desktop app register regardless, and receive
 * once the Aeven API delivers to them.
 * @param reader - the signed-in reader.
 * @param channel - how this device receives notifications.
 * @returns whether {@link register} can succeed.
 */
export async function canRegister(reader: AevenReader, channel: PushChannel): Promise<boolean> {
  if (channel !== 'web') return true
  const config = await reader.cloud<PushConfig>('/push/config')
  return config.webPush !== null
}

/**
 * Register this device for the reader. Asks for the operating system's permission where it is still undecided.
 * @param reader - the signed-in reader.
 * @param channel - how this device receives notifications.
 * @param allowed - called once the operating system allows notifications, before the registration completes.
 * @returns undefined once registered, else why not.
 */
export async function register(reader: AevenReader, channel: PushChannel, allowed: () => void): Promise<RegisterRefusal | undefined> {
  const path = `/push/devices/${deviceId()}`
  switch (channel) {
    case 'desktop': {
      if (await Notification.requestPermission() !== 'granted') return 'blocked'
      allowed()
      await reader.cloud(path, { method: 'PUT', body: JSON.stringify({ kind: 'desktop' }) })
      return undefined
    }
    case 'shell': {
      const answer = await shellToken(allowed)
      if (!answer.ok) return answer.reason
      const body = answer.kind === 'fcm'
        ? { kind: 'fcm', token: answer.token }
        : { kind: 'apns', token: answer.token, environment: answer.environment }
      await reader.cloud(path, { method: 'PUT', body: JSON.stringify(body) })
      return undefined
    }
    case 'web': {
      const config = await reader.cloud<PushConfig>('/push/config')
      if (config.webPush === null) return 'unavailable'
      if (await Notification.requestPermission() !== 'granted') return 'blocked'
      allowed()
      const registration = await navigator.serviceWorker.ready
      let subscription = await registration.pushManager.getSubscription()
      if (subscription === null) {
        const applicationServerKey = keyBytes(config.webPush.publicKey)
        try {
          subscription = await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey })
        } catch (error) {
          if (error instanceof DOMException && error.name === 'AbortError' && 'brave' in navigator) return 'brave'
          throw error
        }
      }
      await reader.cloud(path, { method: 'PUT', body: JSON.stringify({ kind: 'web', subscription: subscription.toJSON() }) })
      return undefined
    }
  }
}

/**
 * Remove this device's registration; a web device also drops its browser subscription.
 * @param reader - the signed-in reader.
 * @param channel - how this device received notifications.
 */
export async function unregister(reader: AevenReader, channel: PushChannel): Promise<void> {
  await reader.cloud(`/push/devices/${deviceId()}`, { method: 'DELETE' })
  if (channel !== 'web') return
  const registration = await navigator.serviceWorker.getRegistration()
  await (await registration?.pushManager.getSubscription())?.unsubscribe()
}

/**
 * Show one delivered notification in the desktop app; a click brings the window forward and opens what it names.
 * @param payload - the notification.
 * @param open - opens its chat or invitation.
 */
function showDesktop(payload: PushPayload, open: (target: PushTarget) => void): void {
  const notification = new Notification(payload.title, { body: payload.body, tag: payload.sessionId ?? payload.invitationId ?? payload.id })
  notification.onclick = () => {
    desktopCarrier()?.window?.focus?.().catch(() => {})
    open(payload)
  }
}

/**
 * Follow one connection of the desktop app's notification stream until it ends.
 * @param reader - the signed-in reader.
 * @param open - opens the chat or the invitation of a clicked notification.
 * @param signal - ends the connection.
 * @returns whether the stream connected.
 */
async function followStream(reader: AevenReader, open: (target: PushTarget) => void, signal: AbortSignal): Promise<boolean> {
  // The API sends invitations only to a stream that names them: an earlier desktop app took every notification for a chat.
  const response = await reader.cloudResponse(`/push/stream?deviceId=${encodeURIComponent(deviceId())}&include=invitation`, { signal })
  if (!response.ok || response.body === null) return false
  const frames = response.body.pipeThrough(new TextDecoderStream()).getReader()
  let buffered = ''
  for (;;) {
    const { done, value } = await frames.read()
    if (done) return true
    buffered += value
    let end = buffered.indexOf('\n\n')
    while (end !== -1) {
      const data = buffered.slice(0, end).split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n')
      buffered = buffered.slice(end + 2)
      if (data !== '') showDesktop(JSON.parse(data) as PushPayload, open)
      end = buffered.indexOf('\n\n')
    }
  }
}

/**
 * Hold the desktop app's notification stream open until `signal` aborts, reconnecting with growing pauses.
 * @param reader - the signed-in reader.
 * @param open - opens the chat or the invitation of a clicked notification.
 * @param signal - ends the stream.
 */
export async function streamDesktop(reader: AevenReader, open: (target: PushTarget) => void, signal: AbortSignal): Promise<void> {
  let pause = 1_000
  while (!signal.aborted) {
    let connected = false
    try {
      connected = await followStream(reader, open, signal)
    } catch {
      // A dropped connection, the abort that ends the stream, or a frame that is not JSON: the loop decides below.
    }
    pause = connected ? 1_000 : Math.min(pause * 2, 60_000)
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, pause)
      signal.addEventListener('abort', () => { clearTimeout(timer); resolve() }, { once: true })
    })
  }
}
