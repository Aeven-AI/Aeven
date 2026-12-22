/**
 * Left sidebar matching Æven's exact web phone layout (`SidebarRoot.module.css` + `Rows.module.css`):
 * - 40px header row 8px below status bar (Search, Sliders, Add workspace)
 * - 20px top linear gradient fade (`theme.sidebar` -> transparent)
 * - 40px flat rows with 16px inset, 18px exact desktop SVG icon + 8px gap + 14.875px Google Sans Flex
 * - Real session titles via `resolveSessionTitle(session)`
 * - Clean sticky Settings row at the bottom
 */

import { memo, useCallback, useMemo, useState, type ReactElement } from 'react'
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type ListRenderItem,
} from 'react-native'
import { LinearGradient } from 'expo-linear-gradient'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { resolveSessionTitle, type SessionSummary, type UserProfile, type WorkspaceView } from '../api/types'
import { FONT_MEDIUM, FONT_REGULAR, type Theme } from '../theme'
import {
  CloseIcon,
  FolderIcon,
  FolderOpenIcon,
  NewChatIcon,
  SearchIcon,
  SettingsIcon,
} from './Icons'

type SidebarRow =
  | { readonly kind: 'new-chat'; readonly id: '__new' }
  | { readonly kind: 'gap'; readonly id: '__gap' }
  | { readonly kind: 'workspace'; readonly id: string; readonly title: string; readonly collapsed: boolean }
  | { readonly kind: 'session'; readonly id: string; readonly session: SessionSummary; readonly title: string }

export interface SidebarProps {
  readonly theme: Theme
  readonly workspaces: readonly WorkspaceView[]
  readonly workspaceOrder: readonly string[]
  readonly archivedSessionIds: ReadonlySet<string>
  readonly sessionsById: Readonly<Record<string, SessionSummary>>
  readonly currentSessionId: string | null
  readonly profile: UserProfile | null
  readonly onSelectSession: (sessionId: string) => void
  readonly onNewChat: (workspaceId?: string) => void
  readonly onLongPressSession: (session: SessionSummary) => void
  readonly onOpenSettings: () => void
}

const RowItem = memo(function RowItem({
  row,
  theme,
  active,
  onToggleWorkspace,
  onSelectSession,
  onNewChat,
  onLongPressSession,
}: {
  readonly row: SidebarRow
  readonly theme: Theme
  readonly active: boolean
  readonly onToggleWorkspace: (id: string) => void
  readonly onSelectSession: (id: string) => void
  readonly onNewChat: (workspaceId?: string) => void
  readonly onLongPressSession: (session: SessionSummary) => void
}): ReactElement {
  if (row.kind === 'gap') return <View style={styles.gap} />

  if (row.kind === 'new-chat') {
    return (
      <Pressable
        onPress={() => { onNewChat() }}
        style={({ pressed }) => [styles.row, pressed && { backgroundColor: theme.hover }]}
      >
        <View style={styles.iconBox}>
          <NewChatIcon size={18} color={theme.text} strokeWidth={1.75} />
        </View>
        <Text numberOfLines={1} style={[styles.label, { color: theme.text }]}>New chat</Text>
      </Pressable>
    )
  }

  if (row.kind === 'workspace') {
    return (
      <Pressable
        onPress={() => { onToggleWorkspace(row.id) }}
        style={({ pressed }) => [styles.row, pressed && { backgroundColor: theme.hover }]}
      >
        <View style={styles.iconBox}>
          {row.collapsed
            ? <FolderIcon size={18} color={theme.text} strokeWidth={1.75} />
            : <FolderOpenIcon size={18} color={theme.text} strokeWidth={1.75} />}
        </View>
        <Text numberOfLines={1} style={[styles.label, { color: theme.text, fontFamily: FONT_MEDIUM }]}>
          {row.title}
        </Text>
      </Pressable>
    )
  }

  return (
    <Pressable
      onPress={() => { onSelectSession(row.session.sessionId) }}
      onLongPress={() => { onLongPressSession(row.session) }}
      style={({ pressed }) => [
        styles.row,
        styles.sessionRow,
        (pressed || active) && { backgroundColor: theme.hover },
      ]}
    >
      {row.session.running === true && (
        <View style={styles.iconBox}>
          <ActivityIndicator size="small" color={theme.text} />
        </View>
      )}
      <Text
        numberOfLines={1}
        style={[
          styles.label,
          { color: theme.text, fontFamily: active ? FONT_MEDIUM : FONT_REGULAR },
        ]}
      >
        {row.title}
      </Text>
    </Pressable>
  )
})

const keyOf = (row: SidebarRow): string => `${row.kind}:${row.id}`

