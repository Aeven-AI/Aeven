/**
 * High-level native Æven client store.
 *
 * Combines `AuthManager`, unary `callRpc`, and `StreamMux` with an `AsyncStorage` cold-start cache so the sidebar and
 * active conversation render immediately on app launch and stay live-synced over `/api/remote.mux`.
 */

import AsyncStorage from '@react-native-async-storage/async-storage'
import * as Crypto from 'expo-crypto'
import * as Haptics from 'expo-haptics'
import { clientAppField } from '@aeven/client-store'
import { trace } from '../trace'
import type { AuthManager } from './auth'
import { callRpc } from './rpc'
import { StreamMux, type SocketStatus } from './stream'
import type {
  ChatMessage,
  ContentBlock,
  ModelCatalogEntry,
  SessionControlFrame,
  SessionFollowFrame,
  SessionHistoryRecord,
  SessionLogEntry,
  SessionSummary,
  SettingsNamespaceSummary,
  StreamChunk,
  ToolCallView,
  WorkspaceFollowFrame,
  WorkspaceView,
} from './types'

const CACHE_KEY = 'aeven.native.cache.v1'
const HAPTIC_PREF_KEY = 'aeven.native.haptics'
const HAPTIC_INTERVAL_MS = 90

interface CachedData {
  readonly workspaces: readonly WorkspaceView[]
  readonly workspaceOrder: readonly string[]
  readonly sessions: readonly SessionSummary[]
  readonly lastSessionId?: string
}

/** Extract plain text from a content array or string. */
function extractText(content: unknown): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const item of content as ContentBlock[]) {
    if (item.type === 'text' && typeof item.text === 'string') parts.push(item.text)
    else if (item.type === 'file') parts.push(`[File: ${item.attachment.name}]`)
    else if (item.type === 'image') parts.push(`[Image${item.attachment.name === undefined ? '' : `: ${item.attachment.name}`}]`)
  }
  return parts.join('\n')
}

function extractReasoning(content: unknown): string | undefined {
  if (!Array.isArray(content)) return undefined
  const parts: string[] = []
  for (const item of content as ContentBlock[]) {
    if (item.type === 'reasoning' && typeof item.text === 'string') parts.push(item.text)
  }
  return parts.length > 0 ? parts.join('\n') : undefined
}

function extractToolCalls(content: unknown): ToolCallView[] {
  if (!Array.isArray(content)) return []
  const tools: ToolCallView[] = []
  for (const item of content as ContentBlock[]) {
    if (item.type === 'tool-call') {
      tools.push({ id: item.id, name: item.name, done: false })
    }
  }
  return tools
}

/** Unpack history records (`SessionEventEntry` or `SessionChunkRun`) into flat log entries. */
function flattenRecords(records: readonly SessionHistoryRecord[]): SessionLogEntry[] {
  const out: SessionLogEntry[] = []
  for (const record of records) {
    if ((record.type === 'event' || record.type === 'chunks') && record.event != null) {
      out.push({
        seq: record.event.seq ?? out.length,
        timestamp: record.event.time,
        event: record.event,
      })
    }
  }
  return out
}

