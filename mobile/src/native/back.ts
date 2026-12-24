/** Android's back gesture: closes what lies on top, the way its own control does, before it leaves the page. */

import frame from '../../../packages/client/ui-layout/src/client/AppFrame.module.css'
import left from '../../../packages/client/ui-sidebar/src/client/SidebarRoot.module.css'
import activity from '../../../packages/client/ui-primitives/src/ActivityMenu.module.css'
import right from '../../../packages/client/ui-sidebar-right/src/client/ToggleButton.module.css'
import { dispatch, document, DomEvent, window } from '../dom/document'
import { getEnv } from '../dom/env'

const OPEN = `[role="dialog"],[role="alertdialog"],[role="menu"],[role="listbox"],[aria-modal="true"],.${activity['menu']}`
/** Below this width the sidebars lie over the conversation (`AppFrame.module.css`). */
const OVERLAID = 1024

/** @returns whether a menu or dialog was open, which now closes. */
export function closeTop(): boolean {
  const top = [...document.querySelectorAll(OPEN)].at(-1)
  if (top === undefined) return false
  // A tap leaves the focus where it was, so the key starts in what lies on top unless the focus is in there.
  const focused = document.activeElement
  // A header list hangs in the body; its keys are heard around the pill that opened it.
  const pill = top.classList.contains(activity['menu'] ?? '') ? document.querySelector(`.${activity['trigger']}[aria-expanded="true"]`) : null
  dispatch(pill ?? (focused !== null && top.contains(focused) ? focused : top), new DomEvent('keydown', { bubbles: true, key: 'Escape', code: 'Escape' }))
  return true
}

/** @returns whether something in the page took the gesture; the system leaves the app otherwise. */
export function goBack(): boolean {
  if (document.documentElement.hasAttribute('data-avn-rightbar-fullscreen')) {
    dispatch(document.body, new DomEvent('keydown', { bubbles: true, key: 'Escape', code: 'Escape' }))
    return true
  }
  if (getEnv().width <= OVERLAID) {
    const scrim = document.querySelector(`.${left['visible']} .${left['contentBlocker']}`)
    if (scrim !== null) { scrim.click(); return true }
    if (document.querySelector(`.${frame['frame']}:not([data-rightbar-collapsed])`) !== null) {
      const toggle = document.querySelector(`.${right['toggle']}`)
      if (toggle !== null) { toggle.click(); return true }
    }
  }
  if (!window.history.canGoBack) return false
  window.history.back()
  return true
}
