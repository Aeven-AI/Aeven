// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ComponentProps, ReactNode } from 'react'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import type { Context } from '@deepseek-ai/cordis'
import type { SessionListState, SessionSnapshot } from '@aeven/api-session-controller/client'
import type { WorkspaceSnapshot, WorkspaceView } from '@aeven/api-workspace-controller/client'
import { createSnapshotStore } from '@aeven/client-store'
import {
  bindSnapshotSelector, makeTranslate, RemoteError, sessionSnapshot as sessionFixture,
} from '@aeven/client-test-runtime'
import type { SessionId } from '@aeven/session/types'
import type { SessionPendingInteractionSnapshot } from '@aeven/client-ui-session/client'
import type { WorkspaceId } from '@aeven/workspace/types'
import type { ConversationRootProps } from '../src/client/skeleton/ConversationRoot.tsx'
import type { ConversationSessionHeaderProps } from '../src/client/skeleton/ConversationSession.tsx'
import { en as commonEn } from '@aeven/client-locale/src/locales/en.ts'
import { zh as commonZh } from '@aeven/client-locale/src/locales/zh.ts'
import { EMPTY_CONVERSATION_SNAPSHOT } from '../src/client/contract/snapshot.ts'
import type { ConversationSnapshot } from '../src/client/contract/snapshot.ts'
import { createConversationStore } from '../src/client/stores.ts'
import { SessionInputShell } from '../src/client/input/facade.ts'
import { en, zh } from '../src/client/locales.ts'
import { ConversationRoot } from '../src/client/skeleton/ConversationRoot.tsx'
import { ConversationSession, ConversationSessionHeader } from '../src/client/skeleton/ConversationSession.tsx'
import { INCOMING_PROMPT_KEY } from '../src/client/input/incoming-prompt.ts'
import { conversationPhase } from '../src/client/contract/snapshot.ts'
import { greetingKeyOf, HeroShell } from '@aeven/client-ui-primitives'
import { InputBar } from '../src/client/input/InputBar.tsx'
import type { InputBarProps } from '../src/client/input/InputBar.tsx'
import type {
  ComposerBarOwnerProps, ConversationHeaderLineageOwnerProps,
} from '../src/client/contract/slots.ts'
import type { SessionMoveTarget } from '../src/client/contract/slots.ts'
import type { ViewTab } from '../src/client/contract/views.ts'

// jsdom implements no Range geometry (Lexical's scroll-into-view measures the
// caret with one once the surface is genuinely contenteditable).
Range.prototype.getBoundingClientRect = () => ({
  top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0, x: 0, y: 0, toJSON: () => ({}),
})

function fakeWiring() {
  const sink = vi.fn(() => Promise.resolve({ kind: 'success' as const }))
  const shell = new SessionInputShell({
    actx: {} as Context,
    defaultSink: sink,
    commandImages: { serialize: () => Promise.resolve([]), release: () => {}, unsupportedNotice: (token: string) => `${token.trim()} images-unsupported` },
    draftImages: { create: () => ({ kind: 'created', ids: [] }), release: () => {}, busyNotice: () => 'file-busy' },
    draftFiles: { create: () => [] },
  })
  return { wiring: shell, sink, shell }
}

/** jsdom has no ResizeObserver; the root publishes its width and the composer
 * seat its height through one. Observed targets are recorded so a case can
 * fire the callback against a chosen element. */
const resizeObservers: { callback: ResizeObserverCallback; targets: Element[] }[] = []
class ResizeObserverStub {
  targets: Element[] = []
  constructor(callback: ResizeObserverCallback) {
    resizeObservers.push({ callback, targets: this.targets })
  }

  observe(target: Element): void { this.targets.push(target) }
  unobserve(): void {}
  disconnect(): void { this.targets.length = 0 }
}

/** Fires every recorded observer whose target list includes the element. */
function fireResize(el: Element): void {
  for (const entry of resizeObservers) {
    if (entry.targets.includes(el)) entry.callback([], undefined as never)
  }
}

/** ConversationRoot confirms paint on animation frames; jsdom must not fire them unless a case flushes. */
let rafSeq = 0
const rafPending = new Map<number, FrameRequestCallback>()

function stubAnimationFrames(): void {
  rafSeq = 0
  rafPending.clear()
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
    const id = ++rafSeq
    rafPending.set(id, cb)
    return id
  })
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    rafPending.delete(id)
  })
}

function flushAnimationFrames(rounds = 1): void {
  act(() => {
    for (let round = 0; round < rounds; round++) {
      const batch = [...rafPending.values()]
      rafPending.clear()
      for (const cb of batch) cb(0)
    }
  })
}

/** The page global the authentication gate states the reader on. */
interface ReaderScope {
  __AVN_AEVEN_READER__?: { displayName?: string }
}

const scope = globalThis as ReaderScope

/** The frame-owned cover layer the content loader portals into (ui-layout owns it in the app). */
let coverLayer: HTMLElement

/**
 * Mount the frame's cover layer, as the assembled frame does before the column renders.
 * @returns the layer element.
 */
function mountCoverLayer(): HTMLElement {
  const layer = document.createElement('div')
  layer.setAttribute('data-shell-cover', '')
  document.body.append(layer)
  return layer
}

/** The cover layer's loader element, or null while no cover is shown. */
function loaderNode(): HTMLElement | null {
  return coverLayer.querySelector('[data-content-loader]')
}

afterEach(() => {
  cleanup()
  document.getElementById('avn-preloader')?.remove()
  coverLayer.remove()
  delete scope.__AVN_AEVEN_READER__
  vi.unstubAllGlobals()
  resizeObservers.length = 0
})
beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('ResizeObserver', ResizeObserverStub)
  stubAnimationFrames()
  coverLayer = mountCoverLayer()
})

/**
 * The owner share of the model seat's latest render at one site.
 * @param owners - per-render seat owners the bench recorded.
 * @param placement - the control row or the Options menu.
 * @returns that site's latest owner share, or undefined when it never rendered.
 */
function modelSeatAt(owners: readonly { key: string; owner: unknown }[], placement: 'composer' | 'menu'): unknown {
  return owners.filter(call => call.key === 'conversation.input.model'
    && (call.owner as { placement?: unknown }).placement === placement).at(-1)?.owner
}

const t: ConversationRootProps['t'] = makeTranslate(zh, commonZh)

const sid = (id: string) => id as SessionId
const wid = (id: string) => id as WorkspaceId
const SID = sid('s1')

type SessionSlotProps = ComponentProps<typeof ConversationSession>

