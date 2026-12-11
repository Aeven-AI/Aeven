/**
 * The shell's one screen: the Æven web client in a full-screen WebView. The page draws under the status bar
 * and the home indicator and pads itself with `env(safe-area-inset-*)`.
 *
 * On iOS the WebView shrinks above the keyboard instead of letting WebKit scroll the document to the focused
 * field: WKWebView ignores `interactive-widget=resizes-content`, and its scroll would push the page's header
 * under the status bar. The page lays itself out to the viewport and scrolls inside its own panes, so the
 * WebView's own scrolling is off.
 */

import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import { BackHandler, KeyboardAvoidingView, Linking, Platform, StyleSheet, useColorScheme } from 'react-native'
import * as Haptics from 'expo-haptics'
import * as Notifications from 'expo-notifications'
import * as WebBrowser from 'expo-web-browser'
import { WebView, type WebViewMessageEvent, type WebViewNavigation } from 'react-native-webview'
import {
  BEFORE_CONTENT_SCRIPT,
  PROBE_SCRIPT,
  exchangeScript,
  parsePageMessage,
  providerSignInReportScript,
  type PageConfig,
} from './bridge'
import { APP_ORIGIN, DEEP_LINK_SCHEME } from './config'
import { isSignInAddress, runProviderSignIn } from './provider-sign-in'
import { useBrowserLayer } from './browser'
import { answerPushRegister, openSessionScript, pushTokenScript, tappedSession } from './push'
import { trace } from './trace'

/** A conversation id as the Host mints them. */
const SESSION_ID = /^[0-9A-Za-z_-]{8,64}$/u

/** Schemes the WebView loads itself whatever the origin: documents the page makes, not places it goes. */
const INLINE_SCHEMES: ReadonlySet<string> = new Set(['about:', 'blob:', 'data:'])

/**
 * The app address an `aeven://` link opens: `aeven://c/<conversation>` that conversation, `aeven://` the app.
 * @param url - the link the operating system handed over.
 * @returns the address to show, or undefined for anything else.
 */
function deepLinkAddress(url: string): string | undefined {
  if (!URL.canParse(url)) return undefined
  const parsed = new URL(url)
  if (parsed.protocol !== `${DEEP_LINK_SCHEME}:`) return undefined
  const segments = [parsed.hostname, ...parsed.pathname.split('/')].filter(segment => segment !== '')
  if (segments.length === 0) return `${APP_ORIGIN}/`
  const [kind, id] = segments
  return segments.length === 2 && kind === 'c' && id !== undefined && SESSION_ID.test(id) ? `${APP_ORIGIN}/c/${id}` : undefined
}

