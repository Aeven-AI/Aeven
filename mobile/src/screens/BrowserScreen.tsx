/**
 * Dedicated native stack screen for the in-app browser, styled in Æven's exact web tokens.
 */

import { useRef, useState, type ReactElement } from 'react'
import { Pressable, StyleSheet, TextInput, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { WebView, type WebViewNavigation } from 'react-native-webview'
import { ArrowLeftIcon, ChevronRightIcon, CloseIcon, RefreshIcon } from '../components/Icons'
import { FONT_REGULAR, type Theme } from '../theme'

const DEFAULT_URL = 'https://www.google.com'

function normalizeAddress(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed === '') return DEFAULT_URL
  if (/^https?:\/\//iu.test(trimmed)) return trimmed
  if (/^[a-z0-9.-]+\.[a-z]{2,}(\/|$)/iu.test(trimmed)) return `https://${trimmed}`
  return `https://www.google.com/search?q=${encodeURIComponent(trimmed)}`
}

export interface BrowserScreenProps {
  readonly initialUrl?: string
  readonly theme: Theme
  readonly onClose: () => void
}

export function BrowserScreen({ initialUrl, theme, onClose }: BrowserScreenProps): ReactElement {
  const insets = useSafeAreaInsets()
  const webRef = useRef<WebView<object>>(null)
  const [uri, setUri] = useState(initialUrl ?? DEFAULT_URL)
  const [input, setInput] = useState(initialUrl ?? DEFAULT_URL)
  const [canGoBack, setCanGoBack] = useState(false)
  const [canGoForward, setCanGoForward] = useState(false)
  const [loading, setLoading] = useState(false)

  const navigate = (): void => {
    const next = normalizeAddress(input)
    setUri(next)
    setInput(next)
  }

  return (
    <View style={[styles.root, { backgroundColor: theme.sidebar }]}>
      <View style={[styles.toolbar, { paddingTop: insets.top + 8 }]}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close browser"
          hitSlop={6}
          onPress={onClose}
          style={({ pressed }) => [styles.btn, pressed && { backgroundColor: theme.hover }]}
        >
          <CloseIcon size={18} color={theme.text} />
        </Pressable>

        <View style={[styles.urlBox, { backgroundColor: theme.bg }]}>
          <TextInput
            value={input}
            onChangeText={setInput}
            onSubmitEditing={navigate}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            returnKeyType="go"
            selectTextOnFocus
            placeholder="Search or enter URL"
            placeholderTextColor={theme.textTertiary}
            style={[styles.urlInput, { color: theme.text }]}
          />
          <Pressable
            hitSlop={6}
            onPress={() => {
              if (loading) webRef.current?.stopLoading()
              else webRef.current?.reload()
            }}
          >
            {loading
              ? <CloseIcon size={16} color={theme.textTertiary} />
              : <RefreshIcon size={16} color={theme.textTertiary} />}
          </Pressable>
        </View>

        <Pressable
          disabled={!canGoBack}
          hitSlop={4}
          onPress={() => { webRef.current?.goBack() }}
          style={({ pressed }) => [styles.btn, { opacity: canGoBack ? 1 : 0.3 }, pressed && { backgroundColor: theme.hover }]}
        >
          <ArrowLeftIcon size={18} color={theme.text} />
        </Pressable>

        <Pressable
          disabled={!canGoForward}
          hitSlop={4}
          onPress={() => { webRef.current?.goForward() }}
          style={({ pressed }) => [styles.btn, { opacity: canGoForward ? 1 : 0.3 }, pressed && { backgroundColor: theme.hover }]}
        >
          <ChevronRightIcon size={18} color={theme.text} />
        </Pressable>
      </View>

      <WebView<object>
        ref={webRef}
        source={{ uri }}
        style={[styles.web, { backgroundColor: theme.bg }]}
        onLoadStart={() => { setLoading(true) }}
        onLoadEnd={() => { setLoading(false) }}
        onNavigationStateChange={(state: WebViewNavigation) => {
          setCanGoBack(state.canGoBack)
          setCanGoForward(state.canGoForward)
          if (state.url !== '') setInput(state.url)
        }}
        allowsBackForwardNavigationGestures
        allowsInlineMediaPlayback
        sharedCookiesEnabled
        domStorageEnabled
      />
    </View>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  toolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 12,
    paddingBottom: 8,
  },
  btn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  urlBox: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 38,
    paddingHorizontal: 14,
    borderRadius: 20,
  },
  urlInput: { flex: 1, fontFamily: FONT_REGULAR, fontSize: 13.5, paddingVertical: 0 },
  web: { flex: 1 },
})
