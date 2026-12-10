/**
 * A light vibration for each keystroke typed into a text field on a phone, and this device's switch for it.
 *
 * Browsers with the Vibration API (Android) pulse the motor. WebKit on iPhone, Safari and the mobile app alike, has no
 * Vibration API but plays its selection haptic when an `<input type="checkbox" switch>` toggles, so a keystroke clicks
 * a hidden switch. Pages on a fine pointer, and browsers with neither route, offer nothing.
 */
import { createSnapshotStore, type SnapshotStore } from '@aeven/client-store'

/** Storage key of this device's switch; `0` once the reader turned it off, absent while it stays on. */
const SWITCH_KEY = 'aeven.typingHaptics'

/** Length of one Vibration API pulse, in milliseconds: the shortest pulse Android motors render as a tap. */
const PULSE_MS = 10

/**
 * One tap on this device, when the device can play one.
 * @returns the function playing a tap, or undefined where no route exists.
 */
function tapRoute(): (() => void) | undefined {
  if (typeof window.matchMedia !== 'function' || !window.matchMedia('(pointer: coarse)').matches) return undefined
  if (typeof navigator.vibrate === 'function') return () => { navigator.vibrate(PULSE_MS) }
  const probe = document.createElement('input')
  if (!('switch' in probe)) return undefined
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
 * Whether an input event is a keystroke into a field the reader types in.
 * @param event - the document's input event.
 * @returns true for typed or deleted text in a text field or an editable element.
 */
function typed(event: Event): boolean {
  if (!(event instanceof InputEvent)) return false
  if (!event.inputType.startsWith('insert') && !event.inputType.startsWith('delete')) return false
  const target = event.target
  if (target instanceof HTMLTextAreaElement) return true
  if (target instanceof HTMLInputElement) return ['text', 'search', 'email', 'url', 'tel', 'password', 'number'].includes(target.type)
  return target instanceof HTMLElement && target.isContentEditable
}

/** Typing haptics on this device: whether it can play them, its switch, and the document listener. */
export class TypingHaptics {
  /** This device's switch, on until the reader turns it off. */
  readonly enabled: SnapshotStore<boolean> = createSnapshotStore(localStorage.getItem(SWITCH_KEY) !== '0')
  private readonly tap = tapRoute()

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
   * Tap on every keystroke while the switch is on.
   * @returns disposer removing the listener.
   */
  listen(): () => void {
    const tap = this.tap
    if (tap === undefined) return () => {}
    const onInput = (event: Event): void => {
      if (this.enabled.getSnapshot() && typed(event)) tap()
    }
    document.addEventListener('input', onInput, true)
    return () => { document.removeEventListener('input', onInput, true) }
  }
}
