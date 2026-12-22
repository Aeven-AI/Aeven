/**
 * Native Settings screen matching Æven's exact `SettingsRoot.module.css`:
 * `--dsw-alias-bg-layer-2` (`#ffffff` light / `#1e1e1e` dark), 56px title row with 16px Google Sans Flex Medium
 * and the 30px solid black round close button, 40px rows with 20px radius, and monochrome tokens.
 */

import { useEffect, useState, useSyncExternalStore, type ReactElement } from 'react'
import { Alert, Image, Pressable, ScrollView, StyleSheet, Switch, Text, View } from 'react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { AevenClient } from '../api/client'
import { resolveAvatarUrl, type SettingsNamespaceSummary, type UserProfile } from '../api/types'
import { CloseIcon } from '../components/Icons'
import { APP_ORIGIN } from '../config'
import { FONT_MEDIUM, FONT_REGULAR, type Theme } from '../theme'

export interface SettingsScreenProps {
  readonly client: AevenClient
  readonly profile: UserProfile | null
  readonly theme: Theme
  readonly onBack: () => void
  readonly onSignOut: () => void
}

export function SettingsScreen({
  client,
  profile,
  theme,
  onBack,
  onSignOut,
}: SettingsScreenProps): ReactElement {
  const insets = useSafeAreaInsets()
  const snap = useSyncExternalStore(
    listener => client.subscribe(listener),
    () => client.getSnapshot(),
  )
  const [namespaces, setNamespaces] = useState<readonly SettingsNamespaceSummary[]>([])

  useEffect(() => {
    let active = true
    void client.loadHostSettings().then((list) => {
      if (active) setNamespaces(list)
    })
    return () => { active = false }
  }, [client])

  const confirmSignOut = (): void => {
    Alert.alert('Sign out', 'Sign out of Æven on this device?', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Sign out', style: 'destructive', onPress: onSignOut },
    ])
  }

  return (
    <View style={[styles.root, { backgroundColor: theme.sheet }]}>
      <View style={[styles.header, { paddingTop: insets.top, height: insets.top + 56 }]}>
        <Text style={[styles.headerTitle, { color: theme.text }]}>Settings</Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Close"
          hitSlop={8}
          onPress={onBack}
          style={({ pressed }) => [
            styles.closeCircle,
            { backgroundColor: theme.fixedBlack, opacity: pressed ? 0.7 : 1 },
          ]}
        >
          <CloseIcon size={16} color={theme.fixedWhite} />
        </Pressable>
      </View>

      <ScrollView contentContainerStyle={[styles.scroll, { paddingBottom: Math.max(insets.bottom, 24) }]}>
        <View style={[styles.card, { backgroundColor: theme.bg }]}>
          <View style={styles.profileRow}>
            <View style={[styles.avatar, { backgroundColor: '#222222', overflow: 'hidden' }]}>
              {resolveAvatarUrl(profile) !== undefined
                ? <Image source={{ uri: resolveAvatarUrl(profile) }} style={styles.avatarImg} />
                : (
                  <Text style={styles.avatarText}>
                    {(profile?.displayName ?? profile?.email ?? 'A').slice(0, 1).toUpperCase()}
                  </Text>
                )}
            </View>
            <View style={styles.profileInfo}>
              <Text style={[styles.profileName, { color: theme.text }]}>{profile?.displayName ?? 'Æven Account'}</Text>
              {profile?.email !== undefined && (
                <Text style={[styles.profileEmail, { color: theme.textTertiary }]}>{profile.email}</Text>
              )}
            </View>
          </View>
        </View>

        <View style={[styles.card, { backgroundColor: theme.bg }]}>
          <View style={styles.row}>
            <View style={styles.rowText}>
              <Text style={[styles.rowTitle, { color: theme.text }]}>Reply haptics</Text>
              <Text style={[styles.rowSub, { color: theme.textTertiary }]}>Light tap while a reply streams</Text>
            </View>
            <Switch
              value={snap.replyHaptics}
              onValueChange={(value) => { client.setReplyHaptics(value) }}
              trackColor={{ false: theme.border, true: theme.inverse }}
            />
          </View>
        </View>

        <View style={[styles.card, { backgroundColor: theme.bg }]}>
          <View style={[styles.row, { borderBottomColor: theme.borderSubtle, borderBottomWidth: StyleSheet.hairlineWidth }]}>
            <Text style={[styles.rowTitle, { color: theme.text }]}>Server</Text>
            <Text numberOfLines={1} style={[styles.rowValue, { color: theme.textTertiary }]}>{APP_ORIGIN}</Text>
          </View>
          <View style={styles.row}>
            <Text style={[styles.rowTitle, { color: theme.text }]}>Connection</Text>
            <Text style={[styles.rowValue, { color: theme.textTertiary }]}>{snap.socketStatus}</Text>
          </View>
        </View>

        {namespaces.length > 0 && (
          <View style={[styles.card, { backgroundColor: theme.bg }]}>
            {namespaces.map((item, idx) => (
              <View
                key={item.ns}
                style={[
                  styles.row,
                  idx < namespaces.length - 1 && { borderBottomColor: theme.borderSubtle, borderBottomWidth: StyleSheet.hairlineWidth },
                ]}
              >
                <Text style={[styles.rowTitle, { color: theme.text }]}>{item.ns}</Text>
                <Text style={[styles.rowValue, { color: theme.textTertiary }]}>{item.applies ?? 'active'}</Text>
              </View>
            ))}
          </View>
        )}

        <Pressable
          onPress={confirmSignOut}
          style={({ pressed }) => [styles.signOutBtn, { backgroundColor: theme.dangerSoft }, pressed && { opacity: 0.75 }]}
        >
          <Text style={[styles.signOutLabel, { color: theme.danger }]}>Sign out</Text>
        </Pressable>
      </ScrollView>
    </View>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
  },
  headerTitle: { fontFamily: FONT_MEDIUM, fontSize: 16, lineHeight: 24 },
  closeCircle: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scroll: { paddingHorizontal: 16, paddingTop: 8, gap: 12 },
  card: { borderRadius: 20, overflow: 'hidden' },
  profileRow: { flexDirection: 'row', alignItems: 'center', gap: 12, padding: 14 },
  avatar: { width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' },
  avatarImg: { width: 40, height: 40, borderRadius: 20 },
  avatarText: { fontFamily: FONT_MEDIUM, fontSize: 16, color: '#ffffff' },
  profileInfo: { flex: 1 },
  profileName: { fontFamily: FONT_MEDIUM, fontSize: 15 },
  profileEmail: { fontFamily: FONT_REGULAR, fontSize: 13, marginTop: 2 },
  row: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingVertical: 12, gap: 12 },
  rowText: { flex: 1 },
  rowTitle: { fontFamily: FONT_REGULAR, fontSize: 14, lineHeight: 22 },
  rowSub: { fontFamily: FONT_REGULAR, fontSize: 12.5, marginTop: 1 },
  rowValue: { fontFamily: FONT_REGULAR, fontSize: 13.5, maxWidth: '60%' },
  signOutBtn: {
    alignItems: 'center',
    justifyContent: 'center',
    height: 44,
    borderRadius: 22,
    marginTop: 8,
  },
  signOutLabel: { fontFamily: FONT_MEDIUM, fontSize: 14 },
})
