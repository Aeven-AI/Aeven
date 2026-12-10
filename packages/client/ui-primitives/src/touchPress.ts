/**
 * Whether the latest press came from a finger or pen. A control that moves
 * focus into a text field on its own (the composer focusing its draft when a
 * conversation opens or a button is pressed, a popup focusing its search
 * field) skips that after a touch press: on a phone, focusing a text field
 * raises the on-screen keyboard. A key press counts as not touch, so keyboard
 * users keep the focus move. Before any press, a device whose primary pointer
 * is coarse (a phone or tablet) counts as touch.
 *
 * The window capture listeners are installed when this module loads and live
 * as long as the page, so the answer is current inside a press's own handlers,
 * in the effects they cause, and on surfaces mounted after the press.
 */

let touchPress = typeof window !== 'undefined'
  && typeof window.matchMedia === 'function'
  && window.matchMedia('(pointer: coarse)').matches

if (typeof window !== 'undefined') {
  window.addEventListener('pointerdown', (event: PointerEvent) => { touchPress = event.pointerType !== 'mouse' }, true)
  window.addEventListener('keydown', () => { touchPress = false }, true)
}

/**
 * Read the press modality.
 * @returns true when the latest press was a finger or pen and no key was
 * pressed since, or, before any press, when the primary pointer is coarse.
 */
export function lastPressWasTouch(): boolean {
  return touchPress
}
