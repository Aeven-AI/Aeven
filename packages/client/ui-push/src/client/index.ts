/**
 * Notifications on this device: the question after sign-in, the Settings › General switch, the presence this page
 * reports while the reader looks at a chat (the Aeven API holds back every notification about a chat the reader looks at
 * on one of their devices), the desktop app's notification stream, and opening the chat or the invitation a clicked
 * notification names.
 *
 * The Host reports moments through `@aeven/push-notify`; the Aeven API delivers them. A browser receives them in the
 * service worker (`apps/web/src/sw.ts`), the mobile app through its operating system's push service, and the desktop
 * app through this plugin's stream while it runs.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@aeven/api-session-controller/client'
import { createSnapshotStore } from '@aeven/client-store'
import type { AevenReader } from '@aeven/client-ui-auth-aeven'
import type {} from '@aeven/client-locale/client'
import type {} from '@aeven/client-ui-account-aeven/client'
import type {} from '@aeven/client-ui-renderer/client'
import type {} from '@aeven/client-ui-layout/client'
import type { SessionId } from '@aeven/session/types'
import { canRegister, register, streamDesktop, unregister, type PushTarget, type RegisterRefusal } from './channels.ts'
import { countDismissal, deviceId, pageChannel, readChoice, readDismissals, readEnabled, signedInReader, writeEnabled, type PushChannel } from './device.ts'
import { NotificationsRow, type NotificationsRowInjected, type NotificationsState } from './NotificationsRow.tsx'
import { NotificationsPrompt, type NotificationsPromptInjected } from './NotificationsPrompt.tsx'
import { en, es, zh, type PushKey } from './locales.ts'

export type { NotificationsRowInjected, NotificationsRowProps, NotificationsState } from './NotificationsRow.tsx'
export type { NotificationsPromptInjected, NotificationsPromptProps } from './NotificationsPrompt.tsx'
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

/** Milliseconds between repeats of this page's presence while the reader looks at it; the Aeven API expires it after 70 s. */
const PRESENCE_REPEAT_MS = 30_000

/** Dismissals after which the question no longer opens on this device for the account. */
const QUESTION_LIMIT = 2

/** Message the service worker posts to a window when a notification is clicked, with the chat or the invitation it names. */
const OPEN_EVENT = 'aeven-push/open'

/** Window event the mobile app dispatches when a notification is tapped, with the chat or the invitation it names. */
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
 * Open what a notification names: its invitation, for the reader to accept or decline, or its chat.
 * @param ctx - Client root context.
 * @param target - the ids the notification carried; anything that is not text is ignored.
 */
function openTarget(ctx: ClientContext, target: { readonly [K in keyof PushTarget]?: unknown } | null | undefined): void {
  if (typeof target?.invitationId === 'string') ctx.emit('invitation/open', target.invitationId)
  else if (typeof target?.sessionId === 'string') openSession(ctx, target.sessionId)
}

/**
 * Whether the reader is looking at this page: it is visible and its window has focus. A desktop window behind another
 * app stays visible, so focus is what tells the API to hold a chat's notifications back. In the mobile app the page is
 * the whole app, and its web view need not report focus before a tap, so being visible is enough there.
 * @returns the answer; focus inside a frame of the page counts as the page's.
 */
function looking(): boolean {
  if (document.visibilityState !== 'visible') return false
  return (window as { avnMobile?: unknown }).avnMobile !== undefined || document.hasFocus()
}

/**
 * Report which chat this page shows while the reader looks at it, and that nothing is shown otherwise.
 * @param ctx - Client root context.
 */
