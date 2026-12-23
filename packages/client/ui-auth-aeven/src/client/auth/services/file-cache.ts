/**
 * What the page tells Aeven Web's service worker about the account its kept files belong to. The worker keeps one
 * account's files at a time, deletes any other account's when told of a new one, and deletes all of them when told
 * of a sign-out.
 * @module
 */

import { appSignInRunning } from './app-session.ts'

/**
 * Tell the page's service worker, where one is registered, which account is signed in, or, with null, that the
 * reader signed out. A page that only finds nobody signed in, such as one loaded while the Host restarts, tells it
 * nothing, so the files of the account that last signed in on this browser stay kept until a sign-out or another
 * account's sign-in. Aeven Web registers a worker; a page without one has nobody to tell. The account that signs in to
 * an app is not the browser's, so its sign-in tells the worker nothing.
 * @param account - the signed-in account's id, or null after a sign-out.
 */
export function tellFileCache(account: string | null): void {
  if (appSignInRunning()) return
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return
  void navigator.serviceWorker.getRegistration().then((registration) => {
    const worker = registration?.active ?? registration?.waiting ?? registration?.installing
    worker?.postMessage({ type: 'aeven-file-cache/account', account })
  }, () => {
    // A browser that refuses service workers keeps no files; there is nothing to tell.
  })
}
