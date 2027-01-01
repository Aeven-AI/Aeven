/**
 * Expo configuration of the Æven mobile shell. The native iOS and Android
 * projects are generated from this file by `expo prebuild`.
 *
 * `EXPO_PUBLIC_AEVEN_ORIGIN` names the web deployment the shell presents and
 * `AEVEN_MOBILE_APP_ID` the bundle identifier and Android package; both are
 * read at build time. `AEVEN_ANDROID_GOOGLE_SERVICES_FILE` names the Firebase
 * `google-services.json` of the Android app; an Android build without it has
 * no push notifications. `AEVEN_MOBILE_BUILD` is the build number, a whole
 * number the App Store and Google Play each accept only once per version.
 * `AEVEN_ANDROID_SIGNING_FILE` is read when Gradle builds, by the code `withOwnSigningKey` adds.
 */

import type { ExpoConfig } from 'expo/config'
import { AndroidConfig, withAndroidStyles, withAppBuildGradle, withGradleProperties, withMainApplication, type ConfigPlugin } from 'expo/config-plugins'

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

/** Android release builds leave out the resources of the libraries that nothing in the app uses. */
const withoutUnusedResources: ConfigPlugin = config => withGradleProperties(config, (properties) => {
  const key = 'android.enableShrinkResourcesInReleaseBuilds'
  properties.modResults = [...properties.modResults.filter(item => item.type !== 'property' || item.key !== key), { type: 'property', key, value: 'true' }]
  return properties
})

const SIGNS_WITH = '    signingConfigs {\n'
const RELEASE_SIGNED_WITH_DEBUG = /(\n {8}release \{(?:\n {12}\/\/.*)*\n {12}signingConfig (?:= )?)signingConfigs\.debug\n/u
const OWN_KEY = `    def aevenSigningPath = System.getenv('AEVEN_ANDROID_SIGNING_FILE')
    def aevenSigningFile = aevenSigningPath ? new File(aevenSigningPath) : null
    if (aevenSigningFile != null && !(aevenSigningFile.absolute && aevenSigningFile.file)) {
        throw new GradleException("AEVEN_ANDROID_SIGNING_FILE must be the absolute path of a file, not \${aevenSigningPath}")
    }
`
const OWN_CONFIG = `        if (aevenSigningFile != null) {
            def own = new Properties()
            aevenSigningFile.withInputStream { own.load(it) }
            release {
                storeFile new File(aevenSigningFile.parentFile, own.getProperty('storeFile'))
                storePassword own.getProperty('storePassword')
                keyAlias own.getProperty('keyAlias')
                keyPassword own.getProperty('keyPassword')
            }
        }
`

/**
 * Signs Android release builds with the key that the properties file `AEVEN_ANDROID_SIGNING_FILE` describes:
 * `storeFile` (beside that file), `storePassword`, `keyAlias`, `keyPassword`. Without it a release build carries React
 * Native's debug key, which is public: for measuring on one's own device only, never to hand out.
 */
const withOwnSigningKey: ConfigPlugin = config => withAppBuildGradle(config, (gradle) => {
  const source = gradle.modResults.contents
  if (source.includes('AEVEN_ANDROID_SIGNING_FILE')) return gradle
  if (!source.includes(SIGNS_WITH) || !RELEASE_SIGNED_WITH_DEBUG.test(source)) throw new Error('app/build.gradle no longer names its signing keys where the release key is set')
  gradle.modResults.contents = source
    .replace(SIGNS_WITH, () => `${OWN_KEY}${SIGNS_WITH}${OWN_CONFIG}`)
    .replace(RELEASE_SIGNED_WITH_DEBUG, (_, before: string) => `${before}aevenSigningFile != null ? signingConfigs.release : signingConfigs.debug\n`)
  return gradle
})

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
    infoPlist: {
      ...permissions,
      CFBundleAllowMixedLocalizations: true,
    },
  },
  android: {
    package: appId,
    versionCode: Number(build),
    adaptiveIcon: { foregroundImage: './assets/adaptive-icon.png', backgroundColor: '#ffffff' },
    // The sign-in, in the web views' cookies and the app's storage, stays on its phone, as on the iPhone.
    allowBackup: false,
    // React Native's developer menu draws over other apps; its debug build states the permission itself.
    blockedPermissions: ['android.permission.SYSTEM_ALERT_WINDOW'],
    permissions: ['android.permission.CAMERA', 'android.permission.RECORD_AUDIO', 'android.permission.MODIFY_AUDIO_SETTINGS'],
    ...(googleServicesFile === undefined ? {} : { googleServicesFile }),
  },
  plugins: [
    'expo-web-browser',
    // Without the link scheme of its own that the development client adds, which a store build would carry too.
    ['expo-dev-client', { addGeneratedScheme: false }],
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
    withoutUnusedResources as never,
    withOwnSigningKey as never,
  ],
}

export default config
