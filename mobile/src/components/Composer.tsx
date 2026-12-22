/**
 * Native composer card matching Æven's exact desktop/web `InputBar.module.css`:
 * - 24px bottom gradient fade above the card (`transparent` -> `theme.bg`)
 * - Flat `#ffffff` / `#222222` surface, `30px` radius, `minHeight: 124`, `paddingTop: 16`, `gap: 6`
 * - `Ask me anything` placeholder in `--dsw-alias-label-caption`
 * - Exact 40px Liquid Glass round discs (`+` and `↑`), exact `SlidersIcon` (18px) and `MicIcon` (18px)
 */

import { memo, useState, type ReactElement } from 'react'
import { Pressable, StyleSheet, TextInput, View } from 'react-native'
import * as Haptics from 'expo-haptics'
import { LinearGradient } from 'expo-linear-gradient'
import { KeyboardStickyView } from 'react-native-keyboard-controller'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { FONT_REGULAR, type Theme } from '../theme'
import { ArrowUpIcon, MicIcon, PlusIcon, SlidersIcon, StopIcon } from './Icons'
import { LiquidGlassCircle } from './LiquidGlass'

export interface ComposerProps {
  readonly theme: Theme
  readonly running: boolean
  readonly onSend: (text: string) => void
  readonly onCancel: () => void
  readonly onOpenModelPicker: () => void
  readonly onOpenBrowser: () => void
}

export const Composer = memo(function Composer({
  theme,
  running,
  onSend,
  onCancel,
  onOpenModelPicker,
  onOpenBrowser,
}: ComposerProps): ReactElement {
  const insets = useSafeAreaInsets()
  const [draft, setDraft] = useState('')
  const canSend = draft.trim().length > 0

  const submit = (): void => {
    const text = draft.trim()
    if (text === '') return
    setDraft('')
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => undefined)
    onSend(text)
  }

  const fadeTransparent = theme.dark ? 'rgba(17, 17, 17, 0)' : 'rgba(242, 242, 242, 0)'

  return (
    <KeyboardStickyView offset={{ closed: 0, opened: insets.bottom > 0 ? insets.bottom - 8 : 0 }}>
      <View style={styles.outer}>
        <LinearGradient
          pointerEvents="none"
          colors={[fadeTransparent, theme.bg]}
          style={styles.bottomFade}
        />
        <View style={[styles.wrap, { backgroundColor: theme.bg, paddingBottom: Math.max(insets.bottom, 16) }]}>
          <View style={[styles.card, { backgroundColor: theme.surface }]}>
            <TextInput
              value={draft}
              onChangeText={setDraft}
              placeholder="Ask me anything"
              placeholderTextColor={theme.textTertiary}
              multiline
              maxLength={32_000}
              style={[styles.input, { color: theme.text }]}
            />

            <View style={styles.row}>
              <View style={styles.leadingCluster}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Attachments and tools"
                  onPress={onOpenBrowser}
                  style={({ pressed }) => [styles.addCircle, pressed && { opacity: 0.7 }]}
                >
                  <LiquidGlassCircle dark={theme.dark}>
                    <PlusIcon size={18} color={theme.text} strokeWidth={2} />
                  </LiquidGlassCircle>
                </Pressable>

                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Model and options"
                  hitSlop={6}
                  onPress={onOpenModelPicker}
                  style={({ pressed }) => [styles.plainBtn, pressed && { opacity: 0.6 }]}
                >
                  <SlidersIcon size={18} color={theme.text} strokeWidth={1.75} />
                </Pressable>
              </View>

              <View style={styles.trailingCluster}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Voice input"
                  hitSlop={6}
                  onPress={() => { void Haptics.selectionAsync().catch(() => undefined) }}
                  style={({ pressed }) => [styles.plainBtn, pressed && { opacity: 0.6 }]}
                >
                  <MicIcon size={18} color={theme.text} strokeWidth={1.75} />
                </Pressable>

                {running && !canSend
                  ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Stop generating"
                      onPress={onCancel}
                      style={({ pressed }) => [
                        styles.solidCircle,
                        styles.sendCircle,
                        { backgroundColor: theme.inverse },
                        pressed && { opacity: 0.75 },
                      ]}
                    >
                      <StopIcon size={16} color={theme.onInverse} />
                    </Pressable>
                  )
                  : (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel="Send message"
                      disabled={!canSend}
                      onPress={submit}
                      style={({ pressed }) => [styles.sendCircle, pressed && { opacity: 0.75 }]}
                    >
                      {canSend
                        ? (
                          <View style={[styles.solidCircle, { backgroundColor: theme.inverse }]}>
                            <ArrowUpIcon size={18} color={theme.onInverse} strokeWidth={2} />
                          </View>
                        )
                        : (
                          <LiquidGlassCircle dark={theme.dark} interactive={false}>
                            <ArrowUpIcon size={18} color={theme.text} strokeWidth={2} />
                          </LiquidGlassCircle>
                        )}
                    </Pressable>
                  )}
              </View>
            </View>
          </View>
        </View>
      </View>
    </KeyboardStickyView>
  )
})

const styles = StyleSheet.create({
  outer: { position: 'relative' },
  bottomFade: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: -28,
    height: 28,
    zIndex: 5,
  },
  wrap: { paddingHorizontal: 16, paddingTop: 0 },
  card: {
    borderRadius: 30,
    minHeight: 124,
    paddingTop: 16,
    paddingBottom: 16,
    justifyContent: 'space-between',
    gap: 6,
  },
  input: {
    fontFamily: FONT_REGULAR,
    fontSize: 16,
    lineHeight: 26,
    maxHeight: 150,
    minHeight: 30,
    paddingHorizontal: 16,
    paddingTop: 0,
    paddingBottom: 0,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
  },
  leadingCluster: { flexDirection: 'row', alignItems: 'center' },
  trailingCluster: { flexDirection: 'row', alignItems: 'center' },
  addCircle: { marginRight: 8 },
  sendCircle: { marginLeft: 8 },
  solidCircle: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  plainBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
})
