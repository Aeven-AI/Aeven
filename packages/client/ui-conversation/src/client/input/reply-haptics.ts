/**
 * A light vibration while Æven's reply streams into the chat on screen, on a phone, and this device's switch for it.
 *
 * The mobile app plays the operating system's selection haptic through its `haptics` capability. Browsers with the
 * Vibration API (Android) pulse the motor. WebKit on iPhone has no Vibration API but plays its selection haptic when an
 * `<input type="checkbox" switch>` toggles, so a tap clicks a hidden switch. Pages on a fine pointer, and browsers with
 * none of these routes, offer nothing.
 */
import { createSnapshotStore, type SnapshotStore } from '@aeven/client-store'
import type { ISessions, SessionEventChange } from '@aeven/api-session-controller/client'
import type { SessionId } from '@aeven/session/types'

/** Storage key of this device's switch; `0` once the reader turned it off, absent while it stays on. */
const SWITCH_KEY = 'aeven.replyHaptics'

/** Length of one Vibration API pulse, in milliseconds: the shortest pulse Android motors render as a tap. */
const PULSE_MS = 10

/** Shortest time between two taps; a reply streams many deltas a second, and closer taps blur into a buzz. */
const TAP_INTERVAL_MS = 90

/** The mobile shell's page marker and message bridge, as far as haptics use them. */
interface ShellScope {
  avnMobile?: { readonly capabilities: readonly string[] }
  ReactNativeWebView?: { postMessage: (message: string) => void }
}

/**
 * One tap on this device, when the device can play one.
 * @returns the function playing a tap, or undefined where no route exists.
 */
function tapRoute(): (() => void) | undefined {
  const shell = window as ShellScope
  const bridge = shell.ReactNativeWebView
  if (shell.avnMobile?.capabilities.includes('haptics') === true && bridge !== undefined) {
    return () => { bridge.postMessage(JSON.stringify({ type: 'haptic' })) }
  }
  if (typeof window.matchMedia !== 'function' || !window.matchMedia('(pointer: coarse)').matches) return undefined
  if (typeof navigator.vibrate === 'function') return () => { navigator.vibrate(PULSE_MS) }
  if (!('switch' in document.createElement('input'))) return undefined
  return () => {
    const label = document.createElement('label')
    label.ariaHidden = 'true'
    label.style.display = 'none'
    const input = document.createElement('input')
    input.type = 'checkbox'
    input.setAttribute('switch', '')
    label.append(input)
    document.head.append(label)
    label.click()
    label.remove()
  }
}

/**
 * Whether a window change carries reply text that just arrived.
 * @param change - the event window's latest change.
 * @returns true when it appends a non-blank text delta of the assistant.
 */
function carriesReplyText(change: SessionEventChange): boolean {
  if (change.kind !== 'append') return false
  return change.entries.some(({ event }) => {
    if (event.type !== 'assistant/chunk') return false
    const chunk = event.data.chunk
    return chunk.type === 'text-delta' && chunk.text.trim() !== ''
  })
}

/** Reply haptics on this device: whether it can play them, its switch, and the follower of the chat on screen. */
export class ReplyHaptics {
  /** This device's switch, on until the reader turns it off. */
  readonly enabled: SnapshotStore<boolean> = createSnapshotStore(localStorage.getItem(SWITCH_KEY) !== '0')
  private readonly tap = tapRoute()
  private lastTap = 0

  /** Whether this device can play a tap; the Settings row shows only where it can. */
  get available(): boolean {
    return this.tap !== undefined
  }

  /**
   * Store the reader's switch.
   * @param enabled - the new switch.
   */
  setEnabled(enabled: boolean): void {
    if (enabled) localStorage.removeItem(SWITCH_KEY)
    else localStorage.setItem(SWITCH_KEY, '0')
    this.enabled.set(enabled)
  }

  /**
   * Tap while reply text arrives in the chat on screen and the switch is on.
   * @param sessions - the session list and bindings.
   * @returns disposer ending the follow.
   */
  follow(sessions: ISessions): () => void {
    const tap = this.tap
    if (tap === undefined) return () => {}
    let followed: SessionId | undefined
    let stop: (() => void) | undefined
    const attach = (): void => {
      const current = sessions.list.getSnapshot().current
      const binding = current === undefined ? undefined : sessions.binding(current)
      // The binding of a chat just opened can arrive after the list names it; the next list change attaches it.
      if (current === followed && (stop !== undefined || binding === undefined)) return
      stop?.()
      stop = undefined
      followed = current
      if (binding === undefined) return
      const source = binding.eventSource
      stop = source.subscribe(() => {
        if (!this.enabled.getSnapshot() || document.visibilityState !== 'visible') return
        if (!carriesReplyText(source.getSnapshot().change)) return
        const now = performance.now()
        if (now - this.lastTap < TAP_INTERVAL_MS) return
        this.lastTap = now
        tap()
      })
    }
    const stopList = sessions.list.subscribe(attach)
    attach()
    return () => {
      stopList()
      stop?.()
    }
  }
}
