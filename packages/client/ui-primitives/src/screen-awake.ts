/**
 * One screen wake lock shared by every part of the page that needs the screen on, such as a running
 * meeting recording or an assistant reply. The lock is held while at least one holder exists and the
 * page is visible: the browser drops it whenever the page is hidden, and it is requested again when
 * the page is visible again. Without the Screen Wake Lock API, or when the browser refuses (battery
 * saver, a permissions policy), the screen follows the device's own timeout.
 */

const holders = new Set<symbol>()
let sentinel: WakeLockSentinel | undefined
let requesting = false
let listening = false

/**
 * Keep the screen on until the returned function is called.
 * @returns the release function; calling it again does nothing.
 */
export function holdScreenAwake(): () => void {
  const holder = Symbol('screen-awake')
  holders.add(holder)
  if (!listening) {
    listening = true
    document.addEventListener('visibilitychange', () => { void acquire() })
  }
  void acquire()
  return () => {
    if (!holders.delete(holder) || holders.size > 0) return
    const held = sentinel
    sentinel = undefined
    if (held !== undefined && !held.released) void held.release()
  }
}

async function acquire(): Promise<void> {
  if (requesting || holders.size === 0 || document.visibilityState !== 'visible') return
  if (sentinel !== undefined && !sentinel.released) return
  if (!('wakeLock' in navigator)) return
  requesting = true
  try {
    const next = await navigator.wakeLock.request('screen')
    if (holders.size === 0) void next.release()
    else sentinel = next
  } catch {
    // NotAllowedError (battery saver, permissions policy, page hidden mid-request): the screen keeps the device's timeout.
  } finally {
    requesting = false
  }
}
