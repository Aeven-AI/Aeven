import { DarkTheme, DefaultTheme, Stack, ThemeProvider } from 'expo-router'
import { StatusBar } from 'expo-status-bar'
import { useColorScheme } from 'react-native'
import { SafeAreaProvider } from 'react-native-safe-area-context'

/**
 * The frame around every screen. Each file beside this one is a screen, at the address its name gives. In a browser
 * the router reports no room for the notch and the home bar; `SafeAreaProvider` measures it there.
 */
export default function RootLayout() {
  return (
    <SafeAreaProvider>
      <ThemeProvider value={useColorScheme() === 'dark' ? DarkTheme : DefaultTheme}>
        <Stack screenOptions={{ headerShown: false }} />
        <StatusBar style="auto" />
      </ThemeProvider>
    </SafeAreaProvider>
  )
}
