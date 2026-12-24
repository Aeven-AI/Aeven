/**
 * Floating 56px navigation band matching Æven's exact desktop/web phone header
 * (`ConversationRoot.module.css` `.header`, `.navFade`, `.foldButton`):
 * - 56px top linear-gradient fade (`theme.bg` -> transparent) behind the controls
 * - Left: 40px circular disc (`MenuLeftIcon` 18px) + 40px circular disc (`MoreVerticalIcon` 18px)
 * - Right: 40px circular disc (`MenuRightIcon` 18px) + 40px circular user avatar photo
 */

import { memo, useEffect, useState, type ReactElement } from 'react'
import { Image, Pressable, StyleSheet, Text, View } from 'react-native'
import { LinearGradient } from 'expo-linear-gradient'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import type { SocketStatus } from '../api/stream'
import { resolveAvatarUrl, type UserProfile } from '../api/types'
import { FONT_MEDIUM, type Theme } from '../theme'
import { MenuLeftIcon, MenuRightIcon, MoreVerticalIcon } from './Icons'

function resolveAbsoluteAvatar(profile: UserProfile | null, mediaUrl: string | undefined): string | undefined {
  const raw = resolveAvatarUrl(profile)
  if (raw === undefined) return undefined
  if (/^https?:\/\//iu.test(raw)) return raw
  if (mediaUrl === undefined || mediaUrl === '') return undefined
  return `${mediaUrl.replace(/\/+$/u, '')}/${raw.replace(/^\/+/u, '')}`
}

export interface HeaderProps {
  readonly theme: Theme
  readonly profile: UserProfile | null
  readonly mediaUrl?: string
  readonly hasSession: boolean
  readonly socketStatus: SocketStatus
  readonly onOpenDrawer: () => void
  readonly onPressOptions: () => void
  readonly onOpenBrowser: () => void
  readonly onOpenSettings: () => void
}

export const Header = memo(function Header({
  theme,
  profile,
  mediaUrl,
  hasSession,
  socketStatus,
  onOpenDrawer,
  onPressOptions,
  onOpenBrowser,
  onOpenSettings,
}: HeaderProps): ReactElement {
  const insets = useSafeAreaInsets()
  const resolvedUrl = resolveAbsoluteAvatar(profile, mediaUrl)
  const [imgFailed, setImgFailed] = useState(false)
  useEffect(() => { setImgFailed(false) }, [resolvedUrl])

  const avatarUri = imgFailed ? undefined : resolvedUrl
  const initial = (profile?.displayName ?? profile?.email ?? 'A').slice(0, 1).toUpperCase()
  const fadeTransparent = theme.dark ? 'rgba(17, 17, 17, 0)' : 'rgba(242, 242, 242, 0)'

  return (
    <View pointerEvents="box-none" style={[styles.wrap, { height: insets.top + 56 }]}>
      <LinearGradient
        pointerEvents="none"
        colors={[theme.bg, theme.bg, fadeTransparent]}
        locations={[0, insets.top / Math.max(insets.top + 56, 1), 1]}
        style={StyleSheet.absoluteFill}
      />
      <View pointerEvents="box-none" style={[styles.bar, { marginTop: insets.top }]}>
        <View style={styles.cluster}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Open sidebar"
            hitSlop={6}
            onPress={onOpenDrawer}
            style={({ pressed }) => [styles.disc, { backgroundColor: theme.disc }, pressed && { opacity: 0.75 }]}
          >
            <MenuLeftIcon size={18} color={theme.discInk} />
          </Pressable>

          {hasSession && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Conversation options"
              hitSlop={6}
              onPress={onPressOptions}
              style={({ pressed }) => [styles.disc, { backgroundColor: theme.disc }, pressed && { opacity: 0.75 }]}
            >
              <MoreVerticalIcon size={18} color={theme.discInk} />
            </Pressable>
          )}
        </View>

        <View style={styles.cluster}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Open right panel"
            hitSlop={6}
            onPress={onOpenBrowser}
            style={({ pressed }) => [styles.disc, { backgroundColor: theme.disc }, pressed && { opacity: 0.75 }]}
          >
            <MenuRightIcon size={18} color={theme.discInk} />
          </Pressable>

          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Account and settings"
            hitSlop={6}
            onPress={onOpenSettings}
            style={({ pressed }) => [styles.disc, { backgroundColor: '#222222', overflow: 'hidden' }, pressed && { opacity: 0.75 }]}
          >
            {avatarUri !== undefined
              ? (
                <Image
                  source={{ uri: avatarUri }}
                  style={styles.avatarImg}
                  onError={() => { setImgFailed(true) }}
                />
              )
              : <Text style={styles.initial}>{initial}</Text>}
            {socketStatus !== 'connected' && (
              <View style={[styles.dot, { borderColor: theme.bg, backgroundColor: socketStatus === 'connecting' ? '#f59e0b' : theme.danger }]} />
            )}
          </Pressable>
        </View>
      </View>
    </View>
  )
})

const styles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 30,
  },
  bar: {
    height: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
  },
  cluster: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  disc: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarImg: { width: 40, height: 40, borderRadius: 20 },
  initial: { fontFamily: FONT_MEDIUM, fontSize: 15, color: '#ffffff' },
  dot: {
    position: 'absolute',
    right: 1,
    bottom: 1,
    width: 10,
    height: 10,
    borderRadius: 5,
    borderWidth: 2,
  },
})