/** The shell's root component. */
export function App(): ReactElement {
  // The component's props are `WebViewProps & P` and `P` defaults to `undefined`, which leaves no props at all.
  const web = useRef<WebView<object>>(null)
  const page = useRef<PageConfig | undefined>(undefined)
  const canGoBack = useRef(false)
  const [address, setAddress] = useState(`${APP_ORIGIN}/`)
  const answerBrowser = useCallback((detail: object): void => {
    web.current?.injectJavaScript(`window.dispatchEvent(new CustomEvent('aeven:browser', { detail: ${JSON.stringify(detail)} })); true;`)
  }, [])
  const browser = useBrowserLayer(answerBrowser)
  // The message and back handlers are made once and read the layer's latest operations here.
  const browserRef = useRef(browser)
  browserRef.current = browser

  useEffect(() => {
    const open = (url: string | null | undefined): void => {
      const target = typeof url === 'string' ? deepLinkAddress(url) : undefined
      if (target !== undefined) setAddress(target)
    }
    void Linking.getInitialURL().then(open)
    const subscription = Linking.addEventListener('url', ({ url }) => { open(url) })
    return () => { subscription.remove() }
  }, [])

  // A tapped notification opens its chat: in the loaded page when there is one, else as the address the app starts on.
  useEffect(() => {
    const open = (response: Notifications.NotificationResponse | null): void => {
      const sessionId = response === null ? undefined : tappedSession(response)
      if (sessionId === undefined || !SESSION_ID.test(sessionId)) return
      if (page.current === undefined) setAddress(`${APP_ORIGIN}/c/${sessionId}`)
      else web.current?.injectJavaScript(openSessionScript(sessionId))
    }
    open(Notifications.getLastNotificationResponse())
    const subscription = Notifications.addNotificationResponseReceivedListener(open)
    return () => { subscription.remove() }
  }, [])

  useEffect(() => {
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      if (browserRef.current.back()) return true
      if (!canGoBack.current) return false
      web.current?.goBack()
      return true
    })
    return () => { subscription.remove() }
  }, [])

  const signIn = useCallback(async (providerUrl: string): Promise<void> => {
    trace('provider sign-in started', providerUrl)
    const landing = await runProviderSignIn(providerUrl)
    const config = page.current
    trace('provider sign-in', landing === undefined ? 'ended without a session' : 'collected a session')
    web.current?.injectJavaScript(
      landing === undefined || config === undefined ? providerSignInReportScript('ended') : exchangeScript(config.apiUrl, landing),
    )
  }, [])

  /**
   * Route an address the page navigates to or opens.
   * @returns true when the WebView should load it itself.
   */
  const route = useCallback((url: string): boolean => {
    if (!URL.canParse(url)) return false
    const { origin, protocol } = new URL(url)
    if (INLINE_SCHEMES.has(protocol)) return true
    if (isSignInAddress(page.current?.oauthUrls ?? [], url)) {
      void signIn(url)
      return false
    }
    if (origin === APP_ORIGIN) return true
    if (protocol === 'http:' || protocol === 'https:') void WebBrowser.openBrowserAsync(url)
    else void Linking.openURL(url)
    return false
  }, [signIn])

  const onMessage = useCallback((event: WebViewMessageEvent): void => {
    if (!URL.canParse(event.nativeEvent.url) || new URL(event.nativeEvent.url).origin !== APP_ORIGIN) return
    const message = parsePageMessage(event.nativeEvent.data)
    if (message === undefined) return
    switch (message.type) {
      case 'config':
        page.current = message
        return
      case 'sign-in-exchanged':
        trace('sign-in exchange', message.ok ? 'succeeded' : 'failed')
        web.current?.injectJavaScript(providerSignInReportScript(message.ok ? 'signed-in' : 'ended'))
        // Under the `redirect` flow the page expected to leave and come back, so it boots again on the session.
        if (message.ok && page.current?.oauthFlow !== 'window') web.current?.reload()
        return
      case 'probe':
        trace('WebView probe', JSON.stringify(message.report, null, 2))
        return
      case 'push-register':
        answerPushRegister((script) => { web.current?.injectJavaScript(script) }).catch((error: unknown) => {
          trace('push token failed', String(error))
          web.current?.injectJavaScript(pushTokenScript({ ok: false, reason: 'unavailable' }))
        })
        return
      case 'haptic':
        Haptics.selectionAsync().catch(() => {
          // A device without a haptic engine rejects; the tap is decoration, so nothing else needs to know.
        })
        return
      case 'browser':
        browserRef.current.handle(message.message)
        return
    }
  }, [])

  const backdrop = useColorScheme() === 'dark' ? styles.dark : styles.light
  return (
    <KeyboardAvoidingView style={[styles.root, backdrop]} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <WebView<object>
        ref={web}
        source={{ uri: address }}
        style={[styles.web, backdrop]}
        originWhitelist={['*']}
        applicationNameForUserAgent="AevenMobile/1"
        injectedJavaScriptBeforeContentLoaded={BEFORE_CONTENT_SCRIPT}
        injectedJavaScript={__DEV__ ? PROBE_SCRIPT : 'true;'}
        webviewDebuggingEnabled={__DEV__}
        onMessage={onMessage}
        onShouldStartLoadWithRequest={request => !request.isTopFrame || route(request.url)}
        onOpenWindow={(event) => { route(event.nativeEvent.targetUrl) }}
        onNavigationStateChange={(state: WebViewNavigation) => { canGoBack.current = state.canGoBack }}
        // A new document, such as the sign-in page or a reload, owns none of the browsers the previous one opened;
        // a page that never loads the sidebar browser would otherwise leave them drawn over it.
        onLoadStart={() => { browserRef.current.handle({ op: 'reset' }) }}
        onContentProcessDidTerminate={() => { web.current?.reload() }}
        contentInsetAdjustmentBehavior="never"
        automaticallyAdjustContentInsets={false}
        bounces={false}
        scrollEnabled={false}
        hideKeyboardAccessoryView
        overScrollMode="never"
        allowsInlineMediaPlayback
        mediaPlaybackRequiresUserAction={false}
        mediaCapturePermissionGrantType="grantIfSameHostElsePrompt"
        allowsBackForwardNavigationGestures
        sharedCookiesEnabled
        domStorageEnabled
        setSupportMultipleWindows
      />
      {browser.layer}
    </KeyboardAvoidingView>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  web: { flex: 1 },
  // The web client's preloader backgrounds (apps/web/src/preloader.css), which the splash also uses, so the screen
  // keeps one colour from the splash until the page paints.
  light: { backgroundColor: '#f2f2f2' },
  dark: { backgroundColor: '#111111' },
})
