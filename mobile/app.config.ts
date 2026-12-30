/**
 * Expo configuration of the Æven mobile shell. The native iOS and Android
 * projects are generated from this file by `expo prebuild`.
 *
 * `EXPO_PUBLIC_AEVEN_ORIGIN` names the web deployment the shell presents and
 * `AEVEN_MOBILE_APP_ID` the bundle identifier and Android package; both are
 * read at build time. `AEVEN_IOS_ASSOCIATED_DOMAINS=0` leaves the associated
 * domains out, which a simulator build needs because that entitlement requires
 * a signing team. `AEVEN_ANDROID_GOOGLE_SERVICES_FILE` names the Firebase
 * `google-services.json` of the Android app; an Android build without it has
 * no push notifications. `AEVEN_MOBILE_BUILD` is the build number, a whole
 * number the App Store and Google Play each accept only once per version.
 */

import type { ExpoConfig } from 'expo/config'
import { AndroidConfig, withAndroidStyles, withMainApplication, type ConfigPlugin } from 'expo/config-plugins'

/**
 * Android draws a highlight of its own, a pale square, over the view that holds the keyboard focus once a key was
 * pressed; the web client's CSS draws the focus itself.
 */
const withoutFocusHighlight: ConfigPlugin = config => withAndroidStyles(config, (styles) => {
  styles.modResults = AndroidConfig.Styles.assignStylesValue(styles.modResults, {
    add: true, parent: AndroidConfig.Styles.getAppThemeGroup(), name: 'android:defaultFocusHighlightEnabled', value: 'false',
  })
  return styles
})

const LOADS = '    loadReactNative(this)\n'
const LAYS_TEXT_OUT_ONCE = `    ReactNativeFeatureFlags.dangerouslyForceOverride(object : ReactNativeNewArchitectureFeatureFlagsDefaults() {
      override fun enablePreparedTextLayout(): Boolean = true
    })
`

/**
 * Android lays a text out where its size is worked out and draws it from that. Without React Native's switch for it a
 * text view is created per text and lays it out again on the main thread in the frame it first shows, which a glide
 * through a conversation's answers pays for.
 */
const withTextLaidOutOnce: ConfigPlugin = config => withMainApplication(config, (application) => {
  const source = application.modResults.contents
  if (source.includes('enablePreparedTextLayout')) return application
  if (!source.includes(LOADS)) throw new Error('MainApplication no longer loads React Native where the text layout switch is set')
  application.modResults.contents = source
    .replace(LOADS, `${LOADS}${LAYS_TEXT_OUT_ONCE}`)
    .replace(/^package .*$/mu, line => `${line}\n\nimport com.facebook.react.internal.featureflags.ReactNativeFeatureFlags\nimport com.facebook.react.internal.featureflags.ReactNativeNewArchitectureFeatureFlagsDefaults`)
  return application
})

const origin = process.env['EXPO_PUBLIC_AEVEN_ORIGIN'] ?? 'https://chat.aeven.io'
const host = new URL(origin).host
const appId = process.env['AEVEN_MOBILE_APP_ID'] ?? 'io.aeven.app'
// The iPhone's permission texts. The locale files keep them under `ios`, or Expo writes them into the Android app too.
const { ios: permissions } = require('./locales/en.json') as { readonly ios: Record<string, string> }
const googleServicesFile = process.env['AEVEN_ANDROID_GOOGLE_SERVICES_FILE']

// The product's own version. The stores take three numbers and refuse a suffix such as `-alpha`.
const { version: product } = require('../apps/cli/package.json') as { readonly version: string }
const version = product.replace(/-.*$/u, '')
const build = process.env['AEVEN_MOBILE_BUILD'] ?? '1'
if (!/^[1-9]\d*$/u.test(build)) throw new Error(`AEVEN_MOBILE_BUILD must be a whole number from 1, not ${JSON.stringify(build)}`)

/**
 * What the app sends to Æven, in Apple's terms; section 3 of the privacy policy
 * (https://helpcenter.aeven.io/en/docs/privacy) and the answers in App Store Connect state the same. All of it belongs to
 * an account and serves the app's own functions; none of it tracks the reader.
 */