/** Project raw session log events into renderable native `ChatMessage` rows. */
function projectEvents(entries: readonly SessionLogEntry[]): ChatMessage[] {
  const messages: ChatMessage[] = []
  let activeAssistant: {
    id: string
    text: string
    reasoning: string
    tools: Map<string, ToolCallView>
    streaming: boolean
    error?: string
    timestamp?: number
  } | null = null

  const flushAssistant = (done: boolean): void => {
    if (activeAssistant === null) return
    if (done) activeAssistant.streaming = false
    if (activeAssistant.text !== '' || activeAssistant.reasoning !== '' || activeAssistant.tools.size > 0 || activeAssistant.error !== undefined) {
      messages.push({
        id: activeAssistant.id,
        role: 'assistant',
        text: activeAssistant.text,
        ...activeAssistant.reasoning === '' ? {} : { reasoning: activeAssistant.reasoning },
        ...activeAssistant.tools.size === 0 ? {} : { tools: [...activeAssistant.tools.values()] },
        streaming: activeAssistant.streaming,
        ...activeAssistant.error === undefined ? {} : { error: activeAssistant.error },
        timestamp: activeAssistant.timestamp,
      })
    }
    activeAssistant = null
  }

  const ensureAssistant = (entry: SessionLogEntry): NonNullable<typeof activeAssistant> => {
    if (activeAssistant === null) {
      activeAssistant = {
        id: `a-${String(entry.seq)}`,
        text: '',
        reasoning: '',
        tools: new Map(),
        streaming: true,
        timestamp: entry.timestamp,
      }
    }
    return activeAssistant
  }

  for (const entry of entries) {
    const { type, data } = entry.event
    switch (type) {
      case 'user/message': {
        const source = data.source as { readonly kind?: string } | undefined
        if (source !== undefined && source.kind !== undefined && source.kind !== 'user') {
          // Context injections (available_skills, agent-instructions, plugin notices, etc.) are not human user bubbles.
          break
        }
        flushAssistant(true)
        const text = extractText(data.content)
        if (text.trim() !== '') {
          messages.push({
            id: `u-${String(entry.seq)}`,
            role: 'user',
            text,
            timestamp: entry.timestamp,
          })
        }
        break
      }
      case 'group/message': {
        flushAssistant(true)
        const text = extractText(data.content)
        if (text.trim() !== '') {
          messages.push({
            id: `u-${String(entry.seq)}`,
            role: 'user',
            text,
            timestamp: entry.timestamp,
          })
        }
        break
      }
      case 'assistant/chunk': {
        const chunk = data.chunk as StreamChunk | undefined
        if (chunk === undefined) break
        const target = ensureAssistant(entry)
        if (chunk.type === 'text-delta') target.text += chunk.text
        else if (chunk.type === 'reasoning-delta') target.reasoning += chunk.text
        else if (chunk.type === 'tool-call-start') {
          target.tools.set(chunk.id, { id: chunk.id, name: chunk.name, done: false })
        }
        break
      }
      case 'assistant/message': {
        const target = ensureAssistant(entry)
        const text = extractText(data.content)
        const reasoning = extractReasoning(data.content)
        const tools = extractToolCalls(data.content)
        if (text !== '') target.text = text
        if (reasoning !== undefined) target.reasoning = reasoning
        for (const tool of tools) target.tools.set(tool.id, tool)
        break
      }
      case 'tool/result': {
        const target = ensureAssistant(entry)
        const toolCallId = typeof data.toolCallId === 'string' ? data.toolCallId : typeof data.id === 'string' ? data.id : undefined
        const name = typeof data.name === 'string' ? data.name : 'Tool'
        const isError = data.isError === true
        const preview = extractText(data.content).slice(0, 140)
        if (toolCallId !== undefined) {
          const existing = target.tools.get(toolCallId)
          target.tools.set(toolCallId, {
            id: toolCallId,
            name: existing?.name ?? name,
            done: true,
            isError,
            ...preview === '' ? {} : { outputPreview: preview },
          })
        }
        break
      }
      case 'turn/error': {
        const target = ensureAssistant(entry)
        target.error = typeof data.message === 'string' ? data.message : 'The turn failed'
        flushAssistant(true)
        break
      }
      case 'turn/end': {
        flushAssistant(true)
        break
      }
      default:
        break
    }
  }

  flushAssistant(false)
  return messages
}

/** Reactive snapshot consumed by native UI components. */
export interface ClientSnapshot {
  readonly socketStatus: SocketStatus
  readonly workspaces: readonly WorkspaceView[]
  readonly workspaceOrder: readonly string[]
  readonly archivedSessionIds: ReadonlySet<string>
  readonly sessionsById: Readonly<Record<string, SessionSummary>>
  readonly currentSessionId: string | null
  readonly messages: readonly ChatMessage[]
  readonly loadingMessages: boolean
  readonly running: boolean
  readonly models: readonly ModelCatalogEntry[]
  readonly selectedModel: { readonly providerId: string; readonly modelId: string } | null
  readonly replyHaptics: boolean
}

/** Main headless client coordinating caches, RPCs, and live streams for React Native. */
export class AevenClient {
  readonly auth: AuthManager
  readonly mux: StreamMux
  private readonly listeners = new Set<() => void>()
  private workspaces = new Map<string, WorkspaceView>()
  private workspaceOrder: string[] = []
  private archivedSessionIds = new Set<string>()
  private sessions = new Map<string, SessionSummary>()
  private currentSessionId: string | null = null
  private rawEntries: SessionLogEntry[] = []
  private messages: ChatMessage[] = []
  private loadingMessages = false
  private models: ModelCatalogEntry[] = []
  private selectedModel: { readonly providerId: string; readonly modelId: string } | null = null
  private replyHaptics = true
  private lastHapticAt = 0
  private stopWorkspaceStream: (() => void) | null = null
  private stopControlStream: (() => void) | null = null
  private stopSessionStream: (() => void) | null = null
  private stopSocketListener: (() => void) | null = null
  private started = false
  private snapshot: ClientSnapshot