function reportPresence(ctx: ClientContext): void {
  const path = `/push/presence/${deviceId()}`
  // `undefined` before the first report; `false` once a hidden or unfocused page was reported.
  let sent: string | null | false | undefined
  const send = (force: boolean): void => {
    const reader = signedInReader()
    if (reader === undefined) return
    if (!looking()) {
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
  // Focus moving into a frame of the page blurs the window first; the check after the move still finds the page focused.
  let blurTimer: ReturnType<typeof setTimeout> | undefined
  const onBlur = (): void => {
    clearTimeout(blurTimer)
    blurTimer = setTimeout(onVisibility, 0)
  }
  const onHide = (): void => {
    sent = undefined
    signedInReader()?.cloud(path, { method: 'DELETE', keepalive: true }).catch(() => {})
  }
  ctx.effect(() => ctx.sessions.list.subscribe(() => { send(false) }), 'ui-push: presence follows the open chat')
  ctx.effect(() => {
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('focus', onVisibility)
    window.addEventListener('blur', onBlur)
    window.addEventListener('pagehide', onHide)
    const timer = setInterval(() => { send(true) }, PRESENCE_REPEAT_MS)
    send(true)
    return () => {
      clearInterval(timer)
      clearTimeout(blurTimer)
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('focus', onVisibility)
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('pagehide', onHide)
    }
  }, 'ui-push: presence while focused')
}

/**
 * How a start of this page settles an account that has not chosen yet: switch notifications on where the operating
 * system already allows them, which the desktop app always does; otherwise ask, unless the reader closed the question
 * {@link QUESTION_LIMIT} times, the browser refuses notifications to the site, or the device cannot register.
 * @param reader - the signed-in reader.
 * @param channel - how this device receives notifications.
 * @returns `on` to switch on, `ask` to open the question, or undefined to leave the switch off.
 */
async function firstChoice(reader: AevenReader, channel: PushChannel): Promise<'on' | 'ask' | undefined> {
  if (readChoice(reader.userId) !== undefined) return undefined
  const permission = channel === 'shell' ? 'default' : Notification.permission
  if (permission === 'denied' || !await canRegister(reader, channel)) return undefined
  if (permission === 'granted') return 'on'
  return readDismissals(reader.userId) < QUESTION_LIMIT ? 'ask' : undefined
}

/**
 * Register the question after sign-in, the notifications row, presence, the desktop stream, and opening what
 * notifications name.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, es }), 'ui-push: dictionaries')
  reportPresence(ctx)

  if ('serviceWorker' in navigator) {
    const onMessage = (event: MessageEvent): void => {
      const data = event.data as { type?: unknown; sessionId?: unknown; invitationId?: unknown } | null
      if (data?.type === OPEN_EVENT) openTarget(ctx, data)
    }
    ctx.effect(() => {
      navigator.serviceWorker.addEventListener('message', onMessage)
      return () => { navigator.serviceWorker.removeEventListener('message', onMessage) }
    }, 'ui-push: open what clicked notifications name')
  }

  // The mobile app hands over a notification tapped while this page was loaded.
  const onShellOpen = (event: Event): void => {
    openTarget(ctx, (event as CustomEvent<{ sessionId?: unknown; invitationId?: unknown } | null>).detail)
  }
  ctx.effect(() => {
    window.addEventListener(SHELL_OPEN_EVENT, onShellOpen)
    return () => { window.removeEventListener(SHELL_OPEN_EVENT, onShellOpen) }
  }, 'ui-push: open what notifications tapped in the mobile app name')

  const channel = pageChannel()
  const reader = signedInReader()
  // A page notifications cannot reach shows no row, and nobody signed in has devices to notify.
  if (channel === undefined || reader === undefined) return

  const state = createSnapshotStore<NotificationsState>({
    enabled: readEnabled(reader.userId),
    blocked: typeof Notification !== 'undefined' && Notification.permission === 'denied',
    braveHelp: false,
  })
  const asking = createSnapshotStore(false)

  // The desktop app shows notifications only while this stream is open.
  let stream: AbortController | undefined
  const follow = (): void => {
    if (channel !== 'desktop' || stream !== undefined) return
    stream = new AbortController()
    void streamDesktop(reader, (target) => { openTarget(ctx, target) }, stream.signal)
  }
  const unfollow = (): void => {
    stream?.abort()
    stream = undefined
  }
  ctx.effect(() => unfollow, 'ui-push: close the desktop notification stream')

  // The switch turns on, and the question closes, as soon as the operating system allows notifications.
  const allowed = (): void => {
    writeEnabled(reader.userId, true)
    state.set({ ...state.getSnapshot(), enabled: true, blocked: false })
    asking.set(false)
    follow()
  }
  const turnOn = async (): Promise<RegisterRefusal | undefined> => {
    // An object, so the flag the callback sets reads as such after the await.
    const progress = { permitted: false }
    const refusal = await register(reader, channel, () => {
      progress.permitted = true
      allowed()
    })
    if (refusal === undefined) {
      allowed()
      return undefined
    }
    // Allowed but not registered, as when the operating system has no push token yet: the switch stays on and the
    // registration runs again at the next start.
    if (progress.permitted && refusal === 'unavailable') {
      console.warn('ui-push: notifications are allowed, but this device could not register yet')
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
  } else {
    firstChoice(reader, channel).then((choice) => {
      if (choice === 'on') return turnOn()
      if (choice === 'ask') asking.set(true)
      return undefined
    }).catch((error: unknown) => { console.error('ui-push: could not settle notifications after sign-in', error) })
  }

  const setNotifications = (enabled: boolean): void => {
    const change = enabled
      ? turnOn().then((refusal) => {
        // A refusal the question cannot explain ends it; the operating system's refusal shows in the question.
        if (refusal !== undefined && refusal !== 'blocked') asking.set(false)
        if (refusal === 'brave') state.set({ ...state.getSnapshot(), braveHelp: true })
      })
      : turnOff()
    change.catch((error: unknown) => {
      console.error('ui-push: could not change notifications on this device', error)
      state.set({ ...state.getSnapshot(), enabled: readEnabled(reader.userId) })
    })
  }

  ctx.slots.inject('shell.overlay', () => ctx.slots.register({
    name: 'shell.overlay',
    id: 'notifications',
    locale: NS,
    inject: (): NotificationsPromptInjected => ({
      hooks: { notifications: state, asking },
      setNotifications,
      dismiss: () => {
        asking.set(false)
        countDismissal(reader.userId)
      },
      closeBraveHelp: () => { state.set({ ...state.getSnapshot(), braveHelp: false }) },
    }),
  }, NotificationsPrompt))

  ctx.slots.inject('settings.general.item', () => ctx.slots.register({
    name: 'settings.general.item',
    id: 'notifications',
    // The first Advanced row, under the Advanced heading (990).
    order: 991,
    locale: NS,
    inject: (): NotificationsRowInjected => ({
      hooks: { notifications: state },
      setNotifications,
    }),
  }, NotificationsRow))
}