const COLLECTED = [
  'Name', 'EmailAddress', 'UserID', 'DeviceID', 'PurchaseHistory', 'PhotosorVideos', 'AudioData', 'OtherUserContent',
  'CustomerSupport', 'CoarseLocation', 'OtherDiagnosticData',
].map(type => ({
  NSPrivacyCollectedDataType: `NSPrivacyCollectedDataType${type}`,
  NSPrivacyCollectedDataTypeLinked: true,
  NSPrivacyCollectedDataTypeTracking: false,
  NSPrivacyCollectedDataTypePurposes: ['NSPrivacyCollectedDataTypePurposeAppFunctionality'],
}))

const config: ExpoConfig = {
  name: 'Æven',
  slug: 'aeven',
  version,
  // `aeven://c/<conversation>` opens a conversation, as it does in the desktop app.
  scheme: 'aeven',
  orientation: 'default',
  userInterfaceStyle: 'automatic',
  icon: './assets/icon.png',
  locales: {
    en: './locales/en.json',
    'zh-Hans': './locales/zh-Hans.json',
    es: './locales/es.json',
  },
  ios: {
    bundleIdentifier: appId,
    buildNumber: build,
    // The app's only encryption is the system's HTTPS and Keychain, which US export rules exempt.
    config: { usesNonExemptEncryption: false },
    privacyManifests: { NSPrivacyTracking: false, NSPrivacyCollectedDataTypes: COLLECTED },
    supportsTablet: true,
    // The dark variant leaves its background transparent, so iOS paints its own dark tile behind the white mark.
    icon: { light: './assets/icon.png', dark: './assets/icon-dark.png' },
    // `webcredentials` lets the page's passkeys work inside the WebView; `applinks` opens site links in the app.
    // Both take effect once the site serves an apple-app-site-association file naming this app.
    ...(process.env['AEVEN_IOS_ASSOCIATED_DOMAINS'] === '0' ? {} : { associatedDomains: [`webcredentials:${host}`, `applinks:${host}`] }),
    infoPlist: {
      ...permissions,
      CFBundleAllowMixedLocalizations: true,
    },
  },
  android: {
    package: appId,
    versionCode: Number(build),
    adaptiveIcon: { foregroundImage: './assets/adaptive-icon.png', backgroundColor: '#ffffff' },
    permissions: ['android.permission.CAMERA', 'android.permission.RECORD_AUDIO', 'android.permission.MODIFY_AUDIO_SETTINGS'],
    ...(googleServicesFile === undefined ? {} : { googleServicesFile }),
  },
  plugins: [
    'expo-web-browser',
    'expo-dev-client',
    'expo-sharing',
    'expo-image',
    'expo-video',
    // Plans and credit sold through the App Store and Google Play (`src/native/store.ts`).
    'expo-iap',
    // Dictation and calls' recordings listen; the camera dialog looks and records clips with sound.
    ['expo-audio', { microphonePermission: 'Æven uses the microphone for dictation and for the clips you record.' }],
    ['expo-camera', { cameraPermission: 'Æven uses the camera for the photos and clips you attach.', microphonePermission: 'Æven uses the microphone for dictation and for the clips you record.', recordAudioAndroid: true }],
    ['expo-image-picker', { photosPermission: 'Æven opens your photos so you can attach them.', cameraPermission: 'Æven uses the camera for the photos and clips you attach.', microphonePermission: 'Æven uses the microphone for dictation and for the clips you record.' }],
    // A Firebase notification that names no channel shows in the channel `src/push.ts` creates.
    ['expo-notifications', { defaultChannel: 'default' }],
    // The mark on white in light mode and on the web client's preloader background (apps/web/src/preloader.css) in dark mode.
    ['expo-splash-screen', {
      image: './assets/splash.png',
      // The start screen's logo (50 wide) and spinner together (apps/web/src/preloader.css), so the mark does not move.
      imageWidth: 72,
      // The start screen's own ground, light and dark.
      backgroundColor: '#f2f2f2',
      dark: { image: './assets/splash-dark.png', backgroundColor: '#111111' },
    }],
    withoutFocusHighlight as never,
    withTextLaidOutOnce as never,
  ],
}

export default config
