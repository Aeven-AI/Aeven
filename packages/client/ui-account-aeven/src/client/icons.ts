/**
 * The account menu's icons: the Settings and Sign out glyphs are verbatim from
 * Aeven's `Navigation` component so the two menus draw the same rows, and the
 * Language and Help center rows take [lucide `globe`](https://lucide.dev/icons/globe)
 * and [lucide `life-buoy`](https://lucide.dev/icons/life-buoy), and the Notifications row
 * [lucide `bell`](https://lucide.dev/icons/bell), at the same canvas and stroke weight.
 */

/** Lucide `settings`, on the Settings row. */
export const SETTINGS_ICON = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"'
  + ' viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75"'
  + ' stroke-linecap="round" stroke-linejoin="round" class="settings-icon settings">'
  + '<path d="M9.671 4.136a2.34 2.34 0 0 1 4.659 0 2.34 2.34 0 0 0 3.319 1.915 2.34 2.34 0 0 1'
  + ' 2.33 4.033 2.34 2.34 0 0 0 0 3.831 2.34 2.34 0 0 1-2.33 4.033 2.34 2.34 0 0 0-3.319 1.915'
  + ' 2.34 2.34 0 0 1-4.659 0 2.34 2.34 0 0 0-3.32-1.915 2.34 2.34 0 0 1-2.33-4.033 2.34 2.34 0'
  + ' 0 0 0-3.831A2.34 2.34 0 0 1 6.35 6.051a2.34 2.34 0 0 0 3.319-1.915"/>'
  + '<circle cx="12" cy="12" r="3"/></svg>'

/** Lucide `globe`, on the Language row. */
export const LANGUAGE_ICON = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"'
  + ' viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75"'
  + ' stroke-linecap="round" stroke-linejoin="round">'
  + '<circle cx="12" cy="12" r="10"/>'
  + '<path d="M12 2a14.5 14.5 0 0 0 0 20 14.5 14.5 0 0 0 0-20"/>'
  + '<path d="M2 12h20"/></svg>'

/** Lucide `life-buoy`, on the Help center row. */
export const HELP_CENTER_ICON = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"'
  + ' viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75"'
  + ' stroke-linecap="round" stroke-linejoin="round">'
  + '<circle cx="12" cy="12" r="10"/>'
  + '<path d="m4.93 4.93 4.24 4.24"/><path d="m14.83 9.17 4.24-4.24"/>'
  + '<path d="m14.83 14.83 4.24 4.24"/><path d="m9.17 14.83-4.24 4.24"/>'
  + '<circle cx="12" cy="12" r="4"/></svg>'

/** Remix `logout-circle-r`, on the Sign out row. */
export const LOGOUT_ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"'
  + ' width="24" height="24"><path fill="none" d="M0 0h24v24H0z"/><path d="M12 22C6.477 22 2'
  + ' 17.523 2 12S6.477 2 12 2a9.985 9.985 0 0 1 8 4h-2.71a8 8 0 1 0 .001 12h2.71A9.985 9.985 0'
  + ' 0 1 12 22zm7-6v-3h-8v-2h8V8l5 4-5 4z" fill="currentColor"/></svg>'

/** Lucide `cloud-download`, on the Install row. */
export const INSTALL_ICON = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"'
  + ' viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75"'
  + ' stroke-linecap="round" stroke-linejoin="round">'
  + '<path d="M12 13v8l-4-4"/><path d="m12 21 4-4"/>'
  + '<path d="M4.393 15.269A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.436 8.284"/></svg>'

/** Lucide `bell`, on the Notifications row. */
export const NOTIFICATIONS_ICON = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"'
  + ' viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75"'
  + ' stroke-linecap="round" stroke-linejoin="round">'
  + '<path d="M10.268 21a2 2 0 0 0 3.464 0"/>'
  + '<path d="M3.262 15.326A1 1 0 0 0 4 17h16a1 1 0 0 0 .74-1.673C19.41 13.956 18 12.499 18 8A6 6 0 0 0 6 8c0 4.499-1.411 5.956-2.738 7.326"/></svg>'
