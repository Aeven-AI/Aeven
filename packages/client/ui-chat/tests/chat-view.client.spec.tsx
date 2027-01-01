// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useEffect } from 'react'
import type {
  AssistantMessageNode, ChatNode, ChatNodeOwnerProps, ChatNodeViewProps, ChatSnapshot,
  ChatViewSlotProps, CommandNode, CompactionSummaryNode, ContextMessageNode, ConversationNode,
  LegacyConversationSlice, ModelRetryNode, RunningToolCall, SelectionTarget, SteeringMessageNode,
  ToolCallBlock, ToolResultNode, TurnErrorNode, TurnMaxTokensNode, UseChatNodeTurnData,
  TranscriptViewMode, UserMessageNode,
} from '@aeven/client-ui-chat/client'
import type {
  SessionListState, SessionSnapshot,
} from '@aeven/api-session-controller/client'
import type {
  ConversationEventNavigation, ConversationLocationDataStore, ConversationTurnDataMap,
} from '@aeven/client-ui-conversation/client'
import type { WorkspaceSnapshot } from '@aeven/api-workspace-controller/client'
import type { SessionId } from '@aeven/session/types'
import type { SessionPendingInteractionSnapshot } from '@aeven/client-ui-session/client'
import type { KeyedSnapshotSelectorHook, SnapshotSelectorHook } from '@aeven/client-ui-slots'
import { bindSnapshotSelector, makeTranslate } from '@aeven/client-test-runtime'
import { publishSafetyActions } from '@aeven/client-ui-primitives'
import { createSnapshotStore, type ObservableSnapshot } from '@aeven/client-store'
import { EMPTY_CONVERSATION_SNAPSHOT } from '@aeven/client-ui-conversation/client'
import { en as commonEn } from '@aeven/client-locale/src/locales/en.ts'
import { zh as commonZh } from '@aeven/client-locale/src/locales/zh.ts'
import { createChatStore } from '../src/client/stores.ts'
import { ChatView } from '../src/client/chat/ChatView.tsx'
import { ChatNodeSeat } from '../src/client/chat/ChatNodeSeat.tsx'
import { useTurnDataValue } from '../src/client/chat/use-turn-data.ts'
import { en, zh } from '../src/client/locale.ts'
import { AssistantNodeView } from '../src/client/chat/AssistantNodeView.tsx'
import { CommandNodeView, ManualCompactionNodeView } from '../src/client/chat/CommandNodeView.tsx'
import {
  CompactionNodeView, ContextMessageNodeView, RetryNodeView, TurnErrorNodeView,
  TurnMaxTokensNodeView, UnknownNodeView, UserMessageNodeView,
} from '../src/client/chat/MessageItem.tsx'
import { TurnTailNodeView } from '../src/client/chat/TurnTailNodeView.tsx'
import { MissingFileError } from '../src/client/contract/missing-file.ts'
import { TurnProcessNodeView } from '../src/client/chat/TurnProcessNodeView.tsx'
import { SystemPromptNodeView } from '../src/client/chat/SystemPromptRow.tsx'
import { formatRunDuration } from '../src/client/chat/message-chrome.ts'
import { MAX_RAIL_MARKS, turnRailMarks, withoutBlockedWords } from '../src/client/chat/turn-rail-marks.ts'
import { ChatSnapshotBuilder } from '../src/client/conversation-nodes/chat-snapshot-builder.ts'
import type { TurnProcessSpec } from '../src/client/contract/turn-process.ts'
import { chatSnapshotFixture } from './chat-snapshot-fixture.client.ts'

afterEach(() => {
  cleanup()
  publishSafetyActions(undefined)
  vi.unstubAllGlobals()
})
// Keyless create() persists under the bare declared key; clear between cases
// so one harness's selection cannot rehydrate into the next.
beforeEach(() => {
  localStorage.clear()
})

const SID = 's1' as SessionId
type RoutedChatNodeOwner = ChatNodeOwnerProps & { readonly node: ChatNode }

/**
 * jsdom implements no scrolling API at all: `Element.prototype.scrollTo` is
 * absent, and the back-to-bottom control's smooth jump is the one place the
 * view asks for it. Sibling client suites stub the same gap with a no-op; these
 * cases assert where the jump landed, so this stub performs exactly what the
 * view asks for — puts the requested offset on the element. Clamping is the
 * case's own business, since `installScrollMetrics` owns the elements that
 * measure one and jsdom's own `scrollTop` stores what it is given.
 */
Element.prototype.scrollTo = function scrollTo(
  this: Element,
  options?: ScrollToOptions | number,
  y?: number,
): void {
  const top = typeof options === 'number' ? y : options?.top
  if (top !== undefined) this.scrollTop = top
}

function sessionSnapshot(overrides: Partial<SessionSnapshot> = {}): SessionSnapshot {
  return {
    sessionId: SID,
    queue: [],
    pendingSubmissions: [],
    running: false,
    removed: false,
    openState: 'open',
    openError: null,
    hasMore: false,
    detached: false,
    pendingLive: 0,
    loadingOlder: false,
    promptError: null, access: 'write',
    blank: false,
    subagent: null,
    lastAgentError: null,
    promptAttempted: true,
    awaitingFirstTurn: false,
    ...overrides,
  }
}

/** Scripted Session source: set() swaps the top-level object like the real Controller binding. */
function makeSessionSource(init: Partial<SessionSnapshot> = {}) {
  let snap = sessionSnapshot(init)
  const subs = new Set<() => void>()
  return {
    set: (next: Partial<SessionSnapshot>) => {
      snap = { ...snap, ...next }
      for (const fn of [...subs]) fn()
    },
    source: {
      getSnapshot: () => snap,
      subscribe: (fn: () => void) => {
        subs.add(fn)
        return () => subs.delete(fn)
      },
    },
  }
}

type ChatSlice = Partial<LegacyConversationSlice> & {
  readonly turnUsages?: NonNullable<Parameters<typeof chatSnapshotFixture>[0]>['turnUsages']
}
type HarnessUpdate = ChatSlice & Partial<SessionSnapshot> & { readonly chat?: ChatSnapshot }

/** Scripted Chat target source, independent from Session lifecycle state. */
function makeChatSource(init: ChatSlice = {}, snapshot?: ChatSnapshot) {
  let snap = snapshot ?? chatSnapshotFixture(init)
  const subs = new Set<() => void>()
  return {
    set: (next: ChatSlice) => {
      snap = chatSnapshotFixture({ ...snap.legacy, ...next }, snap)
      for (const fn of [...subs]) fn()
    },
    replace: (next: ChatSnapshot) => {
      snap = next
      for (const fn of [...subs]) fn()
    },
    source: {
      getSnapshot: () => snap,
      subscribe: (fn: () => void) => {
        subs.add(fn)
        return () => subs.delete(fn)
      },
    },
  }
}

const user = (seq: number, text: string): UserMessageNode => ({
  kind: 'user',
  seq,
  time: seq * 1000,
  content: [{ type: 'text', text }] as never,
  source: null,
})
const userInTurn = (seq: number, text: string, turn: number): ConversationNode => ({
  ...user(seq, text),
  // The production Location index owns this association. The legacy fixture
  // accepts the extra coordinate so component tests can build the same view.
  turn,
} as unknown as ConversationNode)
const assistant = (seq: number, text: string, turn = 1, step = 1): AssistantMessageNode => ({
  kind: 'assistant', seq, time: seq * 1_000, turn, step, blocks: [{ kind: 'text', text }],
})
const reasoningAssistant = (seq: number, text: string, turn = 1, step = 1): AssistantMessageNode => ({
  kind: 'assistant', seq, time: seq * 1_000, turn, step, blocks: [{ kind: 'reasoning', text }],
})
const context = (seq: number, text: string, turn?: number): ContextMessageNode & { turn?: number } => ({
  kind: 'context', seq, time: seq * 1_000, content: [{ type: 'text', text }], source: null,
  provenance: { role: 'inject', label: null }, form: null,
  ...(turn === undefined ? {} : { turn }),
})
/**
 * Injected context the flow keeps visible: a user-invoked skill's body, which
 * `isVisibleChatNode` admits as a row. Every other injected source is projected
 * without a place in the flow.
 */
const skillContext = (seq: number, text: string, turn: number): ContextMessageNode & { turn: number } => ({
  ...context(seq, text, turn) as ContextMessageNode & { turn: number },
  source: { kind: 'skill-invocation', name: 'demo-skill', form: 'instructions' },
  provenance: { role: 'inject', label: 'demo-skill' },
  form: 'instructions',
})
const steering = (seq: number, text: string, turn: number): SteeringMessageNode & { turn: number } => ({
  kind: 'steering', messageId: `steering-${String(seq)}` as SteeringMessageNode['messageId'],
  seq, time: seq * 1_000, turn, content: [{ type: 'text', text }], source: null,
})
const retry = (seq: number): ModelRetryNode => ({
  kind: 'model-retry', retryId: 'chat-view-retry' as ModelRetryNode['retryId'],
  seq, time: seq * 1_000, turn: 1, step: 0,
  retryState: 'scheduled',
  provider: 'mock', mode: 'normal', policyKey: 'mock-normal',
  retry: 1, maxRetries: 2, delayMs: 450,
  failure: { code: 'TRANSPORT', message: '连接被重置' },
})
const turnError = (seq: number, code?: string): TurnErrorNode => ({
  kind: 'turn-error', seq, time: seq * 1_000, turn: 1, step: 0,
  message: seq === 2 ? 'API key is invalid' : 'plugin exploded',
  ...(code === undefined ? {} : { code }),
})
const turnMaxTokens = (seq: number): TurnMaxTokensNode => ({
  kind: 'turn-max-tokens', seq, time: seq * 1_000, turn: 1, step: 0,
})
const toolResult = (seq: number, callId: string, name = 'bash'): ToolResultNode => ({
  kind: 'tool-result', seq, time: seq * 1_000, callId,
  call: { name, argsRaw: `{"command":"cmd-${callId}","description":"run ${callId}"}` },
  callTime: seq * 1_000 - 500,
  content: [], isError: false, subCalls: [],
})
const runningCall = (callId: string, name = 'bash'): RunningToolCall => ({
  callId, name, argsRaw: `{"command":"cmd-${callId}"}`, turn: 2, step: 1, time: 1_000, subCalls: [],
})
const command = (over: Partial<CommandNode> = {}): CommandNode => ({
  kind: 'command', seq: 5, time: 5_000, commandId: 'cmd-1' as CommandNode['commandId'],
  name: 'plan', args: '', outcome: { kind: 'success', text: '已进入 plan mode' },
  ...over,
})
const compaction = (over: Partial<CompactionSummaryNode> = {}): CompactionSummaryNode => ({
  kind: 'compaction', seq: 8, time: 8_000,
  summary: '## 压缩摘要\n\n保留的事实。',
  summaryEventSeq: 7,
  shadowedItemCount: 16,
  shadowedTokenCount: 11_309,
  ...over,
})

/** Empty sessions-list hook for the global standard-kit seat. */
function emptySessions() {
  const store = createSnapshotStore<SessionListState>(
    { ids: [], byId: {}, current: undefined, phase: 'ready', subagentsByParent: {}, jobsBySession: {}, currentAddress: undefined })
  return bindSnapshotSelector(store)
}

function emptyWorkspaces() {
  const store = createSnapshotStore<WorkspaceSnapshot>({
    items: [], archivedSessionIds: [], trashedSessions: [], state: 'idle', phase: 'ready', error: null,
  })
  return bindSnapshotSelector(store)
}

function bindKeyedSnapshotSelector<Value>(
  resolve: (key: string) => ObservableSnapshot<Value>,
): KeyedSnapshotSelectorHook<Value> {
  const hooks = new WeakMap<object, SnapshotSelectorHook<Value>>()
  return ((key: string, selector?: (value: Value) => unknown, equal?: (left: unknown, right: unknown) => boolean) => {
    const source = resolve(key)
    let useValue = hooks.get(source)
    if (useValue === undefined) {
      useValue = bindSnapshotSelector(source)
      hooks.set(source, useValue)
    }
    return useValue(selector ?? ((value: Value) => value), equal)
  }) as KeyedSnapshotSelectorHook<Value>
}

function makeHarness(
  init: HarnessUpdate = {},
  sessionOverrides: Partial<SessionSnapshot> = {},
  chatSnapshot?: ChatSnapshot,
) {
  const {
    chat: initialChat, nodes, partial, runningCalls, turnTimings, turnEnds, turnUsages,
    ...sessionInit
  } = init
  const chatSlice: ChatSlice = {
    ...(nodes === undefined ? {} : { nodes }),
    ...(partial === undefined ? {} : { partial }),
    ...(runningCalls === undefined ? {} : { runningCalls }),
    ...(turnTimings === undefined ? {} : { turnTimings }),
    ...(turnEnds === undefined ? {} : { turnEnds }),
    ...(turnUsages === undefined ? {} : { turnUsages }),
  }
  const session = makeSessionSource({ ...sessionInit, ...sessionOverrides })
  const chatSource = makeChatSource(chatSlice, initialChat ?? chatSnapshot)
  const useChatNode = bindKeyedSnapshotSelector(
    key => chatSource.source.getSnapshot().nodes.source(key),
  )
  const useChatNodeProcess = bindKeyedSnapshotSelector(
    key => chatSource.source.getSnapshot().nodes.processSource(key),
  )
  const openDetails = vi.fn<(t: SelectionTarget) => void>()
  const openFile = vi.fn<(path: string) => Promise<void>>().mockResolvedValue(undefined)
  const loadOlder = vi.fn()
  const loadNewer = vi.fn()
  /**
   * The Session's event-navigation seat, behaving as ui-conversation's binding
   * does: a monotonic request identity published to the hook the view reads,
   * and an acknowledgement that clears only the request it names. The spies
   * stay, so a case can also assert the intent the rail delivered.
   */
  let nextNavigationRequestId = 0
  const navigateToEvent = vi.fn<(
    seq: ConversationEventNavigation['seq'],
    options?: { readonly highlight?: boolean },
  ) => void>((seq, options) => {
    nextNavigationRequestId += 1
    eventNavigation.set({ requestId: nextNavigationRequestId, seq, highlight: options?.highlight ?? true })
  })
  const returnToLive = vi.fn()
  const loadThrough = vi.fn<(seq: number, beforeSeq?: number) => Promise<void>>().mockResolvedValue(undefined)
  const completeEventNavigation = vi.fn<(requestId: number) => void>((requestId) => {
    if (eventNavigation.getSnapshot()?.requestId === requestId) eventNavigation.set(null)
  })
  // Mutable outline holder: tests swap the value and drive a re-render via set().
  let outlineValue: unknown
  // In-memory scroll memory matching the apply.ts per-session map contract.
  let savedScroll: ReturnType<ChatViewSlotProps['chatScroll']['read']> = null
  const chatScroll: ChatViewSlotProps['chatScroll'] = {
    save: (position) => { savedScroll = position },
    read: () => savedScroll,
  }
  const forkAt = vi.fn()
  // Rows and the harness must observe the same chat-store instance.
  const chat = createChatStore().create()
  const transcriptView = createSnapshotStore<TranscriptViewMode>('normal')
  const eventNavigation = createSnapshotStore<ConversationEventNavigation | null>(null)
  const memberNames = createSnapshotStore<readonly string[]>([])
  const t = makeTranslate(zh, commonZh)
  const toolOwners: Array<{
    callId: string
    toolName: string
    block: ToolCallBlock
    selectedCallId: string | undefined
    openFile: ChatNodeOwnerProps['openFile']
  }> = []
  const renderCommandSlot = ((_key: string, _owner: object, opts?: { fallback?: React.ReactNode }) =>
    opts?.fallback ?? null) as unknown as React.ComponentProps<typeof CommandNodeView>['renderSlot']
  const renderTurnTail = ((_key: string, _owner: object) => null) as unknown as
    React.ComponentProps<typeof TurnTailNodeView>['renderSlotChain']
  const renderTurnTailSlot = (() => null) as unknown as
    React.ComponentProps<typeof TurnTailNodeView>['renderSlot']
  let nodeSlotOverride: React.ComponentProps<typeof ChatNodeSeat>['renderSlot'] | undefined
  const renderNodeSlot = ((key: string, owner: object, opts?: {
    fallback?: React.ReactNode
    hookContext?: unknown
  }) => {
    if (nodeSlotOverride !== undefined) return nodeSlotOverride(key as never, owner as never, opts as never)
    if (key !== 'conversation.chat.node') return opts?.fallback ?? null
    const nodeOwner = owner as RoutedChatNodeOwner
    const turnData = opts?.hookContext as
      ConversationLocationDataStore<ConversationTurnDataMap> | undefined
    const useTurnData: UseChatNodeTurnData = dataKey => useTurnDataValue(turnData, dataKey)
    const nodeProps = <Kind extends ChatNode['kind']>(): ChatNodeViewProps<Kind> => (
      { ...props, ...nodeOwner, useTurnData } as unknown as ChatNodeViewProps<Kind>
    )
    switch (nodeOwner.node.kind) {
      case 'user':
      case 'steering':
        return <UserMessageNodeView {...nodeProps<'user' | 'steering'>()} />
      case 'context':
        return <ContextMessageNodeView {...nodeProps<'context'>()} />
      case 'assistant-step':
        return <AssistantNodeView {...nodeProps<'assistant-step'>()} />
      case 'command':
        return (
          <CommandNodeView
            {...nodeProps<'command'>()}
            renderSlot={renderCommandSlot}
            SessionProvider={props.SessionProvider}
          />
        )
      case 'manual-compaction':
        return <ManualCompactionNodeView {...nodeProps<'manual-compaction'>()} />
      case 'compaction':
        return <CompactionNodeView {...nodeProps<'compaction'>()} />
      case 'model-retry':
        return <RetryNodeView {...nodeProps<'model-retry'>()} />
      case 'turn-error':
        return <TurnErrorNodeView {...nodeProps<'turn-error'>()} />
      case 'turn-max-tokens':
        return <TurnMaxTokensNodeView {...nodeProps<'turn-max-tokens'>()} />
      case 'turn-process':
        return <TurnProcessNodeView {...nodeProps<'turn-process'>()} />
      case 'system-prompt':
        return <SystemPromptNodeView {...nodeProps<'system-prompt'>()} />
      case 'turn-tail':
        return (
          <TurnTailNodeView
            {...nodeProps<'turn-tail'>()}
            renderSlot={renderTurnTailSlot}
            renderSlotChain={renderTurnTail}
            SessionProvider={props.SessionProvider}
          />
        )
      case 'unknown':
        return <UnknownNodeView {...nodeProps<'unknown'>()} />
      case 'tool-call': {
        const block = nodeOwner.node.data.root
        const toolName = 'kind' in block ? block.call?.name ?? '' : block.name
        const tool = {
          callId: block.callId,
          toolName,
          block,
          selectedCallId: nodeOwner.selectedCallId,
          openFile: nodeOwner.openFile,
        }
        toolOwners.push(tool)
        return (
          <div
            data-testid={`tool-seat-${tool.callId}`}
            data-chat-anchor-key={`call:${tool.callId}`}
            data-chat-call-id={tool.callId}
          >
            {tool.toolName || '(unnamed)'}:{tool.callId}
          </div>
        )
      }
      default:
        return opts?.fallback ?? null
    }
  }) as unknown as React.ComponentProps<typeof ChatNodeSeat>['renderSlot']
  const renderSlot = renderNodeSlot
  // SessionProvider seat arrives with the session-scope child declaration;
  // ChatView never invokes it (pass-through stub).
  const SessionProviderStub: ChatViewSlotProps['SessionProvider'] = ({ children }) => <>{children}</>
  const props: ChatViewSlotProps = {
    sessionId: SID,
    useSession: bindSnapshotSelector(session.source),
    useChat: bindSnapshotSelector(chatSource.source),
    useChatNode,
    useChatNodeProcess,
    useConversation: bindSnapshotSelector(createSnapshotStore(EMPTY_CONVERSATION_SNAPSHOT)),
    useTrajectory: (() => { throw new Error('unused') }),
    useSessions: emptySessions(),
    useSessionPendingInteraction: bindSnapshotSelector(
      createSnapshotStore<SessionPendingInteractionSnapshot>(new Map()),
    ),
    useWorkspaces: emptyWorkspaces(),
    useProjection: () => outlineValue,
    useInput: (() => { throw new Error('unused') }),
    inputActions: {
      setDraft: () => {},
      appendText: () => true,
      addImages: () => true,
      addImageFiles: () => null,
      addFiles: () => null,
      removeImage: () => {},
      pruneImages: () => {},
      submit: () => {},
    },
    useStore: bindSnapshotSelector(chat),
    actions: chat.actions,
    useTranscriptView: bindSnapshotSelector(transcriptView),
    useTextAnimationPreference: bindSnapshotSelector(createSnapshotStore(true)),
    useEventNavigation: bindSnapshotSelector(eventNavigation),
    useMemberNames: bindSnapshotSelector(memberNames),
    renderSlot,
    SessionProvider: SessionProviderStub,
    openDetails,
    openFile,
    loadOlder,
    loadNewer,
    navigateToEvent,
    returnToLive,
    loadThrough,
    completeEventNavigation,
    loadImage: vi.fn(() => Promise.reject(new Error('not used'))),
    chatScroll,
    forkAt,
    // Absent-service default; mention tests override with a real resolver.
    fileMentions: () => undefined,
    fileLinks: () => undefined,
    onFullscreenChange: () => {},
    updateQueue: async () => {},
    editMessage: async () => {},
    removeMessage: async () => {},
    readAccess: () => Promise.resolve('write' as const),
    retryTurn: async () => {},
    notifyError: () => {},
    t,
  }
  const set = (next: HarnessUpdate): void => {
    const {
      chat: explicitChat, nodes, partial, runningCalls, turnTimings, turnEnds,
      ...sessionUpdate
    } = next
    if (explicitChat !== undefined) chatSource.replace(explicitChat)
    else if (nodes !== undefined || partial !== undefined || runningCalls !== undefined
      || turnTimings !== undefined || turnEnds !== undefined) {
      chatSource.set({
        ...(nodes === undefined ? {} : { nodes }),
        ...(partial === undefined ? {} : { partial }),
        ...(runningCalls === undefined ? {} : { runningCalls }),
        ...(turnTimings === undefined ? {} : { turnTimings }),
        ...(turnEnds === undefined ? {} : { turnEnds }),
      })
    }
    session.set(sessionUpdate)
  }
  const setSelection = (next: SelectionTarget | null): void => { chat.actions.select(next) }
  return {
    set, setSession: session.set, setChat: chatSource.set, ChatView, props,
    openDetails, openFile, loadOlder, loadNewer, returnToLive, loadThrough, navigateToEvent, completeEventNavigation,
    setOutline: (value: unknown) => { outlineValue = value },
    chatScroll, forkAt, setSelection, toolOwners,
    setTranscriptView: (mode: TranscriptViewMode) => { transcriptView.set(mode) },
    setEventNavigation: (value: ConversationEventNavigation | null) => { eventNavigation.set(value) },
    setMemberNames: (names: readonly string[]) => { memberNames.set(names) },
    setNodeRenderer: (renderer: React.ComponentProps<typeof ChatNodeSeat>['renderSlot']) => {
      nodeSlotOverride = renderer
    },
  }
}

