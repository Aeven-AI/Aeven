/**
 * Main native chat screen matching Æven's exact web phone layout:
 * floating 56px transparent header discs, `#f2f2f2` / `#111111` canvas, flat 30px composer card, and UI-thread drawer.
 */

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore, type ReactElement } from 'react'
import { Alert, BackHandler, StyleSheet, View } from 'react-native'
import type { AevenClient } from '../api/client'
import type { SessionSummary, UserProfile } from '../api/types'
import { ActionSheet, type SheetOption } from '../components/ActionSheet'
import { Composer } from '../components/Composer'
import { Header } from '../components/Header'
import { MessageList } from '../components/MessageList'
import { NativeDrawer } from '../components/NativeDrawer'
import { Sidebar } from '../components/Sidebar'
import type { Theme } from '../theme'

export interface ChatScreenProps {
  readonly client: AevenClient
  readonly profile: UserProfile | null
  readonly mediaUrl?: string
  readonly theme: Theme
  readonly onOpenSettings: () => void
  readonly onOpenBrowser: (url?: string) => void
}

export function ChatScreen({
  client,
  profile,
  mediaUrl,
  theme,
  onOpenSettings,
  onOpenBrowser,
}: ChatScreenProps): ReactElement {
  const snap = useSyncExternalStore(
    listener => client.subscribe(listener),
    () => client.getSnapshot(),
  )
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [modelSheetOpen, setModelSheetOpen] = useState(false)
  const [sessionMenu, setSessionMenu] = useState<SessionSummary | null>(null)

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (drawerOpen) {
        setDrawerOpen(false)
        return true
      }
      return false
    })
    return () => { sub.remove() }
  }, [drawerOpen])

  const currentSession = snap.currentSessionId === null ? undefined : snap.sessionsById[snap.currentSessionId]

  const currentModelLabel = useMemo(() => {
    if (snap.selectedModel === null) return undefined
    const found = snap.models.find(
      m => m.providerId === snap.selectedModel?.providerId && m.modelId === snap.selectedModel?.modelId,
    )
    return found?.label ?? snap.selectedModel.modelId
  }, [snap.models, snap.selectedModel])

  const modelOptions = useMemo<SheetOption[]>(() => snap.models.map(m => ({
    id: `${m.providerId}::${m.modelId}`,
    label: m.label ?? m.modelId,
    subtitle: m.providerLabel ?? m.providerId,
    selected: snap.selectedModel?.providerId === m.providerId && snap.selectedModel?.modelId === m.modelId,
  })), [snap.models, snap.selectedModel])

  const sessionOptions = useMemo<SheetOption[]>(() => [
    { id: 'delete', label: 'Delete conversation', icon: 'trash-outline', danger: true },
  ], [])

  const handleSelectSession = useCallback((sessionId: string) => {
    setDrawerOpen(false)
    client.selectSession(sessionId)
  }, [client])

  const handleNewChat = useCallback((workspaceId?: string) => {
    setDrawerOpen(false)
    void client.createSession(workspaceId).catch((err: unknown) => {
      Alert.alert('Could not create chat', err instanceof Error ? err.message : String(err))
    })
  }, [client])

  const handleSend = useCallback((text: string) => {
    void client.sendPrompt(text).catch((err: unknown) => {
      Alert.alert('Message failed', err instanceof Error ? err.message : String(err))
    })
  }, [client])

  const handleCancel = useCallback(() => {
    void client.cancelCurrent().catch(() => undefined)
  }, [client])

  const handleSelectModel = useCallback((id: string) => {
    const [providerId, modelId] = id.split('::')
    if (providerId === undefined || modelId === undefined) return
    void client.selectModel(providerId, modelId).catch(() => undefined)
  }, [client])

  const handleSessionAction = useCallback((actionId: string) => {
    if (sessionMenu === null) return
    if (actionId === 'delete') {
      const target = sessionMenu
      Alert.alert('Delete chat?', `Move "${target.title || 'New chat'}" to Trash?`, [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () => { void client.deleteSession(target.sessionId).catch(() => undefined) },
        },
      ])
    }
  }, [client, sessionMenu])

  const openSettings = useCallback(() => {
    setDrawerOpen(false)
    onOpenSettings()
  }, [onOpenSettings])

  return (
    <View style={[styles.root, { backgroundColor: theme.bg }]}>
      <NativeDrawer
        open={drawerOpen}
        onOpenChange={setDrawerOpen}
        scrimColor={theme.scrim}
        backgroundColor={theme.sidebar}
        discColor={theme.disc}
        discInk={theme.discInk}
        drawerContent={(
          <Sidebar
            theme={theme}
            workspaces={snap.workspaces}
            workspaceOrder={snap.workspaceOrder}
            archivedSessionIds={snap.archivedSessionIds}
            sessionsById={snap.sessionsById}
            currentSessionId={snap.currentSessionId}
            profile={profile}
            onSelectSession={handleSelectSession}
            onNewChat={handleNewChat}
            onLongPressSession={setSessionMenu}
            onOpenSettings={openSettings}
          />
        )}
      >
        <View style={[styles.root, { backgroundColor: theme.bg }]}>
          <Header
            theme={theme}
            profile={profile}
            mediaUrl={mediaUrl}
            hasSession={currentSession !== undefined}
            socketStatus={snap.socketStatus}
            onOpenDrawer={() => { setDrawerOpen(true) }}
            onPressOptions={() => { if (currentSession !== undefined) setSessionMenu(currentSession) }}
            onOpenBrowser={() => { onOpenBrowser() }}
            onOpenSettings={onOpenSettings}
          />
          <MessageList
            theme={theme}
            messages={snap.messages}
            loading={snap.loadingMessages}
            greeting={profile?.displayName !== undefined ? `Hi ${profile.displayName}` : undefined}
          />
          <Composer
            theme={theme}
            running={snap.running}
            onSend={handleSend}
            onCancel={handleCancel}
            onOpenModelPicker={() => { setModelSheetOpen(true) }}
            onOpenBrowser={() => { onOpenBrowser() }}
          />
        </View>
      </NativeDrawer>

      <ActionSheet
        visible={modelSheetOpen}
        title="Select Model"
        theme={theme}
        options={modelOptions.length > 0 ? modelOptions : [{ id: '__none', label: 'Default model', selected: true }]}
        onSelect={handleSelectModel}
        onClose={() => { setModelSheetOpen(false) }}
      />

      <ActionSheet
        visible={sessionMenu !== null}
        title={sessionMenu?.title || 'Conversation'}
        theme={theme}
        options={sessionOptions}
        onSelect={handleSessionAction}
        onClose={() => { setSessionMenu(null) }}
      />
    </View>
  )
}

const styles = StyleSheet.create({
  root: { flex: 1 },
})
