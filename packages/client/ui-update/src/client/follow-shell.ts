/** Mirroring the Desktop shell's release stream and its menu command into the popup's store. */

import { SHOW_UPDATE_COMMAND, type DesktopUpdateCarrier } from './update-carrier.ts'
import type { createUpdateStore } from './update-store.ts'

/** The preload carrier, as the popup needs it: the release stream and menu commands. */
export interface DesktopUpdateShell {
  readonly update?: DesktopUpdateCarrier
  /** @param listener - called with each application-menu command. @returns disposer removing the listener. */
  onCommand?(listener: (command: string) => void): () => void
}

/**
 * Follow the shell: record each state it publishes, and open the popup on the
 * menu's Check for Updates… with the shell's latest state, which the check it
 * started then advances. Subscribing tells the shell this page shows update
 * state, so it sends what it holds.
 * @param shell - the preload carrier.
 * @param carrier - the shell's release stream.
 * @param store - the popup's store.
 * @returns disposer removing both subscriptions.
 */
export function followDesktopShell(
  shell: DesktopUpdateShell,
  carrier: DesktopUpdateCarrier,
  store: ReturnType<typeof createUpdateStore>,
): () => void {
  const stopStates = carrier.onChange((status) => { store.publish(status) })
  const stopCommands = shell.onCommand?.((command) => {
    if (command !== SHOW_UPDATE_COMMAND) return
    store.show()
    void carrier.get().then((status) => { store.publish(status) }, () => {})
  })
  return () => {
    stopCommands?.()
    stopStates()
  }
}