/** Simulate reader input (any device): a delivered position that deviates
 * from the observed-top ledger of programmatic writes. */
function readerScroll(element: HTMLElement, top: number): void {
  element.scrollTop = top
  fireEvent.scroll(element)
  fireEvent(element, new Event('scrollend'))
}

function turnProcessControl(container: HTMLElement): HTMLButtonElement | null {
  return container.querySelector<HTMLButtonElement>('[data-turn-process]')
}

/**
 * Whether the back-to-bottom control is faded out.
 *
 * The control stays mounted for the whole session so its opacity can
 * transition; "hidden" is therefore the absent visible class, not an absent
 * element. An unmounted control also counts as hidden, so a future decision to
 * unmount it does not silently break these assertions.
 * @param view - the rendered ChatView.
 * @returns true when the control is not showing.
 */
function backToBottomHidden(view: { queryByLabelText: (text: string) => HTMLElement | null }): boolean {
  const button = view.queryByLabelText('回到底部')
  return button === null || !button.className.includes('toBottomVisible')
}

/**
 * The rail renders the Host's whole-log `turnOutline` projection, not the
 * loaded window: it lists every Turn of the Session, each anchored on its
 * `turn/start` seq, and carries the previews the rail shows on hover. A case
 * that expects marks supplies the outline here; the loaded flags the rail adds
 * come from the window.
 * @param turns - Turn number, its jump anchor seq, and its previews.
 * @returns the value the harness's `setOutline` installs.
 */
function turnOutline(
  turns: readonly {
    readonly turn: number
    readonly seq: number
    readonly prompt?: string
    readonly response?: string
  }[],
): unknown {
  return turns.map(({ turn, seq, prompt, response }) => ({
    turn,
    seq,
    prompt: prompt ?? `prompt ${String(turn)}`,
    response: response ?? `response ${String(turn)}`,
  }))
}

/** One IntersectionObserver the view constructed while the stub was installed. */
interface ObserverHandle {
  readonly callback: IntersectionObserverCallback
  readonly options: IntersectionObserverInit | undefined
  /** Elements this observer was asked to watch, in observation order. */
  readonly observed: Element[]
}

/**
 * Install a controllable IntersectionObserver; jsdom implements none, and the
 * view constructs two — the reading band over the Turn rows, and the
 * back-to-bottom sentinel over its own node. The spec delivers crossings
 * itself, because a real observer reports geometry jsdom never lays out.
 * @returns a handle per constructed observer, in construction order.
 */
function installIntersectionObserver(): ObserverHandle[] {
  const handles: ObserverHandle[] = []
  class IntersectionObserverStub {
    private readonly handle: ObserverHandle

    constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
      this.handle = { callback, options, observed: [] }
      handles.push(this.handle)
    }

    observe = (target: Element): void => { this.handle.observed.push(target) }
    unobserve = vi.fn()
    disconnect = vi.fn()
  }
  vi.stubGlobal('IntersectionObserver', IntersectionObserverStub)
  return handles
}

/**
 * The reading band's callback: the observer watching `row`. Only the band
 * reports marks; the sentinel observer watches its own node.
 * @param handles - observers installed by {@link installIntersectionObserver}.
 * @param row - a Turn row the band is expected to watch.
 * @returns the band callback, or undefined when no observer watches that row.
 */
function observerForElement(
  handles: readonly ObserverHandle[],
  row: HTMLElement,
): IntersectionObserverCallback | undefined {
  return handles.find(handle => handle.observed.includes(row))?.callback
}

/**
 * One crossing, in the shape the browser delivers it.
 * @param target - the row that crossed the band.
 * @param isIntersecting - whether it is inside the band now.
 */
function crossing(target: HTMLElement, isIntersecting: boolean): IntersectionObserverEntry {
  return { target, isIntersecting } as unknown as IntersectionObserverEntry
}

function withSystemPrompt(
  snapshot: ChatSnapshot,
  builder = new ChatSnapshotBuilder(),
  at: { readonly turn: number; readonly anchorSeq: number } = { turn: 1, anchorSeq: 1 },
): ChatSnapshot {
  const turn = snapshot.timeline.turns.get(at.turn)
  if (turn === undefined) throw new Error(`fixture lacks Turn ${String(at.turn)}`)
  const prompt: ChatNode<'system-prompt'> = {
    key: `fixture:system-prompt:${String(at.anchorSeq)}`,
    id: String(at.anchorSeq),
    target: 'chat',
    kind: 'system-prompt',
    anchorSeq: at.anchorSeq,
    location: { kind: 'turn', turn },
    visibility: 'visible',
    data: { text: '# System' },
  }
  return builder.replace({
    nodes: [prompt, ...snapshot.nodes.values()],
    timeline: snapshot.timeline,
  })
}

function renderedFlowKinds(container: HTMLElement): Array<string | undefined> {
  return [...container.querySelectorAll<HTMLElement>('[data-chat-flow-kind]')]
    .map(row => row.dataset.chatFlowKind)
}

function installScrollMetrics(element: HTMLElement, initialHeight: number, clientHeight: number) {
  let scrollHeight = initialHeight
  let scrollTop = 0
  Object.defineProperty(element, 'scrollHeight', { configurable: true, get: () => scrollHeight })
  Object.defineProperty(element, 'clientHeight', { configurable: true, get: () => clientHeight })
  Object.defineProperty(element, 'scrollTop', {
    configurable: true,
    get: () => scrollTop,
    set: (value: number) => { scrollTop = Math.max(0, Math.min(value, scrollHeight - clientHeight)) },
  })
  return {
    setHeight: (value: number) => { scrollHeight = value },
    setLayout: (height: number, top: number) => {
      scrollHeight = height
      scrollTop = Math.max(0, Math.min(top, scrollHeight - clientHeight))
    },
  }
}

describe('Chat node rendering', () => {

  it('threads the injected file-mention vocabulary into the closing prose only', () => {
    const wrote = (seq: number, callId: string): ToolResultNode => ({
      ...toolResult(seq, callId, 'write'),
    })
    const h = makeHarness({
      nodes: [
        user(1, 'build it'),
        assistant(2, 'writing `report.html` now', 1),
        wrote(3, 'w'),
        assistant(4, 'Wrote `report.html`; `notes.md` untouched.', 1),
      ],
      turnEnds: new Map([[1, 4]]),
    })
    h.props.fileMentions = owner => ({
      resolve: (value) => {
        if (value !== 'report.html') return undefined
        return {
          open: () => { void h.openFile(`for-seq-${String(owner.seq)}/site/report.html`) },
          label: '打开 site/report.html',
          title: 'site/report.html',
        }
      },
    })
    const view = render(<h.ChatView {...h.props} />)
    // Exactly one live mention: the closing message links, the mid-turn
    // narration stays inert code, and the unknown file resolves to nothing.
    const mentions = view.container.querySelectorAll('code button')
    expect(mentions).toHaveLength(1)
    const mention = view.getByRole('button', { name: '打开 site/report.html' })
    expect(mention.getAttribute('title')).toBe('site/report.html')
    fireEvent.click(mention)
    // The vocabulary was built from the closing message's own owner currency.
    expect(h.openFile).toHaveBeenCalledWith('for-seq-4/site/report.html')
  })

  it('formatRunDuration localizes units and floors partial seconds', () => {
    const t = makeTranslate(zh, commonZh)
    expect(formatRunDuration(0, t)).toBe('0秒')
    expect(formatRunDuration(-500, t)).toBe('0秒')
    expect(formatRunDuration(15_999, t)).toBe('15秒')
    expect(formatRunDuration(125_000, t)).toBe('2分05秒')
    // The hour rolls at exactly 3600s, never at 60 displayed minutes.
    expect(formatRunDuration(3_599_999, t)).toBe('59分59秒')
    expect(formatRunDuration(3_600_000, t)).toBe('1小时00分00秒')
    expect(formatRunDuration(3_903_000, t)).toBe('1小时05分03秒')
    expect(formatRunDuration(7_261_000, t)).toBe('2小时01分01秒')
  })

  it('formatRunDuration uses the English hour template', () => {
    const t = makeTranslate(en, commonEn)
    expect(formatRunDuration(3_903_000, t)).toBe('1h 05m 03s')
  })

})

/**
 * One ResizeObserver entry standing for a content-height change.
 *
 * A real observer always delivers entries, and ChatView reads the height from
 * them so that width-only resizes — every frame of the sidebar's slide — cost
 * no scroll geometry. A stub that fired with an empty list would describe a
 * callback shape the browser never produces, so each notify carries a height
 * the observer has not seen before.
 */
let resizeEntryHeight = 0
function resizeEntry(): ResizeObserverEntry {
  resizeEntryHeight += 1
  return {
    target: document.createElement('div'),
    contentRect: { height: resizeEntryHeight } as DOMRectReadOnly,
  } as unknown as ResizeObserverEntry
}

