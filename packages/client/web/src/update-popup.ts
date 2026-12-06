/**
 * The Desktop update popup over the sign-in screens. Those screens render
 * before the plugin graph, where the popup's `shell.overlay` entry lives, so
 * the menu's Check for Updates… would otherwise reach no page at all.
 * @module @aeven/client-web/src/update-popup
 */

import { authLocale } from '@aeven/client-ui-auth-aeven'

/**
 * Show the update popup while the authentication screens own the page.
 *
 * Only the Desktop shell's preload carries a release stream, so the Web build
 * loads nothing. The popup's module arrives on demand, after the screen paints.
 * @returns removes the popup; the gate calls it before the plugin graph boots, whose entry takes over.
 */
export function showUpdatePopupOverScreens(): () => void {
  if ((window as { avnDesktop?: { update?: unknown } }).avnDesktop?.update === undefined) return () => {}
  const container = document.createElement('div')
  document.body.appendChild(container)
  let removed = false
  let unmount: (() => void) | undefined
  void import('@aeven/client-ui-update/src/client/standalone.tsx').then((module) => {
    if (removed) return
    const mounted = module.mountUpdatePopup(container, authLocale)
    if (mounted !== undefined) unmount = () => { mounted.unmount() }
  }, (error: unknown) => {
    console.error('web boot: the update popup did not load over the sign-in screens', error)
  })
  return () => {
    removed = true
    unmount?.()
    container.remove()
  }
}
