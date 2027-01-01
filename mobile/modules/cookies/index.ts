/** Clears the cookies of pages visited in the app's browser, keeping the app's own sign-in. */

import { requireOptionalNativeModule } from 'expo'

const native = requireOptionalNativeModule<{ canClear(): boolean; clearExcept(urls: readonly string[]): Promise<void> }>('AevenCookies')

/** The clearing under way. Android takes the kept cookies out and puts them back: a second one meanwhile would find none to keep. */
let clearing: Promise<void> = Promise.resolve()

/** Whether this phone can clear the browser's cookies without losing the kept ones. */
export function canClearCookies(): boolean { return native?.canClear() === true }

/**
 * Remove every cookie except those the given addresses receive.
 * @param keep - the addresses whose cookies stay, as full URLs.
 */
export function clearCookiesExcept(keep: readonly string[]): Promise<void> {
  const cleared = clearing.then(() => native?.clearExcept(keep))
  clearing = cleared.catch(() => {})
  return cleared
}
