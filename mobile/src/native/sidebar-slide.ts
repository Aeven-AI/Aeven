/**
 * A finger pulls an open sidebar to its side. The motion module moves everything; what it needs from here is the
 * sidebar's own closing the moment a pull starts, and its opening again when the finger lets go too early.
 */

import { onSlide } from '../../modules/motion'
import { document } from '../dom/document'
import { beforePaint } from '../dom/priority'

let pulled = false
let letGo = -Infinity
let toggle: string | undefined

/**
 * How long a change that waits for the end of a transition has to wait on, as a finger holds that transition or did.
 * @param lag - the transition's time in milliseconds.
 * @returns milliseconds, 0 when it is over.
 */
export function slideLeft(lag: number): number { return pulled ? lag : Math.max(0, letGo + lag - performance.now()) }

/** The buttons that close and open the left and the right sidebar. */
const TOGGLES = ['[class*="navFold"] button[aria-expanded="true"]', '[class*="cornerDock"] button[aria-expanded="true"]:not([aria-haspopup])']
const press = (selector: string): void => { beforePaint(() => { document.querySelector(selector)?.click() }) }

onSlide((phase) => {
  pulled = phase === 'start'
  if (!pulled) letGo = performance.now()
  if (phase === 'start') {
    toggle = TOGGLES.find(selector => document.querySelector(selector) !== null)
    if (toggle !== undefined) press(toggle)
  } else if (phase === 'open' && toggle !== undefined) press(toggle.replace('"true"', '"false"'))
})