const useChat: SessionSlotProps['useChat'] = () => { throw new Error('unused') }
const useTrajectory: SessionSlotProps['useTrajectory'] = () => { throw new Error('unused') }

function workspace(id = 'w1'): WorkspaceView {
  return {
    workspaceId: wid(id), kind: 'folder', isDefault: false, isBuiltIn: false, path: `/projects/${id}`, title: id, sessionIds: [], files: null, shared: false,
    createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', trashedAt: null,
  }
}

const workspaceState = (
  items: readonly WorkspaceView[],
  phase: WorkspaceSnapshot['phase'] = 'ready',
): WorkspaceSnapshot => ({
  items, archivedSessionIds: [], trashedSessions: [], state: 'idle', phase, error: null,
})

function sessionSnapshotOf(overrides: Partial<SessionSnapshot> = {}): SessionSnapshot {
  return { ...sessionFixture(SID), ...overrides }
}

function mount(
  snapshot: SessionSnapshot,
  workspaceRows: WorkspaceView[] = [{ ...workspace('one'), sessionIds: [SID] }],
  retargetWorkspace = vi.fn(async (_workspaceId: WorkspaceId) => {}),
  options: {
    /** When true, mimic overlay:true chain siblings (hidden fallback + takeover). */
    overlayTakeover?: boolean
    /** The session list summary's `blank` flag — independent of the snapshot's. */
    summaryBlank?: boolean
    /** Drop the session's summary row entirely (a session the list has not caught up with). */
    omitSummaryRow?: boolean
    /** Classify the selected child as a subagent instead of an ordinary fork. */
    summaryOrigin?: 'subagent'
    /** Insert a first-level subagent between the root and selected child. */
    nestedSubagent?: boolean
    /** A composer block another plugin raised for this session. */
    composerBlock?: { reason: string }
    /** The View the shell has selected, driving composer placement. */
    selectedView?: ViewTab
    /** Mutable view ledger used by registration-order regressions. */
    viewTabs?: ViewTab[]
    /** Boot posture: the list has not completed its first pull yet. */
    sessionListPending?: boolean
    /** Workspace list posture: `pending` is the first pull still in flight. */
    workspacePhase?: WorkspaceSnapshot['phase']
    /** No session selected — cold start, or the list has yet to restore one. */
    noSelection?: boolean
    /** The selected session sits in the archive set. */
    archived?: boolean
    /** Override the selected Session identity. */
    sessionId?: SessionId
    /** Left navigation column fold state the frame hands the shell. */
    sidebarCollapsed?: boolean
    /** The frame's fold action; absent when no layout frame owns the column. */
    toggleSidebar?: () => void
    /** The open start address and how its claim shows it. */
    startPage?: { address: string; key: string; composer: boolean; composerPlaceholder?: string }
  } = {},
) {
  const root = sid('root')
  const parent = sid('parent')
  const rootRow = { id: root, displayTitle: 'Root', running: false, blank: false, createdAt: 0, updatedAt: 1 }
  const parentRow = {
    id: parent, displayTitle: 'Parent', parentId: root, origin: 'subagent' as const,
    running: false, blank: false, createdAt: 2, updatedAt: 2,
  }
  const childRow = {
    id: SID, displayTitle: 'Child', parentId: options.nestedSubagent === true ? parent : root,
    cwd: '/projects/one', running: false, blank: options.summaryBlank ?? false, createdAt: 3, updatedAt: 3,
    ...(options.summaryOrigin === undefined ? {} : { origin: options.summaryOrigin }),
  }
  const listed = options.omitSummaryRow !== true
  const sessions = createSnapshotStore<SessionListState>({
    ids: listed
      ? [root, ...options.nestedSubagent === true ? [parent] : [], SID]
      : [root],
    byId: {
      [root]: rootRow,
      ...listed && options.nestedSubagent === true && { [parent]: parentRow },
      ...listed && { [SID]: childRow },
    },
    current: options.noSelection === true ? undefined : SID,
    phase: options.sessionListPending === true ? 'pending' : 'ready',
    subagentsByParent: {}, jobsBySession: {}, currentAddress: undefined,
  })
  const workspaces = createSnapshotStore<WorkspaceSnapshot>(
    workspaceState(workspaceRows, options.workspacePhase ?? 'ready'),
  )
  const session = createSnapshotStore<SessionSnapshot>(snapshot)
  const useSession = bindSnapshotSelector(session)
  const selectedView = createSnapshotStore<ViewTab | undefined>(options.selectedView)
  const conversation = createSnapshotStore<ConversationSnapshot>(EMPTY_CONVERSATION_SNAPSHOT)
  const useConversation = bindSnapshotSelector(conversation)
  const useSessionPendingInteraction = bindSnapshotSelector(
    createSnapshotStore<SessionPendingInteractionSnapshot>(new Map()),
  )
  const store = createConversationStore().create()
  store.actions.setDraft('ordinary draft')
  const { wiring, sink } = fakeWiring()
  const useInput = bindSnapshotSelector(wiring.state)
  const inputActions = wiring.actions
  const stop = vi.fn()
  const open = vi.fn()
  const archivedIds: readonly SessionId[] = options.archived === true ? [SID] : []
  const slotCalls: string[] = []
  const lineageOwners: ConversationHeaderLineageOwnerProps[] = []
  const viewTabs = options.viewTabs ?? [
    { id: 'chat', label: 'Chat' },
    { id: 'trajectory', label: 'Trajectory' },
  ]
  const useConversationViews: SessionSlotProps['useConversationViews'] = selector => selector(viewTabs)
  const useSelectedView: ConversationSessionHeaderProps['useSelectedView'] = bindSnapshotSelector(selectedView)
  /** Owner share handed to the two composer tool-row seats, per render. */
  const seatOwners: { key: string; owner: unknown }[] = []
  let pickerOwner: unknown
  const renderSlot = ((key: string, owner: object, opts?: { only?: string; fallback?: ReactNode; entryKey?: string }) => {
    slotCalls.push(key === 'conversation.start' ? `${key}:${opts?.entryKey ?? ''}` : key)
    if (key === 'conversation.input.model' || key === 'conversation.input.plan') {
      seatOwners.push({ key, owner })
    }
    if (key === 'conversation.hero.workspace') { pickerOwner = owner; return null }
    if (key === 'conversation.session.header.lineage') {
      lineageOwners.push(owner as ConversationHeaderLineageOwnerProps)
      return opts?.fallback ?? null
    }
    if (key === 'conversation.session.header') {
      return (
        <ConversationSessionHeader
          sessionId={SID}
          SessionProvider={({ children }) => children}
          useSession={useSession}
          useConversation={useConversation}
          useConversationViews={useConversationViews}
          useSelectedView={useSelectedView}
          useMoveTargets={bindSnapshotSelector(createSnapshotStore<readonly SessionMoveTarget[]>([]))}
          useArchivedSessionIds={bindSnapshotSelector(createSnapshotStore<readonly SessionId[]>([]))}
          useTrashedSessionIds={bindSnapshotSelector(createSnapshotStore<readonly SessionId[]>([]))}
          useChat={useChat}
          useTrajectory={useTrajectory}
          useSessions={props.useSessions}
          useSessionPendingInteraction={useSessionPendingInteraction}
          useWorkspaces={props.useWorkspaces}
          useProjection={(() => undefined)}
          useInput={useInput}
          inputActions={inputActions}
          useStore={bindSnapshotSelector(store)}
          actions={store.actions}
          renderSlot={renderSlot as never}
          open={open}
          renameSession={undefined}
          forkSession={() => {}}
          exportSession={() => Promise.resolve()}
          deleteSession={undefined}
          archiveSession={undefined}
          devicePlacement={() => Promise.resolve({})}
          continueOn={() => Promise.resolve()}
          historySetting={() => Promise.resolve(undefined)}
          shareHistory={() => Promise.resolve()}
          shareChat={undefined}
          moveSession={undefined}
          selectView={(view) => { store.actions.setView(view) }}
          t={t}
        />
      )
    }
    if (key === 'conversation.session') {
      return (
        <ConversationSession
          sessionId={SID}
          SessionProvider={({ children }) => children}
          useSession={useSession}
          useConversation={useConversation}
          useConversationViews={useConversationViews}
          useChat={useChat}
          useTrajectory={useTrajectory}
          useSessions={props.useSessions}
          useSessionPendingInteraction={useSessionPendingInteraction}
          useWorkspaces={props.useWorkspaces}
          useProjection={(() => undefined)}
          useInput={useInput}
          inputActions={inputActions}
          useStore={bindSnapshotSelector(store)}
          actions={store.actions}
          renderSlot={renderSlot as never}
          bindDraftMirror={write => wiring.bindMirror(write)}
        />
      )
    }
    if (key === 'conversation.composer.bar') {
      // The real entry, mounted the way the outlet composes it: standard kit
      // (shared with the root's props below) + this entry's inject + owner.
      const bar = owner as ComposerBarOwnerProps
      return (
        <InputBar
          sessionId={SID}
          SessionProvider={({ children }) => children}
          useSession={useSession}
          useConversation={useConversation}
          useSessions={props.useSessions}
          useSessionPendingInteraction={useSessionPendingInteraction}
          useWorkspaces={props.useWorkspaces}
          useProjection={(() => undefined)}
          useInput={useInput}
          inputActions={inputActions}
          keyboard={wiring}
          addImages={() => null}
          addFiles={undefined}
          subscribeDrafts={undefined}
          removeImage={() => {}}
          draftImages={() => []}
          resolveSubmitMode={() => 'queue'}
          toggleCommandMenu={vi.fn()}
          invokeCommand={undefined}
          useNotices={bindSnapshotSelector(wiring.notices)}
          useLexicon={bindSnapshotSelector(wiring.lexicon)}
          useMenuLauncher={bindSnapshotSelector(createSnapshotStore<string | null>(null))}
          useNextPromptEnabled={bindSnapshotSelector(createSnapshotStore(true))}
          stop={stop}
          command={() => Promise.resolve(true)}
          t={t}
          renderSlot={((key: string, seatOwner: object) => {
            // The bar's own seats: recorded so a case can assert what share
            // each tool-row control received.
            seatOwners.push({ key, owner: seatOwner })
            return null
          }) as InputBarProps['renderSlot']}
          {...bar}
        />
      )
    }
    return <div data-testid={`view-${opts?.only ?? key}`} />
  }) as ConversationRootProps['renderSlot']
  const renderSlotChain = ((_key, _owner, opts) => (
    options.overlayTakeover === true
      ? (
        <>
          <div data-chain-overlay-fallback="conversation.composer" style={{ display: 'none' }}>
            {opts?.fallback ?? null}
          </div>
          <div data-testid="composer-takeover">TAKEOVER</div>
        </>
      )
      : (opts?.fallback ?? null)
  )) as ConversationRootProps['renderSlotChain']
  const props: ConversationRootProps = {
    sessionId: options.noSelection === true ? undefined : (options.sessionId ?? SID),
    SessionProvider: ({ children }) => children,
    useSession,
    useConversation,
    useSessions: bindSnapshotSelector(sessions),
    useSessionPendingInteraction,
    useWorkspaces: bindSnapshotSelector(workspaces),
    useProjection: (() => undefined),
    useComposerBlock: select => select(options.composerBlock),
    useSelectedView: select => select(options.selectedView),
    useStartAddress: select => select(options.startPage?.address),
    startPage: path => options.startPage?.address === path
      ? { key: options.startPage.key, composer: options.startPage.composer, composerPlaceholder: options.startPage.composerPlaceholder }
      : undefined,
    useArchivedSessionIds: select => select(archivedIds),
    useTrashedSessionIds: select => select([]),
    useInput,
    inputActions,
    renderSlot,
    renderSlotChain,
    selectWorkspace: retargetWorkspace,
    sidebarCollapsed: options.sidebarCollapsed ?? false,
    t,
    ...(options.toggleSidebar === undefined ? {} : { toggleSidebar: options.toggleSidebar }),
  }
  const view = render(<ConversationRoot {...props} />)
  flushAnimationFrames(2)
  return {
    view, store, wiring, sink, retargetWorkspace, session, conversation, slotCalls, lineageOwners, seatOwners, open,
    pickerOwner: () => pickerOwner,
    rerender: (patch?: Partial<Pick<ConversationRootProps, 'sessionId'>>) => {
      Object.assign(props, patch)
      view.rerender(<ConversationRoot {...props} />)
    },
  }
}

