/**
 * Expo configuration of the Æven mobile shell. The native iOS and Android
 * projects are generated from this file by `expo prebuild`.
 *
 * `EXPO_PUBLIC_AEVEN_ORIGIN` names the web deployment the shell presents and
 * `AEVEN_MOBILE_APP_ID` the bundle identifier and Android package; both are
 * read at build time. `AEVEN_IOS_ASSOCIATED_DOMAINS=0` leaves the associated
 * domains out, which a simulator build needs because that entitlement requires
 * a signing team.
 */

import type { ExpoConfig } from 'expo/config'

const origin = process.env['EXPO_PUBLIC_AEVEN_ORIGIN'] ?? 'https://chat.aeven.io'
const host = new URL(origin).host
const appId = process.env['AEVEN_MOBILE_APP_ID'] ?? 'io.aeven.app'
const en = require('./locales/en.json') as Record<string, string>

const config: ExpoConfig = {
  name: 'Æven',
  slug: 'aeven',
  version: '0.0.0',
  // `aeven://c/<conversation>` opens a conversation, as it does in the desktop app.
  scheme: 'aeven',
  orientation: 'default',
  userInterfaceStyle: 'automatic',
  locales: {
    en: './locales/en.json',
    'zh-Hans': './locales/zh-Hans.json',
    es: './locales/es.json',
  },
  ios: {
    bundleIdentifier: appId,
    supportsTablet: true,
    // `webcredentials` lets the page's passkeys work inside the WebView; `applinks` opens site links in the app.
    // Both take effect once the site serves an apple-app-site-association file naming this app.
    ...(process.env['AEVEN_IOS_ASSOCIATED_DOMAINS'] === '0' ? {} : { associatedDomains: [`webcredentials:${host}`, `applinks:${host}`] }),
    infoPlist: {
      ...en,
      // WKWebView runs service workers only for the domains listed here.
      WKAppBoundDomains: [host],
      CFBundleAllowMixedLocalizations: true,
    },
  },
  android: {
    package: appId,
    permissions: ['android.permission.CAMERA', 'android.permission.RECORD_AUDIO', 'android.permission.MODIFY_AUDIO_SETTINGS'],
  },
  plugins: ['expo-web-browser', 'expo-dev-client', 'expo-notifications'],
}

export default config
