/** Root of the native Æven app: fonts, safe areas and keyboard around the client the plugins draw. */

import { useEffect, useSyncExternalStore, type ReactElement } from 'react'
import { experimental_LayoutConformance as LayoutConformance, Platform, StatusBar, StyleSheet, Text, useColorScheme, useWindowDimensions, View } from 'react-native'
import { GestureHandlerRootView } from 'react-native-gesture-handler'
import { KeyboardProvider } from 'react-native-keyboard-controller'
import { initialWindowMetrics, SafeAreaProvider } from 'react-native-safe-area-context'
import { useFonts } from 'expo-font'
import * as SplashScreen from 'expo-splash-screen'
import { boot, bootState, container } from './boot'
import { isSideways } from './dom/env'
import { DomRoot } from './dom/root'
import { Recover } from './errors'
import { Page } from './native/Page'
import { ShellLayer } from './native/shell'
import { Preloader } from './Preloader'

// The system splash holds the screen until the start screen stands under it, in the web's fonts and the chosen mode.
void SplashScreen.preventAutoHideAsync()
function hideSplash(): void { void SplashScreen.hideAsync() }

/** Android makes a new window for another density or language, as folding the phone does; the client runs on and is drawn again. */
let started = false

export function App(): ReactElement {
  const dark = useColorScheme() === 'dark'
  const { width, height } = useWindowDimensions()
  const cover = useSyncExternalStore(bootState.subscribe, bootState.read)
  const painted = useSyncExternalStore(bootState.subscribe, bootState.painted)
  const signingIn = useSyncExternalStore(bootState.subscribe, bootState.signingIn)
  const [loaded] = useFonts({
    'GoogleSansFlex-Regular': require('../assets/fonts/GoogleSansFlex-Regular.ttf') as number,
    'GoogleSansFlex-Medium': require('../assets/fonts/GoogleSansFlex-Medium.ttf') as number,
    // iOS slants no letters itself; see `scripts/slant-fonts.py`.
    ...Platform.OS === 'ios' ? { 'GoogleSansFlex-Italic': require('../assets/fonts/GoogleSansFlex-Italic.ttf') as number, 'GoogleSansFlex-MediumItalic': require('../assets/fonts/GoogleSansFlex-MediumItalic.ttf') as number } : {},
    'GoogleSansCode-Regular': require('../assets/fonts/GoogleSansCode-Regular.ttf') as number,
    'GoogleSansCode-Medium': require('../assets/fonts/GoogleSansCode-Medium.ttf') as number,
  })
  const fonts = loaded && painted
  useEffect(() => {
    if (started) return
    started = true
    void boot()
  }, [])
  const failure = bootState.failure()
  return (
    <GestureHandlerRootView style={styles.fill}>
      <SafeAreaProvider initialMetrics={initialWindowMetrics}>
        <KeyboardProvider>
          {/* A phone turned sideways has no height to spare for it; beside a tablet's sign-in form it would be dark on black. */}
          <StatusBar hidden={isSideways(width, height) || (signingIn && width > 1024)} barStyle={dark && !signingIn ? 'light-content' : 'dark-content'} />
          {/* Percentages count from the padding box, as in CSS; React Native's own default leaves the padding out. */}
          {fonts && <Recover><Page><LayoutConformance mode="strict"><DomRoot container={container}><Preloader shown={cover === 'shown'} onDrawn={hideSplash} /></DomRoot></LayoutConformance></Page></Recover>}
          {/* A sign-in screen lifts the cover too, and nothing there hears a tapped notification or a link. */}
          <ShellLayer ready={cover === 'hidden' && !signingIn} />
          {failure === undefined ? null : <View style={styles.failure}><Text style={{ color: dark ? '#fff' : '#000' }}>{failure}</Text></View>}
        </KeyboardProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  )
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  failure: { position: 'absolute', left: 24, right: 24, bottom: 80 },
})