describe('Hero chrome', () => {
  it('greets the reader the page names, under the product name', () => {
    scope.__AVN_AEVEN_READER__ = { displayName: 'Ollie' }
    const view = render(<HeroShell t={makeTranslate(en, commonEn)} />)
    expect(view.getByText('Æven')).toBeTruthy()
    expect(view.getByText(/Ollie, what is on your mind\?$/)).toBeTruthy()
  })

  it('keeps the greeting whole for a reader nobody named', () => {
    const view = render(<HeroShell t={makeTranslate(en, commonEn)} />)
    expect(view.getByText(/^Good (morning|afternoon|evening|night), what is on your mind\?$/)).toBeTruthy()
  })

  it('reads the hour boundaries as the Aeven client draws them', () => {
    expect(greetingKeyOf(0)).toBe('hero.greetingNight')
    expect(greetingKeyOf(4)).toBe('hero.greetingNight')
    expect(greetingKeyOf(5)).toBe('hero.greetingMorning')
    expect(greetingKeyOf(11)).toBe('hero.greetingMorning')
    expect(greetingKeyOf(12)).toBe('hero.greetingAfternoon')
    expect(greetingKeyOf(16)).toBe('hero.greetingAfternoon')
    expect(greetingKeyOf(17)).toBe('hero.greetingEvening')
    expect(greetingKeyOf(21)).toBe('hero.greetingEvening')
    expect(greetingKeyOf(22)).toBe('hero.greetingNight')
    expect(greetingKeyOf(23)).toBe('hero.greetingNight')
  })

  it('carries a mounted hero over the hour the reader reaches', () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date(2026, 8, 18, 11, 59))
      const view = render(<HeroShell t={makeTranslate(en, commonEn)} />)
      expect(view.getByText(/^Good morning, what is on your mind\?$/)).toBeTruthy()
      act(() => {
        vi.setSystemTime(new Date(2026, 8, 18, 12, 1))
        vi.advanceTimersByTime(60_000)
      })
      expect(view.getByText(/^Good afternoon, what is on your mind\?$/)).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })

  it('re-reads the clock when the reader comes back to the tab', () => {
    vi.useFakeTimers()
    try {
      vi.setSystemTime(new Date(2026, 8, 18, 9, 0))
      const view = render(<HeroShell t={makeTranslate(en, commonEn)} />)
      expect(view.getByText(/^Good morning, what is on your mind\?$/)).toBeTruthy()
      act(() => {
        vi.setSystemTime(new Date(2026, 8, 18, 20, 0))
        window.dispatchEvent(new Event('focus'))
      })
      expect(view.getByText(/^Good evening, what is on your mind\?$/)).toBeTruthy()
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('ConversationRoot resident composer', () => {
  it('does not redispatch composer child slots for an unrelated Session publication', () => {
    const b = mount(sessionSnapshotOf())
    const childKeys = new Set([
      'conversation.input.overlay',
      'conversation.input.left',
      'conversation.input.right',
      'conversation.composer.dock',
    ])
    const dispatchCount = () => b.slotCalls.filter(key => childKeys.has(key)).length
    const before = dispatchCount()

    act(() => {
      const current = b.session.getSnapshot()
      b.session.set({ ...current, hasMore: !current.hasMore })
    })

    expect(dispatchCount()).toBe(before)
  })

  it('renders the composer inert with the blocker\u2019s own reason', () => {
    const b = mount(sessionSnapshotOf(), undefined, undefined, {
      composerBlock: { reason: 'select a model first' },
    })
    const box = b.view.getByRole('textbox')
    // One disabled composer with the blocker's placeholder, never a second
    // tree: the DOM survives the block being raised and cleared.
    expect(box.getAttribute('aria-disabled')).toBe('true')
    expect(box.getAttribute('data-placeholder')).toBe('select a model first')
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(b.sink).not.toHaveBeenCalled()

    // The model seat stays live. Locking it too would leave the composer
    // asking for the one thing it prevents — every block this contract has is
    // cleared by choosing a model.
    const seat = (key: string) => b.seatOwners.filter(call => call.key === key).at(-1)?.owner
    expect(modelSeatAt(b.seatOwners, 'composer')).toEqual({ locked: false, placement: 'composer' })
    expect(modelSeatAt(b.seatOwners, 'menu')).toEqual({ locked: false, placement: 'menu' })
    expect(seat('conversation.input.plan')).toEqual({ locked: true })
  })

  it('renders a raised block as the same inert surface, naming the blocker', () => {
    const b = mount(sessionSnapshotOf({ blank: true }), [], undefined, {
      summaryBlank: true,
      composerBlock: { reason: 'select a model first' },
    })
    const box = b.view.getByRole('textbox')
    expect(box.getAttribute('aria-disabled')).toBe('true')
    expect(box.getAttribute('contenteditable')).not.toBe('true')
    expect(box.getAttribute('aria-haspopup')).toBeNull()
    // A block is the inert posture with the blocker's own reason in place of the
    // ordinary guidance: it says what would clear it.
    expect(box.getAttribute('data-placeholder')).toBe('select a model first')
    // The model seat is the one control a block leaves live — choosing a model
    // is how the block clears.
    expect(modelSeatAt(b.seatOwners, 'composer')).toEqual({ locked: false, placement: 'composer' })
    expect(modelSeatAt(b.seatOwners, 'menu')).toEqual({ locked: false, placement: 'menu' })
  })

  it('keeps composer text in the machine, mirrors to the Conversation store, and submits through the sink', () => {
    const b = mount(sessionSnapshotOf())
    const box = b.view.getByRole('textbox')
    expect(b.wiring.snapshot.draft).toBe('ordinary draft')
    act(() => { b.wiring.setDraft('ordinary revised') })
    expect(b.store.store.getSnapshot().draft).toBe('ordinary revised')
    fireEvent.keyDown(box, { key: 'Enter' })
    expect(b.sink).toHaveBeenCalledWith('ordinary revised', [], 'queue', expect.any(AbortSignal))
  })

  it('hands the lineage seat the current Session and its title', () => {
    const b = mount(sessionSnapshotOf(), undefined, undefined, { summaryOrigin: 'subagent' })
    // The seat draws whatever chain the Session has and owns its own
    // navigation, so the header hands it plain title data and no action.
    expect(b.lineageOwners.at(-1)).toEqual({ lineageSessionId: SID, displayTitle: 'Child' })
  })

  it('titles the lineage seat with the Session id while the list has no row', () => {
    const b = mount(sessionSnapshotOf(), undefined, undefined, { omitSummaryRow: true })
    expect(b.lineageOwners.at(-1)).toEqual({ lineageSessionId: SID, displayTitle: SID })
  })

  it('active phase: one scroller holds the transcript and the composer seat, with the header over it', () => {
    const b = mount(sessionSnapshotOf())
    const host = b.view.container.querySelector('[data-conversation-scroll]')
    const seat = b.view.container.querySelector('[data-composer-seat]')
    const header = b.view.container.querySelector('header')
    const textarea = b.view.container.querySelector<HTMLDivElement>('[data-composer-input]')
    expect(host).not.toBeNull()
    expect(seat).not.toBeNull()
    expect(header).not.toBeNull()
    // The column is one scrollport: the transcript is in flow and the seat
    // sticks at its floor, so both are laid out in one content box. The header
    // and the view chrome layer stay outside it — a child of the scroller rides
    // the macOS overscroll bounce, and a layer among the scrolled children
    // extends the scroll range. The seat-level layer rides the sticky seat's top
    // edge, so it follows the seat's height (dock sections, a growing draft).
    expect(host?.contains(header)).toBe(false)
    expect(host?.contains(seat)).toBe(true)
    expect(seat?.contains(textarea)).toBe(true)
    expect(host?.contains(b.view.container.querySelector('[data-conversation-chrome]'))).toBe(false)
    expect(seat?.contains(b.view.container.querySelector('[data-conversation-chrome-top]'))).toBe(true)
    expect(b.slotCalls).toContain('conversation.session.header.lineage')
    expect(b.slotCalls).toContain('conversation.session.header.actions')
    expect(b.slotCalls).toContain('conversation.navigation.utilities')
  })

  it('sticky composer seat wraps the whole overlay chain, not only the fallback stack', () => {
    const b = mount(sessionSnapshotOf(), undefined, undefined, { overlayTakeover: true })
    const seat = b.view.container.querySelector('[data-composer-seat]')
    const takeover = b.view.getByTestId('composer-takeover')
    const fallback = b.view.container.querySelector('[data-chain-overlay-fallback="conversation.composer"]')
    expect(seat?.contains(takeover)).toBe(true)
    expect(seat?.contains(fallback)).toBe(true)
  })

  it('hero phase: same textarea, hero chrome, visible Session header', () => {
    const b = mount(
      sessionSnapshotOf({ blank: true }),
      [
        { ...workspace('one'), sessionIds: [SID] },
        { ...workspace('second'), title: 'Selected Folder' },
      ],
      undefined,
      { summaryBlank: true },
    )
    // Hero chrome is present and the selected View slot remains absent.
    const host = b.view.container.querySelector('[data-conversation-scroll]')
    const header = b.view.container.querySelector('header')
    expect(host).not.toBeNull()
    expect(header?.getAttribute('aria-hidden')).toBeNull()
    expect(b.slotCalls).toContain('conversation.session.header.lineage')
    expect(b.slotCalls).toContain('conversation.session.header.actions')
    expect(b.view.getByText('Æven')).toBeTruthy()
    expect(b.view.getByText(/你在想些什么？/)).toBeTruthy()
    expect(b.view.queryByTestId('view-chat')).toBeNull()
    expect(b.view.container.querySelector('[data-transcript-hold]')).toBeNull()
    // The same machine-backed textarea is live in the hero, and the
    // persistence mirror stays bound (ConversationSession mounts chrome-hidden
    // for blank sessions): hero typing reaches the Conversation store. The hero
    // composer centres inside the column's one scroller, so the box is a
    // scrollport descendant there too.
    const box = b.view.getByRole('textbox')
    expect(host?.contains(box)).toBe(true)
    expect(b.view.container.querySelector('[data-composer-seat]')?.contains(box)).toBe(true)
    act(() => { b.wiring.setDraft('draft in hero') })
    expect(b.store.store.getSnapshot().draft).toBe('draft in hero')
    // The blank Session owns a Workspace, so the Hero composer accepts input
    // even though the Hero no longer offers a way to choose one.
    expect(box.getAttribute('aria-disabled')).not.toBe('true')
    expect(box.getAttribute('contenteditable')).toBe('true')
    expect(box.getAttribute('data-placeholder')).toBe('问我任何问题')
    expect(b.retargetWorkspace).not.toHaveBeenCalled()
  })

  it('shows a start page by its registration key and keeps a composer-less page\'s composer mounted but hidden', () => {
    const b = mount(sessionSnapshotOf({ blank: true }), undefined, undefined, {
      summaryBlank: true, startPage: { address: '/bots/runs', key: '/bots/runs', composer: false },
    })
    expect(b.slotCalls).toContain('conversation.start:/bots/runs')
    const seat = b.view.container.querySelector('[data-composer-seat]')
    expect(seat?.hasAttribute('data-composer-hidden')).toBe(true)
    // Hidden, not unmounted: the draft's editor survives a move to a page with a composer.
    expect(seat?.contains(b.view.getByRole('textbox'))).toBe(true)
  })

  it('resolves a patterned start address to its key and names the composer in the page\'s words', () => {
    const b = mount(sessionSnapshotOf({ blank: true }), undefined, undefined, {
      summaryBlank: true,
      startPage: { address: '/bots/3a2b1c0d-5e6f-4a7b-8c9d-0e1f2a3b4c5d', key: '/bots/:id', composer: true, composerPlaceholder: 'Change this bot' },
    })
    expect(b.slotCalls).toContain('conversation.start:/bots/:id')
    expect(b.view.container.querySelector('[data-composer-seat]')?.hasAttribute('data-composer-hidden')).toBe(false)
    expect(b.view.getByRole('textbox').getAttribute('data-placeholder')).toBe('Change this bot')
  })

  it('sends the message a link left for this tab as a blank Session\'s first message, once', () => {
    window.sessionStorage.setItem(INCOMING_PROMPT_KEY, 'Plan my week')
    try {
      const b = mount(sessionSnapshotOf({ blank: true }), undefined, undefined, { summaryBlank: true })
      expect(b.sink).toHaveBeenCalledTimes(1)
      expect(b.sink).toHaveBeenCalledWith('Plan my week', [], 'queue', expect.any(AbortSignal))
      expect(window.sessionStorage.getItem(INCOMING_PROMPT_KEY)).toBeNull()
    } finally {
      window.sessionStorage.removeItem(INCOMING_PROMPT_KEY)
    }
  })

  it('keeps a link\'s message waiting while the list shows the selected Session has history', () => {
    window.sessionStorage.setItem(INCOMING_PROMPT_KEY, 'Plan my week')
    try {
      // The snapshot still reports blank while history loads; the list does not.
      const b = mount(sessionSnapshotOf({ blank: true, openState: 'loading' }), undefined, undefined, { summaryBlank: false })
      expect(b.sink).not.toHaveBeenCalled()
      expect(window.sessionStorage.getItem(INCOMING_PROMPT_KEY)).toBe('Plan my week')
    } finally {
      window.sessionStorage.removeItem(INCOMING_PROMPT_KEY)
    }
  })

  it('keeps a rejected first prompt engaging instead of returning to the Hero', () => {
    const failed = sessionSnapshotOf({
      blank: true,
      promptAttempted: true,
      awaitingFirstTurn: true,
      promptError: {
        op: 'send',
        error: new RemoteError('session/agent-busy', 'busy', { reason: 'busy' }),
      },
    })

    expect(conversationPhase(failed, EMPTY_CONVERSATION_SNAPSHOT)).toBe('engaging')
    const b = mount(failed, undefined, undefined, { summaryBlank: true })
    expect(b.view.container.querySelector('[data-phase]')?.getAttribute('data-phase')).toBe('active')
  })

  it('active phase: a list-proven non-blank session keeps the docked composer while history opens', () => {
    const b = mount(sessionSnapshotOf({ openState: 'loading' }))
    const root = b.view.container.querySelector('[data-phase]')
    expect(root?.getAttribute('data-phase')).toBe('active')
    expect(b.view.getByRole('textbox')).toBeTruthy()
  })

  it('keeps the docked composer when the list proves history even if the Session snapshot is still blank', () => {
    const b = mount(sessionSnapshotOf({ blank: true, openState: 'open' }))
    const root = b.view.container.querySelector('[data-phase]')
    expect(root?.getAttribute('data-phase')).toBe('active')
    expect(b.view.getByRole('textbox')).toBeTruthy()
  })

  it('keeps the docked composer when the list has no row yet', () => {
    const b = mount(
      sessionSnapshotOf({ blank: true, openState: 'loading' }),
      undefined,
      undefined,
      { omitSummaryRow: true },
    )
    const root = b.view.container.querySelector('[data-phase]')
    expect(root?.getAttribute('data-phase')).toBe('active')
    expect(b.view.getByRole('textbox')).toBeTruthy()
  })

  it('settling phase: a pending session list hides the composer instead of flashing the cold-start hero', () => {
    // A restored session with history has not been selected yet at this point;
    // rendering the hero here shows an empty-session composer that the docked
    // bar then replaces.
    const b = mount(
      sessionSnapshotOf({ blank: true, openState: 'cold' }),
      undefined,
      undefined,
      { noSelection: true, sessionListPending: true },
    )
    const root = b.view.container.querySelector('[data-phase]')
    expect(root?.getAttribute('data-phase')).toBe('settling')
  })

  it('hero phase: a ready list with nothing selected is the genuine cold start', () => {
    const b = mount(
      sessionSnapshotOf({ blank: true, openState: 'cold' }),
      undefined,
      undefined,
      { noSelection: true },
    )
    const root = b.view.container.querySelector('[data-phase]')
    expect(root?.getAttribute('data-phase')).toBe('hero')
  })

  it('cold start: the navigation band and its utilities seat outlive the absent Session', () => {
    const b = mount(
      sessionSnapshotOf({ blank: true, openState: 'cold' }),
      undefined,
      undefined,
      { noSelection: true },
    )
    // The band belongs to the column rather than to a Session: a fresh install
    // opens here, so gating the whole bar on a Session left the signed-in
    // reader's account menu with nothing to render into.
    const host = b.view.container.querySelector('[data-conversation-scroll]')
    const header = b.view.container.querySelector('header')
    expect(header).not.toBeNull()
    expect(host?.contains(header)).toBe(false)
    expect(b.slotCalls).toContain('conversation.navigation.utilities')
    // The Session header's own content stays Session-gated.
    expect(b.slotCalls).not.toContain('conversation.session.header')
    expect(b.slotCalls).not.toContain('conversation.session')
  })

  it('covers the content column with a loader while history is opening', () => {
    mount(sessionSnapshotOf({ openState: 'loading' }))
    const loader = loaderNode()
    expect(loader).not.toBeNull()
    expect(loader?.getAttribute('aria-label')).toBe('正在载入内容')
    expect(loader?.getAttribute('data-hiding')).toBeNull()
  })

  it('shows the content loader immediately when a selected Session is still cold', () => {
    mount(sessionSnapshotOf({ openState: 'cold' }))
    expect(loaderNode()).not.toBeNull()
  })

  it('does not cover a summary-proven blank hero with the content loader', () => {
    mount(
      sessionSnapshotOf({ blank: true, openState: 'loading' }),
      undefined,
      undefined,
      { summaryBlank: true },
    )
    expect(loaderNode()).toBeNull()
  })

  it('fades the content loader away once history is open and painted', () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const b = mount(sessionSnapshotOf({ openState: 'loading' }))
      expect(loaderNode()).not.toBeNull()
      act(() => { b.session.set(sessionSnapshotOf({ openState: 'open' })) })
      expect(loaderNode()?.getAttribute('data-hiding')).toBeNull()
      flushAnimationFrames(2)
      const hiding = loaderNode()
      expect(hiding?.getAttribute('data-hiding')).toBe('true')
      act(() => { vi.advanceTimersByTime(400) })
      expect(loaderNode()).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the header and composer DOM across a Session switch', () => {
    const b = mount(sessionSnapshotOf())
    const header = b.view.container.querySelector('header')
    const box = b.view.getByRole('textbox')
    const seat = b.view.container.querySelector('[data-composer-seat]')
    expect(header).not.toBeNull()
    expect(b.view.container.querySelector('[data-phase]')?.getAttribute('data-phase')).toBe('active')
    b.rerender({ sessionId: sid('s2') })
    expect(b.view.container.querySelector('header')).toBe(header)
    expect(b.view.getByRole('textbox')).toBe(box)
    expect(b.view.container.querySelector('[data-composer-seat]')).toBe(seat)
    expect(b.view.container.querySelector('[data-phase]')?.getAttribute('data-phase')).toBe('active')
  })

  it('covers an already-open Session switch and remounts the body after the overlay is presented', () => {
    const b = mount(sessionSnapshotOf())
    flushAnimationFrames(2)
    expect(loaderNode()?.getAttribute('data-hiding')).toBe('true')
    expect(b.view.getByTestId('view-chat')).toBeTruthy()
    b.rerender({ sessionId: sid('s2') })
    expect(loaderNode()?.getAttribute('data-hiding')).toBeNull()
    expect(b.view.queryByTestId('view-chat')).toBeNull()
    const host = b.view.container.querySelector('[data-conversation-scroll]')
    const hold = host?.querySelector('[data-transcript-hold]')
    const seat = host?.querySelector('[data-composer-seat]')
    expect(hold).not.toBeNull()
    expect(hold?.nextElementSibling).toBe(seat)
    flushAnimationFrames(1)
    expect(b.view.queryByTestId('view-chat')).toBeNull()
    expect(host?.querySelector('[data-transcript-hold]')).not.toBeNull()
    flushAnimationFrames(1)
    expect(b.view.getByTestId('view-chat')).toBeTruthy()
    expect(host?.querySelector('[data-transcript-hold]')).toBeNull()
    expect(loaderNode()?.getAttribute('data-hiding')).toBeNull()
    flushAnimationFrames(2)
    expect(loaderNode()?.getAttribute('data-hiding')).toBe('true')
  })

  it('keeps the content loader out of the session column, its header, and its composer', () => {
    const b = mount(sessionSnapshotOf({ openState: 'loading' }))
    const loader = loaderNode()
    const header = b.view.container.querySelector('header')
    const seat = b.view.container.querySelector('[data-composer-seat]')
    const host = b.view.container.querySelector('[data-conversation-scroll]')
    expect(loader).not.toBeNull()
    expect(header).not.toBeNull()
    expect(seat).not.toBeNull()
    // The cover is the frame's own layer, laid over the column rather than
    // rendered inside it (the column clips it and outranks it).
    expect(loader?.parentElement).toBe(coverLayer)
    expect(b.view.container.contains(loader)).toBe(false)
    expect(host?.contains(loader)).toBe(false)
    expect(header?.contains(loader)).toBe(false)
    expect(seat?.contains(loader)).toBe(false)
    expect(loader?.contains(header)).toBe(false)
    expect(loader?.contains(seat)).toBe(false)
  })

  it('does not show the content loader while the page preloader is still on screen', () => {
    const el = document.createElement('div')
    el.id = 'avn-preloader'
    el.className = 'hide animate'
    document.body.append(el)
    const b = mount(sessionSnapshotOf({ openState: 'loading' }))
    expect(loaderNode()).toBeNull()
    expect(b.view.getByTestId('view-chat')).toBeTruthy()
  })

  it('shows the content loader once the page preloader is screen-hidden', async () => {
    const el = document.createElement('div')
    el.id = 'avn-preloader'
    document.body.append(el)
    mount(sessionSnapshotOf({ openState: 'loading' }))
    expect(loaderNode()).toBeNull()
    await act(async () => {
      el.classList.add('screen-hidden')
      await Promise.resolve()
    })
    expect(loaderNode()).not.toBeNull()
    expect(loaderNode()?.getAttribute('data-hiding')).toBeNull()
  })

  it('startup auto-selection: a summary-proven blank session opens straight into the hero', () => {
    const b = mount(
      sessionSnapshotOf({ blank: true, openState: 'loading' }),
      undefined,
      undefined,
      { summaryBlank: true },
    )
    // The summary already proves the outcome, so the settling hide would only
    // blank the column for the history round-trip.
    const root = b.view.container.querySelector('[data-phase]')
    expect(root?.getAttribute('data-phase')).toBe('hero')
    expect(b.view.getByText(/你在想些什么？/)).toBeTruthy()
    expect(b.view.getByRole('textbox')).toBeTruthy()
  })

  it('same textarea DOM node survives the hero → active flip', () => {
    const b = mount(sessionSnapshotOf({ blank: true }), undefined, undefined, { summaryBlank: true })
    const before = b.view.getByRole('textbox')
    const seat = b.view.container.querySelector('[data-composer-seat]')
    act(() => { b.wiring.setDraft('kept across flip') })
    // First message landed: content exists, phase leaves blank. The composer
    // seat is resident chrome in both phases, so the seat element, the textarea
    // node, and the InputHub draft all survive. The seat is a child of the
    // column's one scroller in both phases, so the flip moves nothing between
    // boxes either.
    b.session.set(sessionSnapshotOf({ blank: false }))
    b.rerender()
    const after = b.view.getByRole('textbox')
    expect(after).toBe(before)
    expect(b.wiring.snapshot.draft).toBe('kept across flip')
    expect(b.store.store.getSnapshot().draft).toBe('kept across flip')
    expect(b.view.container.querySelector('[data-composer-seat]')).toBe(seat)
    expect(b.view.container.querySelector('[data-conversation-scroll]')?.contains(after)).toBe(true)
    expect(b.view.container.querySelector('[data-composer-seat]')?.contains(after)).toBe(true)
    expect(b.view.getByTestId('view-chat')).toBeTruthy()
  })

  it('keeps the Chat fallback selected by id when a view is inserted before it', () => {
    const viewTabs: ViewTab[] = [
      { id: 'chat', label: 'Chat' },
      { id: 'trajectory', label: 'Trajectory' },
    ]
    const b = mount(sessionSnapshotOf(), undefined, undefined, { viewTabs })
    // A removed dynamic view leaves its persisted id behind. The visible
    // fallback is Chat and must stay Chat when another lower-order view lands.
    act(() => { b.store.actions.setView('removed-view') })
    expect(b.view.getByTestId('view-chat')).toBeTruthy()

    viewTabs.unshift({ id: 'new-view', label: 'New view' })
    b.rerender()

    expect(b.view.getByTestId('view-chat')).toBeTruthy()
    expect(b.view.queryByTestId('view-new-view')).toBeNull()
    // The header's options foldout lists the Views the reader is not in: the
    // inserted View is offered and the Chat fallback the reader is still on is
    // not, which is how the header states the active View.
    fireEvent.click(b.view.getByLabelText('选项'))
    const rows = b.view.getAllByRole('menuitem').map(row => row.textContent)
    expect(rows).toContain('查看New view')
    expect(rows).not.toContain('查看Chat')
  })

  it('keeps the Hero composer usable while the workspace list has not settled', () => {
    // The Hero no longer names a workspace, so the only thing the owning
    // Workspace still answers is whether the composer is inert. While the list
    // is still loading the cwd bridges the answer, so a reader whose workspace
    // exists is not held at the inert posture for the length of the first pull.
    const b = mount(sessionSnapshotOf({ blank: true }), [], undefined, {
      summaryBlank: true,
      workspacePhase: 'pending',
    })
    const box = b.view.getByRole('textbox')
    expect(box.getAttribute('aria-disabled')).not.toBe('true')
    expect(box.getAttribute('contenteditable')).toBe('true')
  })

  it('blank session keeps a plain composer: the Hero carries no workspace row', () => {
    const b = mount(sessionSnapshotOf({ blank: true }), undefined, undefined, { summaryBlank: true })
    // The row that used to sit above the composer is gone, so neither of its
    // two slots has a render site and the composer is never a picker trigger.
    expect(b.slotCalls).not.toContain('conversation.hero.workspace')
    expect(b.slotCalls).not.toContain('conversation.hero.agentPreset')
    expect(b.view.queryByRole('button', { name: '选择工作区' })).toBeNull()
    const box = b.view.getByRole('textbox')
    expect(box.getAttribute('aria-haspopup')).toBeNull()
    expect(box.getAttribute('contenteditable')).toBe('true')
    expect(b.retargetWorkspace).not.toHaveBeenCalled()
  })

  it('prompt failure opens the promptError dialog (ordinary failure, no transaction UI)', () => {
    const b = mount(sessionSnapshotOf({
      promptError: { op: 'send', error: { code: 'offline', message: 'Message send failed' } as never },
    }))
    expect(b.view.getByRole('dialog').textContent).toContain('Message send failed')
    expect(b.view.queryByRole('button', { name: 'Retry' })).toBeNull()
  })

  it('leaves the width axis to CSS: no column width is published from script', () => {
    const b = mount(sessionSnapshotOf())
    const root = b.view.container.querySelector('[data-phase]') as HTMLElement
    Object.defineProperty(root, 'offsetWidth', { value: 1200, configurable: true })
    act(() => { fireResize(root) })
    // The column width reaches CSS as the centre column's 100cqi. Publishing it
    // from a resize observer wrote an inherited custom property on an ancestor
    // of the whole transcript once per animation frame, which invalidated style
    // for every element below it and stalled the sidebar's slide.
    expect(root.style.getPropertyValue('--avn-conversation-column-width')).toBe('')
    // No dragged preference: the attribute-selected clamp stays off, so the
    // baseline term applies.
    expect(root.getAttribute('data-chat-user-width')).toBeNull()
    expect(root.style.getPropertyValue('--avn-chat-user-width')).toBe('')
  })

  it('publishes a moving composer height to the layer above it, and to the root once it rests', () => {
    vi.useFakeTimers()
    try {
      const b = mount(sessionSnapshotOf())
      const root = b.view.container.querySelector('[data-phase]') as HTMLElement
      const seat = b.view.container.querySelector('[data-composer-seat]') as HTMLElement
      const chrome = b.view.container.querySelector('[data-conversation-chrome]') as HTMLElement
      const height = (value: number): void => {
        seat.getBoundingClientRect = () => ({ top: 0, height: value }) as DOMRect
        act(() => { fireResize(seat) })
      }
      height(200)
      act(() => { vi.runAllTimers() })
      expect(root.style.getPropertyValue('--avn-composer-seat-height')).toBe('200px')
      // A fold of the to-dos reports a height per frame. Each written on the
      // root restyled every element of the transcript, which stuttered the fold.
      height(260)
      height(320)
      expect(root.style.getPropertyValue('--avn-composer-seat-height')).toBe('200px')
      expect(chrome.style.getPropertyValue('--avn-composer-seat-height')).toBe('320px')
      act(() => { vi.runAllTimers() })
      expect(root.style.getPropertyValue('--avn-composer-seat-height')).toBe('320px')
      expect(chrome.style.getPropertyValue('--avn-composer-seat-height')).toBe('')
    } finally {
      vi.useRealTimers()
    }
  })

  it('drag → persist → window clamp round-trip on a width handle', () => {
    const b = mount(sessionSnapshotOf())
    const root = b.view.container.querySelector('[data-phase]') as HTMLElement
    Object.defineProperty(root, 'offsetWidth', { value: 1600, configurable: true })
    act(() => { fireResize(root) })
    const handle = b.view.container.querySelector('[data-width-handle="right"]') as HTMLElement
    expect(handle).not.toBeNull()
    // jsdom lacks pointer capture: emulate per-element so hasPointerCapture
    // gates pass; the finally block restores the original descriptors so the
    // stubs cannot leak into later tests.
    const names = ['setPointerCapture', 'releasePointerCapture', 'hasPointerCapture'] as const
    const originals = names.map(name =>
      [name, Object.getOwnPropertyDescriptor(Element.prototype, name)] as const)
    const captured = new Set<Element>()
    Element.prototype.setPointerCapture = function () { captured.add(this) }
    Element.prototype.releasePointerCapture = function () { captured.delete(this) }
    Element.prototype.hasPointerCapture = function () { return captured.has(this) }
    try {
      // The base is the rendered gap between the handles; jsdom measures every
      // rect as zero, so the drag starts at the floor (640). Dragging the right
      // handle outward by 25px widens by 2×25 = 50 → 690, inside the column's
      // own bound (1600 − 48 = 1552).
      fireEvent.pointerDown(handle, { pointerId: 1, clientX: 800, clientY: 300 })
      fireEvent.pointerUp(handle, { pointerId: 1, clientX: 825, clientY: 300 })
      expect(root.style.getPropertyValue('--avn-chat-user-width')).toBe('690px')
      expect(localStorage.getItem('avn.conversation.contentWidth')).toBe('690')
      expect(root.getAttribute('data-chat-user-width')).toBe('')
      // Window shrinks: script publishes nothing. The preference rides the DOM
      // unchanged and CSS clamps what is displayed against the live column
      // (clamp(640px, pref, max(640px, 100cqi - 176px))), so a narrower window
      // never rewrites the stored width.
      Object.defineProperty(root, 'offsetWidth', { value: 900, configurable: true })
      act(() => { fireResize(root) })
      expect(root.style.getPropertyValue('--avn-chat-user-width')).toBe('690px')
      expect(localStorage.getItem('avn.conversation.contentWidth')).toBe('690')
      // A press without travel (a real double-click delivers two such
      // press/release rounds) must not commit the clamped display value over
      // the stored preference.
      fireEvent.pointerDown(handle, { pointerId: 1, clientX: 800, clientY: 300 })
      fireEvent.pointerUp(handle, { pointerId: 1, clientX: 800, clientY: 300 })
      expect(localStorage.getItem('avn.conversation.contentWidth')).toBe('690')
      expect(root.style.getPropertyValue('--avn-chat-user-width')).toBe('690px')
      // No reset affordance on the handle: double-click leaves the preference alone.
      fireEvent.doubleClick(handle)
      expect(localStorage.getItem('avn.conversation.contentWidth')).toBe('690')
    } finally {
      for (const [name, descriptor] of originals) {
        if (descriptor === undefined) Reflect.deleteProperty(Element.prototype, name)
        else Object.defineProperty(Element.prototype, name, descriptor)
      }
    }
  })

  it('sizes the Hero column with the same width handles as a settled chat', () => {
    // The hero is a settled column: dragging one of its handles sizes the
    // composer and the transcript the chat will grow into.
    const b = mount(sessionSnapshotOf({ blank: true }), undefined, undefined, { summaryBlank: true })
    expect(b.view.container.querySelector('[data-phase]')?.getAttribute('data-phase')).toBe('hero')
    expect([...b.view.container.querySelectorAll('[data-width-handle]')]
      .map(node => node.getAttribute('data-width-handle'))).toEqual(['left', 'right'])
  })
})
