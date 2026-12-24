/**
 * Native sign-in screen matching Æven's exact web/desktop Authenticate design (`aeven-auth.css` + `Authenticate.tsx`):
 * `#f2f2f2` / `#111111` canvas, top-left Æven monogram in the 56px header, flat `#ffffff` / `#222222` pill buttons,
 * monochrome primary button, and Google Sans Flex typography.
 */

import { useState, type ReactElement } from 'react'
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { AuthManager } from '../api/auth'
import type { DeploymentConfig } from '../api/types'
import { AevenMarkIcon, AppleLogoIcon, ArrowLeftIcon, GoogleLogoIcon, PasskeyIcon, XLogoIcon } from '../components/Icons'
import { FONT_MEDIUM, FONT_REGULAR, type Theme } from '../theme'

export interface SignInScreenProps {
  readonly auth: AuthManager
  readonly config: DeploymentConfig
  readonly theme: Theme
}

export function SignInScreen({ auth, config, theme }: SignInScreenProps): ReactElement {
  const insets = useSafeAreaInsets()
  const [step, setStep] = useState<'methods' | 'email'>('methods')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const providers: Array<{ readonly label: string; readonly url: string; readonly kind: 'passkey' | 'x' | 'apple' | 'google' }> = []
  if (config.passkeyOAuthUrl !== undefined) providers.push({ label: 'Sign in with Passkey', url: config.passkeyOAuthUrl, kind: 'passkey' })
  if (config.xOAuthUrl !== undefined) providers.push({ label: 'Sign in with X', url: config.xOAuthUrl, kind: 'x' })
  if (config.appleOAuthUrl !== undefined) providers.push({ label: 'Sign in with Apple', url: config.appleOAuthUrl, kind: 'apple' })
  if (config.googleOAuthUrl !== undefined) providers.push({ label: 'Sign in with Google', url: config.googleOAuthUrl, kind: 'google' })

  const handleProvider = async (url: string): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const ok = await auth.signInWithProvider(url)
      if (!ok) setError('Sign-in was cancelled or did not complete.')
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  const handlePassword = async (): Promise<void> => {
    if (email.trim() === '' || password === '') return
    setBusy(true)
    setError(null)
    try {
      await auth.signInWithPassword(email.trim(), password)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <KeyboardAvoidingView
      style={[styles.root, { backgroundColor: theme.bg }]}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <View style={[styles.header, { paddingTop: insets.top, height: insets.top + 56 }]}>
        {step === 'email'
          ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Back"
              hitSlop={8}
              onPress={() => { setStep('methods'); setError(null) }}
              style={({ pressed }) => [styles.backCircle, { backgroundColor: theme.fixedBlack }, pressed && { opacity: 0.7 }]}
            >
              <ArrowLeftIcon size={16} color={theme.fixedWhite} />
            </Pressable>
          )
          : <AevenMarkIcon size={26} color={theme.text} />}
      </View>

      <ScrollView
        contentContainerStyle={[styles.scroll, { paddingTop: insets.top + 56, paddingBottom: insets.bottom + 32 }]}
        keyboardShouldPersistTaps="handled"
      >
        <View style={styles.form}>
          <Text style={[styles.title, { color: theme.text }]}>Sign in</Text>

          {error !== null && (
            <View style={[styles.errorBox, { backgroundColor: theme.dangerSoft }]}>
              <Text style={[styles.errorText, { color: theme.danger }]}>{error}</Text>
            </View>
          )}

          {step === 'methods'
            ? (
              <View style={styles.buttons}>
                <Pressable
                  disabled={busy}
                  onPress={() => { setStep('email'); setError(null) }}
                  style={({ pressed }) => [
                    styles.pillBtn,
                    { backgroundColor: theme.inverse },
                    pressed && { opacity: 0.8 },
                  ]}
                >
                  <Text style={[styles.pillLabel, { color: theme.onInverse }]}>Sign in with Email</Text>
                </Pressable>

                {providers.map(provider => (
                  <Pressable
                    key={provider.label}
                    disabled={busy}
                    onPress={() => { void handleProvider(provider.url) }}
                    style={({ pressed }) => [
                      styles.pillBtn,
                      { backgroundColor: theme.surface },
                      pressed && { opacity: 0.75 },
                    ]}
                  >
                    {provider.kind === 'google' && <GoogleLogoIcon size={18} />}
                    {provider.kind === 'apple' && <AppleLogoIcon size={18} color={theme.text} />}
                    {provider.kind === 'x' && <XLogoIcon size={16} color={theme.text} />}
                    {provider.kind === 'passkey' && <PasskeyIcon size={18} color={theme.text} />}
                    <Text style={[styles.pillLabel, { color: theme.text }]}>{provider.label}</Text>
                  </Pressable>
                ))}
              </View>
            )
            : (
              <View style={styles.fields}>
                <View style={styles.fieldGroup}>
                  <Text style={[styles.fieldLabel, { color: theme.textSecondary }]}>Email</Text>
                  <TextInput
                    value={email}
                    onChangeText={setEmail}
                    autoFocus
                    autoCapitalize="none"
                    autoComplete="email"
                    keyboardType="email-address"
                    style={[styles.input, { backgroundColor: theme.surface, color: theme.text }]}
                  />
                </View>

                <View style={styles.fieldGroup}>
                  <Text style={[styles.fieldLabel, { color: theme.textSecondary }]}>Password</Text>
                  <TextInput
                    value={password}
                    onChangeText={setPassword}
                    secureTextEntry
                    autoComplete="password"
                    onSubmitEditing={() => { void handlePassword() }}
                    style={[styles.input, { backgroundColor: theme.surface, color: theme.text }]}
                  />
                </View>

                <Pressable
                  disabled={busy || email.trim() === '' || password === ''}
                  onPress={() => { void handlePassword() }}
                  style={({ pressed }) => [
                    styles.pillBtn,
                    styles.submitBtn,
                    { backgroundColor: theme.inverse, opacity: busy || email.trim() === '' || password === '' ? 0.45 : pressed ? 0.8 : 1 },
                  ]}
                >
                  {busy
                    ? <ActivityIndicator size="small" color={theme.onInverse} />
                    : <Text style={[styles.pillLabel, { color: theme.onInverse }]}>Sign in</Text>}
                </Pressable>
              </View>
            )}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  header: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 2,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
  },
  headerMark: { width: 26, height: 26 },
  backCircle: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scroll: { flexGrow: 1, justifyContent: 'center', paddingHorizontal: 24 },
  form: { width: '100%', maxWidth: 400, alignSelf: 'center' },
  title: { fontFamily: FONT_MEDIUM, fontSize: 32, lineHeight: 40, marginBottom: 24, textAlign: 'center' },
  errorBox: { padding: 12, borderRadius: 16, marginBottom: 16 },
  errorText: { fontFamily: FONT_REGULAR, fontSize: 14, textAlign: 'center' },
  buttons: { gap: 12 },
  pillBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    height: 52,
    borderRadius: 26,
  },
  pillLabel: { fontFamily: FONT_MEDIUM, fontSize: 15 },
  fields: { gap: 16 },
  fieldGroup: { gap: 6 },
  fieldLabel: { fontFamily: FONT_REGULAR, fontSize: 13, marginLeft: 4 },
  input: {
    height: 52,
    borderRadius: 16,
    paddingHorizontal: 16,
    fontFamily: FONT_REGULAR,
    fontSize: 15,
  },
  submitBtn: { marginTop: 8 },
})
