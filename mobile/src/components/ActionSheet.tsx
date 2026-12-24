/**
 * Native bottom sheet matching Æven's `Menu.module.css` geometry (`30px` top corners, `40px` rows, `20px` row radius,
 * Google Sans Flex typography).
 */

import type { ReactElement } from 'react'
import { Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { Ionicons } from '@expo/vector-icons'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { FONT_MEDIUM, FONT_REGULAR, type Theme } from '../theme'

export interface SheetOption {
  readonly id: string
  readonly label: string
  readonly subtitle?: string
  readonly icon?: keyof typeof Ionicons.glyphMap
  readonly selected?: boolean
  readonly danger?: boolean
}

export interface ActionSheetProps {
  readonly visible: boolean
  readonly title: string
  readonly theme: Theme
  readonly options: readonly SheetOption[]
  readonly onSelect: (id: string) => void
  readonly onClose: () => void
}

export function ActionSheet({ visible, title, theme, options, onSelect, onClose }: ActionSheetProps): ReactElement {
  const insets = useSafeAreaInsets()
  return (
    <Modal visible={visible} transparent animationType="fade" statusBarTranslucent onRequestClose={onClose}>
      <View style={styles.root}>
        <Pressable style={[StyleSheet.absoluteFill, { backgroundColor: theme.scrim }]} onPress={onClose} />
        <View style={[styles.sheet, { backgroundColor: theme.elevated, paddingBottom: Math.max(insets.bottom, 16) }]}>
          <View style={[styles.handle, { backgroundColor: theme.border }]} />
          <Text style={[styles.title, { color: theme.text }]}>{title}</Text>
          <ScrollView style={styles.list} showsVerticalScrollIndicator={false}>
            {options.map(opt => (
              <Pressable
                key={opt.id}
                onPress={() => {
                  onSelect(opt.id)
                  onClose()
                }}
                style={({ pressed }) => [styles.row, pressed && { backgroundColor: theme.hover }]}
              >
                {opt.icon !== undefined && (
                  <Ionicons name={opt.icon} size={18} color={opt.danger ? theme.danger : theme.text} />
                )}
                <View style={styles.rowText}>
                  <Text numberOfLines={1} style={[styles.label, { color: opt.danger ? theme.danger : theme.text }]}>
                    {opt.label}
                  </Text>
                  {opt.subtitle !== undefined && (
                    <Text numberOfLines={1} style={[styles.subtitle, { color: theme.textTertiary }]}>
                      {opt.subtitle}
                    </Text>
                  )}
                </View>
                {opt.selected === true && <Ionicons name="checkmark" size={18} color={theme.text} />}
              </Pressable>
            ))}
          </ScrollView>
        </View>
      </View>
    </Modal>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1, justifyContent: 'flex-end' },
  sheet: {
    borderTopLeftRadius: 30,
    borderTopRightRadius: 30,
    paddingTop: 10,
    paddingHorizontal: 12,
    maxHeight: '72%',
  },
  handle: { width: 38, height: 4, borderRadius: 2, alignSelf: 'center', marginBottom: 12 },
  title: { fontFamily: FONT_MEDIUM, fontSize: 16, paddingHorizontal: 10, paddingBottom: 8 },
  list: { flexGrow: 0 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    minHeight: 40,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 20,
  },
  rowText: { flex: 1 },
  label: { fontFamily: FONT_REGULAR, fontSize: 14, lineHeight: 22 },
  subtitle: { fontFamily: FONT_REGULAR, fontSize: 12 },
})
