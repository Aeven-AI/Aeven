/**
 * Notifications on this device: the Settings › General switch, the presence this page reports while it shows a chat
 * (the Aeven API holds back every notification about a chat one of the reader's devices shows), the desktop app's
 * notification stream, and opening a chat from a clicked notification.
 *
 * The Host reports moments through `@aeven/push-notify`; the Aeven API delivers them. A browser receives them in the
 * service worker (`apps/web/src/sw.ts`), the mobile app through its operating system's push service, and the desktop
 * app through this plugin's stream while it runs.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@aeven/api-session-controller/client'
import { createSnapshotStore } from '@aeven/client-store'
import type {} from '@aeven/client-locale/client'
import type {} from '@aeven/client-ui-renderer/client'
import type { SessionId } from '@aeven/session/types'
import { register, streamDesktop, unregister, type RegisterRefusal } from './channels.ts'
import { deviceId, pageChannel, readEnabled, signedInReader, writeEnabled } from './device.ts'
import { NotificationsRow, type NotificationsRowInjected, type NotificationsState } from './NotificationsRow.tsx'
import { en, es, zh, type PushKey } from './locales.ts'

export type { NotificationsRowInjected, NotificationsRowProps, NotificationsState } from './NotificationsRow.tsx'
export type { PushKey } from './locales.ts'

declare module '@aeven/client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Notifications row copy. */
    push: PushKey
  }
}

/** Required services: the session list, Settings slots, and copy. */
export const inject = ['sessions', 'slots', 'locale']

const NS = 'push'

/** Milliseconds between repeats of this page's presence while it stays visible; the Aeven API expires it after 70 s. */
const PRESENCE_REPEAT_MS = 30_000

/** Message the service worker posts to a window when a notification for a chat is clicked. */
const OPEN_EVENT = 'aeven-push/open'

/** Window event the mobile app dispatches when a notification for a chat is tapped. */
const SHELL_OPEN_EVENT = 'aeven:push-open'

/**
 * Open a chat: select it when the list holds it, else load its address.
 * @param ctx - Client root context.
 * @param sessionId - the chat to open.
 */
function openSession(ctx: ClientContext, sessionId: string): void {
  const list = ctx.sessions.list.getSnapshot()
  if (list.ids.includes(sessionId as SessionId)) ctx.sessions.open(sessionId as SessionId)
  else location.assign(`/c/${encodeURIComponent(sessionId)}`)
}

/**
 * Report which chat this page shows while it is visible, and that it is hidden otherwise.
 * @param ctx - Client root context.
 */
function reportPresence(ctx: ClientContext): void {
  const path = `/push/presence/${deviceId()}`
  // `undefined` before the first report; `false` once a hidden page was reported.
  let sent: string | null | false | undefined
  const send = (force: boolean): void => {
    const reader = signedInReader()
    if (reader === undefined) return
    if (document.visibilityState !== 'visible') {
      if (sent === false) return
      sent = false
      reader.cloud(path, { method: 'DELETE', keepalive: true }).catch(() => {})
      return
    }
    const current = ctx.sessions.list.getSnapshot().current ?? null
    if (!force && current === sent) return
    sent = current
    reader.cloud(path, { method: 'PUT', body: JSON.stringify({ sessionId: current }), keepalive: true }).catch(() => {})
  }
  const onVisibility = (): void => { send(false) }
  const onHide = (): void => {
    sent = undefined
    signedInReader()?.cloud(path, { method: 'DELETE', keepalive: true }).catch(() => {})
  }
  ctx.effect(() => ctx.sessions.list.subscribe(() => { send(false) }), 'ui-push: presence follows the open chat')
  ctx.effect(() => {
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pagehide', onHide)
    const timer = setInterval(() => { send(true) }, PRESENCE_REPEAT_MS)
    send(true)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pagehide', onHide)
    }
  }, 'ui-push: presence while visible')
}

