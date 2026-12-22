/**
 * Root of the native Æven React Native client.
 *
 * Loads Google Sans Flex (matching the web client) and wires `@react-navigation/native-stack` (`react-native-screens`),
 * `react-native-gesture-handler`, `react-native-keyboard-controller`, and direct RPC/WebSocket transport (`AevenClient`).
 */

import { useEffect, useMemo, useState, useSyncExternalStore, type ReactElement } from 'react'
import { ActivityIndicator, Linking, StatusBar, StyleSheet, View, useColorScheme } from 'react-native'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { KeyboardProvider } from 'react-native-keyboard-controller'
import { SafeAreaProvider } from 'react-native-safe-area-context'
import { NavigationContainer } from '@react-navigation/native'
import { createNativeStackNavigator } from '@react-navigation/native-stack'
import { useFonts } from 'expo-font'
import * as Notifications from 'expo-notifications'
import { AuthManager } from './api/auth'
import { AevenClient } from './api/client'
import { DEEP_LINK_SCHEME } from './config'
import { SESSION_ID, tappedTarget } from './push'
import { BrowserScreen } from './screens/BrowserScreen'
import { ChatScreen } from './screens/ChatScreen'
import { SettingsScreen } from './screens/SettingsScreen'
import { SignInScreen } from './screens/SignInScreen'
import { DARK_THEME, FONT_MEDIUM, FONT_REGULAR, LIGHT_THEME } from './theme'

type RootStackParamList = {
  Chat: undefined
  Settings: undefined
  Browser: { readonly url?: string } | undefined
}

const Stack = createNativeStackNavigator<RootStackParamList>()

function deepLinkSessionId(url: string): string | undefined {
  if (!URL.canParse(url)) return undefined
  const parsed = new URL(url)
  if (parsed.protocol !== `${DEEP_LINK_SCHEME}:`) return undefined
  const segments = [parsed.hostname, ...parsed.pathname.split('/')].filter(segment => segment !== '')
  const [kind, id] = segments
  return segments.length === 2 && kind === 'c' && id !== undefined && SESSION_ID.test(id) ? id : undefined
}

export function App(): ReactElement {
  const scheme = useColorScheme()
  const theme = scheme === 'dark' ? DARK_THEME : LIGHT_THEME
  const [fontsLoaded] = useFonts({
    [FONT_REGULAR]: require('../assets/fonts/GoogleSansFlex-Regular.ttf') as number,
    [FONT_MEDIUM]: require('../assets/fonts/GoogleSansFlex-Medium.ttf') as number,
  })

  const auth = useMemo(() => new AuthManager(), [])
  const client = useMemo(() => new AevenClient(auth), [auth])
  const authState = useSyncExternalStore(
    listener => auth.subscribe(listener),
    () => auth.getSnapshot(),
  )
  const [pendingSessionId, setPendingSessionId] = useState<string | undefined>(undefined)

  useEffect(() => {
    void auth.boot()
  }, [auth])

  useEffect(() => {
    const handleUrl = (url: string | null | undefined): void => {
      if (typeof url !== 'string') return
      const id = deepLinkSessionId(url)
      if (id !== undefined) setPendingSessionId(id)
    }
    void Linking.getInitialURL().then(handleUrl)
    const sub = Linking.addEventListener('url', ({ url }) => { handleUrl(url) })
    return () => { sub.remove() }
  }, [])

  useEffect(() => {
    const handleResponse = (response: Notifications.NotificationResponse | null): void => {
      const target = response === null ? undefined : tappedTarget(response)
      if (target !== undefined && 'sessionId' in target) setPendingSessionId(target.sessionId)
    }
    handleResponse(Notifications.getLastNotificationResponse())
    const sub = Notifications.addNotificationResponseReceivedListener(handleResponse)
    return () => { sub.remove() }
  }, [])

  useEffect(() => {
    if (authState.phase === 'authenticated') {
      void client.start(pendingSessionId)
      if (pendingSessionId !== undefined) setPendingSessionId(undefined)
    } else if (authState.phase === 'unauthenticated') {
      client.stop()
    }
  }, [authState.phase, client, pendingSessionId])

  return (
    <GestureHandlerRootView style={[styles.root, { backgroundColor: theme.bg }]}>
      <SafeAreaProvider>
        <KeyboardProvider>
          <StatusBar barStyle={theme.dark ? 'light-content' : 'dark-content'} />
          {(!fontsLoaded || authState.phase === 'loading') && (
            <View style={[styles.center, { backgroundColor: theme.bg }]}>
              <ActivityIndicator size="small" color={theme.text} />
            </View>
          )}
          {fontsLoaded && authState.phase === 'unauthenticated' && (
            <SignInScreen auth={auth} config={authState.config} theme={theme} />
          )}
          {fontsLoaded && authState.phase === 'authenticated' && (
            <NavigationContainer>
              <Stack.Navigator
                screenOptions={{
                  headerShown: false,
                  contentStyle: { backgroundColor: theme.bg },
                  animation: 'slide_from_right',
                }}
              >
                <Stack.Screen name="Chat">
                  {({ navigation }) => (
                    <ChatScreen
                      client={client}
                      profile={authState.profile}
                      mediaUrl={authState.config.mediaUrl}
                      theme={theme}
                      onOpenSettings={() => { navigation.navigate('Settings') }}
                      onOpenBrowser={(url) => { navigation.navigate('Browser', url === undefined ? undefined : { url }) }}
                    />
                  )}
                </Stack.Screen>
                <Stack.Screen name="Settings" options={{ animation: 'slide_from_bottom' }}>
                  {({ navigation }) => (
                    <SettingsScreen
                      client={client}
                      profile={authState.profile}
                      theme={theme}
                      onBack={() => { navigation.goBack() }}
                      onSignOut={() => {
                        navigation.popToTop()
                        void auth.signOut()
                      }}
                    />
                  )}
                </Stack.Screen>
                <Stack.Screen name="Browser" options={{ animation: 'slide_from_right' }}>
                  {({ navigation, route }) => (
                    <BrowserScreen
                      initialUrl={route.params?.url}
                      theme={theme}
                      onClose={() => { navigation.goBack() }}
                    />
                  )}
                </Stack.Screen>
              </Stack.Navigator>
            </NavigationContainer>
          )}
        </KeyboardProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },
})
