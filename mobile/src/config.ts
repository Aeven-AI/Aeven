/** Build-time settings of the shell. */

/** Origin of the web deployment the shell presents. */
export const APP_ORIGIN = new URL(process.env.EXPO_PUBLIC_AEVEN_ORIGIN ?? 'https://chat.aeven.io').origin

/**
 * Whether the iOS WebView is confined to the app-bound domains of `app.config.ts`, which is what lets WKWebView
 * run the page's service workers. `EXPO_PUBLIC_AEVEN_APP_BOUND=0` turns it off to compare the two modes.
 */
export const APP_BOUND = process.env.EXPO_PUBLIC_AEVEN_APP_BOUND !== '0'

/** The URL scheme the app registers; shared with the desktop app's `aeven://` links. */
export const DEEP_LINK_SCHEME = 'aeven'