/** Register the notifications row, presence, the desktop stream, and opening chats from notifications. */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, es }), 'ui-push: dictionaries')
  reportPresence(ctx)

  if ('serviceWorker' in navigator) {
    const onMessage = (event: MessageEvent): void => {
      const data = event.data as { type?: unknown; sessionId?: unknown } | null
      if (data?.type === OPEN_EVENT && typeof data.sessionId === 'string') openSession(ctx, data.sessionId)
    }
    ctx.effect(() => {
      navigator.serviceWorker.addEventListener('message', onMessage)
      return () => { navigator.serviceWorker.removeEventListener('message', onMessage) }
    }, 'ui-push: open chats from clicked notifications')
  }

  // The mobile app opens the chat of a notification tapped while this page was loaded.
  const onShellOpen = (event: Event): void => {
    const sessionId = (event as CustomEvent<{ sessionId?: unknown } | null>).detail?.sessionId
    if (typeof sessionId === 'string') openSession(ctx, sessionId)
  }
  ctx.effect(() => {
    window.addEventListener(SHELL_OPEN_EVENT, onShellOpen)
    return () => { window.removeEventListener(SHELL_OPEN_EVENT, onShellOpen) }
  }, 'ui-push: open chats from notifications tapped in the mobile app')

  const channel = pageChannel()
  const reader = signedInReader()
  // A page notifications cannot reach shows no row, and nobody signed in has devices to notify.
  if (channel === undefined || reader === undefined) return

  const state = createSnapshotStore<NotificationsState>({
    enabled: readEnabled(reader.userId),
    blocked: typeof Notification !== 'undefined' && Notification.permission === 'denied',
    braveHelp: false,
  })

  // The desktop app shows notifications only while this stream is open.
  let stream: AbortController | undefined
  const follow = (): void => {
    if (channel !== 'desktop' || stream !== undefined) return
    stream = new AbortController()
    void streamDesktop(reader, (sessionId) => { openSession(ctx, sessionId) }, stream.signal)
  }
  const unfollow = (): void => {
    stream?.abort()
    stream = undefined
  }
  ctx.effect(() => unfollow, 'ui-push: close the desktop notification stream')

  const turnOn = async (): Promise<RegisterRefusal | undefined> => {
    const refusal = await register(reader, channel)
    if (refusal === undefined) {
      writeEnabled(reader.userId, true)
      state.set({ ...state.getSnapshot(), enabled: true, blocked: false })
      follow()
      return undefined
    }
    writeEnabled(reader.userId, false)
    state.set({ ...state.getSnapshot(), enabled: false, blocked: refusal === 'blocked' })
    return refusal
  }
  const turnOff = async (): Promise<void> => {
    writeEnabled(reader.userId, false)
    state.set({ ...state.getSnapshot(), enabled: false })
    unfollow()
    await unregister(reader, channel)
  }

  // A registration renews on every start, so a rotated token or subscription reaches the Aeven API.
  if (state.getSnapshot().enabled) {
    turnOn().catch((error: unknown) => { console.error('ui-push: could not renew this device\'s registration', error) })
  }

  ctx.slots.inject('settings.general.item', () => ctx.slots.register({
    name: 'settings.general.item',
    id: 'notifications',
    // After Composer enter (10), before the browser's search engine (30).
    order: 20,
    locale: NS,
    inject: (): NotificationsRowInjected => ({
      hooks: { notifications: state },
      setNotifications: (enabled) => {
        const change = enabled
          ? turnOn().then((refusal) => { if (refusal === 'brave') state.set({ ...state.getSnapshot(), braveHelp: true }) })
          : turnOff()
        change.catch((error: unknown) => {
          console.error('ui-push: could not change notifications on this device', error)
          state.set({ ...state.getSnapshot(), enabled: readEnabled(reader.userId) })
        })
      },
      closeBraveHelp: () => { state.set({ ...state.getSnapshot(), braveHelp: false }) },
    }),
  }, NotificationsRow))
}