  constructor(auth: AuthManager) {
    this.auth = auth
    this.mux = new StreamMux(auth)
    this.snapshot = this.buildSnapshot()
  }

  getSnapshot(): ClientSnapshot {
    return this.snapshot
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  private emit(): void {
    this.snapshot = this.buildSnapshot()
    for (const listener of this.listeners) listener()
  }

  private buildSnapshot(): ClientSnapshot {
    const sessionsById: Record<string, SessionSummary> = {}
    for (const [id, summary] of this.sessions) sessionsById[id] = summary
    const current = this.currentSessionId === null ? undefined : this.sessions.get(this.currentSessionId)
    return {
      socketStatus: this.mux.getStatus(),
      workspaces: [...this.workspaces.values()],
      workspaceOrder: [...this.workspaceOrder],
      archivedSessionIds: new Set(this.archivedSessionIds),
      sessionsById,
      currentSessionId: this.currentSessionId,
      messages: this.messages,
      loadingMessages: this.loadingMessages,
      running: current?.running === true,
      models: this.models,
      selectedModel: this.selectedModel,
      replyHaptics: this.replyHaptics,
    }
  }

  /** Load cached state, connect the multiplexed socket, and hydrate live workspaces/sessions. */
  async start(initialSessionId?: string): Promise<void> {
    if (this.started) {
      if (initialSessionId !== undefined) this.selectSession(initialSessionId)
      return
    }
    this.started = true
    await this.restoreCache()
    if (initialSessionId !== undefined) this.currentSessionId = initialSessionId
    this.emit()

    this.stopSocketListener = this.mux.subscribeStatus(() => { this.emit() })
    this.mux.start()

    this.stopWorkspaceStream = this.mux.open('workspace/follow', {}, {
      onItem: (value) => { this.applyWorkspaceFrame(value as WorkspaceFollowFrame) },
      onError: (error) => { trace('workspace stream error', error.message) },
    })
    this.stopControlStream = this.mux.open('session/control', {}, {
      onItem: (value) => { this.applyControlFrame(value as SessionControlFrame) },
      onError: (error) => { trace('control stream error', error.message) },
    })

    if (this.currentSessionId !== null) this.followSession(this.currentSessionId)
    void this.refreshSessions()
    void this.loadModels()
  }

  /** Disconnect streams and reset in-memory state (e.g. on sign-out). */
  stop(): void {
    this.started = false
    this.stopSessionStream?.()
    this.stopWorkspaceStream?.()
    this.stopControlStream?.()
    this.stopSocketListener?.()
    this.stopSessionStream = null
    this.stopWorkspaceStream = null
    this.stopControlStream = null
    this.stopSocketListener = null
    this.mux.stop()
    this.workspaces.clear()
    this.workspaceOrder = []
    this.sessions.clear()
    this.currentSessionId = null
    this.rawEntries = []
    this.messages = []
    this.emit()
  }

  /** Pull the latest session list via unary RPC. */
  async refreshSessions(): Promise<void> {
    try {
      const result = await callRpc<{ readonly items: readonly SessionSummary[] }>(this.auth, 'session/list', {
        _request: { projections: ['title', 'schedule', 'subagentTiming', 'tokenUsage', 'sessionListMetadata', 'modelSelection'] },
      })
      for (const item of result.items) {
        const projectedTitle = item.projections?.values?.title ?? item.hints?.values?.title
        const existing = this.sessions.get(item.sessionId)
        this.sessions.set(item.sessionId, {
          ...existing,
          ...item,
          ...typeof projectedTitle === 'string' && projectedTitle.trim() !== '' ? { title: projectedTitle.trim() } : {},
        })
      }
      this.emit()
      void this.persistCache()
    } catch (error) {
      trace('session/list failed', String(error))
    }
  }

  /** Fetch available models from the Host. */
  async loadModels(): Promise<void> {
    try {
      const catalog = await callRpc<{ readonly providers?: readonly { readonly id: string; readonly label?: string; readonly models?: readonly { readonly id: string; readonly label?: string }[] }[] }>(
        this.auth,
        'session/modelCatalog',
        {},
      )
      const flat: ModelCatalogEntry[] = []
      for (const provider of catalog.providers ?? []) {
        for (const model of provider.models ?? []) {
          flat.push({
            providerId: provider.id,
            modelId: model.id,
            label: model.label ?? model.id,
            providerLabel: provider.label ?? provider.id,
          })
        }
      }
      this.models = flat
      this.emit()
    } catch (error) {
      trace('session/modelCatalog failed', String(error))
    }
  }

  /** Fetch Host settings namespaces for the native Settings screen. */
  async loadHostSettings(): Promise<readonly SettingsNamespaceSummary[]> {
    try {
      const result = await callRpc<{ readonly namespaces?: readonly SettingsNamespaceSummary[] }>(this.auth, 'settings/describe', {})
      return result.namespaces ?? []
    } catch {
      return []
    }
  }

  /** Switch to an existing session and follow its live event stream. */
  selectSession(sessionId: string | null): void {
    if (this.currentSessionId === sessionId && (sessionId === null || this.stopSessionStream !== null)) return
    this.currentSessionId = sessionId
    this.rawEntries = []
    this.messages = []
    this.stopSessionStream?.()
    this.stopSessionStream = null
    if (sessionId !== null) {
      const summary = this.sessions.get(sessionId)
      const sel = summary?.projections?.values?.modelSelection?.pending
        ?? summary?.projections?.values?.modelSelection?.active
        ?? summary?.hints?.values?.modelSelection?.pending
        ?? summary?.hints?.values?.modelSelection?.active
      if (sel?.providerId !== undefined && sel.modelId !== undefined) {
        this.selectedModel = { providerId: sel.providerId, modelId: sel.modelId }
      }
      this.followSession(sessionId)
    } else {
      this.loadingMessages = false
    }
    this.emit()
    void this.persistCache()
  }

  /** Start a fresh blank chat in the chosen (or default) workspace. */
  async createSession(workspaceId?: string): Promise<string> {
    const targetWorkspace = workspaceId ?? this.defaultWorkspaceId()
    const created = await callRpc<{ readonly sessionId: string }>(this.auth, 'session/create', {
      request: targetWorkspace === undefined ? {} : { workspaceId: targetWorkspace },
    })
    if (!this.sessions.has(created.sessionId)) {
      this.sessions.set(created.sessionId, {
        sessionId: created.sessionId,
        title: 'New chat',
        updatedAt: Date.now(),
        blank: true,
        workspaceId: targetWorkspace,
      })
    }
    this.selectSession(created.sessionId)
    return created.sessionId
  }

  /** Send a text prompt to the current session (creating one first if none is active). */
  async sendPrompt(text: string): Promise<void> {
    const trimmed = text.trim()
    if (trimmed === '') return
    let sessionId = this.currentSessionId
    if (sessionId === null) {
      sessionId = await this.createSession()
    }
    const authSnap = this.auth.getSnapshot()
    const displayName = authSnap.phase === 'authenticated' ? authSnap.profile?.displayName : undefined
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone

    // Optimistic local bubble for instant 0ms send feedback.
    const optimisticId = `opt-${String(Date.now())}`
    this.messages = [...this.messages, { id: optimisticId, role: 'user', text: trimmed, timestamp: Date.now() }]
    this.emit()

    try {
      await callRpc(this.auth, 'session/prompt', {
        request: {
          requestId: Crypto.randomUUID(),
          sessionId,
          mode: this.snapshot.running ? 'steer' : 'queue',
          content: [{ type: 'text', text: trimmed }],
          ...timeZone === undefined ? {} : { clientTimeZone: timeZone },
          ...displayName === undefined ? {} : { clientDisplayName: displayName },
          ...clientAppField(),
        },
      })
    } catch (error) {
      this.messages = this.messages.filter(m => m.id !== optimisticId)
      this.emit()
      throw error
    }
  }

  /** Cancel the active running turn in the current session. */
  async cancelCurrent(): Promise<void> {
    if (this.currentSessionId === null) return
    await callRpc(this.auth, 'session/cancel', { request: { sessionId: this.currentSessionId } })
  }

  /** Rename a session. */
  async renameSession(sessionId: string, title: string): Promise<void> {
    const trimmed = title.trim()
    if (trimmed === '') return
    await callRpc(this.auth, 'session/rename', { request: { sessionId, title: trimmed } })
    const existing = this.sessions.get(sessionId)
    if (existing !== undefined) {
      this.sessions.set(sessionId, { ...existing, title: trimmed })
      this.emit()
    }
  }

  /** Move a session to trash. */
  async deleteSession(sessionId: string): Promise<void> {
    await callRpc(this.auth, 'session/trash', { request: { sessionId } })
    this.sessions.delete(sessionId)
    if (this.currentSessionId === sessionId) this.selectSession(null)
    else this.emit()
    void this.persistCache()
  }

  /** Select a model for the active session. */
  async selectModel(providerId: string, modelId: string): Promise<void> {
    this.selectedModel = { providerId, modelId }
    this.emit()
    if (this.currentSessionId === null) return
    await callRpc(this.auth, 'session/selectModel', {
      request: { sessionId: this.currentSessionId, providerId, modelId },
    })
  }

  /** Toggle streaming reply haptics. */
  setReplyHaptics(enabled: boolean): void {
    this.replyHaptics = enabled
    void AsyncStorage.setItem(HAPTIC_PREF_KEY, enabled ? '1' : '0')
    this.emit()
  }

  private defaultWorkspaceId(): string | undefined {
    for (const ws of this.workspaces.values()) {
      if (ws.isDefault) return ws.workspaceId
    }
    return this.workspaceOrder[0]
  }

  private followSession(sessionId: string): void {
    this.loadingMessages = true
    this.emit()
    this.stopSessionStream = this.mux.open('session/follow', {
      request: { address: { kind: 'session', sessionId }, maxMessages: 60 },
    }, {
      onItem: (value) => {
        if (this.currentSessionId !== sessionId) return
        const frame = value as SessionFollowFrame | null | undefined
        if (frame == null || typeof frame !== 'object') return
        if (frame.type === 'snapshot' && Array.isArray(frame.records)) {
          this.rawEntries = flattenRecords(frame.records)
          this.messages = projectEvents(this.rawEntries)
          this.loadingMessages = false
          this.emit()
        } else if (frame.type === 'event' && frame.event != null) {
          const entry: SessionLogEntry = {
            seq: frame.event.seq ?? this.rawEntries.length,
            timestamp: frame.event.time,
            event: frame.event,
          }
          this.rawEntries = [...this.rawEntries, entry]
          this.messages = projectEvents(this.rawEntries)
          this.loadingMessages = false
          this.maybePlayStreamHaptic([entry])
          this.emit()
        }
      },
      onError: (error) => {
        trace('session/follow error', error.message)
        this.loadingMessages = false
        this.emit()
      },
    })
  }

  private maybePlayStreamHaptic(entries: readonly SessionLogEntry[]): void {
    if (!this.replyHaptics) return
    const hasText = entries.some(({ event }) => {
      if (event.type !== 'assistant/chunk') return false
      const chunk = event.data.chunk as StreamChunk | undefined
      return chunk?.type === 'text-delta' && chunk.text.trim() !== ''
    })
    if (!hasText) return
    const now = Date.now()
    if (now - this.lastHapticAt < HAPTIC_INTERVAL_MS) return
    this.lastHapticAt = now
    void Haptics.selectionAsync().catch(() => undefined)
  }

  private applyWorkspaceFrame(frame: WorkspaceFollowFrame | null | undefined): void {
    if (frame == null || typeof frame !== 'object') return
    switch (frame.type) {
      case 'baseline': {
        const items = Array.isArray(frame.value?.items) ? frame.value.items : []
        const archived = Array.isArray(frame.value?.archivedSessionIds) ? frame.value.archivedSessionIds : []
        this.workspaces.clear()
        for (const ws of items) this.workspaces.set(ws.workspaceId, ws)
        this.workspaceOrder = items.map(ws => ws.workspaceId)
        this.archivedSessionIds = new Set(archived)
        break
      }
      case 'upsert':
        if (frame.workspace == null) return
        this.workspaces.set(frame.workspace.workspaceId, frame.workspace)
        if (!this.workspaceOrder.includes(frame.workspace.workspaceId)) {
          this.workspaceOrder.push(frame.workspace.workspaceId)
        }
        break
      case 'remove':
        this.workspaces.delete(frame.workspaceId)
        this.workspaceOrder = this.workspaceOrder.filter(id => id !== frame.workspaceId)
        break
      case 'order':
        if (Array.isArray(frame.workspaceIds)) this.workspaceOrder = [...frame.workspaceIds]
        break
      case 'archived':
        if (Array.isArray(frame.archivedSessionIds)) this.archivedSessionIds = new Set(frame.archivedSessionIds)
        break
      case 'trashed':
        break
    }
    this.emit()
    void this.persistCache()
  }

  private applyControlFrame(frame: SessionControlFrame): void {
    switch (frame.type) {
      case 'baseline': {
        if (Array.isArray(frame.items)) {
          for (const item of frame.items) {
            const existing = this.sessions.get(item.sessionId)
            const projectedTitle = item.projections?.values?.title ?? item.hints?.values?.title
            this.sessions.set(item.sessionId, {
              ...existing,
              ...item,
              ...typeof projectedTitle === 'string' && projectedTitle.trim() !== '' ? { title: projectedTitle.trim() } : {},
            })
          }
        }
        if (frame.projections !== undefined) {
          for (const [sessionId, block] of Object.entries(frame.projections)) {
            const title = block?.values?.title
            if (typeof title === 'string' && title.trim() !== '') {
              const existing = this.sessions.get(sessionId)
              if (existing !== undefined) this.sessions.set(sessionId, { ...existing, title: title.trim() })
            }
          }
        }
        const running = new Set(frame.runningSessionIds ?? [])
        for (const [id, summary] of this.sessions) {
          this.sessions.set(id, { ...summary, running: running.has(id) })
        }
        break
      }
      case 'added': {
        const projectedTitle = frame.summary.projections?.values?.title ?? frame.summary.hints?.values?.title
        this.sessions.set(frame.summary.sessionId, {
          ...frame.summary,
          ...typeof projectedTitle === 'string' && projectedTitle.trim() !== '' ? { title: projectedTitle.trim() } : {},
        })
        break
      }
      case 'removed':
        this.sessions.delete(frame.sessionId)
        break
      case 'status': {
        const existing = this.sessions.get(frame.sessionId)
        if (existing !== undefined) this.sessions.set(frame.sessionId, { ...existing, running: frame.running })
        break
      }
      case 'activity': {
        const existing = this.sessions.get(frame.sessionId)
        if (existing !== undefined) this.sessions.set(frame.sessionId, { ...existing, updatedAt: frame.updatedAt })
        break
      }
      case 'projection': {
        if (frame.key === 'title' && typeof frame.value === 'string' && frame.value.trim() !== '') {
          const existing = this.sessions.get(frame.sessionId)
          if (existing !== undefined) {
            this.sessions.set(frame.sessionId, { ...existing, title: frame.value.trim() })
          }
        }
        break
      }
    }
    this.emit()
  }

  private async restoreCache(): Promise<void> {
    try {
      const [raw, haptic] = await Promise.all([
        AsyncStorage.getItem(CACHE_KEY),
        AsyncStorage.getItem(HAPTIC_PREF_KEY),
      ])
      if (haptic !== null) this.replyHaptics = haptic !== '0'
      if (raw === null) return
      const cached = JSON.parse(raw) as Partial<CachedData>
      if (Array.isArray(cached.workspaces)) {
        for (const ws of cached.workspaces) this.workspaces.set(ws.workspaceId, ws)
      }
      if (Array.isArray(cached.workspaceOrder)) this.workspaceOrder = [...cached.workspaceOrder]
      if (Array.isArray(cached.sessions)) {
        for (const s of cached.sessions) this.sessions.set(s.sessionId, s)
      }
      if (typeof cached.lastSessionId === 'string' && this.currentSessionId === null) {
        this.currentSessionId = cached.lastSessionId
      }
    } catch {
      // Corrupt cache ignored; fresh streams replace it.
    }
  }

  private async persistCache(): Promise<void> {
    try {
      const data: CachedData = {
        workspaces: [...this.workspaces.values()],
        workspaceOrder: this.workspaceOrder,
        sessions: [...this.sessions.values()],
        ...this.currentSessionId === null ? {} : { lastSessionId: this.currentSessionId },
      }
      await AsyncStorage.setItem(CACHE_KEY, JSON.stringify(data))
    } catch {
      // Storage quota errors are non-fatal.
    }
  }
}
