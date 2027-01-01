/**
 * A finger pulls an open sidebar to its side. The motion module moves everything and tells when the sidebar is gone.
 * Where it does not know the way back, it needs the sidebar's own closing from here the moment a pull starts, and its
 * opening again when the finger lets go too early. A tap on a sidebar's button, or on what folds the sidebar as it opens, moves
 * it at once; the page follows.
 */

import { Dimensions } from 'react-native'
import { dropKeys, flipSidebar, onSlide } from '../../modules/motion'
import { document, type DomElement } from '../dom/document'
import { coverFoot, isSideways } from '../dom/env'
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

/** What a tap opens and closes the left and the right sidebar with. */
const FLIPS = ['[class*="navFold"] button[aria-expanded],[class*="contentBlocker"]', '[class*="cornerDock"] button[aria-expanded]:not([aria-haspopup])']
/** Whether a tap in the open left sidebar opens something, which folds it (`opensInPlace` in ui-sidebar's SidebarRoot). */
function opens(target: DomElement): boolean {
  const activator = target.closest('a[href], button, [role="treeitem"]')
  if (activator === null) return false
  // What the tapped element says of itself comes first: the two searches below go through the whole page.
  if (activator.matches('a[href]') ? activator.getAttribute('target') === '_blank' : !activator.matches('[role="treeitem"]:not([aria-expanded])')) return false
  return document.querySelector(TOGGLES[0] ?? '') !== null && document.querySelector('[class*="contentBlocker"]')?.parentElement?.contains(activator) === true
}
document.addEventListener('tap', (event) => {
  const target = event.target as DomElement | null
  if (target === null) return
  // Sideways a menu has no room above a keyboard. It is placed in the whole window at once, while the keyboard leaves.
  const { width, height } = Dimensions.get('window')
  if (isSideways(width, height) && target.closest('[aria-haspopup]') !== null) { dropKeys(); coverFoot(0) }
  const side = opens(target) ? 0 : FLIPS.findIndex(selector => target.closest(selector) !== null)
  if (side < 0) return
  flipSidebar(side === 0)
  dropKeys()
  const row = target.closest('[role="treeitem"][aria-selected="false"]')
  if (side === 0 && row !== null) leaveFor(row)
})

/** How long the open conversation stays away for one that does not come. */
const LEAVE_MS = 1000
/**
 * Fade the open conversation out for the one a tap chose, until that one's cover is up or it is there without one.
 * @param row - the tapped conversation's row.
 */
function leaveFor(row: DomElement): void {
  const layer = document.querySelector('[data-shell-cover]')
  if (layer === null) return
  beforePaint(() => { layer.setAttribute('data-leaving', '') })
  const from = performance.now()
  let chosen = 0
  const look = (): void => {
    if (row.getAttribute('aria-selected') === 'true') chosen++
    if (layer.querySelector('[data-content-loader]') === null && chosen < 3 && performance.now() - from < LEAVE_MS) requestAnimationFrame(look)
    else layer.removeAttribute('data-leaving')
  }
  requestAnimationFrame(look)
}

onSlide((phase) => {
  if (phase !== 'open') dropKeys()
  if (phase === 'gone') {
    // The sidebar is on its way out already; the page follows.
    letGo = performance.now()
    const open = TOGGLES.find(selector => document.querySelector(selector) !== null)
    if (open !== undefined) press(open)
    return
  }
  pulled = phase === 'start'
  if (!pulled) letGo = performance.now()
  if (phase === 'start') {
    toggle = TOGGLES.find(selector => document.querySelector(selector) !== null)
    if (toggle !== undefined) press(toggle)
  } else if (phase === 'open' && toggle !== undefined) press(toggle.replace('"true"', '"false"'))
})
