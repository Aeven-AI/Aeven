/**
 * Theme bootstrap row for the browser's pre-plugin interval. Each index
 * render embeds the current durable built-in preference and both content font
 * sizes; the browser resolves `system` and picks the mobile font size on a
 * mobile device, then writes the palette attribute and
 * font-size axis ui-layout's ThemePresenter owns after the client plugin tree
 * activates, plus the preference attribute the theme service seeds from. It
 * also paints the document canvas and inserts the `theme-color` meta in the
 * body's palette colour, both of which the presenter keeps current afterwards.
 */

import type { IndexInjection } from '@aeven/host-webserver'
import {
  DEFAULT_FONT_SIZE, DEFAULT_MOBILE_FONT_SIZE, DEFAULT_PREFERENCE, MOBILE_DEVICE_QUERY, THEME_COLOR_META_ID,
  THEME_PREFERENCE_ATTRIBUTE, secondaryFontSize, type ThemePreference,
} from './theme-settings.ts'

/** Build the inline script body for one schema-validated durable theme section. */
function bootThemeScript(preference: ThemePreference, fontSize: number, mobileFontSize: number): string {
  return `(() => {
  const preference = ${JSON.stringify(preference)}
  const mobile = typeof matchMedia !== 'undefined' && matchMedia(${JSON.stringify(MOBILE_DEVICE_QUERY)}).matches
  const fontSize = mobile ? ${JSON.stringify(`${mobileFontSize}px`)} : ${JSON.stringify(`${fontSize}px`)}
  const secondaryFontSize = mobile
    ? ${JSON.stringify(`${secondaryFontSize(mobileFontSize)}px`)}
    : ${JSON.stringify(`${secondaryFontSize(fontSize)}px`)}
  const systemDark = preference === 'system'
    && typeof matchMedia !== 'undefined'
    && matchMedia('(prefers-color-scheme: dark)').matches
  const dark = preference === 'dark' || systemDark
  document.documentElement.style.colorScheme = dark ? 'dark' : 'light'
  document.body.toggleAttribute('data-ds-dark-theme', dark)
  // The canvas and the browser chrome take the palette colour from first paint: a
  // mobile keyboard or a live resize uncovers the canvas before the shell repaints,
  // where background propagation from body is not dependable.
  const canvas = getComputedStyle(document.body).backgroundColor
  document.documentElement.style.backgroundColor = canvas
  const themeColor = document.createElement('meta')
  themeColor.name = 'theme-color'
  themeColor.id = ${JSON.stringify(THEME_COLOR_META_ID)}
  themeColor.content = canvas
  document.head.append(themeColor)
  // The preference itself, not the resolved scheme: the theme service seeds its
  // first snapshot from it, so activation cannot repaint the loading page in the
  // default palette while the Host settings answer is still in flight.
  document.body.setAttribute(${JSON.stringify(THEME_PREFERENCE_ATTRIBUTE)}, preference)
  // The root size is the whole client's typographic base: every rem below it is
  // a fraction of this number, so changing it rescales the interface rather than
  // only the conversation.
  document.documentElement.style.fontSize = fontSize
  document.body.style.setProperty('--avn-content-font-size', fontSize)
  document.body.style.setProperty('--avn-content-font-size-secondary', secondaryFontSize)
})()`
}

/**
 * The theme bootstrap as an injection row: an inline script immediately after
 * the opening body tag, before the shell mount and module script.
 * @param preference - Current Host-backed built-in preference.
 * @param fontSize - Current Host-backed content font size in px.
 * @param mobileFontSize - Current Host-backed mobile content font size in px.
 * @returns the body script row.
 */
export function bootThemeInjection(
  preference: ThemePreference = DEFAULT_PREFERENCE,
  fontSize: number = DEFAULT_FONT_SIZE,
  mobileFontSize: number = DEFAULT_MOBILE_FONT_SIZE,
): IndexInjection {
  return { kind: 'script', placement: 'body', text: bootThemeScript(preference, fontSize, mobileFontSize) }
}
