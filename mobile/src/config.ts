/** Build-time settings of the shell. */

/** Origin of the web deployment the shell presents. */
export const APP_ORIGIN = new URL(process.env.EXPO_PUBLIC_AEVEN_ORIGIN ?? 'https://chat.aeven.io').origin

/** The URL scheme the app registers; shared with the desktop app's `aeven://` links. */
export const DEEP_LINK_SCHEME = 'aeven'