export const Sidebar = memo(function Sidebar({
  theme,
  workspaces,
  workspaceOrder,
  archivedSessionIds,
  sessionsById,
  currentSessionId,
  onSelectSession,
  onNewChat,
  onLongPressSession,
  onOpenSettings,
}: SidebarProps): ReactElement {
  const insets = useSafeAreaInsets()
  const [searching, setSearching] = useState(false)
  const [query, setQuery] = useState('')
  const [collapsedIds, setCollapsedIds] = useState<ReadonlySet<string>>(() => new Set())

  const toggleWorkspace = useCallback((id: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])

  const rows = useMemo<SidebarRow[]>(() => {
    const needle = query.trim().toLowerCase()
    const byId = new Map(workspaces.map(w => [w.workspaceId, w]))
    const ordered: WorkspaceView[] = []
    for (const id of workspaceOrder) {
      const ws = byId.get(id)
      if (ws !== undefined && ws.trashedAt === null) ordered.push(ws)
    }
    for (const ws of workspaces) {
      if (ws.trashedAt === null && !ordered.includes(ws)) ordered.push(ws)
    }

    const assigned = new Set<string>()
    const result: SidebarRow[] = needle === '' ? [{ kind: 'new-chat', id: '__new' }, { kind: 'gap', id: '__gap' }] : []

    for (const ws of ordered) {
      const wsSessions: { readonly session: SessionSummary; readonly title: string }[] = []
      for (const sid of ws.sessionIds) {
        const session = sessionsById[sid]
        if (session === undefined || session.trashedAt != null || archivedSessionIds.has(sid)) continue
        assigned.add(sid)
        const title = resolveSessionTitle(session)
        if (needle === '' || title.toLowerCase().includes(needle)) wsSessions.push({ session, title })
      }
      if (needle !== '' && wsSessions.length === 0) continue
      const collapsed = needle === '' && collapsedIds.has(ws.workspaceId)
      result.push({ kind: 'workspace', id: ws.workspaceId, title: ws.title, collapsed })
      if (!collapsed) {
        for (const entry of wsSessions) {
          result.push({ kind: 'session', id: entry.session.sessionId, session: entry.session, title: entry.title })
        }
      }
    }

    const orphan = Object.values(sessionsById)
      .filter(s => !assigned.has(s.sessionId) && s.trashedAt == null && !archivedSessionIds.has(s.sessionId))
      .map(session => ({ session, title: resolveSessionTitle(session) }))
      .filter(entry => needle === '' || entry.title.toLowerCase().includes(needle))
      .sort((a, b) => b.session.updatedAt - a.session.updatedAt)

    for (const entry of orphan) {
      result.push({ kind: 'session', id: entry.session.sessionId, session: entry.session, title: entry.title })
    }

    return result
  }, [workspaces, workspaceOrder, archivedSessionIds, sessionsById, query, collapsedIds])

  const renderItem: ListRenderItem<SidebarRow> = useCallback(({ item }) => (
    <RowItem
      row={item}
      theme={theme}
      active={item.kind === 'session' && item.session.sessionId === currentSessionId}
      onToggleWorkspace={toggleWorkspace}
      onSelectSession={onSelectSession}
      onNewChat={onNewChat}
      onLongPressSession={onLongPressSession}
    />
  ), [theme, currentSessionId, toggleWorkspace, onSelectSession, onNewChat, onLongPressSession])

  const fadeTransparent = theme.dark ? 'rgba(30, 30, 30, 0)' : 'rgba(255, 255, 255, 0)'

  return (
    <View style={[styles.root, { backgroundColor: theme.sidebar }]}>
      <View style={[styles.header, { marginTop: insets.top + 8 }]}>
        {searching
          ? (
            <View style={styles.searchRow}>
              <SearchIcon size={18} color={theme.textTertiary} strokeWidth={1.75} />
              <TextInput
                value={query}
                onChangeText={setQuery}
                autoFocus
                placeholder="Search"
                placeholderTextColor={theme.textTertiary}
                returnKeyType="search"
                style={[styles.searchInput, { color: theme.text }]}
              />
              <Pressable hitSlop={8} onPress={() => { setQuery(''); setSearching(false) }}>
                <CloseIcon size={18} color={theme.textTertiary} strokeWidth={1.75} />
              </Pressable>
            </View>
          )
          : (
            <>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Search chats"
                hitSlop={6}
                onPress={() => { setSearching(true) }}
                style={({ pressed }) => [styles.headerBtn, pressed && { opacity: 0.6 }]}
              >
                <SearchIcon size={18} color={theme.text} strokeWidth={1.75} />
              </Pressable>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Settings"
                hitSlop={6}
                onPress={onOpenSettings}
                style={({ pressed }) => [styles.headerBtnEnd, pressed && { opacity: 0.6 }]}
              >
                <SettingsIcon size={18} color={theme.text} strokeWidth={1.75} />
              </Pressable>
            </>
          )}
      </View>

      <View style={styles.listWrap}>
        <FlatList
          data={rows}
          keyExtractor={keyOf}
          renderItem={renderItem}
          initialNumToRender={24}
          maxToRenderPerBatch={15}
          windowSize={7}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          contentContainerStyle={{ paddingTop: 4, paddingBottom: insets.bottom + 16 }}
        />
        <LinearGradient
          pointerEvents="none"
          colors={[theme.sidebar, fadeTransparent]}
          style={styles.topFade}
        />
      </View>
    </View>
  )
})

const styles = StyleSheet.create({
  root: { flex: 1 },
  header: {
    height: 40,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
  },
  headerBtn: { width: 28, height: 28, justifyContent: 'center', alignItems: 'flex-start' },
  headerBtnEnd: { width: 28, height: 28, justifyContent: 'center', alignItems: 'flex-end' },
  searchRow: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8 },
  searchInput: { flex: 1, fontFamily: FONT_REGULAR, fontSize: 14.875, paddingVertical: 0 },
  listWrap: { flex: 1, position: 'relative' },
  topFade: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: 20,
    zIndex: 2,
  },
  row: { height: 40, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16 },
  sessionRow: { paddingLeft: 42 },
  iconBox: { width: 18, height: 18, marginRight: 8, alignItems: 'center', justifyContent: 'center' },
  label: { flex: 1, fontFamily: FONT_REGULAR, fontSize: 14.875, lineHeight: 21.25 },
  gap: { height: 10 },
})