describe('ChatView', () => {
  it('leaves the turn rail unrendered when an unrelated Chat update commits', () => {
    const snapshot = chatSnapshotFixture({
      nodes: [
        userInTurn(1, 'first prompt', 1),
        assistant(2, 'first response', 1),
        userInTurn(4, 'second prompt', 2),
        assistant(5, 'second response', 2),
      ],
      turnEnds: new Map([[1, 3], [2, 6]]),
    })
    const h = makeHarness({}, {}, snapshot)
    h.setOutline(turnOutline([{ turn: 1, seq: 1 }, { turn: 2, seq: 4 }]))
    // The rail asks for its own accessible name once per render, so counting
    // that key counts renders without reaching into the component.
    let railRenders = 0
    const translate = h.props.t
    const counting = ((key: string, vars?: Record<string, unknown>) => {
      if (key === 'chat.turnNavigation.label') railRenders += 1
      return (translate as (k: string, v?: Record<string, unknown>) => string)(key, vars)
    }) as ChatViewSlotProps['t']
    render(<h.ChatView {...h.props} t={counting} />)
    const afterMount = railRenders
    expect(afterMount).toBeGreaterThan(0)

    act(() => { h.setSelection({ turnSeq: 3, callId: 'a', toolName: 'bash' }) })

    expect(railRenders).toBe(afterMount)
  })

  it('projects loaded turns into prompt and response navigation previews', () => {
    const snapshot = chatSnapshotFixture({
      nodes: [
        userInTurn(1, 'first prompt', 1),
        assistant(2, 'first response', 1),
        userInTurn(4, 'second prompt', 2),
        assistant(5, 'second response', 2),
      ],
      turnEnds: new Map([[1, 3], [2, 6]]),
    })
    const h = makeHarness({}, {}, snapshot)
    h.setOutline(turnOutline([
      { turn: 1, seq: 1, prompt: 'first prompt', response: 'first response' },
      { turn: 2, seq: 4, prompt: 'second prompt', response: 'second response' },
    ]))
    installIntersectionObserver()
    const view = render(<h.ChatView {...h.props} />)
    const navigation = view.getByRole('navigation', { name: '轮次导航' })
    // A fixed-pitch ladder over the outline: two marks sit one pitch apart below
    // the ladder's inset, and the band is the distance between their centres.
    expect(navigation.style.getPropertyValue('--avn-turn-pitch')).toBe('8px')
    expect(navigation.style.getPropertyValue('--avn-turn-band')).toBe('8px')
    const first = view.getByRole('button', { name: '跳转到第 1 条消息' })
    const second = view.getByRole('button', { name: '跳转到第 2 条消息' })
    expect(first.style.top).toBe('8px')
    expect(second.style.top).toBe('16px')
    // Pinned to the tail on open, the reader is reading the last Turn.
    expect(second.getAttribute('aria-current')).toBe('true')
    fireEvent.focus(first)
    const preview = view.getByRole('tooltip')
    expect(preview.textContent).toContain('first prompt')
    expect(preview.textContent).toContain('first response')
  })

  it('takes the active Turn from the reading band while scroll bookkeeping stays sampled', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    let view: ReturnType<typeof render> | undefined
    try {
      const handles = installIntersectionObserver()
      const snapshot = chatSnapshotFixture({
        nodes: [
          userInTurn(1, 'first prompt', 1), assistant(2, 'first response', 1),
          userInTurn(4, 'second prompt', 2), assistant(5, 'second response', 2),
        ],
        turnEnds: new Map([[1, 3], [2, 6]]),
      })
      const h = makeHarness({}, {}, snapshot)
      h.setOutline(turnOutline([{ turn: 1, seq: 1 }, { turn: 2, seq: 4 }]))
      view = render(<h.ChatView {...h.props} />)
      const scroller = view.container.querySelector('[class*="scroll"]') as HTMLDivElement
      const firstRow = view.container.querySelector<HTMLElement>('[data-chat-turn="1"]')
      const secondRow = view.container.querySelector<HTMLElement>('[data-chat-turn="2"]')
      expect(firstRow).not.toBeNull()
      expect(secondRow).not.toBeNull()
      const metrics = installScrollMetrics(scroller, 2_000, 300)
      metrics.setLayout(2_000, 1_700)
      const band = observerForElement(handles, firstRow as HTMLElement)
      expect(band).toBeDefined()

      // The reader leaves the floor: the floor rule stands down, and the band's
      // crossings alone decide the mark, newest first.
      scroller.scrollTop = 100
      fireEvent.scroll(scroller)
      act(() => {
        band?.([crossing(secondRow as HTMLElement, true)], {} as IntersectionObserver)
      })
      expect(view.getByRole('button', { name: '跳转到第 2 条消息' }).getAttribute('aria-current')).toBe('true')

      act(() => {
        band?.(
          [crossing(firstRow as HTMLElement, true), crossing(secondRow as HTMLElement, false)],
          {} as IntersectionObserver,
        )
      })
      expect(view.getByRole('button', { name: '跳转到第 1 条消息' }).getAttribute('aria-current')).toBe('true')
      // The slow path has not run: restoration persistence waits for its
      // existing interval or scrollend instead of joining the mark's update.
      expect(h.chatScroll.read()).toBeNull()
    } finally {
      view?.unmount()
      vi.useRealTimers()
    }
  })

  it('jumps to a turn anchor and reflows stable marks after an older page arrives', () => {
    const later = [
      userInTurn(4, 'second prompt', 2), assistant(5, 'second response', 2),
      userInTurn(7, 'third prompt', 3), assistant(8, 'third response', 3),
    ]
    const h = makeHarness({ nodes: later }, { hasMore: true })
    // The outline names messages by their place in it, so a window that starts
    // at turn 2 still numbers that turn's message 1.
    h.setOutline(turnOutline([{ turn: 2, seq: 4 }, { turn: 3, seq: 7 }]))
    const view = render(<h.ChatView {...h.props} />)
    const second = view.getByRole('button', { name: '跳转到第 1 条消息' })
    expect(second.style.top).toBe('8px')

    const scroller = view.container.querySelector('[class*="scroll"]') as HTMLDivElement
    const metrics = installScrollMetrics(scroller, 1_000, 300)
    metrics.setLayout(1_000, 700)
    vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue({ top: 0, bottom: 300 } as DOMRect)
    const secondRow = view.container.querySelector('[data-chat-flow-key="fixture:user:4"]') as HTMLElement
    vi.spyOn(secondRow, 'getBoundingClientRect').mockReturnValue({ top: -500, bottom: -440 } as DOMRect)
    fireEvent.click(second)
    expect(scroller.scrollTop).toBe(176)
    expect(second.getAttribute('aria-current')).toBe('true')

    act(() => {
      h.setChat({
        nodes: [userInTurn(1, 'first prompt', 1), assistant(2, 'first response', 1), ...later],
        turnTimings: new Map([[1, { startTime: 1_000 }], [2, { startTime: 4_000 }], [3, { startTime: 7_000 }]]),
      })
    })
    // The ladder is built from the outline alone, so an older page arriving
    // changes a mark's loaded state but never the set of marks or their slots:
    // the mark the reader just jumped to keeps its node and its place.
    const movedSecond = view.getByRole('button', { name: '跳转到第 1 条消息' })
    expect(movedSecond).toBe(second)
    expect(movedSecond.style.top).toBe('8px')
    expect(view.getByRole('button', { name: '跳转到第 2 条消息' }).style.top).toBe('16px')
  })

  it('lands a jump to the first Turn at the conversation start, above its System prompt row', () => {
    const h = makeHarness({}, {}, withSystemPrompt(chatSnapshotFixture({
      nodes: [
        userInTurn(2, 'first prompt', 1), assistant(3, 'first response', 1),
        userInTurn(5, 'second prompt', 2), assistant(6, 'second response', 2),
      ],
      turnEnds: new Map([[1, 4], [2, 7]]),
    })))
    h.setOutline(turnOutline([{ turn: 1, seq: 2 }, { turn: 2, seq: 5 }]))
    const view = render(<h.ChatView {...h.props} />)
    const scroller = view.container.querySelector('[class*="scroll"]') as HTMLDivElement
    const metrics = installScrollMetrics(scroller, 1_000, 300)
    metrics.setLayout(1_000, 700)
    vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue({ top: 0, bottom: 300 } as DOMRect)
    const first = view.getByRole('button', { name: '跳转到第 1 条消息' })
    fireEvent.click(first)
    // History is complete, so the first Turn's earliest row is the start of
    // the conversation: the view reaches the scroll origin.
    expect(scroller.scrollTop).toBe(0)
    expect(first.getAttribute('aria-current')).toBe('true')
  })

  it('lands a Turn jump on the prompt row when the request System prompt has no rendered row', () => {
    const snapshot = withSystemPrompt(chatSnapshotFixture({
      nodes: [
        userInTurn(1, 'first prompt', 1), assistant(2, 'first response', 1),
        userInTurn(5, 'second prompt', 2), assistant(6, 'second response', 2),
      ],
      turnEnds: new Map([[1, 3], [2, 7]]),
    }), undefined, { turn: 2, anchorSeq: 4 })
    const h = makeHarness({}, {}, snapshot)
    h.setOutline(turnOutline([{ turn: 1, seq: 1 }, { turn: 2, seq: 5 }]))
    const view = render(<h.ChatView {...h.props} />)
    const scroller = view.container.querySelector('[class*="scroll"]') as HTMLDivElement
    const metrics = installScrollMetrics(scroller, 1_000, 300)
    metrics.setLayout(1_000, 700)
    vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue({ top: 0, bottom: 300 } as DOMRect)
    // The request's System prompt is projected ahead of the Turn's messages but
    // is not a flow row, so the Turn's earliest rendered row is its prompt.
    expect(view.container.querySelector('[data-chat-flow-key="fixture:system-prompt:4"]')).toBeNull()
    const anchorRow = view.container.querySelector('[data-chat-flow-key="fixture:user:5"]') as HTMLElement
    vi.spyOn(anchorRow, 'getBoundingClientRect').mockReturnValue({ top: -440, bottom: -380 } as DOMRect)
    fireEvent.click(view.getByRole('button', { name: '跳转到第 2 条消息' }))
    expect(scroller.scrollTop).toBe(236)
  })

  it('extends the rail with unloaded outline turns, pages on click, and falls back when nothing lands', async () => {
    const later = [userInTurn(8, 'third prompt', 3), assistant(9, 'third response', 3)]
    const h = makeHarness({ nodes: later }, { hasMore: true })
    h.setOutline([
      { turn: 1, seq: 0, prompt: 'first prompt from outline', response: 'first answer from outline' },
      { turn: 2, seq: 4, prompt: 'second prompt from outline', response: '' },
      { turn: 3, seq: 8, prompt: 'third prompt', response: 'third response' },
    ])
    installIntersectionObserver()
    const view = render(<h.ChatView {...h.props} />)
    // Every outline Turn is a mark; the two the window does not hold say so.
    const first = view.getByRole('button', { name: '加载并跳转到第 1 条消息' })
    view.getByRole('button', { name: '加载并跳转到第 2 条消息' })
    const third = view.getByRole('button', { name: '跳转到第 3 条消息' })
    expect(third.getAttribute('aria-current')).toBe('true')
    fireEvent.focus(first)
    // An unloaded turn previews both sides from the outline.
    expect(view.getByRole('tooltip').textContent).toContain('first prompt from outline')
    expect(view.getByRole('tooltip').textContent).toContain('first answer from outline')

    fireEvent.click(first)
    // A Turn destination hands its `turn/start` seq to the event-navigation
    // path — the one pager, not a second one — and marks no row, because the
    // reader chose a Turn rather than a row inside it.
    expect(h.navigateToEvent).toHaveBeenCalledWith(0, { highlight: false })
    expect(h.loadThrough).toHaveBeenCalledWith(0)
    expect(h.completeEventNavigation).not.toHaveBeenCalled()

    // The fake loader never delivers its rows: settlement maps the request onto
    // the nearest rendered Turn, acknowledges it, and leaves the mark there.
    await act(async () => {})
    expect(h.loadThrough.mock.calls).toEqual([[0]])
    expect(h.completeEventNavigation).toHaveBeenCalledTimes(1)
    expect(view.getByRole('button', { name: '跳转到第 3 条消息' }).getAttribute('aria-current')).toBe('true')
  })

  it('a jump from the pinned tail releases bottom ownership so the follow snap cannot cancel it', async () => {
    const later = [userInTurn(8, 'third prompt', 3), assistant(9, 'third response', 3)]
    const h = makeHarness({ nodes: later }, { hasMore: true })
    h.setOutline([
      { turn: 1, seq: 0, prompt: 'first prompt', response: '' },
      { turn: 3, seq: 8, prompt: 'third prompt', response: '' },
    ])
    let releaseJump: (() => void) | undefined
    h.loadThrough.mockImplementation(() => new Promise<void>((resolve) => { releaseJump = resolve }))
    const handles = installIntersectionObserver()
    const view = render(<h.ChatView {...h.props} />)
    // Pinned to the tail on open: the back-to-bottom control is faded out.
    expect(backToBottomHidden(view)).toBe(true)

    const first = view.getByRole('button', { name: '加载并跳转到第 1 条消息' })
    fireEvent.click(first)
    // The click itself leaves the tail, and the sentinel the control watches
    // reports the tail out of view.
    const sentinel = view.container.querySelector<HTMLElement>('[class*="floorSentinel"]')
    expect(sentinel).not.toBeNull()
    const chrome = observerForElement(handles, sentinel as HTMLElement)
    expect(chrome).toBeDefined()
    act(() => { chrome?.([crossing(sentinel as HTMLElement, false)], {} as IntersectionObserver) })
    expect(backToBottomHidden(view)).toBe(false)

    // A non-reader scroll delivery at the floor — the first prepend's
    // compensation fires one — must not read as the reader arriving at the
    // bottom: the sample persists the reader's row instead of clearing it,
    // which is what a pinned reader saves.
    const scroller = view.container.querySelector('[class*="scroll"]') as HTMLElement
    fireEvent.scroll(scroller)
    fireEvent(scroller, new Event('scrollend'))
    expect(h.chatScroll.read()).not.toBeNull()
    // The jump is still in flight: nothing has landed, so nothing was acknowledged.
    expect(h.completeEventNavigation).not.toHaveBeenCalled()
    await act(async () => { releaseJump?.() })
  })

  it('holds a jump issued while a plain pull owns the pager and resumes it when the pull settles', async () => {
    const later = [userInTurn(8, 'third prompt', 3), assistant(9, 'third response', 3)]
    const h = makeHarness({ nodes: later }, { hasMore: true, loadingOlder: true })
    h.setOutline([
      { turn: 1, seq: 0, prompt: 'first prompt', response: '' },
      { turn: 3, seq: 8, prompt: 'third prompt', response: '' },
    ])
    const view = render(<h.ChatView {...h.props} />)
    const first = view.getByRole('button', { name: '加载并跳转到第 1 条消息' })
    fireEvent.click(first)
    // The pull in flight owns the pager, so the jump waits instead of sharing
    // it — and it stays the reader's destination rather than degrading to the
    // nearest loaded Turn.
    await act(async () => {})
    expect(h.loadThrough).not.toHaveBeenCalled()
    expect(h.completeEventNavigation).not.toHaveBeenCalled()

    // The plain pull settles: the busy flip re-settles the jump, which pages.
    act(() => { h.setSession({ loadingOlder: false }) })
    await act(async () => {})
    expect(h.loadThrough.mock.calls).toEqual([[0]])
    expect(h.completeEventNavigation).toHaveBeenCalledTimes(1)
  })

  it('keeps the rail a fixed-pitch ladder over the whole session', () => {
    const h = makeHarness(
      { nodes: [userInTurn(8, 'latest prompt', 25), assistant(9, 'latest response', 25)] },
      { hasMore: true },
    )
    h.setOutline(Array.from({ length: 43 }, (_, index) => ({
      turn: index + 1,
      seq: index * 4,
      prompt: `p${String(index + 1)}`,
      response: '',
    })))
    const view = render(<h.ChatView {...h.props} />)
    const nav = view.getByRole('navigation', { name: '轮次导航' })
    // One tick per Turn at one fixed pitch however many there are: the ladder
    // grows with the session and the rail's window scrolls over it.
    expect(nav.style.getPropertyValue('--avn-turn-pitch')).toBe('8px')
    expect(nav.style.getPropertyValue('--avn-turn-band')).toBe('336px')
    expect(nav.querySelectorAll('button')).toHaveLength(43)

    // Pointer mapping resolves the tick under the pointer from the ladder's own
    // box, which moves with the window's scroll: a 1px line is not a pointer
    // target, so the reader aims at the rail. The ladder sits 100px up, scrolled;
    // y 100 is 200px into it, past the 8px inset: turn 25.
    const ladder = nav.querySelector('[class*="ladder"]') as HTMLElement
    const railWindow = ladder.parentElement as HTMLElement
    vi.spyOn(ladder, 'getBoundingClientRect').mockReturnValue({ top: -100, height: 352 } as DOMRect)
    fireEvent.pointerMove(railWindow, { clientY: 100 })
    expect(view.getByRole('tooltip').textContent).toContain('p25')

    // The whole column is the target, not only the ticks; the window holds
    // turn 25, so its mark jumps without paging.
    fireEvent.click(railWindow, { clientY: 100 })
    expect(view.getByRole('button', { name: '跳转到第 25 条消息' }).getAttribute('aria-current')).toBe('true')
  })

  it('scrolls a long ladder inside the rail window and opens it on the reader\'s Turn', () => {
    const h = makeHarness(
      { nodes: [userInTurn(8, 'latest prompt', 60), assistant(9, 'latest response', 60)] },
      { hasMore: true },
    )
    h.setOutline(Array.from({ length: 60 }, (_, index) => ({
      turn: index + 1,
      seq: index * 4,
      prompt: `p${String(index + 1)}`,
      response: '',
    })))
    // The window shows 200px of the 488px ladder: its cap. The gap beside the
    // column is wide enough to show the rail.
    const widths = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(300)
    const heights = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(200)
    const scrollHeights = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(488)
    installIntersectionObserver()
    const view = render(<h.ChatView {...h.props} />)
    const nav = view.getByRole('navigation', { name: '轮次导航' })
    // The ladder keeps its pitch rather than tightening to fit, every Turn keeps
    // its own tick, and the window holds the rest scrolled out of sight.
    expect(nav.style.getPropertyValue('--avn-turn-pitch')).toBe('8px')
    expect(nav.style.getPropertyValue('--avn-turn-band')).toBe('472px')
    expect(nav.querySelectorAll('button')).toHaveLength(60)
    const railWindow = (nav.querySelector('[class*="ladder"]') as HTMLElement).parentElement as HTMLElement
    // Opened at the tail, the reader is on the last Turn, whose tick (480px down
    // the ladder) the window centres at once: 480 less half of 200.
    expect(view.getByRole('button', { name: '跳转到第 60 条消息' }).getAttribute('aria-current')).toBe('true')
    expect(railWindow.scrollTop).toBe(380)
    // The ladder runs on above the window, so its top end fades; nothing lies below.
    expect(railWindow.getAttribute('data-hidden')).toBe('top')
    widths.mockRestore()
    heights.mockRestore()
    scrollHeights.mockRestore()
  })

  it('samples a session past the mark cap and always keeps the newest Turn', () => {
    const turns = MAX_RAIL_MARKS * 2 + 1
    const h = makeHarness(
      { nodes: [userInTurn(8, 'latest prompt', turns), assistant(9, 'latest response', turns)] },
      { hasMore: true },
    )
    h.setOutline(Array.from({ length: turns }, (_, index) => ({
      turn: index + 1,
      seq: index * 4,
      prompt: `p${String(index + 1)}`,
      response: '',
    })))
    const view = render(<h.ChatView {...h.props} />)
    const nav = view.getByRole('navigation', { name: '轮次导航' })
    // The rendered node count stays inside the cap however long the session
    // runs, and the ladder still reaches the live end: the newest turn is a
    // mark even though the stride steps over it.
    const marks = [...nav.querySelectorAll('button')]
    expect(marks.length).toBeLessThanOrEqual(MAX_RAIL_MARKS)
    // Past the cap the ladder samples with a stride of three: turns 1, 4, 7 …
    // plus the end, which the stride cannot divide evenly.
    expect(marks[0]?.getAttribute('aria-label')).toBe('加载并跳转到第 1 条消息')
    expect(marks[1]?.getAttribute('aria-label')).toBe('加载并跳转到第 4 条消息')
    expect(marks.at(-1)?.getAttribute('aria-label')).toBe(`跳转到第 ${String(turns)} 条消息`)
  })

  it('lands a jump on its turn once the paged rows commit', async () => {
    const later = [userInTurn(8, 'third prompt', 3), assistant(9, 'third response', 3)]
    const h = makeHarness({ nodes: later }, { hasMore: true })
    h.setOutline([
      { turn: 1, seq: 0, prompt: 'first prompt', response: '' },
      { turn: 3, seq: 8, prompt: 'third prompt', response: '' },
    ])
    let releaseJump: (() => void) | undefined
    h.loadThrough.mockImplementation(() => new Promise<void>((resolve) => { releaseJump = resolve }))
    const view = render(<h.ChatView {...h.props} />)

    fireEvent.click(view.getByRole('button', { name: '加载并跳转到第 1 条消息' }))
    expect(h.loadThrough).toHaveBeenCalledWith(0)

    // The paged window commits: turn 1's rows and rail item enter the snapshot.
    act(() => {
      h.setChat({
        nodes: [userInTurn(0, 'first prompt', 1), assistant(1, 'first response', 1), ...later],
        turnTimings: new Map([[1, { startTime: 1_000 }], [3, { startTime: 8_000 }]]),
      })
    })
    const first = view.getByRole('button', { name: '跳转到第 1 条消息' })
    expect(first.getAttribute('aria-current')).toBe('true')
    // The jump has landed its exact row: the navigation is acknowledged, and
    // the loader's completion only closes a pass that is already done.
    expect(h.completeEventNavigation).toHaveBeenCalledTimes(1)
    await act(async () => { releaseJump?.() })
    // Settlement leaves the landing alone: the mark stays on the Turn the
    // reader asked for, and the paged rows keep it loaded.
    expect(first.getAttribute('aria-current')).toBe('true')
    expect(view.getByRole('button', { name: '跳转到第 1 条消息' })).toBe(first)
  })

  it('reports a jump in flight through the head spinner it already shows for paging', async () => {
    const later = [userInTurn(8, 'third prompt', 3), assistant(9, 'third response', 3)]
    const h = makeHarness({ nodes: later }, { hasMore: true })
    h.setOutline([
      { turn: 1, seq: 0, prompt: 'first prompt', response: '' },
      { turn: 3, seq: 8, prompt: 'third prompt', response: '' },
    ])
    let releaseJump: (() => void) | undefined
    h.loadThrough.mockImplementation(() => new Promise<void>((resolve) => { releaseJump = resolve }))
    const view = render(<h.ChatView {...h.props} />)
    const head = (): string | null =>
      view.container.querySelector('[data-earlier-history]')?.getAttribute('data-earlier-history') ?? null

    expect(head()).toBe('idle')
    fireEvent.click(view.getByRole('button', { name: '加载并跳转到第 1 条消息' }))
    // A jump pages history, and paging history is what the head spinner already
    // reports: the jump reads the same as a mouse gesture at the head, never as
    // the Session-switch cover. `loadingOlder` is the session-side bit every
    // page pull shares, so the jump carries it too.
    act(() => { h.setSession({ loadingOlder: true }) })
    expect(head()).toBe('loading')
    const spinner = view.container.querySelector('[data-earlier-history] [role="status"]')
    expect(spinner).not.toBeNull()

    // The paged window commits; the jump stays busy until its completion lands.
    act(() => {
      h.setChat({
        nodes: [userInTurn(0, 'first prompt', 1), assistant(1, 'first response', 1), ...later],
        turnTimings: new Map([[1, { startTime: 1_000 }], [3, { startTime: 8_000 }]]),
      })
    })
    await act(async () => { releaseJump?.() })
    act(() => { h.setSession({ loadingOlder: false }) })
    await act(async () => {})
    expect(view.getByRole('button', { name: '跳转到第 1 条消息' }).getAttribute('aria-busy')).toBeNull()
    // The pull settled, so the boundary drops its spinner. (The boundary itself
    // can remain: it is present whenever older pages exist, which is why the
    // spinner is keyed to the request rather than to the boundary.)
    expect(head()).toBe('idle')
    expect(view.container.querySelector('[data-earlier-history] [role="status"]')).toBeNull()
  })

  it('hands a windowless tool result to the Tool seat with an empty tool name', () => {
    const h = makeHarness({
      nodes: [{ ...toolResult(3, 'w1'), call: null }],
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.getByTestId('tool-seat-w1')).toBeTruthy()
    expect(h.toolOwners[0]).toMatchObject({ callId: 'w1', toolName: '' })
  })

  it('prepend keeps the reader\'s latest scroll position anchored', () => {
    const h = makeHarness(
      { nodes: [user(9, 'first visible'), user(10, 'next visible')] },
      { hasMore: true },
    )
    const view = render(<h.ChatView {...h.props} />)
    const scroller = view.container.querySelector('[class*="scroll"]') as HTMLDivElement
    const first = view.container.querySelector('[data-chat-flow-key="fixture:user:9"]') as HTMLDivElement
    const next = view.container.querySelector('[data-chat-flow-key="fixture:user:10"]') as HTMLDivElement
    // Content offsets: scrolling never changes them, only layout above a row does.
    let firstOffset = 100
    let nextOffset = 300
    vi.spyOn(scroller, 'getBoundingClientRect').mockImplementation(
      () => ({ top: 0, bottom: 200 } as DOMRect),
    )
    vi.spyOn(first, 'getBoundingClientRect').mockImplementation(() => {
      const top = firstOffset - scroller.scrollTop
      return { top, bottom: top + 40 } as DOMRect
    })
    vi.spyOn(next, 'getBoundingClientRect').mockImplementation(() => {
      const top = nextOffset - scroller.scrollTop
      return { top, bottom: top + 40 } as DOMRect
    })
    Object.defineProperty(scroller, 'scrollHeight', { value: 800, writable: true })
    Object.defineProperty(scroller, 'clientHeight', { value: 200, writable: true })
    // Scrolling within the prefetch margin starts the pull.
    readerScroll(scroller, 50)
    // The reader keeps moving while the request is in flight; the arriving
    // page must preserve this position, not the one the pull started from.
    readerScroll(scroller, 90)
    Object.defineProperty(scroller, 'scrollHeight', { value: 1300, writable: true })
    firstOffset += 500
    nextOffset += 500
    act(() => {
      h.setChat({ nodes: [assistant(2, 'older'), user(9, 'first visible'), user(10, 'next visible')] })
    })
    expect(scroller.scrollTop).toBe(590) // latest 90 + the anchored row's 500px prepend shift
  })

  it.each([
    ['a row of the list', user(9, 'first visible'), 'fixture:user:9'],
    ['a row inside one', toolResult(9, 'nested'), 'call:nested'],
  ] as const)('leaves the scroll position alone where the scroller moves with its rows itself, held by %s', (_name, node, key) => {
    const h = makeHarness({ nodes: [node] }, { hasMore: true })
    const view = render(<h.ChatView {...h.props} />)
    const scroller = view.container.querySelector('[class*="scroll"]') as HTMLDivElement
    const first = view.container.querySelector(`[data-chat-anchor-key="${key}"]:not(:has([data-chat-anchor-key]))`) as HTMLDivElement
    const list = view.container.querySelector('[data-chat-flow]')
    const hitTest = Object.getOwnPropertyDescriptor(document, 'elementsFromPoint')
    Object.defineProperty(document, 'elementsFromPoint', { configurable: true, value: () => [first] })
    const computed = window.getComputedStyle.bind(window)
    const styles = vi.spyOn(window, 'getComputedStyle').mockImplementation((element, pseudo) => {
      const style = computed(element, pseudo)
      if (element === list) {
        const read = style.getPropertyValue.bind(style)
        style.getPropertyValue = name => name === 'keeps-rows' ? 'yes' : read(name)
      }
      return style
    })
    let firstOffset = 100
    vi.spyOn(scroller, 'getBoundingClientRect').mockImplementation(() => ({ top: 0, bottom: 200 } as DOMRect))
    vi.spyOn(first, 'getBoundingClientRect').mockImplementation(() => {
      const top = firstOffset - scroller.scrollTop
      return { top, bottom: top + 40 } as DOMRect
    })
    Object.defineProperty(scroller, 'scrollHeight', { value: 800, writable: true })
    Object.defineProperty(scroller, 'clientHeight', { value: 200, writable: true })
    readerScroll(scroller, 90)
    Object.defineProperty(scroller, 'scrollHeight', { value: 1300, writable: true })
    firstOffset += 500
    act(() => { h.setChat({ nodes: [assistant(2, 'older'), node] }) })
    styles.mockRestore()
    if (hitTest === undefined) Reflect.deleteProperty(document, 'elementsFromPoint')
    else Object.defineProperty(document, 'elementsFromPoint', hitTest)
    expect(scroller.scrollTop).toBe(90)
  })

  it('bounds no-anchor hit testing before using the mounted-row fallback', () => {
    const originalHitTest = Object.getOwnPropertyDescriptor(document, 'elementsFromPoint')
    const hitTest = vi.fn((): Element[] => [])
    Object.defineProperty(document, 'elementsFromPoint', {
      configurable: true,
      value: hitTest,
    })
    try {
      const h = makeHarness({ nodes: [user(1, 'visible row')] })
      const view = render(<h.ChatView {...h.props} />)
      const scroller = view.container.querySelector('[class*="scroll"]') as HTMLDivElement
      const anchor = view.container.querySelector('[data-chat-anchor-key="fixture:user:1"]') as HTMLElement
      installScrollMetrics(scroller, 4_000, 2_000)
      vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue({
        top: 0, bottom: 2_000, left: 0, right: 1_000,
      } as DOMRect)
      vi.spyOn(anchor, 'getBoundingClientRect').mockReturnValue({
        top: 100, bottom: 140, left: 0, right: 1_000,
      } as DOMRect)

      readerScroll(scroller, 100)

      // One hit test for the saved position, one for the reading anchor.
      expect(hitTest).toHaveBeenCalledTimes(2)
      expect(h.chatScroll.read()?.anchorKey).toBe('fixture:user:1')
    } finally {
      if (originalHitTest !== undefined) {
        Object.defineProperty(document, 'elementsFromPoint', originalHitTest)
      } else {
        Reflect.deleteProperty(document, 'elementsFromPoint')
      }
    }
  })

  it('falls back to the first visible row when the viewport top hit-test misses', () => {
    const originalHitTest = Object.getOwnPropertyDescriptor(document, 'elementsFromPoint')
    const nodes = Array.from({ length: 16 }, (_, index) => user(20 + index, `row ${String(index)}`))
    const h = makeHarness(
      { nodes },
      { hasMore: true },
    )
    const view = render(<h.ChatView {...h.props} />)
    const scroller = view.container.querySelector('[class*="scroll"]') as HTMLDivElement
    const rows = [...view.container.querySelectorAll<HTMLElement>('[data-chat-flow-key]')]
    let shift = 0
    let rowRectCalls = 0
    vi.spyOn(scroller, 'getBoundingClientRect').mockImplementation(
      () => ({ top: 0, bottom: 200 } as DOMRect),
    )
    rows.forEach((row, index) => {
      vi.spyOn(row, 'getBoundingClientRect').mockImplementation(() => {
        rowRectCalls += 1
        const top = 70 + (index - 8) * 60 + shift - scroller.scrollTop
        return { top, bottom: top + 40 } as DOMRect
      })
    })
    Object.defineProperty(scroller, 'scrollHeight', { value: 800, writable: true })
    Object.defineProperty(scroller, 'clientHeight', { value: 200, writable: true })

    const hitTest = vi.fn((_x: number, _y: number): Element[] => [])
    Object.defineProperty(document, 'elementsFromPoint', {
      configurable: true,
      value: hitTest,
    })
    try {
      rowRectCalls = 0
      readerScroll(scroller, 50)
      // Every hit test aims one pixel below the scrollport top, and the
      // bisection fallback stays logarithmic in the mounted rows.
      expect(hitTest).toHaveBeenCalled()
      expect(hitTest.mock.calls.every(call => call[1] === 1)).toBe(true)
      expect(rowRectCalls).toBeLessThanOrEqual(24)

      Object.defineProperty(scroller, 'scrollHeight', { value: 1_300, writable: true })
      shift = 500
      act(() => {
        h.setChat({ nodes: [assistant(2, 'older'), ...nodes] })
      })
      expect(scroller.scrollTop).toBe(550) // reader offset 50 + the anchored row's 500px shift
    } finally {
      if (originalHitTest !== undefined) {
        Object.defineProperty(document, 'elementsFromPoint', originalHitTest)
      } else {
        Reflect.deleteProperty(document, 'elementsFromPoint')
      }
    }
  })

  it('renders the fixture main line as independently keyed business nodes', () => {
    const h = makeHarness({
      nodes: [user(1, 'do the thing'), assistant(2, 'running tools'), toolResult(3, 'a'), toolResult(4, 'b')],
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.getByText('do the thing')).toBeTruthy()
    expect(view.getByText('running tools')).toBeTruthy()
    expect(view.getByTestId('tool-seat-a').textContent).toBe('bash:a')
    expect(view.getByTestId('tool-seat-b').textContent).toBe('bash:b')
    expect([...view.container.querySelectorAll('[data-chat-flow-key]')].map(row => ({
      key: row.getAttribute('data-chat-flow-key'),
      kind: row.getAttribute('data-chat-flow-kind'),
    }))).toEqual([
      { key: 'fixture:user:1', kind: 'user' },
      { key: 'fixture:turn-process:1', kind: 'turn-process' },
      { key: 'fixture:assistant:2', kind: 'assistant-step' },
      { key: 'fixture:tool:a', kind: 'tool-call' },
      { key: 'fixture:tool:b', kind: 'tool-call' },
    ])
    expect([...view.container.querySelectorAll('[data-chat-call-id]')].map(row => row.getAttribute('data-chat-call-id')))
      .toEqual(['a', 'b'])
    expect([...view.container.querySelectorAll('[data-chat-anchor-key]')].map(row => row.getAttribute('data-chat-anchor-key')))
      .toEqual([
        'fixture:user:1', 'fixture:turn-process:1', 'fixture:assistant:2',
        'fixture:tool:a', 'call:a', 'fixture:tool:b', 'call:b',
      ])
  })

  it('shows another member\'s waiting messages on the left under their name, and only the sender\'s own as changeable', () => {
    vi.stubGlobal('__AVN_AEVEN_READER__', { userId: 'ada' })
    const message = (id: string, placement: 'steering' | 'queued', text: string, sender?: { account: string; name: string }) => ({
      id: id as never, messageId: `${id}-message` as never, placement, content: [{ type: 'text' as const, text }], preview: text, text,
      ...sender === undefined ? {} : { sender },
    })
    const cas = { account: 'cas', name: 'Cas Test' }
    const h = makeHarness(
      { nodes: [assistant(1, 'working')] },
      {
        queue: [
          message('cas-queued', 'queued', 'tulips later', cas),
          message('ada-queued', 'queued', 'my later', { account: 'ada', name: 'Ada Test' }),
          message('cas-steer', 'steering', 'quick one', cas),
        ],
        running: true,
      },
    )
    const view = render(<h.ChatView {...h.props} />)

    const steer = view.getByText('quick one').closest('[data-pending-steering]') as HTMLElement
    expect(steer.getAttribute('data-sender')).toBe('other')
    expect(within(steer).getByText('Cas Test')).toBeDefined()
    const theirs = view.getByText('tulips later').closest('[data-queued]') as HTMLElement
    expect(theirs.getAttribute('data-sender')).toBe('other')
    expect(within(theirs).queryByRole('button', { name: '编辑排队消息' })).toBeNull()
    expect(within(theirs).queryByRole('button', { name: '删除排队消息' })).toBeNull()
    const mine = view.getByText('my later').closest('[data-queued]') as HTMLElement
    expect(mine.getAttribute('data-sender')).toBeNull()
    expect(within(mine).getByRole('button', { name: '编辑排队消息' })).toBeDefined()
  })

  it('takes a blocked member\'s words, and those no loaded row names a writer of, off the rail', () => {
    const marks = turnRailMarks([1, 2, 3].map(turn => ({ turn, seq: turn * 10, prompt: `words ${turn}`, response: '' })), new Set([2, 3]))
    expect(withoutBlockedWords(marks, new Set([3])).map(mark => mark.prompt)).toEqual(['', 'words 2', ''])
  })

  it('shows no words of a blocked member in the rail preview, and all of them where nobody is blocked', () => {
    vi.stubGlobal('__AVN_AEVEN_READER__', { userId: 'ada' })
    const snapshot = chatSnapshotFixture({
      nodes: [
        { ...userInTurn(1, 'sent by cas', 1), source: { kind: 'user', sender: { account: 'cas', name: 'Cas Test' } } } as unknown as ConversationNode,
        assistant(2, 'first response', 1),
        userInTurn(4, 'sent by me', 2),
        assistant(5, 'second response', 2),
      ],
      turnEnds: new Map([[1, 3], [2, 6]]),
    })
    const h = makeHarness({}, {}, snapshot)
    h.setOutline(turnOutline([{ turn: 1, seq: 1, prompt: 'sent by cas' }, { turn: 2, seq: 4, prompt: 'sent by me' }]))
    installIntersectionObserver()
    const view = render(<h.ChatView {...h.props} />)
    const preview = (message: number): string => {
      fireEvent.focus(view.getByRole('button', { name: `跳转到第 ${String(message)} 条消息` }))
      return view.getByRole('tooltip').textContent
    }
    expect(preview(1)).toContain('sent by cas')
    act(() => {
      publishSafetyActions({
        labels: { report: '', block: '', blocked: '', more: () => '' }, blocked: new Set(['cas']), report: () => {}, block: () => {},
      })
    })
    expect(preview(1)).not.toContain('sent by cas')
    expect(preview(2)).toContain('sent by me')
  })

  it('leaves out what a blocked member wrote, only while the iPhone and iPad app publishes who is blocked', () => {
    vi.stubGlobal('__AVN_AEVEN_READER__', { userId: 'ada' })
    const message = (id: string, placement: 'steering' | 'queued', account: string) => ({
      id: id as never, messageId: `${id}-message` as never, placement, content: [{ type: 'text' as const, text: id }], preview: id, text: id,
      sender: { account, name: account },
    })
    const h = makeHarness(
      {
        nodes: [
          { ...user(1, 'sent by cas'), source: { kind: 'user', sender: { account: 'cas', name: 'Cas Test' } } },
          { ...user(2, 'sent by eli'), source: { kind: 'user', sender: { account: 'eli', name: 'Eli Test' } } },
          assistant(3, 'the reply'),
        ],
      },
      { queue: [message('cas-queued', 'queued', 'cas'), message('cas-steer', 'steering', 'cas'), message('eli-queued', 'queued', 'eli')], running: true },
    )
    const view = render(<h.ChatView {...h.props} />)
    const theirs = ['sent by cas', 'cas-queued', 'cas-steer']
    for (const text of theirs) expect(view.getByText(text)).toBeDefined()

    act(() => {
      publishSafetyActions({
        labels: { report: '', block: '', blocked: '', more: () => '' }, blocked: new Set(['cas']), report: () => {}, block: () => {},
      })
    })
    for (const text of theirs) expect(view.queryByText(text)).toBeNull()
    for (const text of ['sent by eli', 'eli-queued', 'the reply']) expect(view.getByText(text)).toBeDefined()

    act(() => { publishSafetyActions(undefined) })
    for (const text of theirs) expect(view.getByText(text)).toBeDefined()
  })

  it('renders Host-pending steering at the flow tail and hands off to the durable node', () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    })
    const pending = {
      id: 'steer-occurrence' as never,
      messageId: 'steer-message' as never,
      placement: 'steering' as const,
      content: [{ type: 'text' as const, text: 'interrupt now' }],
      preview: 'interrupt now',
      text: 'interrupt now',
    }
    const queued = {
      id: 'queued-occurrence' as never,
      messageId: 'queued-message' as never,
      placement: 'queued' as const,
      content: [{ type: 'text' as const, text: 'later' }],
      preview: 'later',
      text: 'later',
    }
    const h = makeHarness(
      { nodes: [assistant(1, 'working')] },
      { queue: [queued, pending], running: true },
    )
    const view = render(<h.ChatView {...h.props} />)

    expect(view.getByText('interrupt now').closest('[data-pending-steering]')).not.toBeNull()
    expect(view.getByText('later').closest('[data-queued]')).not.toBeNull()
    const pendingBubble = view.getByText('interrupt now').closest('[data-pending-steering]')
    expect(pendingBubble).not.toBeNull()
    fireEvent.click(within(pendingBubble as HTMLElement).getByRole('button', { name: '复制' }))
    expect(writeText).toHaveBeenCalledWith('interrupt now')
    expect(within(pendingBubble as HTMLElement).queryByRole('button', { name: '在新对话中分支' })).toBeNull()
    expect(view.getByRole('status').compareDocumentPosition(view.getByText('interrupt now'))
      & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0)

    act(() => {
      h.setSession({ queue: [queued] })
      h.setChat({
        nodes: [
          assistant(1, 'working'),
          {
            kind: 'steering', messageId: pending.messageId,
            seq: 2, time: 2_000,
            content: [{ type: 'text', text: 'interrupt now' }], source: null,
          },
        ],
      })
    })
    expect(view.getAllByText('interrupt now')).toHaveLength(1)
    expect(view.container.querySelector('[data-pending-steering]')).toBeNull()
    // Only the durable steering bubble: the turn is still running, so its
    // assistant narration owns no footer yet, and a steering bubble never
    // carries a branch action.
    expect(view.getAllByRole('button', { name: '复制' })).toHaveLength(1)
    const durableBubble = view.getByText('interrupt now').closest('[class*="userRow"]') as HTMLElement
    expect(within(durableBubble).queryByRole('button', { name: '在新对话中分支' })).toBeNull()

    act(() => {
      h.setSession({ running: false })
      h.setChat({ turnEnds: new Map([[1, 3]]) })
    })
    // The Turn Tail belongs to the closed Turn, independently of a later
    // steering bubble's placement in the Chat list.
    const branchButtons = view.getAllByRole('button', { name: '在新对话中分支' })
    expect(branchButtons).toHaveLength(1)
    expect(branchButtons[0]!.getAttribute('aria-disabled')).toBeNull()
    fireEvent.click(branchButtons[0]!)
    expect(h.forkAt).toHaveBeenCalledWith(1)
  })

  it('keeps a later pending occurrence visible when it reuses a durable MessageId', () => {
    const pending = {
      id: 'steer-occurrence-later' as never,
      messageId: 'shared-steer-message' as never,
      placement: 'steering' as const,
      content: [{ type: 'text' as const, text: 'same steering' }],
      preview: 'same steering',
      text: 'same steering',
    }
    const h = makeHarness({
      nodes: [{
        kind: 'user', seq: 2, time: 2_000,
        content: pending.content, source: null,
      }],
    }, { queue: [pending], running: true })
    const view = render(<h.ChatView {...h.props} />)

    expect(view.getAllByText('same steering')).toHaveLength(2)
    expect(view.container.querySelectorAll('[data-pending-steering]')).toHaveLength(1)
  })

  it('renders local submission echoes at the flow tail and swaps atomically with the durable node', () => {
    const h = makeHarness(
      { nodes: [assistant(1, 'working')] },
      {
        pendingSubmissions: [
          {
            requestId: 'req-1' as never, placement: 'transcript',
            time: 5_000, text: '即发即显', images: [], files: [],
          },
        ],
      },
    )
    const view = render(<h.ChatView {...h.props} />)
    const bubble = view.getByText('即发即显').closest('[data-submission-echo]')
    expect(bubble).not.toBeNull()

    // The durable node arrives while the echo is STILL in the session
    // snapshot: the render-time rpcId dedupe keeps exactly one bubble.
    act(() => {
      h.setChat({
        nodes: [
          assistant(1, 'working'),
          {
            kind: 'user', seq: 2, time: 2_000,
            content: [{ type: 'text', text: '即发即显' }] as never,
            source: { kind: 'user', rpcId: 'req-1' },
          },
        ],
      })
    })
    expect(view.getAllByText('即发即显')).toHaveLength(1)
    expect(view.container.querySelector('[data-submission-echo]')).toBeNull()
    expect(view.getByText('即发即显').closest('[data-chat-flow-key]')?.contains(bubble)).toBe(true)

    // The delayed snapshot retirement changes nothing visible.
    act(() => { h.setSession({ pendingSubmissions: [] }) })
    expect(view.getAllByText('即发即显')).toHaveLength(1)
  })

  it('renders a local steer echo as pending steering until its durable row lands', () => {
    const h = makeHarness(
      { nodes: [assistant(1, 'working')] },
      {
        running: true,
        pendingSubmissions: [{
          requestId: 'req-steer' as never,
          placement: 'steering',
          time: 5_500,
          text: '带图纠偏',
          images: [{ previewUrl: 'blob:steer-preview', name: 'steer.png' }],
          files: [],
        }],
      },
    )
    const view = render(<h.ChatView {...h.props} />)
    const local = view.getByText('带图纠偏').closest('[data-submission-echo]')
    expect(local?.hasAttribute('data-pending-steering')).toBe(true)

    act(() => {
      h.setSession({
        queue: [{
          id: 'steer-occurrence' as never,
          messageId: 'steer-message' as never,
          placement: 'steering',
          rpcId: 'req-steer' as never,
          content: [{ type: 'text', text: '带图纠偏' }],
          preview: '带图纠偏',
          text: '带图纠偏',
        }],
      })
    })
    // The Host claiming the prompt into its queue does not draw a second
    // bubble: the echo stands in until the durable steering row is logged.
    expect(view.getAllByText('带图纠偏')).toHaveLength(1)
    const standing = view.container.querySelector('[data-submission-echo]')
    expect(standing?.hasAttribute('data-pending-steering')).toBe(true)
    expect(view.container.querySelector('[data-chat-flow-kind="steering"]')).toBeNull()

    act(() => {
      h.setChat({
        nodes: [
          assistant(1, 'working'),
          { ...steering(5, '带图纠偏', 1), source: { kind: 'user', rpcId: 'req-steer' } },
        ],
      })
    })
    // The durable row carries the same prompt identity, so it retires the echo
    // in the same render rather than leaving both on screen.
    expect(view.getAllByText('带图纠偏')).toHaveLength(1)
    expect(view.container.querySelector('[data-submission-echo]')).toBeNull()
    expect(view.container.querySelector('[data-chat-flow-kind="steering"]')).not.toBeNull()
  })

  it('shows no pending turn for a shared project\'s message that does not call Æven', () => {
    const member = (seq: number, text: string) => ({
      kind: 'user' as const, seq, time: seq * 1_000,
      content: [{ type: 'text', text }] as never,
      source: { kind: 'user', rpcId: `req-${seq}`, sender: { account: 'alice', name: 'Alice' } },
      group: true as const,
    })
    const h = makeHarness({ nodes: [member(1, 'Planting day is Saturday.')] })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.container.querySelector('[data-turn-pending]')).toBeNull()

    // While a message to the members is sending, no turn is pending either; a call to Æven is.
    act(() => {
      h.setSession({
        pendingSubmissions: [{ requestId: 'req-2' as never, placement: 'transcript', time: 2_000, text: 'Bring gloves.', images: [], files: [] }],
      })
    })
    expect(view.container.querySelector('[data-turn-pending]')).toBeNull()
    act(() => {
      h.setSession({
        pendingSubmissions: [{ requestId: 'req-3' as never, placement: 'transcript', time: 3_000, text: '@aeven what grows in shade?', images: [], files: [] }],
      })
    })
    expect(view.container.querySelector('[data-turn-pending]')).not.toBeNull()
  })

  it('shows a member\'s mention of another member as a mention once the chat\'s member names are read', () => {
    const message = {
      kind: 'user' as const, seq: 1, time: 1_000,
      content: [{ type: 'text', text: '@Cas Test can you bring cups?' }] as never,
      source: { kind: 'user', rpcId: 'req-1', sender: { account: 'alice', name: 'Ada' } },
      group: true as const,
    }
    const h = makeHarness({ nodes: [message] })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.container.querySelector('[data-ref-chip="file"]')?.textContent).toBe('Cas')
    act(() => { h.setMemberNames(['Ada', 'Cas Test']) })
    expect(view.container.querySelector('[data-ref-chip="file"]')).toBeNull()
    expect(view.container.querySelector('[data-ref-chip="member"]')?.textContent).toBe('@Cas Test')
  })

  it('renders a queued message in the Chat flow from its echo through Host admission', () => {
    const updateQueue = vi.fn().mockResolvedValue(undefined)
    const h = makeHarness(
      { nodes: [assistant(1, 'working')] },
      {
        running: true,
        pendingSubmissions: [
          {
            requestId: 'req-q' as never, placement: 'queued',
            time: 6_000, text: 'after this turn', images: [], files: [],
          },
        ],
      },
    )
    const view = render(<h.ChatView {...h.props} updateQueue={updateQueue} />)
    const echo = view.getByText('after this turn').closest('[data-queued]') as HTMLElement
    expect(echo.hasAttribute('data-submission-echo')).toBe(true)
    expect(within(echo).getByText('排队中')).toBeTruthy()
    expect(within(echo).queryByRole('button', { name: '删除排队消息' })).toBeNull()
    act(() => {
      h.setSession({
        queue: [{
          id: 'q-occurrence' as never,
          messageId: 'q-message' as never,
          placement: 'queued' as const,
          rpcId: 'req-q' as never,
          content: [{ type: 'text' as const, text: 'after this turn' }],
          preview: 'after this turn',
          text: 'after this turn',
        }],
      })
    })
    expect(view.getAllByText('after this turn')).toHaveLength(1)
    const row = view.getByText('after this turn').closest('[data-queued]') as HTMLElement
    expect(row.hasAttribute('data-submission-echo')).toBe(false)
    fireEvent.click(within(row).getByRole('button', { name: '立即发送' }))
    expect(updateQueue).toHaveBeenCalledWith('q-occurrence', { kind: 'steer' })
  })

  it('marks a queued prompt account sync sends again as sent again, keeping its queue actions', () => {
    const h = makeHarness(
      { nodes: [assistant(1, 'working')] },
      {
        running: true,
        queue: [{
          id: 'q-resent' as never,
          messageId: 'q-resent-message' as never,
          placement: 'queued' as const,
          rpcId: 'req-resent' as never,
          resent: true,
          content: [{ type: 'text' as const, text: 'the runbook is almost done' }],
          preview: 'the runbook is almost done',
          text: 'the runbook is almost done',
        }],
      },
    )
    const view = render(<h.ChatView {...h.props} />)
    const row = view.getByText('the runbook is almost done').closest('[data-queued]') as HTMLElement
    expect(within(row).getByText('再次发送')).toBeTruthy()
    expect(within(row).queryByText('排队中')).toBeNull()
    expect(within(row).getByRole('button', { name: '删除排队消息' })).toBeTruthy()
  })

  it('an image echo renders its previews through the message-image slot', () => {
    const h = makeHarness(
      { nodes: [] },
      {
        pendingSubmissions: [{
          requestId: 'req-img' as never,
          placement: 'transcript',
          time: 7_000,
          text: '',
          images: [
            { previewUrl: 'blob:echo-a', name: 'a.png', width: 4, height: 3 },
            { previewUrl: 'blob:echo-b' },
          ],
          files: [],
        }],
      },
    )
    const baseRenderSlot = h.props.renderSlot
    const renderSlot = ((key: string, owner: object, opts?: { fallback?: React.ReactNode }) => {
      if (key !== 'conversation.message.images') return baseRenderSlot(key as never, owner as never, opts as never)
      const images = (owner as { images: readonly unknown[] }).images
      return <div data-testid="echo-images" data-count={images.length} data-first={JSON.stringify(images[0])} />
    }) as unknown as ChatViewSlotProps['renderSlot']
    const view = render(<h.ChatView {...{ ...h.props, renderSlot }} />)
    const gallery = view.getByTestId('echo-images')
    expect(gallery.getAttribute('data-count')).toBe('2')
    expect(JSON.parse(gallery.getAttribute('data-first') ?? '{}')).toEqual({
      preview: { url: 'blob:echo-a', name: 'a.png', width: 4, height: 3 },
    })
  })

  it('animates only the latest unresolved model retry', () => {
    const retryNode = retry(2)
    const nextRetry = { ...retry(3), turn: 2, retry: 2 }
    const h = makeHarness({ nodes: [user(1, 'try'), retryNode] }, { running: true })
    const view = render(<h.ChatView {...h.props} />)
    const disclosure = view.container.querySelector('details') as HTMLDetailsElement
    // The retry row is Turn-process content, so it waits behind the control
    // until the reader opens it; its own state is what these cases read.
    const status = (): string => within(disclosure).getByRole('status', { hidden: true }).textContent ?? ''
    expect(disclosure.dataset.active).toBe('true')
    expect(status()).toBe('连接中断了，1 秒后自动重试')

    act(() => {
      h.setChat({ nodes: [user(1, 'try'), nextRetry] })
    })
    expect(within(disclosure).getAllByRole('status', { hidden: true })).toHaveLength(1)
    expect(view.container.querySelector('details')).toBe(disclosure)
    expect(status()).toBe('连接中断了，1 秒后自动重试')
    expect(within(disclosure).getByText('第 2 次尝试，共 2 次')).toBeTruthy()

    act(() => {
      h.setChat({
        nodes: [
          user(1, 'try'),
          { ...nextRetry, retryState: 'started' },
          skillContext(4, 'skill body', 1),
          assistant(5, 'done'),
        ],
      })
      h.setSession({ running: false })
    })
    expect(disclosure.dataset.active).toBeUndefined()
    expect(status()).toBe('连接短暂中断，已自动重试')

    act(() => {
      h.setChat({ nodes: [user(1, 'try'), { ...retry(6), retryState: 'cancelled' }] })
      h.setSession({ running: true })
    })
    const cancelledDisclosure = view.container.querySelector('details') as HTMLDetailsElement
    expect(cancelledDisclosure.dataset.active).toBeUndefined()
    expect(within(cancelledDisclosure).getByRole('status', { hidden: true }).textContent)
      .toContain('已停止重试')
  })

  it('renders a terminal turn failure as a plain-language dialog for its copy group', () => {
    const h = makeHarness({ nodes: [userInTurn(1, 'try', 1), turnError(2, 'AUTH')] })
    const view = render(<h.ChatView {...h.props} />)
    const dialog = view.getByRole('dialog', { name: '请重新登录' })
    expect(within(dialog).getByText('你的登录已过期。重新登录后再试一次。')).toBeTruthy()
    // Dismiss is always offered, Retry needs the turn's loaded prompt, and the
    // plan picker belongs to quota failures only.
    expect(within(dialog).getByRole('button', { name: '稍后再说' })).toBeTruthy()
    expect(within(dialog).getByRole('button', { name: '重试' })).toBeTruthy()
    expect(within(dialog).queryByRole('button', { name: '查看方案' })).toBeNull()
  })

  it.each<[string | undefined, string]>([
    ['QUOTA', '已达到你的方案额度'],
    ['CONTEXT_WINDOW_EXCEEDED', '这段对话太长了'],
    ['MESSAGE_COUNT_EXCEEDED', '这段对话太长了'],
    ['AUTH', '请重新登录'],
    ['MISSING_CREDENTIAL', '请重新登录'],
    ['INVALID_CREDENTIAL', '请重新登录'],
    ['RATE_LIMIT', 'Æven 现在有点忙'],
    ['RATE_LIMITED', 'Æven 现在有点忙'],
    ['CONCURRENCY_LIMITED', 'Æven 现在有点忙'],
    ['TRANSPORT', '无法连接到 Æven'],
    ['TIMEOUT', '无法连接到 Æven'],
    ['SERVER', '无法连接到 Æven'],
    ['PROVIDER_UNAVAILABLE', '无法连接到 Æven'],
    ['UNRECOGNIZED_CODE', '出了点问题'],
    [undefined, '出了点问题'],
  ])('groups the %s failure code under its plain-language copy', (code, title) => {
    const h = makeHarness({ nodes: [userInTurn(1, 'try', 1), turnError(2, code)] })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.getByRole('dialog', { name: title })).toBeTruthy()
  })

  it('retries the failed turn by continuing on top of it, without editing its prompt', async () => {
    const h = makeHarness({ nodes: [userInTurn(1, 'build the thing', 1), turnError(2, 'TRANSPORT')] })
    const editMessage = vi.fn(async () => {})
    const retryTurn = vi.fn(async () => {})
    const view = render(<h.ChatView {...h.props} editMessage={editMessage} retryTurn={retryTurn} />)

    fireEvent.click(within(view.getByRole('dialog')).getByRole('button', { name: '重试' }))

    await waitFor(() => { expect(retryTurn).toHaveBeenCalledOnce() })
    expect(editMessage).not.toHaveBeenCalled()
  })

  it('offers editing the reader\'s own message only once the Session has read what the reader may do', () => {
    const h = makeHarness({ nodes: [user(1, 'hello')] })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.queryAllByRole('button', { name: '编辑消息' })).not.toHaveLength(0)

    act(() => { h.set({ access: null }) })
    expect(view.queryAllByRole('button', { name: '编辑消息' })).toHaveLength(0)
    act(() => { h.set({ access: 'write' }) })
    expect(view.queryAllByRole('button', { name: '编辑消息' })).not.toHaveLength(0)
  })

  it('opens the plan picker from a quota failure and closes the dialog first', async () => {
    const h = makeHarness({ nodes: [userInTurn(1, 'try', 1), turnError(2, 'QUOTA')] })
    const openPlans = vi.fn()
    const view = render(<h.ChatView {...h.props} openPlans={openPlans} />)

    fireEvent.click(within(view.getByRole('dialog')).getByRole('button', { name: '查看方案' }))

    expect(openPlans).toHaveBeenCalledOnce()
    await waitFor(() => { expect(view.queryByRole('dialog')).toBeNull() })
  })

  it('dismisses the failure dialog', () => {
    const h = makeHarness({ nodes: [userInTurn(41, 'try', 1), turnError(42, 'AUTH')] })
    const view = render(<h.ChatView {...h.props} />)

    fireEvent.click(within(view.getByRole('dialog', { name: '请重新登录' }))
      .getByRole('button', { name: '稍后再说' }))

    expect(view.queryByRole('dialog')).toBeNull()
  })

  it('shows no failure dialog for a turn the conversation has moved past', () => {
    const h = makeHarness({
      nodes: [userInTurn(1, 'first', 1), turnError(2, 'AUTH'), userInTurn(3, 'second', 2)],
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.queryByRole('dialog')).toBeNull()
  })

  it('renders the max-tokens notice with localized guidance, distinct from turn errors', () => {
    const h = makeHarness({
      nodes: [user(1, 'try'), assistant(2, 'truncated'), turnMaxTokens(3)],
      turnEnds: new Map([[1, 4]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    const statuses = view.getAllByRole('status')
    expect(statuses.map(status => status.textContent)).toEqual([
      '已达到输出 token 上限回答被截断，已有输出保留在对话中。发送“继续”可让模型接着输出。',
    ])
    expect(view.queryByRole('dialog')).toBeNull()
  })

  it('shows assistant IconActions only on the last content message of each turn', () => {
    const h = makeHarness({
      nodes: [
        user(1, 'hi'),
        assistant(2, 'mid-turn text', 1, 1),
        toolResult(3, 'a'),
        assistant(4, 'final answer', 1, 2),
        user(5, 'next'),
        assistant(6, 'second turn', 2),
      ],
      turnEnds: new Map([[1, 4], [2, 6]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    // Branch renders only under assistant answers; user bubbles keep copy alone.
    expect(view.getAllByRole('button', { name: '复制' })).toHaveLength(4)
    const branchButtons = view.getAllByRole('button', { name: '在新对话中分支' })
    expect(branchButtons).toHaveLength(2)
    expect(branchButtons.map(button => button.getAttribute('aria-disabled'))).toEqual([null, null])
  })

  it('folds Think and Tool rows before the final answer without unmounting them', () => {
    const first = {
      ...assistant(2, 'earlier reply', 1, 1),
      blocks: [
        { kind: 'reasoning' as const, text: 'inspect the repository' },
        { kind: 'text' as const, text: 'earlier reply' },
      ],
    }
    const second = assistant(5, 'final answer', 1, 2)
    const h = makeHarness({
      nodes: [
        user(1, 'question'),
        first,
        toolResult(3, 'a'),
        toolResult(4, 'b', 'subagent'),
        second,
      ],
      turnTimings: new Map([[1, { startTime: 1_000, endTime: 5_000 }]]),
      turnEnds: new Map([[1, 6]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    const toggle = turnProcessControl(view.container)!
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(toggle.getAttribute('data-turn-process-tool-calls')).toBe('1')
    expect(toggle.getAttribute('data-turn-process-messages')).toBe('1')
    expect(toggle.getAttribute('data-turn-process-subagents')).toBe('1')
    const members = [...view.container.querySelectorAll<HTMLElement>('[data-turn-process-member]')]
    expect(members).toHaveLength(3)
    expect(members.map(member => member.getAttribute('hidden')))
      .toEqual(['until-found', 'until-found', 'until-found'])
    // The step's Think row mounts settled and collapsed, and the trace stays in
    // the DOM behind it.
    expect(members[0]?.querySelector('[data-variant="think"]')?.getAttribute('data-state')).toBe('ok')
    expect(members[0]?.textContent).toContain('inspect the repository')
    expect(members[1]?.textContent).toContain('bash:a')
    expect(members[2]?.textContent).toContain('subagent:b')
    expect(view.getByText('final answer')).toBeTruthy()

    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(members.map(member => member.getAttribute('hidden'))).toEqual([null, null, null])

    fireEvent.click(toggle)
    expect(members.map(member => member.getAttribute('hidden')))
      .toEqual(['until-found', 'until-found', 'until-found'])
    fireEvent(members[1]!, new Event('beforematch'))
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(members.map(member => member.getAttribute('hidden'))).toEqual([null, null, null])

    act(() => { h.set({ nodes: [user(1, 'question'), first] }) })
    expect(turnProcessControl(view.container)?.getAttribute('aria-expanded')).toBe('false')
    expect(members[0]?.getAttribute('hidden')).toBeNull()
    act(() => { h.set({
      nodes: [user(1, 'question'), first, toolResult(3, 'a'), toolResult(4, 'b', 'subagent'), second],
    }) })
    const renewedToggle = turnProcessControl(view.container)!
    expect(renewedToggle.getAttribute('aria-expanded')).toBe('true')
    expect(members[0]?.getAttribute('hidden')).toBeNull()
  })

  it('folds injected Context in place with the rest of the Turn process', () => {
    const h = makeHarness({
      nodes: [
        user(1, 'question'),
        reasoningAssistant(2, 'inspect the repository', 1, 1),
        skillContext(3, 'runtime policy changed', 1),
        toolResult(4, 'a'),
        assistant(5, 'final answer', 1, 2),
      ],
      turnEnds: new Map([[1, 6]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    const contextRow = view.container.querySelector<HTMLElement>('[data-chat-flow-kind="context"]')
    const members = [...view.container.querySelectorAll<HTMLElement>('[data-turn-process-member]')]

    expect(members).toHaveLength(3)
    expect(members.map(member => member.dataset.chatFlowKind)).toEqual(['assistant-step', 'context', 'tool-call'])
    expect(contextRow).not.toBeNull()
    expect(contextRow?.getAttribute('hidden')).toBe('until-found')
    fireEvent(contextRow!, new Event('beforematch'))
    expect(members.map(member => member.getAttribute('hidden'))).toEqual([null, null, null])
  })

  it('keeps the request System prompt out of the flow and outside Process through completion', () => {
    const builder = new ChatSnapshotBuilder()
    const initial = withSystemPrompt(chatSnapshotFixture({
      nodes: [userInTurn(2, 'question', 1), skillContext(3, 'runtime policy', 1)],
    }), builder)
    const h = makeHarness({ chat: initial }, { running: true })
    const view = render(<h.ChatView {...h.props} />)
    // The request's System prompt is projected for the transcript's own readers
    // but is not a flow row, so the flow starts at the User.
    expect([...initial.nodes.values()].some(candidate => candidate.kind === 'system-prompt')).toBe(true)
    expect(initial.order.some(key => initial.nodes.get(key)?.kind === 'system-prompt')).toBe(false)

    expect(renderedFlowKinds(view.container)).toEqual(['user', 'context'])
    const contextRow = view.container.querySelector<HTMLElement>('[data-chat-flow-kind="context"]')!
    expect(contextRow.getAttribute('hidden')).toBeNull()

    act(() => {
      h.set({
        chat: withSystemPrompt(chatSnapshotFixture({
          nodes: [
            userInTurn(2, 'question', 1),
            skillContext(3, 'runtime policy', 1),
            reasoningAssistant(4, 'inspect', 1, 1),
          ],
        }), builder),
        running: true,
      })
    })
    expect(renderedFlowKinds(view.container)).toEqual([
      'user', 'turn-process', 'context', 'assistant-step',
    ])
    expect(view.container.querySelector('[data-chat-flow-kind="system-prompt"]')).toBeNull()

    act(() => {
      h.set({
        chat: withSystemPrompt(chatSnapshotFixture({
          nodes: [
            userInTurn(2, 'question', 1),
            skillContext(3, 'runtime policy', 1),
            reasoningAssistant(4, 'inspect', 1, 1),
            assistant(6, 'final answer', 1, 2),
          ],
          turnEnds: new Map([[1, 7]]),
        }), builder),
        running: false,
      })
    })
    const toggle = turnProcessControl(view.container)!
    const members = [...view.container.querySelectorAll<HTMLElement>('[data-turn-process-member]')]
    expect(renderedFlowKinds(view.container)).toEqual([
      'user', 'turn-process', 'context', 'assistant-step', 'assistant-step', 'turn-tail',
    ])
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(members.map(member => member.dataset.chatFlowKind)).toEqual(['context', 'assistant-step'])
    expect(members.map(member => member.getAttribute('hidden'))).toEqual(['until-found', 'until-found'])

    fireEvent.click(toggle)
    expect(renderedFlowKinds(view.container)).toEqual([
      'user', 'turn-process', 'context', 'assistant-step', 'assistant-step', 'turn-tail',
    ])
    expect(members.map(member => member.getAttribute('hidden'))).toEqual([null, null])
  })

  it('folds Context behind the Turn control when every summary count is zero', () => {
    const h = makeHarness({
      nodes: [user(1, 'question'), skillContext(2, 'runtime policy', 1), assistant(3, 'final answer', 1, 1)],
      turnEnds: new Map([[1, 4]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    const toggle = turnProcessControl(view.container)!
    const contextRow = view.container.querySelector<HTMLElement>('[data-chat-flow-kind="context"]')

    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(toggle.getAttribute('data-turn-process-tool-calls')).toBe('0')
    expect(toggle.getAttribute('data-turn-process-messages')).toBe('0')
    expect(toggle.getAttribute('data-turn-process-subagents')).toBe('0')
    expect(contextRow?.getAttribute('hidden')).toBe('until-found')
    fireEvent.click(toggle)
    expect(contextRow?.getAttribute('hidden')).toBeNull()
  })

  it('keeps ordinary spacing when steering separates the process control from its answer', () => {
    const h = makeHarness({
      nodes: [
        user(1, 'question'),
        reasoningAssistant(2, 'inspect', 1, 1),
        steering(3, 'also mention safety', 1),
        assistant(4, 'final answer', 1, 2),
      ],
      turnEnds: new Map([[1, 5]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    const answer = view.container.querySelector<HTMLElement>('[data-chat-flow-kind="assistant-step"]:not([hidden])')

    expect(view.getByText('also mention safety')).toBeTruthy()
    expect(answer?.hasAttribute('data-turn-process-answer')).toBe(false)
  })

  it('keeps ordinary spacing when steering precedes the first process evidence', () => {
    const h = makeHarness({
      nodes: [
        steering(1, 'question', 1),
        steering(2, 'also mention safety', 1),
        reasoningAssistant(3, 'inspect', 1, 1),
        assistant(4, 'final answer', 1, 2),
      ],
      turnEnds: new Map([[1, 5]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    const answer = view.container.querySelector<HTMLElement>('[data-chat-flow-kind="assistant-step"]:not([hidden])')

    expect(view.getByText('also mention safety')).toBeTruthy()
    expect(answer?.hasAttribute('data-turn-process-answer')).toBe(false)
  })

  it('gives a live Turn its own running control, which folds its work but never its replies', () => {
    const process = assistant(2, 'inspect', 1, 1)
    const h = makeHarness({
      nodes: [user(1, 'question'), process, toolResult(3, 'a')],
      partial: { turn: 1, step: 2, blocks: [{ kind: 'text', text: 'streaming answer' }] },
      running: true,
    })
    const view = render(<h.ChatView {...h.props} />)
    // The Turn's header appears as soon as the Turn starts rather than at its
    // first token. Its work waits behind the control, but a reply-bearing step
    // stays visible: while the Turn runs, that step may be the answer itself.
    const live = turnProcessControl(view.container)!
    expect(live.getAttribute('aria-expanded')).toBe('false')
    const processRow = view.getByText('inspect').closest('[data-chat-flow-kind="assistant-step"]') as HTMLElement
    const toolRow = view.container.querySelector<HTMLElement>('[data-chat-flow-kind="tool-call"]')!
    expect(processRow.getAttribute('hidden')).toBeNull()
    expect(toolRow.getAttribute('hidden')).toBe('until-found')
    expect(view.getByText('streaming answer')).toBeTruthy()

    act(() => {
      h.set({
        nodes: [user(1, 'question'), process, toolResult(3, 'a'), assistant(4, 'settled answer', 1, 2)],
        partial: null,
        running: false,
        turnEnds: new Map([[1, 5]]),
      })
    })
    // turn/end names the answer, so the earlier step is process content now and
    // waits behind the same control the Turn already had.
    const toggle = turnProcessControl(view.container)!
    expect(toggle).toBe(live)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(processRow.getAttribute('hidden')).toBe('until-found')
    expect(toolRow.getAttribute('hidden')).toBe('until-found')
    expect(view.getByText('settled answer')).toBeTruthy()
  })

  it('switches completed Turns between the persisted Normal and Compact modes', () => {
    const process = assistant(2, 'inspect', 1, 1)
    const h = makeHarness({
      nodes: [user(1, 'question'), process, assistant(4, 'final answer', 1, 2)],
      turnEnds: new Map([[1, 5]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    const processRow = view.getByText('inspect').closest('[data-chat-flow-kind="assistant-step"]') as HTMLElement

    expect(turnProcessControl(view.container)?.getAttribute('aria-expanded')).toBe('false')
    expect(processRow.getAttribute('hidden')).toBe('until-found')

    act(() => { h.setTranscriptView('extended') })
    expect(turnProcessControl(view.container)).toBeNull()
    expect(processRow.getAttribute('hidden')).toBeNull()

    act(() => { h.setTranscriptView('normal') })
    expect(turnProcessControl(view.container)?.getAttribute('aria-expanded')).toBe('false')
    expect(processRow.getAttribute('hidden')).toBe('until-found')
  })

  it('folds final-step reasoning behind the Turn control', () => {
    const final = {
      ...assistant(3, 'final answer', 1, 1),
      blocks: [
        { kind: 'reasoning' as const, text: 'private analysis' },
        { kind: 'text' as const, text: 'final answer' },
      ],
    }
    const h = makeHarness({ nodes: [user(1, 'question'), final], turnEnds: new Map([[1, 4]]) })
    const view = render(<h.ChatView {...h.props} />)
    const toggle = turnProcessControl(view.container)!
    expect(toggle.getAttribute('aria-expanded')).toBe('false')

    // The step marks that a disclosure owns its trace, and the stylesheet withholds
    // the engine's own reasoning box. The reply beside it is never withheld: a run is
    // one engine source holding both, so withholding the run took the answer with it,
    // and a turn only reaches this state when it is foldable — which needs a tool
    // call, so the replies that vanished were the ones that did real work.
    const step = view.container.querySelector('[data-turn-process-inline]')
    expect(step).toBeTruthy()
    expect(view.getByText('final answer')).toBeTruthy()
    // The Think row still renders, collapsed: the wrapper, not the projection,
    // is what withholds it, so the source keeps the structure the incremental
    // render depends on.
    expect(step?.querySelector('[data-variant="think"]')?.hasAttribute('data-expanded')).toBe(false)

    fireEvent.click(toggle)
    expect(view.container.querySelector('[data-turn-process-inline]')).toBeNull()
    expect(view.container.textContent).toContain('private analysis')
  })

  it('opens an open Turn before its projection places a row, so nothing streams behind a dead control', () => {
    const h = makeHarness({
      nodes: [user(1, 'question'), assistant(3, 'answered so far', 1, 1)],
      turnTimings: new Map([[1, { startTime: 1_000 }]]),
      running: true,
    })
    const view = render(<h.ChatView {...h.props} />)
    const toggle = turnProcessControl(view.container)!

    // The Turn is open and its window holds no eligible process row yet: the
    // reader can already open the control instead of waiting for one to land,
    // and the row that will hold the trace stands in rather than an empty gap.
    expect(toggle.disabled).toBe(false)
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    const awaiting = view.container.querySelector('[data-turn-process-awaiting]')
    expect(awaiting).not.toBeNull()
    expect(awaiting?.querySelector('[data-variant="think"]')).not.toBeNull()

    act(() => {
      h.set({
        nodes: [
          user(1, 'question'),
          assistant(3, 'answered so far', 1, 1),
          reasoningAssistant(4, 'weighing the options', 1, 2),
        ],
      })
    })
    // Reasoning that arrives after the reader opened the control is revealed
    // without a second gesture, and the stand-in row gives way to it.
    expect(view.getByText('weighing the options').closest('[hidden]')).toBeNull()
    expect(view.container.querySelector('[data-turn-process-awaiting]')).toBeNull()
  })

  it('folds a completed Turn even while the reader is away from the tail', () => {
    const first = assistant(2, 'first answer', 1, 1)
    const h = makeHarness({ nodes: [user(1, 'question'), first], running: true })
    const view = render(<h.ChatView {...h.props} />)
    const scroller = view.container.querySelector('[class*="scroll"]') as HTMLDivElement
    Object.defineProperty(scroller, 'scrollHeight', { value: 1_000, writable: true })
    Object.defineProperty(scroller, 'clientHeight', { value: 300, writable: true })
    const firstRow = view.getByText('first answer').closest('[data-chat-flow-kind="assistant-step"]') as HTMLElement
    readerScroll(scroller, 100)

    act(() => { h.set({
      nodes: [user(1, 'question'), first, assistant(4, 'new answer', 1, 2)],
      turnEnds: new Map([[1, 5]]),
    }) })
    const toggle = turnProcessControl(view.container)!
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(firstRow.getAttribute('hidden')).toBe('until-found')
    expect(view.getByLabelText('回到底部')).toBeTruthy()
  })

  it('folds when the process controller first appears off-tail', () => {
    const question = user(1, 'question')
    const work = toolResult(2, 'a')
    const policy = skillContext(3, 'runtime policy', 1)
    const h = makeHarness({ nodes: [question, work, policy], running: true })
    const view = render(<h.ChatView {...h.props} />)
    const scroller = view.container.querySelector('[class*="scroll"]') as HTMLDivElement
    Object.defineProperty(scroller, 'scrollHeight', { value: 1_000, writable: true })
    Object.defineProperty(scroller, 'clientHeight', { value: 300, writable: true })
    const contextRow = view.container.querySelector<HTMLElement>('[data-chat-flow-kind="context"]')
    readerScroll(scroller, 100)

    act(() => { h.set({
      nodes: [question, work, policy, assistant(4, 'final answer', 1, 1)],
      running: false,
      turnEnds: new Map([[1, 5]]),
    }) })
    const toggle = turnProcessControl(view.container)!
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(contextRow?.getAttribute('hidden')).toBe('until-found')
    expect(view.getByLabelText('回到底部')).toBeTruthy()
  })

  it('keeps a focused process row visible when a live Turn completes', () => {
    const question = user(1, 'question')
    const work = toolResult(2, 'a')
    const policy = skillContext(3, 'runtime policy', 1)
    const h = makeHarness({ nodes: [question, work, policy], running: true })
    const view = render(<h.ChatView {...h.props} />)
    const contextToggle = view.getByRole('button', { name: /上下文注入/ })
    const contextRow = view.container.querySelector<HTMLElement>('[data-chat-flow-kind="context"]')
    contextToggle.focus()
    expect(document.activeElement).toBe(contextToggle)

    act(() => { h.set({
      nodes: [question, work, policy, assistant(4, 'final answer', 1, 1)],
      running: false,
      turnEnds: new Map([[1, 5]]),
    }) })
    const processToggle = turnProcessControl(view.container)!
    expect(processToggle.getAttribute('aria-expanded')).toBe('true')
    expect(contextRow?.getAttribute('hidden')).toBeNull()
    expect(document.activeElement).toBe(contextToggle)

    fireEvent.click(processToggle)
    expect(document.activeElement).toBe(processToggle)
    expect(processToggle.getAttribute('aria-expanded')).toBe('false')
    expect(contextRow?.getAttribute('hidden')).toBe('until-found')
  })

  it('keeps a foldable closed Turn fully visible while history is partial', () => {
    const h = makeHarness({
      nodes: [
        user(1, 'question'),
        skillContext(2, 'runtime policy', 1),
        assistant(3, 'working', 1, 1),
        assistant(4, 'final answer', 1, 2),
      ],
      turnEnds: new Map([[1, 5]]),
      hasMore: true,
    })
    const view = render(<h.ChatView {...h.props} />)
    const contextRow = view.container.querySelector<HTMLElement>('[data-chat-flow-kind="context"]')

    expect(turnProcessControl(view.container)).toBeNull()
    expect(contextRow?.getAttribute('hidden')).toBeNull()
    expect(contextRow?.hasAttribute('data-turn-process-member')).toBe(false)

    act(() => { h.set({ hasMore: false }) })
    const toggle = turnProcessControl(view.container)!
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(contextRow?.getAttribute('hidden')).toBe('until-found')
  })

  it('withholds process controls for partial history and folds final-page groups', () => {
    const h = makeHarness({
      nodes: [user(9, 'visible question'), assistant(10, 'visible answer', 2)],
      hasMore: true,
    })
    const view = render(<h.ChatView {...h.props} />)
    // A live Turn shows its running header whatever the window holds; what
    // partial history withholds is the closed Turn's foldable control.
    expect(turnProcessControl(view.container)?.getAttribute('aria-expanded')).toBe('false')

    act(() => {
      h.set({
        nodes: [
          user(1, 'older question'),
          assistant(2, 'older first answer', 1, 1),
          assistant(4, 'older final answer', 1, 2),
          user(9, 'visible question'),
          assistant(10, 'visible answer', 2),
        ],
        turnEnds: new Map([[1, 5]]),
        hasMore: false,
      })
    })

    const toggle = turnProcessControl(view.container)!
    const member = view.container.querySelector<HTMLElement>('[data-turn-process-member]')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(member?.getAttribute('hidden')).toBe('until-found')

    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(member?.getAttribute('hidden')).toBeNull()
  })

  it('refreshes process layout without reordering when the final page only changes Turn data', () => {
    const source = chatSnapshotFixture({
      nodes: [
        user(1, 'question'),
        skillContext(2, 'runtime policy', 1),
        assistant(3, 'working', 1, 1),
        assistant(4, 'final answer', 1, 2),
      ],
      turnEnds: new Map([[1, 5]]),
    })
    const process = source.nodes.values()
      .find((candidate): candidate is ChatNode<'turn-process'> => candidate.kind === 'turn-process')
    if (process === undefined
      || (process.location.kind !== 'turn' && process.location.kind !== 'step')
      || process.data.answerAnchorSeq === null) throw new Error('fixture lacks a completed Turn process')
    const turnData = process.location.turn.data as typeof process.location.turn.data & {
      set(key: 'turn-process', value: TurnProcessSpec): void
      publish(): void
    }
    const partialSpec = { ...process.data, processStartSeq: process.data.answerAnchorSeq }
    turnData.set('turn-process', partialSpec)
    const partialProcess = { ...process, data: partialSpec }
    const builder = new ChatSnapshotBuilder()
    const partial = builder.replace({
      nodes: source.nodes.values().map(node => node.key === process.key ? partialProcess : node),
      timeline: source.timeline,
    })
    const h = makeHarness({ chat: partial, hasMore: true })
    const view = render(<h.ChatView {...h.props} />)
    expect(turnProcessControl(view.container)).toBeNull()

    const beforeKeys = partial.locations.getTurn(1)
    const completeSpec = { ...partialSpec, processStartSeq: 2 }
    turnData.set('turn-process', completeSpec)
    const complete = builder.apply({
      upserts: [{ ...partialProcess, data: completeSpec }],
      timeline: source.timeline,
    })
    expect(complete.order).toBe(partial.order)
    expect(complete.nodes).toBe(partial.nodes)
    expect(complete.locations.getTurn(1)).not.toBe(beforeKeys)
    expect(complete.order.map(key => complete.nodes.get(key)?.kind)).toEqual([
      'user', 'turn-process', 'context', 'assistant-step', 'assistant-step', 'turn-tail',
    ])

    act(() => {
      turnData.publish()
      h.set({ chat: complete, hasMore: false })
    })
    expect(turnProcessControl(view.container)?.getAttribute('aria-expanded')).toBe('false')
  })

  it('keeps a manual expansion when the reader returns from another view', () => {
    const host = document.createElement('div')
    host.setAttribute('data-conversation-scroll', '')
    Object.defineProperty(host, 'scrollHeight', { value: 2_000, writable: true, configurable: true })
    Object.defineProperty(host, 'clientHeight', { value: 500, writable: true, configurable: true })
    Object.defineProperty(host, 'scrollTop', { value: 0, writable: true, configurable: true })
    document.body.appendChild(host)
    try {
      const first = assistant(2, 'first answer', 1, 1)
      const h = makeHarness({
        nodes: [user(1, 'question'), first, assistant(4, 'new answer', 1, 2)],
        turnEnds: new Map([[1, 5]]),
      })
      const view = render(<h.ChatView {...h.props} />, { container: host })
      fireEvent.click(turnProcessControl(view.container)!)
      expect(turnProcessControl(view.container)?.getAttribute('aria-expanded')).toBe('true')

      view.rerender(<div />)
      view.rerender(<h.ChatView {...h.props} />)
      expect(turnProcessControl(view.container)?.getAttribute('aria-expanded')).toBe('true')
    } finally {
      host.remove()
    }
  })

  it('withholds assistant IconActions while the turn is still running', () => {
    const h = makeHarness({
      runningCalls: [runningCall('a')],
      nodes: [
        user(1, 'first'),
        assistant(2, 'previous answer', 1),
        user(4, 'second'),
        assistant(5, 'mid-turn text', 2),
      ],
      // Boundary seqs follow the log: a turn/end is strictly after its own nodes.
      turnEnds: new Map([[1, 3]]),
    }, { running: true })
    const view = render(<h.ChatView {...h.props} />)
    // 2 user + the settled turn-1 tail, which keeps its seat while a later
    // turn runs; turn 2's narration stays chrome-free while its tool runs, so
    // the footer never appears and then moves.
    expect(view.getAllByRole('button', { name: '复制' })).toHaveLength(3)
    expect(view.getByText('mid-turn text')).toBeTruthy()
    // turn/end lands: the same node becomes the settled answer and takes the seat.
    act(() => {
      h.setSession({ running: false })
      h.setChat({ runningCalls: [], turnEnds: new Map([[1, 3], [2, 6]]) })
    })
    expect(view.getAllByRole('button', { name: '复制' })).toHaveLength(4)
  })

  it('the actions-owning assistant footer shows the turn run time', () => {
    const h = makeHarness({
      nodes: [
        user(1, 'hi'), // time 1_000
        assistant(2, 'mid-turn text', 1, 1),
        assistant(16, 'final answer', 1, 2),
        toolResult(18, 'trailing'),
      ],
      turnTimings: new Map([[1, { startTime: 1_000, endTime: 20_000 }]]),
      turnEnds: new Map([[1, 20]]),
    })
    h.setTranscriptView('extended')
    const view = render(<h.ChatView {...h.props} />)
    // The exact turn/end includes trailing tool activity after the final text.
    expect(view.container.querySelector('[data-turn-tail="1"]')?.textContent).toContain('用时 19秒')
  })

  it('the actions-owning assistant footer shows an hour-scale run time', () => {
    const h = makeHarness({
      nodes: [
        user(1, 'hi'),
        assistant(2, 'mid-turn text', 1, 1),
        assistant(16, 'final answer', 1, 2),
        toolResult(18, 'trailing'),
      ],
      turnTimings: new Map([[1, { startTime: 1_000, endTime: 3_904_000 }]]),
      turnEnds: new Map([[1, 20]]),
    })
    h.setTranscriptView('extended')
    const view = render(<h.ChatView {...h.props} />)
    expect(view.container.querySelector('[data-turn-tail="1"]')?.textContent)
      .toContain('用时 1小时05分03秒')
  })

  it('the settled footer exposes ttft, decode throughput, and usage as the details trigger', () => {
    const first: AssistantMessageNode = {
      kind: 'assistant', seq: 2, time: 2_000, turn: 1, step: 1, blocks: [{ kind: 'text', text: 'mid' }],
      timing: { stepStartTime: 1_000, firstTokenTime: 2_200, completedTime: 5_200 },
      usage: { outputTokens: 40 },
    }
    const second: AssistantMessageNode = {
      kind: 'assistant', seq: 16, time: 16_000, turn: 1, step: 2, blocks: [{ kind: 'text', text: 'final' }],
      timing: { stepStartTime: 10_000, firstTokenTime: 10_200, completedTime: 12_200 },
      usage: { outputTokens: 60 },
    }
    const h = makeHarness({
      nodes: [user(1, 'hi'), first, second],
      turnTimings: new Map([[1, { startTime: 1_000, endTime: 20_000 }]]),
      turnEnds: new Map([[1, 20]]),
      turnUsages: new Map([[1, {
        uncachedInputTokens: 5_060,
        cacheReadTokens: 4_940,
        outputTokens: 100,
        totalTokens: 10_100,
      }]]),
    })
    // The per-Turn timing and usage chrome belongs to the Extended transcript.
    h.setTranscriptView('extended')
    const view = render(<h.ChatView {...h.props} />)
    // The usage pill carries the compact total; cache hit stays dialog-only.
    const trigger = view.getByRole('button', { name: /用量 10\.1K tok/ })
    expect(trigger.textContent).toBe('用量 10.1K tok')
    expect(view.queryByRole('dialog')).toBeNull()
    fireEvent.click(trigger)
    const dialog = view.getByRole('dialog')
    expect(dialog.getAttribute('aria-label')).toBe('本轮用量')
    expect(dialog.firstChild?.textContent).toBe('本轮用量10,100 tok')
    expect(dialog.textContent).toContain('缓存命中49.4%')
    expect(dialog.textContent).toContain('未缓存输入5,060 tok')
    fireEvent.keyDown(document, { key: 'Escape' })
    // The time pill carries the run time; first-step ttft (1.2s) and 100
    // tokens over 5s of decode move into its dialog.
    const timeTrigger = view.getByRole('button', { name: /用时 19秒/ })
    expect(timeTrigger.textContent).toBe('用时 19秒')
    expect(view.queryByText(/速度 20 tok\/s|首 token/)).toBeNull()
    fireEvent.click(timeTrigger)
    const timeDialog = view.getByRole('dialog')
    expect(timeDialog.getAttribute('aria-label')).toBe('本轮用时和速度')
    expect(timeDialog.textContent).toContain('本轮总用时19秒')
    expect(timeDialog.textContent).toContain('输出速度（TPS）20 tok/s')
    expect(timeDialog.textContent).toContain('首 token 用时（TTFT）1.2秒')
  })

  it('withholds the usage-details trigger when turn usage is outside the window', () => {
    const settled: AssistantMessageNode = {
      kind: 'assistant', seq: 2, time: 2_000, turn: 1, step: 1, blocks: [{ kind: 'text', text: 'answer' }],
      timing: { stepStartTime: 1_000, firstTokenTime: 2_200, completedTime: 5_200 },
      usage: { outputTokens: 40 },
    }
    const h = makeHarness({
      nodes: [user(1, 'hi'), settled],
      turnTimings: new Map([[1, { startTime: 1_000, endTime: 20_000 }]]),
      turnEnds: new Map([[1, 20]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    // Timing facts keep their pill, but with no usage in the window there is
    // no usage pill to click.
    expect(view.getByRole('button', { name: /用时/ })).toBeTruthy()
    expect(view.queryByRole('button', { name: /用量/ })).toBeNull()
  })

  it('withholds ttft and throughput while the turn is still running', () => {
    const settled: AssistantMessageNode = {
      kind: 'assistant', seq: 2, time: 2_000, turn: 1, step: 1, blocks: [{ kind: 'text', text: 'answer' }],
      timing: { stepStartTime: 1_000, firstTokenTime: 1_500, completedTime: 2_000 },
      usage: { outputTokens: 10 },
    }
    const h = makeHarness({
      nodes: [user(1, 'hi'), settled],
      turnTimings: new Map([[1, { startTime: 1_000 }]]),
      turnEnds: new Map(),
    }, { running: true })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.queryByText(/首 token|tok\/s/)).toBeNull()
  })

  it('keeps only the latest turn tail actions permanently visible', () => {
    const h = makeHarness({
      nodes: [
        user(1, 'hi'),
        assistant(2, 'answer'),
        user(4, 'again'),
        assistant(5, 'later answer', 2),
      ],
      turnTimings: new Map([
        [1, { startTime: 1_000, endTime: 2_000 }],
        [2, { startTime: 4_000, endTime: 5_000 }],
      ]),
      turnEnds: new Map([[1, 3], [2, 6]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    const tails = view.container.querySelectorAll('[data-turn-tail]')
    expect(new Map([...tails].map(tail => [
      tail.getAttribute('data-turn-tail'), tail.getAttribute('data-actions-reveal'),
    ]))).toEqual(new Map([['1', 'hover'], ['2', 'always']]))
    expect(view.container.querySelectorAll('[data-chat-flow-kind="user"]')).toHaveLength(2)
  })

  it('the run-time label is withheld when the turn start is outside the window', () => {
    const h = makeHarness({
      nodes: [assistant(16, 'tail without trigger')],
      turnEnds: new Map([[1, 16]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.queryByText(/用时/)).toBeNull()
  })

  it('enables fork only on the finalized assistant at the completed transcript tail', () => {
    const h = makeHarness({
      nodes: [user(1, 'question'), assistant(2, 'answer')],
      turnEnds: new Map([[1, 3]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    // The user bubble offers no branch; the settled answer's is live.
    const buttons = view.getAllByRole('button', { name: '在新对话中分支' })
    expect(buttons).toHaveLength(1)
    expect(buttons[0]!.getAttribute('aria-disabled')).toBeNull()
    fireEvent.click(buttons[0]!)
    expect(h.forkAt.mock.calls).toEqual([[2]])
  })

  it('disables fork when the indexed Turn has a later steering Node', () => {
    const base = chatSnapshotFixture({
      nodes: [user(1, 'question'), assistant(2, 'answer')],
      turnEnds: new Map([[1, 4]]),
    })
    const chat = {
      ...base,
      locations: {
        getTurn: (turn: number) => turn === 1
          ? [...base.locations.getTurn(turn), 'fixture:steering:later']
          : base.locations.getTurn(turn),
        getStep: (turn: number, step: number) => base.locations.getStep(turn, step),
      },
    }
    const h = makeHarness({}, {}, chat)
    const view = render(<h.ChatView {...h.props} />)
    const branch = view.getByRole('button', { name: '在新对话中分支' })
    expect(branch.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(branch)
    expect(h.forkAt).not.toHaveBeenCalled()
  })

  it('keeps final content actions but disables branch when Tool and interrupted Think follow it', () => {
    const interruptedThink: AssistantMessageNode = {
      kind: 'assistant', seq: 4.1, time: 4_100, turn: 1, step: 2,
      blocks: [{ kind: 'reasoning', text: 'bad path' }], interrupted: true,
    }
    const h = makeHarness({
      nodes: [user(1, 'question'), assistant(2, 'answer'), toolResult(3, 'a'), interruptedThink],
      turnEnds: new Map([[1, 5]]),
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.getAllByRole('button', { name: '复制' })).toHaveLength(2)
    const buttons = view.getAllByRole('button', { name: '在新对话中分支' })
    expect(buttons).toHaveLength(1)
    expect(buttons[0]!.getAttribute('aria-disabled')).toBe('true')
    fireEvent.click(buttons[0]!)
    expect(h.forkAt).not.toHaveBeenCalled()
  })

  it('renders assistant Markdown across history, streaming, final, and interrupted states while user text stays literal', () => {
    const markdown = '# Rendered\n\n- **one**\n- `two`'
    const h = makeHarness({ nodes: [user(1, markdown), assistant(2, markdown)] })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.container.querySelectorAll('h1')).toHaveLength(1)
    const literal = view.getByText((_content, element) => (
      element?.tagName === 'SPAN' && element.childElementCount === 0 && element.textContent === markdown
    ))
    expect(literal.querySelector('h1')).toBeNull()

    act(() => {
      h.setChat({ partial: { turn: 2, step: 1, blocks: [{ kind: 'text', text: markdown }] } })
    })
    expect(view.container.querySelectorAll('h1')).toHaveLength(2)
    expect(view.container.querySelector('[data-streaming="true"] h1')?.textContent).toBe('Rendered')

    act(() => {
      h.setChat({
        nodes: [user(1, markdown), assistant(2, markdown), assistant(3, markdown)],
        partial: null,
      })
    })
    expect(view.container.querySelectorAll('h1')).toHaveLength(2)
    expect(view.container.querySelector('[data-streaming="true"]')).toBeNull()

    act(() => {
      h.setChat({
        nodes: [
          user(1, markdown),
          assistant(2, markdown, 1, 1),
          { ...assistant(3, markdown, 1, 2), interrupted: true },
        ],
      })
    })
    expect(view.getAllByText('已停止')).toHaveLength(2)
    expect(view.container.querySelectorAll('h1')).toHaveLength(2)
  })

  it('streaming partial frames update the tail without replacing a sibling Tool row', () => {
    const h = makeHarness({
      nodes: [user(1, 'q'), assistant(2, 'old answer'), toolResult(3, 'a')],
    })
    const view = render(<h.ChatView {...h.props} />)
    const tool = view.getByTestId('tool-seat-a')
    const beforeHtml = tool.innerHTML
    act(() => {
      h.setChat({ partial: { turn: 2, step: 1, blocks: [{ kind: 'text', text: 'streaming…' }] } })
    })
    act(() => {
      h.setChat({ partial: { turn: 2, step: 1, blocks: [{ kind: 'text', text: 'streaming… more' }] } })
    })
    expect(view.container.querySelector('[data-streaming="true"]')?.textContent).toContain('streaming… more')
    expect(view.getByTestId('tool-seat-a')).toBe(tool)
    expect(tool.innerHTML).toBe(beforeHtml)
  })

  it('streaming frames after the first leave neighbor tool rows unrendered', () => {
    const h = makeHarness({
      nodes: [user(1, 'q'), assistant(2, 'old'), toolResult(3, 'a')],
    })
    // Count renderSlot invocations: the memo boundary holds when CallRow does
    // not re-render, so the row's renderSlot call count freezes during chunks.
    let rowRenders = 0
    h.setNodeRenderer(((key: string, owner: object) => {
      if (key !== 'conversation.chat.node'
        || (owner as RoutedChatNodeOwner).node.kind !== 'tool-call') return null
      rowRenders += 1
      return <div data-testid="counting-row" />
    }) as React.ComponentProps<typeof ChatNodeSeat>['renderSlot'])
    const view = render(<h.ChatView {...h.props} />)
    expect(view.getByTestId('counting-row')).toBeTruthy()
    // The first frame settles the Turn-process presentation this row takes part
    // in, so it reaches the row once; the frames after it must not.
    act(() => {
      h.setChat({ partial: { turn: 2, step: 1, blocks: [{ kind: 'text', text: 'chunk1' }] } })
    })
    const afterPresentation = rowRenders
    act(() => {
      h.setChat({ partial: { turn: 2, step: 1, blocks: [{ kind: 'text', text: 'chunk1 chunk2' }] } })
    })
    act(() => {
      h.setChat({ partial: { turn: 2, step: 1, blocks: [{ kind: 'text', text: 'chunk1 chunk2 chunk3' }] } })
    })
    expect(rowRenders).toBe(afterPresentation)
  })

  it('updates the selected call id handed to the Tool seat', () => {
    const h = makeHarness({ nodes: [toolResult(3, 'a')] })
    render(<h.ChatView {...h.props} />)
    expect(h.toolOwners.at(-1)?.selectedCallId).toBeUndefined()
    act(() => { h.setSelection({ turnSeq: 3, callId: 'a', toolName: 'bash' }) })
    expect(h.toolOwners.at(-1)?.selectedCallId).toBe('a')
  })

  it('hands running calls to a live Tool group', () => {
    const h = makeHarness({ runningCalls: [runningCall('r1')] }, { running: true })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.getByTestId('tool-seat-r1')).toBeTruthy()
    expect(h.toolOwners[0]?.block).toMatchObject({ callId: 'r1', argsRaw: '{"command":"cmd-r1"}' })
    expect(view.getByRole('status').textContent).toBe('深度求索中...')
  })

  it('keeps the Tool renderer mounted when a running call settles into log order', () => {
    const mounted = vi.fn()
    const unmounted = vi.fn()
    function StatefulToolNode({ node }: { readonly node: ChatNode<'tool-call'> }) {
      useEffect(() => {
        mounted()
        return () => { unmounted() }
      }, [])
      const root = node.data.root
      return (
        <div data-testid="stateful-tool" data-state={'kind' in root ? 'settled' : 'running'}>
          {root.callId}
        </div>
      )
    }

    const h = makeHarness({
      nodes: [user(1, 'q'), assistant(4, 'later')],
      runningCalls: [runningCall('r1')],
    }, { running: true })
    h.props.renderSlot = ((key: string, owner: object, opts?: { fallback?: React.ReactNode }) => {
      const routed = owner as RoutedChatNodeOwner
      return key === 'conversation.chat.node' && routed.node.kind === 'tool-call'
        ? <StatefulToolNode node={routed.node} />
        : opts?.fallback ?? null
    }) as React.ComponentProps<typeof ChatNodeSeat>['renderSlot']
    const view = render(<h.ChatView {...h.props} />)
    const tool = view.getByTestId('stateful-tool')
    const row = view.container.querySelector('[data-chat-flow-key="fixture:tool:r1"]')
    expect(tool.dataset.state).toBe('running')
    expect(mounted).toHaveBeenCalledTimes(1)

    act(() => {
      h.setChat({
        nodes: [user(1, 'q'), toolResult(3, 'r1'), assistant(4, 'later')],
        runningCalls: [],
      })
      h.setSession({ running: false })
    })

    expect(view.getByTestId('stateful-tool')).toBe(tool)
    expect(view.container.querySelector('[data-chat-flow-key="fixture:tool:r1"]')).toBe(row)
    expect(tool.dataset.state).toBe('settled')
    expect(mounted).toHaveBeenCalledTimes(1)
    expect(unmounted).not.toHaveBeenCalled()
  })

  it('the running clock uses turn/start, ignores steering, and stays out of the live region', () => {
    const startTime = Date.now() - 125_000
    const trigger: UserMessageNode = { ...user(1, 'go'), time: startTime + 1 }
    const h = makeHarness(
      { nodes: [trigger, assistant(2, 'working', 1, 1)], turnTimings: new Map([[1, { startTime }]]) },
      { running: true },
    )
    const view = render(<h.ChatView {...h.props} />)
    const header = turnProcessControl(view.container)!
    // Freshly mounted (as after a reload) yet already past the 15s gate: the
    // clock reads the Turn's start, not this browser's render time.
    expect(header.textContent).toMatch(/深度求索中，用时 2分0\d秒/)
    // The clock is chrome: the live region announces the label alone.
    const status = within(header).getByRole('status')
    expect(status.textContent).toBe('深度求索中...')
    expect(status.getAttribute('aria-live')).toBe('polite')
    act(() => {
      h.setSession({ queue: [{
        id: 'steering-occurrence' as never,
        messageId: 'steering-message' as never,
        placement: 'steering',
        content: [{ type: 'text', text: 'also' }],
        preview: 'also',
        text: 'also',
      }] })
    })
    expect(header.textContent).toMatch(/深度求索中，用时 2分0\d秒/)
  })

  it('the running clock reads hours once the turn passes an hour', () => {
    const startTime = Date.now() - 3_903_000
    const trigger: UserMessageNode = { ...user(1, 'go'), time: startTime + 1 }
    const h = makeHarness(
      { nodes: [trigger, assistant(2, 'working', 1, 1)], turnTimings: new Map([[1, { startTime }]]) },
      { running: true },
    )
    const view = render(<h.ChatView {...h.props} />)
    expect(turnProcessControl(view.container)?.textContent).toMatch(/深度求索中，用时 1小时05分0\d秒/)
  })

  it('hands each ordered root call to the keyed business-node slot', () => {
    const block = toolResult(3, 'a')
    const h = makeHarness({ nodes: [block] })
    const calls: { key: string; owner: object; entryKey?: string }[] = []
    h.setNodeRenderer(((key: string, owner: object, opts?: { entryKey?: string; fallback?: React.ReactNode }) => {
      calls.push({ key, owner, ...(opts?.entryKey !== undefined ? { entryKey: opts.entryKey } : {}) })
      return opts?.fallback ?? null
    }) as React.ComponentProps<typeof ChatNodeSeat>['renderSlot'])
    render(<h.ChatView {...h.props} />)
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({
      key: 'conversation.chat.node',
      owner: { node: { kind: 'tool-call' }, selectedCallId: undefined },
      entryKey: 'tool-call',
    })
    const owner = calls[0]?.owner as RoutedChatNodeOwner
    expect((owner.node.data as { readonly root: ToolCallBlock }).root).toBe(block)
    expect(owner.openFile).not.toBe(h.openFile)
    owner.openFile('src/a.ts')
    expect(h.openFile).toHaveBeenCalledWith('src/a.ts')
  })

  it('shows a Host open refusal with the reason and retries the same path', async () => {
    const openFile = vi.fn<(path: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error('xdg-open is not available'))
      .mockResolvedValueOnce(undefined)
    const h = makeHarness({ nodes: [toolResult(3, 'a')] })
    h.props.openFile = openFile
    render(<h.ChatView {...h.props} />)
    await act(async () => { h.toolOwners[0]!.openFile('src/a.ts') })
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: '无法打开文件' })).toBeTruthy()
    })
    expect(screen.getByRole('dialog', { name: '无法打开文件' }).textContent).toContain('xdg-open is not available')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '重试' })) })
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull()
    })
    expect(openFile).toHaveBeenCalledTimes(2)
    expect(openFile).toHaveBeenNthCalledWith(1, 'src/a.ts')
    expect(openFile).toHaveBeenNthCalledWith(2, 'src/a.ts')
  })

  it('keeps a non-Error Host refusal visible and dismisses it on cancel', async () => {
    const openFile = vi.fn<(path: string) => Promise<void>>()
      .mockRejectedValueOnce('permission denied')
    const h = makeHarness({ nodes: [toolResult(3, 'a')] })
    h.props.openFile = openFile
    render(<h.ChatView {...h.props} />)
    await act(async () => { h.toolOwners[0]!.openFile('notes.md') })
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: '无法打开文件' }).textContent).toContain('permission denied')
    })
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(openFile).toHaveBeenCalledTimes(1)
  })

  it('substitutes the unknown-open copy when the Host refusal has no text', async () => {
    const openFile = vi.fn<(path: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error(''))
    const h = makeHarness({ nodes: [toolResult(3, 'a')] })
    h.props.openFile = openFile
    render(<h.ChatView {...h.props} />)
    await act(async () => { h.toolOwners[0]!.openFile('empty.ts') })
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: '无法打开文件' }).textContent).toContain('无法打开此文件')
    })
  })

  it('names a workspace-folder Host refusal as a folder', async () => {
    const openFile = vi.fn<(path: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error(''))
    const h = makeHarness({ nodes: [toolResult(3, 'a')] })
    h.props.openFile = openFile
    render(<h.ChatView {...h.props} />)
    await act(async () => { h.toolOwners[0]!.openFile('.') })
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: '无法打开文件夹' }).textContent).toContain('无法打开此文件夹')
    })
  })

  it('words a path missing on this Host for the reader and offers its folder instead of a retry (#761)', async () => {
    const openFile = vi.fn<(path: string) => Promise<void>>()
      .mockRejectedValueOnce(new MissingFileError('/Users/elizabethtrejo/.aeven/chats/Rainbow_High_Set_of_6_Dolls.jpg'))
      .mockResolvedValueOnce(undefined)
    const h = makeHarness({ nodes: [toolResult(3, 'a')] })
    h.props.openFile = openFile
    render(<h.ChatView {...h.props} />)
    await act(async () => { h.toolOwners[0]!.openFile('Rainbow_High_Set_of_6_Dolls.jpg') })
    const dialog = await waitFor(() => screen.getByRole('dialog', { name: '无法打开文件' }))
    // The reader sees the file and the folder, never the opener's command line.
    expect(dialog.textContent).toContain('/Users/elizabethtrejo/.aeven/chats')
    expect(dialog.textContent).toContain('Rainbow_High_Set_of_6_Dolls.jpg')
    expect(dialog.textContent).not.toContain('Command failed')
    expect(dialog.textContent).not.toContain('path open failed')
    expect(screen.queryByRole('button', { name: '重试' })).toBeNull()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '打开文件夹' })) })
    expect(openFile).toHaveBeenNthCalledWith(2, '.')
  })

  it('hands a missing path to the caller that holds a stored copy, without the dialog (#761)', async () => {
    const openFile = vi.fn<(path: string) => Promise<void>>()
      .mockRejectedValueOnce(new MissingFileError('/w/report.pdf'))
    const onMissing = vi.fn()
    const h = makeHarness({ nodes: [toolResult(3, 'a')] })
    h.props.openFile = openFile
    render(<h.ChatView {...h.props} />)
    await act(async () => { h.toolOwners[0]!.openFile('report.pdf', onMissing) })
    await waitFor(() => { expect(onMissing).toHaveBeenCalledOnce() })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('ignores a Host refusal that settles after the dialog is dismissed', async () => {
    let rejectRetry!: (error: unknown) => void
    const openFile = vi.fn<(path: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error('first refusal'))
      .mockImplementationOnce(() => new Promise<void>((_resolve, reject) => {
        rejectRetry = reject
      }))
    const h = makeHarness({ nodes: [toolResult(3, 'a')] })
    h.props.openFile = openFile
    render(<h.ChatView {...h.props} />)
    await act(async () => { h.toolOwners[0]!.openFile('src/a.ts') })
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: '无法打开文件' }).textContent).toContain('first refusal')
    })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '重试' })) })
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    await act(async () => { rejectRetry(new Error('late refusal')) })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('ignores a Host open that succeeds after the dialog is dismissed', async () => {
    let resolveRetry!: () => void
    const openFile = vi.fn<(path: string) => Promise<void>>()
      .mockRejectedValueOnce(new Error('first refusal'))
      .mockImplementationOnce(() => new Promise<void>((resolve) => {
        resolveRetry = () => { resolve() }
      }))
    const h = makeHarness({ nodes: [toolResult(3, 'a')] })
    h.props.openFile = openFile
    render(<h.ChatView {...h.props} />)
    await act(async () => { h.toolOwners[0]!.openFile('src/a.ts') })
    await waitFor(() => {
      expect(screen.getByRole('dialog', { name: '无法打开文件' }).textContent).toContain('first refusal')
    })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '重试' })) })
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    await act(async () => { resolveRetry() })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('prepend preserves a semantic row; a trailing user node force-scrolls', () => {
    const h = makeHarness(
      { nodes: [user(5, 'later'), assistant(6, 'a')] },
      { hasMore: true },
    )
    const view = render(<h.ChatView {...h.props} />)
    const scroller = view.container.querySelector('[class*="scroll"]') as HTMLDivElement
    // jsdom has no layout: fake the metrics the anchor math reads.
    Object.defineProperty(scroller, 'scrollHeight', { value: 1000, writable: true })
    Object.defineProperty(scroller, 'clientHeight', { value: 400, writable: true })
    const anchored = view.container.querySelector('[data-chat-flow-key="fixture:user:5"]') as HTMLDivElement
    let anchoredTop = 100
    vi.spyOn(anchored, 'getBoundingClientRect').mockImplementation(
      () => ({ top: anchoredTop, bottom: anchoredTop + 40 } as DOMRect),
    )
    // Scrolling into the prefetch margin arms the paging anchor; an older
    // page (head seq decreases) then arrives against it.
    readerScroll(scroller, 80)
    Object.defineProperty(scroller, 'scrollHeight', { value: 1600, writable: true })
    anchoredTop = 700
    act(() => {
      h.setChat({ nodes: [user(1, 'old'), assistant(2, 'b'), user(5, 'later'), assistant(6, 'a')] })
    })
    expect(scroller.scrollTop).toBe(680) // reader offset 80 + the anchored row's 600px shift
    // A new trailing user bubble (own words) force-scrolls to the bottom.
    act(() => {
      h.setChat({
        nodes: [user(1, 'old'), assistant(2, 'b'), user(5, 'later'), assistant(6, 'a'), user(9, 'mine')],
      })
    })
    expect(scroller.scrollTop).toBe(1600)
  })

  it('back-to-bottom cancels an in-flight paging anchor', () => {
    const h = makeHarness({ nodes: [user(9, 'late')] }, { hasMore: true })
    const view = render(<h.ChatView {...h.props} />)
    const scroller = view.container.querySelector('[class*="scroll"]') as HTMLDivElement
    Object.defineProperty(scroller, 'scrollHeight', { value: 800, writable: true })
    Object.defineProperty(scroller, 'clientHeight', { value: 200, writable: true })
    readerScroll(scroller, 50)
    fireEvent.click(view.getByLabelText('回到底部'))
    Object.defineProperty(scroller, 'scrollHeight', { value: 1_300, writable: true })
    act(() => { h.setChat({ nodes: [assistant(2, 'older'), user(9, 'late')] }) })
    expect(scroller.scrollTop).toBe(1_300)
    expect(h.chatScroll.read()).toBeNull()
  })

  it('scrolling away disables follow and shows the back-to-bottom button; clicking returns', () => {
    const h = makeHarness({ nodes: [user(1, 'q'), assistant(2, 'a')] })
    const view = render(<h.ChatView {...h.props} />)
    const scroller = view.container.querySelector('[class*="scroll"]') as HTMLDivElement
    Object.defineProperty(scroller, 'scrollHeight', { value: 1000, writable: true })
    Object.defineProperty(scroller, 'clientHeight', { value: 300, writable: true })
    readerScroll(scroller, 100) // far from bottom
    const backButton = view.getByLabelText('回到底部')
    expect(backButton).toBeTruthy()
    // Streaming growth must NOT drag a scrolled-away reader down.
    act(() => {
      h.setChat({ partial: { turn: 1, step: 1, blocks: [{ kind: 'text', text: 'grow' }] } })
    })
    expect(scroller.scrollTop).toBe(100)
    fireEvent.click(backButton)
    // The control scrolls to the floor it computes (scrollHeight − clientHeight)
    // rather than writing scrollHeight and letting the browser clamp it: jsdom
    // does not clamp, so the computed destination is what the element records.
    expect(scroller.scrollTop).toBe(scroller.scrollHeight - scroller.clientHeight)
    // At the bottom again: follow re-arms and the button fades out. It stays
    // mounted so the fade has a state to animate from, so the assertion is the
    // hidden class rather than the element's absence.
    expect(view.getByLabelText('回到底部').className).not.toContain('toBottomVisible')
  })

  it('keeps following when a stream-finalization shrink clamp delivers its scroll', () => {
    const h = makeHarness({ nodes: [user(1, 'q'), assistant(2, 'a')] })
    const view = render(<h.ChatView {...h.props} />)
    const scroller = view.container.querySelector('[class*="scroll"]') as HTMLDivElement
    const metrics = installScrollMetrics(scroller, 1_000, 300)
    scroller.scrollTop = 700
    fireEvent.scroll(scroller)

    // Stream finalization shrinks the column: the browser clamps the pinned
    // position onto the new floor and delivers a scroll event. The clamp
    // lands exactly on the ledger's floor min, so it is not reader input.
    metrics.setLayout(800, 700)
    fireEvent.scroll(scroller)
    fireEvent(scroller, new Event('scrollend'))
    expect(scroller.scrollTop).toBe(500)
    expect(backToBottomHidden(view)).toBe(true)
    expect(h.chatScroll.read()).toBeNull()

    metrics.setHeight(1_200)
    act(() => { h.setSession({ running: true }) })
    expect(scroller.scrollTop).toBe(900)
  })

  it('uses the last delivered top when compositor scrolling precedes scroll delivery', () => {
    const h = makeHarness({ nodes: [user(1, 'q'), assistant(2, 'a')] })
    const view = render(<h.ChatView {...h.props} />)
    const scroller = view.container.querySelector('[class*="scroll"]') as HTMLDivElement
    installScrollMetrics(scroller, 1_000, 300)
    scroller.scrollTop = 700
    fireEvent.scroll(scroller)

    // Chromium advances compositor geometry before delivering the event:
    // attribution must compare against the observed-top ledger, never a
    // baseline sampled from already-moved raw geometry.
    scroller.scrollTop = 500
    fireEvent.scroll(scroller)
    fireEvent(scroller, new Event('scrollend'))
    expect(view.getByLabelText('回到底部')).toBeTruthy()
  })

  it('raises the back-to-bottom floor above a composer seat inside the scrollport', () => {
    const resizers: Array<{ readonly notify: () => void; readonly observed: Element[] }> = []
    class ResizeObserverStub {
      private readonly observed: Element[] = []

      constructor(callback: ResizeObserverCallback) {
        resizers.push({
          notify: () => { callback([resizeEntry()], this as unknown as ResizeObserver) },
          observed: this.observed,
        })
      }

      observe = (target: Element): void => { this.observed.push(target) }
      disconnect = vi.fn()
    }
    vi.stubGlobal('ResizeObserver', ResizeObserverStub)
    const handles = installIntersectionObserver()
    const host = document.createElement('div')
    host.setAttribute('data-conversation-scroll', '')
    Object.defineProperty(host, 'scrollHeight', { value: 1_000, configurable: true })
    // The view pins itself to the floor on open; the geometry below is read at scrollTop 0.
    Object.defineProperty(host, 'scrollTop', { get: () => 0, set: () => {}, configurable: true })
    const mount = document.createElement('div')
    const seat = document.createElement('div')
    seat.setAttribute('data-composer-seat', '')
    host.append(mount, seat)
    document.body.appendChild(host)
    // At the floor the sentinel sits 200px above the content end: the list's
    // bottom padding plus the seat pinned over the scrollport's floor.
    let sentinelTop = 800
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      return (this.className.includes('floorSentinel') ? { top: sentinelTop, bottom: sentinelTop } : { top: 0, bottom: 1_000 }) as DOMRect
    })
    try {
      const h = makeHarness({ nodes: [user(1, 'q'), assistant(2, 'a')] })
      const view = render(<h.ChatView {...h.props} />, { container: mount })
      const sentinel = view.container.querySelector('[class*="floorSentinel"]') as HTMLElement
      const floorObservers = () => handles.filter(handle => handle.observed.includes(sentinel))
      expect(floorObservers()).toHaveLength(1)
      expect(floorObservers()[0]?.options).toEqual({ root: host, rootMargin: '0px 0px -176px 0px' })

      // A growing draft raises the seat; the floor follows it.
      const seatResizer = resizers.find(resizer => resizer.observed.includes(seat))
      expect(seatResizer).toBeDefined()
      sentinelTop = 700
      act(() => { seatResizer?.notify() })
      expect(floorObservers()).toHaveLength(2)
      expect(floorObservers()[1]?.options?.rootMargin).toBe('0px 0px -276px 0px')

      // Content growth that leaves the floor inset alone keeps the observer.
      act(() => { seatResizer?.notify() })
      expect(floorObservers()).toHaveLength(2)
    } finally {
      host.remove()
    }
  })

  it('one ResizeObserver owns pinned dynamic-height follow and ignores growth while away', () => {
    let notify: (() => void) | undefined
    const observe = vi.fn()
    class ResizeObserverStub {
      constructor(callback: ResizeObserverCallback) {
        notify = () => { callback([resizeEntry()], this as unknown as ResizeObserver) }
      }

      observe = observe
      disconnect = vi.fn()
    }
    vi.stubGlobal('ResizeObserver', ResizeObserverStub)
    const h = makeHarness({ nodes: [user(1, 'q'), assistant(2, 'a')] })
    const view = render(<h.ChatView {...h.props} />)
    const scroller = view.container.querySelector('[class*="scroll"]') as HTMLDivElement
    Object.defineProperty(scroller, 'scrollHeight', { value: 1_000, writable: true })
    Object.defineProperty(scroller, 'clientHeight', { value: 300, writable: true })
    scroller.scrollTop = 700
    fireEvent.scroll(scroller)
    fireEvent(scroller, new Event('scrollend'))
    Object.defineProperty(scroller, 'scrollHeight', { value: 1_200, writable: true })
    act(() => { notify?.() })
    expect(scroller.scrollTop).toBe(1_200)
    readerScroll(scroller, 200)
    Object.defineProperty(scroller, 'scrollHeight', { value: 1_400, writable: true })
    act(() => { notify?.() })
    expect(scroller.scrollTop).toBe(200)
    // The flow column only: this harness mounts no composer seat beside the
    // scrollport. The scrollport itself is never observed — this callback
    // writes scrollTop, and doing that on the scroller's own resize would
    // flatten the elastic overscroll at either end.
    expect(observe).toHaveBeenCalledTimes(1)
  })

  it('pinned dynamic-height updates select the latest Turn without reading row geometry', () => {
    let notify: (() => void) | undefined
    class ResizeObserverStub {
      constructor(callback: ResizeObserverCallback) {
        notify = () => { callback([resizeEntry()], this as unknown as ResizeObserver) }
      }

      observe = vi.fn()
      disconnect = vi.fn()
    }
    vi.stubGlobal('ResizeObserver', ResizeObserverStub)
    const handles = installIntersectionObserver()
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockReturnValue({ top: 0, bottom: 40 } as DOMRect)
    const h = makeHarness({
      nodes: [
        userInTurn(1, 'first', 1), assistant(2, 'first answer', 1),
        userInTurn(4, 'second', 2), assistant(5, 'second answer', 2),
      ],
      turnEnds: new Map([[1, 3], [2, 6]]),
    })
    h.setOutline(turnOutline([{ turn: 1, seq: 1 }, { turn: 2, seq: 4 }]))
    const view = render(<h.ChatView {...h.props} />)
    const scroller = view.container.querySelector('[class*="scroll"]') as HTMLDivElement
    const firstRow = view.container.querySelector<HTMLElement>('[data-chat-turn="1"]')
    const secondRow = view.container.querySelector<HTMLElement>('[data-chat-turn="2"]')
    expect(firstRow).not.toBeNull()
    expect(secondRow).not.toBeNull()
    const band = observerForElement(handles, firstRow as HTMLElement)
    expect(band).toBeDefined()
    const metrics = installScrollMetrics(scroller, 1_000, 300)
    scroller.scrollTop = 700
    rect.mockClear()

    // Streaming growth while the reader is pinned: the view follows the tail,
    // and the mark is the newest Turn the flow holds.
    metrics.setHeight(1_200)
    act(() => { notify?.() })
    act(() => {
      band?.([crossing(secondRow as HTMLElement, true)], {} as IntersectionObserver)
    })

    expect(scroller.scrollTop).toBe(900)
    expect(view.getByRole('button', { name: '跳转到第 2 条消息' }).getAttribute('aria-current')).toBe('true')
    // Pinned follow reads scrollHeight; the mark comes from the crossing. No
    // row geometry was measured for either.
    expect(rect).not.toHaveBeenCalled()
  })

  it('entering the at-bottom threshold does not snap the remaining scroll distance', () => {
    const h = makeHarness({ nodes: [user(1, 'q'), assistant(2, 'a')] })
    const view = render(<h.ChatView {...h.props} />)
    const scroller = view.container.querySelector('[class*="scroll"]') as HTMLDivElement
    Object.defineProperty(scroller, 'scrollHeight', { value: 1000, writable: true })
    Object.defineProperty(scroller, 'clientHeight', { value: 300, writable: true })
    // Inside FOLLOW_THRESHOLD (24) but not flush with the floor — the chrome
    // re-render from setAtBottom must not force scrollTop to scrollHeight.
    readerScroll(scroller, 690) // distance-to-bottom = 10
    expect(backToBottomHidden(view)).toBe(true)
    expect(scroller.scrollTop).toBe(690)
  })

  it('the resident-shell activation correction follows layout growth but yields to immediate reader input', () => {
    let nextFrame = 0
    const frames = new Map<number, FrameRequestCallback>()
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
      nextFrame += 1
      frames.set(nextFrame, callback)
      return nextFrame
    })
    vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames.delete(id) })
    const flushFrames = (): void => {
      const pending = [...frames.values()]
      frames.clear()
      for (const callback of pending) callback(0)
    }
    const mount = () => {
      const host = document.createElement('div')
      host.setAttribute('data-conversation-scroll', '')
      const metrics = installScrollMetrics(host, 2_000, 500)
      document.body.appendChild(host)
      const h = makeHarness({ nodes: [user(1, 'q'), assistant(2, 'a')] })
      const view = render(<h.ChatView {...h.props} />, { container: host })
      expect(host.scrollTop).toBe(1_500)
      return { host, metrics, view }
    }

    let following: ReturnType<typeof mount> | undefined
    let reading: ReturnType<typeof mount> | undefined
    try {
      following = mount()
      following.metrics.setHeight(2_400)
      act(flushFrames)
      expect(following.host.scrollTop).toBe(1_900)
      following.view.unmount()
      following.host.remove()
      following = undefined

      reading = mount()
      reading.host.scrollTop = 100
      fireEvent.scroll(reading.host)
      act(flushFrames)
      expect(reading.host.scrollTop).toBe(100)
    } finally {
      following?.view.unmount()
      following?.host.remove()
      reading?.view.unmount()
      reading?.host.remove()
    }
  })

  it('under data-conversation-scroll, bottom-follow targets the host scrollport', () => {
    const host = document.createElement('div')
    host.setAttribute('data-conversation-scroll', '')
    Object.defineProperty(host, 'scrollHeight', { value: 2000, writable: true, configurable: true })
    Object.defineProperty(host, 'clientHeight', { value: 500, writable: true, configurable: true })
    Object.defineProperty(host, 'scrollTop', { value: 0, writable: true, configurable: true })
    document.body.appendChild(host)
    try {
      const h = makeHarness({ nodes: [user(1, 'q'), assistant(2, 'a')] })
      const view = render(<h.ChatView {...h.props} />, { container: host })
      // Open jump uses the host, not the local .scroll node.
      expect(host.scrollTop).toBe(2000)
      readerScroll(host, 100)
      expect(view.getByLabelText('回到底部')).toBeTruthy()
      fireEvent.click(view.getByLabelText('回到底部'))
      // The click scrolls the host scrollport, not the local `.scroll` node,
      // and lands on the floor it computes there.
      expect(host.scrollTop).toBe(host.scrollHeight - host.clientHeight)
    } finally {
      host.remove()
    }
  })

  it('a remount restores the saved semantic row after width reflow', () => {
    const host = document.createElement('div')
    host.setAttribute('data-conversation-scroll', '')
    Object.defineProperty(host, 'scrollHeight', { value: 2000, writable: true, configurable: true })
    Object.defineProperty(host, 'clientHeight', { value: 500, writable: true, configurable: true })
    Object.defineProperty(host, 'scrollTop', { value: 0, writable: true, configurable: true })
    document.body.appendChild(host)
    let anchorTop = 80
    vi.spyOn(host, 'getBoundingClientRect').mockImplementation(
      () => ({ top: 0, bottom: 500 } as DOMRect),
    )
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.dataset.chatAnchorKey === 'fixture:user:1') {
        return { top: anchorTop, bottom: anchorTop + 40 } as DOMRect
      }
      return { top: 0, bottom: 40 } as DOMRect
    })
    try {
      const h = makeHarness({ nodes: [user(1, 'q'), assistant(2, 'a')] })
      // Fresh open (nothing saved): the bottom jump stands.
      const view = render(<h.ChatView {...h.props} />, { container: host })
      expect(host.scrollTop).toBe(2000)
      // Reader scrolls up; the position is recorded continuously.
      readerScroll(host, 100)
      // View-tab switch away and back: the view unmounts, then remounts.
      view.rerender(<div />)
      anchorTop = 560
      host.scrollTop = 0
      view.rerender(<h.ChatView {...h.props} />)
      expect(host.scrollTop).toBe(580) // approximate 100 + the row's 480px reflow shift
      // The restored position is above the floor: follow stays disarmed.
      expect(view.getByLabelText('回到底部')).toBeTruthy()
    } finally {
      rect.mockRestore()
      host.remove()
    }
  })

  it('normalizes a semantic restore clamped to the bottom before an immediate remount', () => {
    const host = document.createElement('div')
    host.setAttribute('data-conversation-scroll', '')
    Object.defineProperty(host, 'scrollHeight', { value: 2_000, writable: true, configurable: true })
    Object.defineProperty(host, 'clientHeight', { value: 500, writable: true, configurable: true })
    let scrollTop = 0
    Object.defineProperty(host, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => { scrollTop = Math.min(value, 1_500) },
    })
    document.body.appendChild(host)
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.dataset.chatAnchorKey === 'fixture:user:1') return { top: 300, bottom: 340 } as DOMRect
      return { top: 0, bottom: 500 } as DOMRect
    })
    try {
      const h = makeHarness({ nodes: [user(1, 'q'), assistant(2, 'a')] })
      h.chatScroll.save({ anchorKey: 'fixture:user:1', anchorTop: 80, scrollTop: 1_400 })
      const view = render(<h.ChatView {...h.props} />, { container: host })
      expect(host.scrollTop).toBe(1_500)
      expect(h.chatScroll.read()).toBeNull()
      view.rerender(<div />)
      host.scrollTop = 0
      view.rerender(<h.ChatView {...h.props} />)
      expect(host.scrollTop).toBe(1_500)
    } finally {
      rect.mockRestore()
      host.remove()
    }
  })

  it('a remount while pinned to the bottom keeps the bottom jump', () => {
    const host = document.createElement('div')
    host.setAttribute('data-conversation-scroll', '')
    Object.defineProperty(host, 'scrollHeight', { value: 2000, writable: true, configurable: true })
    Object.defineProperty(host, 'clientHeight', { value: 500, writable: true, configurable: true })
    Object.defineProperty(host, 'scrollTop', { value: 0, writable: true, configurable: true })
    document.body.appendChild(host)
    try {
      const h = makeHarness({ nodes: [user(1, 'q'), assistant(2, 'a')] })
      const view = render(<h.ChatView {...h.props} />, { container: host })
      // At the bottom: the scroll event records the pinned state (null).
      fireEvent.scroll(host)
      expect(h.chatScroll.read()).toBeNull()
      view.rerender(<div />)
      host.scrollTop = 0
      view.rerender(<h.ChatView {...h.props} />)
      expect(host.scrollTop).toBe(2000)
    } finally {
      host.remove()
    }
  })

  it('keeps scroll bookkeeping off the Node Seats', () => {
    // Automatic paging makes scroll-driven re-renders of ChatView constant, so
    // the memoized list is what keeps a long transcript affordable: active
    // Turn, follow ownership and persistence must reach no Seat. Per-key
    // publication itself is pinned on the builder (chat-node-source spec).
    const h = makeHarness({ nodes: [user(5, 'first'), assistant(6, 'reply')] }, { hasMore: true })
    const renders = new Map<string, number>()
    h.setNodeRenderer(((key: string, owner: { node: { key: string } }) => {
      if (key === 'conversation.chat.node') {
        renders.set(owner.node.key, (renders.get(owner.node.key) ?? 0) + 1)
      }
      return null
    }) as never)
    const view = render(<h.ChatView {...h.props} />)
    expect(renders.size).toBeGreaterThan(0)
    const mounted = new Map(renders)

    const scroller = view.container.querySelector('[class*="scroll"]') as HTMLDivElement
    Object.defineProperty(scroller, 'scrollHeight', { value: 4_000, writable: true })
    Object.defineProperty(scroller, 'clientHeight', { value: 400, writable: true })
    readerScroll(scroller, 2_000)
    readerScroll(scroller, 1_200)
    expect(renders).toEqual(mounted)
  })

  it('fills a window too short to scroll, then reports progress at the head', () => {
    const h = makeHarness({ nodes: [user(5, 'later')] }, { hasMore: true })
    const view = render(<h.ChatView {...h.props} />)
    // Nothing to scroll and history remains: the reader has no gesture
    // available, so the open itself pulls.
    expect(h.loadOlder).toHaveBeenCalledTimes(1)
    // The boundary marks that history remains, but draws nothing until a pull
    // is actually in flight: it floats over the scrollport, so a spinner tied
    // to `hasMore` alone would be on screen for the whole session.
    const boundary = view.container.querySelector('[data-earlier-history]')
    expect(boundary?.getAttribute('data-earlier-history')).toBe('idle')
    expect(view.queryByText('正在加载更早的消息')).toBeNull()
    expect(view.queryByText('加载更早')).toBeNull()

    act(() => { h.setSession({ loadingOlder: true }) })
    expect(view.container.querySelector('[data-earlier-history]')?.getAttribute('data-earlier-history'))
      .toBe('loading')
    expect(view.getByText('正在加载更早的消息')).toBeTruthy()
  })

  it('pulls once the reader reaches the prefetch margin and not before', () => {
    const h = makeHarness({ nodes: [user(5, 'later')] }, { hasMore: true })
    const view = render(<h.ChatView {...h.props} />)
    const scroller = view.container.querySelector('[class*="scroll"]') as HTMLDivElement
    Object.defineProperty(scroller, 'scrollHeight', { value: 8_000, writable: true })
    Object.defineProperty(scroller, 'clientHeight', { value: 400, writable: true })
    h.loadOlder.mockClear()

    // Eight screens of runway: a fling has to outrun that much to reach the
    // head, and the page it needs leaves while it still has that much to travel.
    readerScroll(scroller, 3_300)
    expect(h.loadOlder).not.toHaveBeenCalled()

    // Inside it, the scroll gesture itself is the request.
    readerScroll(scroller, 3_100)
    expect(h.loadOlder).toHaveBeenCalledTimes(1)

    // A pull already in flight owns the pager; scrolling does not stack more.
    act(() => { h.setSession({ loadingOlder: true }) })
    readerScroll(scroller, 200)
    expect(h.loadOlder).toHaveBeenCalledTimes(1)
  })

  it('keeps paging automatic, with no manual control, when a pull moves no history', () => {
    const h = makeHarness({ nodes: [user(5, 'later')] }, { hasMore: true })
    const view = render(<h.ChatView {...h.props} />)
    expect(h.loadOlder).toHaveBeenCalledTimes(1)

    // The pull settles with the window head unmoved and history still claimed:
    // `hasMore` alone gates paging, so a head that did not move leaves no latch
    // behind and the boundary never becomes a control the reader has to find.
    act(() => { h.setSession({ loadingOlder: true }) })
    act(() => { h.setSession({ loadingOlder: false }) })
    expect(view.container.querySelector('[data-earlier-history]')?.getAttribute('data-earlier-history'))
      .toBe('idle')
    expect(view.queryByText('加载更早')).toBeNull()
    expect(view.queryByText('正在加载更早的消息')).toBeNull()

    // The settlement re-tests the head, and the reader is still inside the
    // margin — a window with nothing to scroll is always inside it — so the next
    // page follows without a gesture.
    expect(h.loadOlder).toHaveBeenCalledTimes(2)
  })

  it('chains to the next page while the reader stays inside the margin', () => {
    const h = makeHarness({ nodes: [user(5, 'later')] }, { hasMore: true })
    render(<h.ChatView {...h.props} />)
    expect(h.loadOlder).toHaveBeenCalledTimes(1)
    // The page lands (head seq decreases) and the pull settles: the reader is
    // still at the head, so the next page follows without a gesture.
    act(() => { h.setSession({ loadingOlder: true }) })
    act(() => {
      h.setChat({ nodes: [user(1, 'older'), user(5, 'later')] })
      h.setSession({ loadingOlder: false })
    })
    expect(h.loadOlder).toHaveBeenCalledTimes(2)
  })

  it('leaves the pager to a rail jump already paging toward its target', () => {
    const h = makeHarness({ nodes: [userInTurn(5, 'later', 2)] }, { hasMore: true })
    h.setOutline([
      { turn: 1, seq: 0, prompt: 'first prompt', response: 'first answer' },
      { turn: 2, seq: 5, prompt: 'later', response: '' },
    ])
    const view = render(<h.ChatView {...h.props} />)
    h.loadOlder.mockClear()
    h.loadThrough.mockImplementation(() => new Promise<void>(() => {}))
    fireEvent.click(view.getByRole('button', { name: '加载并跳转到第 1 条消息' }))
    const scroller = view.container.querySelector('[class*="scroll"]') as HTMLDivElement
    Object.defineProperty(scroller, 'scrollHeight', { value: 4_000, writable: true })
    Object.defineProperty(scroller, 'clientHeight', { value: 400, writable: true })
    readerScroll(scroller, 100)
    expect(h.loadOlder).not.toHaveBeenCalled()
  })

  it('shows open error and loading states', () => {
    const h = makeHarness({}, {
      openState: 'error',
      openError: { code: 'gateway/internal', message: 'boom' } as never,
    })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.getByText(/历史加载失败：boom/)).toBeTruthy()
    const loading = makeHarness({}, { openState: 'loading' })
    const lv = render(<loading.ChatView {...loading.props} />)
    expect(lv.queryByText('载入历史…')).toBeNull()
  })

  it('renders command nodes as durable rows: settled text, error state, executing spinner, run-less soft-fall', () => {
    // Settled success: the bare command name is the title, the outcome text
    // the summary — neither the dispatched `/` nor its arguments reach the row
    // (the settlement text already says what the command did).
    const settled = makeHarness({ nodes: [user(1, 'hi'), command({ args: ' now' })] })
    const view = render(<settled.ChatView {...settled.props} />)
    expect(view.getByText('plan')).toBeTruthy()
    expect(view.queryByText('/plan')).toBeNull()
    expect(view.queryByText('/plan now')).toBeNull()
    expect(view.getByText('已进入 plan mode')).toBeTruthy()

    // Error outcome flips the row state; a text-less error gets the default copy.
    const failed = makeHarness({
      nodes: [command({ seq: 6, commandId: 'cmd-2' as CommandNode['commandId'], outcome: { kind: 'error' } })],
    })
    const fv = render(<failed.ChatView {...failed.props} />)
    expect(fv.container.querySelector('[data-state="error"]')).not.toBeNull()
    expect(fv.getByText('指令失败')).toBeTruthy()
    expect(fv.getByText('失败')).toBeTruthy()

    // Still executing: running state with the executing copy.
    const executing = makeHarness({
      nodes: [command({ seq: 7, commandId: 'cmd-3' as CommandNode['commandId'], outcome: null })],
    })
    const xv = render(<executing.ChatView {...executing.props} />)
    expect(xv.container.querySelector('[data-state="running"]')).not.toBeNull()
    expect(xv.getByText('执行中')).toBeTruthy()
    expect(xv.getByText('运行中')).toBeTruthy()

    // Cross-window soft-fall (run page truncated): generic title, outcome preserved.
    const orphan = makeHarness({
      nodes: [command({ seq: 8, commandId: 'cmd-4' as CommandNode['commandId'], name: null, args: null, outcome: { kind: 'success' } })],
    })
    const ov = render(<orphan.ChatView {...orphan.props} />)
    expect(ov.getByText('指令')).toBeTruthy()
    expect(ov.getByText('已完成')).toBeTruthy()
  })

  it('renders /compact as one stateful disclosure from running through completion', () => {
    const running = command({
      commandId: 'cmd-compact' as CommandNode['commandId'],
      name: 'compact',
      outcome: null,
    })
    const h = makeHarness({ nodes: [running] })
    const view = render(<h.ChatView {...h.props} />)
    expect(view.getByText('正在压缩')).toBeTruthy()
    expect(view.container.querySelector('[data-state="running"]')).not.toBeNull()

    act(() => {
      h.setChat({
        nodes: [{
          ...running,
          outcome: {
            kind: 'success',
            text: 'Compacted 16 history items (~11309 tokens).',
            sourceEventSeq: 7,
          },
        }, compaction()],
      })
    })

    expect(view.queryByText('正在压缩')).toBeNull()
    expect(view.queryByText('上下文已压缩')).toBeNull()
    expect(view.getByText('已压缩 16 条历史记录（约 11309 tokens）')).toBeTruthy()
    const row = view.getByRole('button', { name: /compact/ })
    expect(row.getAttribute('aria-expanded')).toBe('false')
    expect(row.querySelector('[data-compaction-icon="context"]')).not.toBeNull()
    expect(row.querySelector('[data-compaction-disclosure="collapsed"]')).not.toBeNull()
    expect(view.queryByText('保留的事实。')).toBeNull()
    fireEvent.click(row)
    expect(row.getAttribute('aria-expanded')).toBe('true')
    expect(row.querySelector('[data-compaction-disclosure="expanded"]')).not.toBeNull()
    expect(view.getByRole('heading', { name: '压缩摘要' })).toBeTruthy()
  })

  it('keeps /compact no-history and error settlements on the generic command row', () => {
    const noHistory = makeHarness({
      nodes: [command({
        name: 'compact',
        outcome: { kind: 'success', text: 'No compactable history yet.' },
      })],
    })
    const noHistoryView = render(<noHistory.ChatView {...noHistory.props} />)
    expect(noHistoryView.getByText('No compactable history yet.')).toBeTruthy()
    // The settlement stays a plain row: nothing inside the flow is a button,
    // because a one-line settlement has no body to disclose. (The
    // back-to-bottom control stays mounted for its fade, and it is chrome
    // beside the flow, not in it.)
    expect(noHistoryView.container.querySelector('[data-chat-flow] [role="button"]')).toBeNull()

    const failed = makeHarness({
      nodes: [command({
        commandId: 'cmd-compact-failed' as CommandNode['commandId'],
        name: 'compact',
        outcome: { kind: 'error', text: 'Compaction cancelled.' },
      })],
    })
    const failedView = render(<failed.ChatView {...failed.props} />)
    expect(failedView.getByText('Compaction cancelled.')).toBeTruthy()
    expect(failedView.container.querySelector('[data-state="error"]')).not.toBeNull()
  })

  /**
   * The active rail mark when the reader sits at the end of a transcript.
   *
   * The reading band is a 15%-tall strip near the top of the scrollport, so the
   * last turn — which occupies the bottom of the viewport at the floor — is the
   * one turn that can never be inside it. The newest turn the band reports is
   * therefore an earlier one, and the rail used to mark that instead of the turn
   * the reader is looking at.
   */
  describe('active rail mark at the floor', () => {
    /**
     * Two turns, projected into rail marks. The rail reads the Host's
     * `turnOutline` projection for its marks, so the outline is what puts them
     * there and the window decides which of them are loaded.
     */
    function twoTurns() {
      const snapshot = chatSnapshotFixture({
        nodes: [
          userInTurn(1, 'first prompt', 1), assistant(2, 'first response', 1),
          userInTurn(4, 'second prompt', 2), assistant(5, 'second response', 2),
        ],
        turnEnds: new Map([[1, 3], [2, 6]]),
      })
      const h = makeHarness({}, {}, snapshot)
      h.setOutline(turnOutline([{ turn: 1, seq: 1 }, { turn: 2, seq: 4 }]))
      return h
    }

    /** The rail button for a turn. It carries `aria-current` while it is the mark. */
    function tickFor(view: ReturnType<typeof render>, turn: number): HTMLElement {
      return view.getByRole('button', { name: `跳转到第 ${String(turn)} 条消息` })
    }

    afterEach(() => {
      vi.useRealTimers()
      vi.unstubAllGlobals()
    })

    it('marks the last turn, not the newest turn the band can see', () => {
      // The scroll sample is a timer; freezing it keeps the reader where the
      // test puts them instead of letting a sample re-decide the floor.
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const handles = installIntersectionObserver()
      const h = twoTurns()
      const view = render(<h.ChatView {...h.props} />)
      const scroller = view.container.querySelector('[class*="scroll"]') as HTMLDivElement
      const firstRow = view.container.querySelector<HTMLElement>('[data-chat-turn="1"]')
      const secondRow = view.container.querySelector<HTMLElement>('[data-chat-turn="2"]')
      expect(firstRow).not.toBeNull()
      expect(secondRow).not.toBeNull()

      // The reader reaches the floor: nothing is left below the viewport.
      const metrics = installScrollMetrics(scroller, 2_000, 300)
      metrics.setLayout(2_000, 1_700)
      scroller.scrollTop = 1_700
      fireEvent.scroll(scroller)

      // The band holds turn 1 while turn 2 sits below it. That is the tail case:
      // the newest turn in the band is an earlier one than the turn on screen.
      const observer = observerForElement(handles, firstRow as HTMLElement)
      expect(observer).toBeDefined()
      act(() => {
        observer?.(
          [crossing(firstRow as HTMLElement, true), crossing(secondRow as HTMLElement, false)],
          {} as IntersectionObserver,
        )
      })

      expect(tickFor(view, 2).getAttribute('aria-current')).toBe('true')
      expect(tickFor(view, 1).getAttribute('aria-current')).toBeNull()
    })

    it('watches a turn that arrives after the first render, and marks it at the floor', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const handles = installIntersectionObserver()
      const h = twoTurns()
      const view = render(<h.ChatView {...h.props} />)
      act(() => {
        h.setChat({
          nodes: [
            userInTurn(1, 'first prompt', 1), assistant(2, 'first response', 1),
            userInTurn(4, 'second prompt', 2), assistant(5, 'second response', 2),
            userInTurn(7, 'third prompt', 3), assistant(8, 'third response', 3),
          ],
          turnEnds: new Map([[1, 3], [2, 6], [3, 9]]),
        })
        h.setOutline(turnOutline([{ turn: 1, seq: 1 }, { turn: 2, seq: 4 }, { turn: 3, seq: 7 }]))
      })
      // The rows' MutationObserver reports in a microtask.
      await act(async () => { await Promise.resolve() })
      const firstRow = view.container.querySelector<HTMLElement>('[data-chat-turn="1"]') as HTMLElement
      const thirdRow = view.container.querySelector<HTMLElement>('[data-chat-turn="3"]')
      expect(thirdRow).not.toBeNull()
      expect(observerForElement(handles, thirdRow as HTMLElement)).toBeDefined()

      const scroller = view.container.querySelector('[class*="scroll"]') as HTMLDivElement
      const metrics = installScrollMetrics(scroller, 3_000, 300)
      metrics.setLayout(3_000, 2_700)
      scroller.scrollTop = 2_700
      fireEvent.scroll(scroller)
      act(() => {
        observerForElement(handles, firstRow)?.([crossing(firstRow, true)], {} as IntersectionObserver)
      })
      expect(tickFor(view, 3).getAttribute('aria-current')).toBe('true')
    })

    it('gives the mark back to the band once the reader leaves the floor', () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      const handles = installIntersectionObserver()
      const h = twoTurns()
      const view = render(<h.ChatView {...h.props} />)
      const scroller = view.container.querySelector('[class*="scroll"]') as HTMLDivElement
      const firstRow = view.container.querySelector<HTMLElement>('[data-chat-turn="1"]') as HTMLElement
      const secondRow = view.container.querySelector<HTMLElement>('[data-chat-turn="2"]') as HTMLElement
      const metrics = installScrollMetrics(scroller, 2_000, 300)
      const observer = observerForElement(handles, firstRow)

      // At the floor, the band still holding turn 1, the mark is turn 2.
      metrics.setLayout(2_000, 1_700)
      scroller.scrollTop = 1_700
      fireEvent.scroll(scroller)
      act(() => {
        observer?.([crossing(firstRow, true), crossing(secondRow, false)], {} as IntersectionObserver)
      })
      expect(tickFor(view, 2).getAttribute('aria-current')).toBe('true')

      // Scrolled up off the floor: the band decides again, and says turn 1.
      metrics.setLayout(2_000, 900)
      scroller.scrollTop = 900
      fireEvent.scroll(scroller)
      act(() => {
        observer?.([crossing(firstRow, true), crossing(secondRow, false)], {} as IntersectionObserver)
      })
      expect(tickFor(view, 1).getAttribute('aria-current')).toBe('true')
      expect(tickFor(view, 2).getAttribute('aria-current')).toBeNull()
    })
  })
})
