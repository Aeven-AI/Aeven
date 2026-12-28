import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type {
  ISessions, SessionListState, SessionSummary,
} from '@aeven/api-session-controller/client'
import type {
  IWorkspaces, WorkspaceId, WorkspaceSnapshot, WorkspaceView,
} from '@aeven/api-workspace-controller/client'
import type { ClientRemote, DirectoryListing } from '@aeven/api-remotes/client'
import { RemoteError } from '@aeven/client-test-runtime'
import type { RemoteResult } from '@aeven/api-remotes/client'
import { SessionId } from '@aeven/session/types'
import { DirectoryBrowseError, UiWorkspaceService } from '../src/client/navigation.ts'
import { BrowserSessionUrlNavigation, type SessionUrlNavigation, type SessionUrlWindow } from '../src/client/session-url.ts'

const sid = (id: string): SessionId => SessionId(id)
const wid = (id: string): WorkspaceId => id as WorkspaceId

afterEach(() => {
  vi.restoreAllMocks()
})

function workspace(
  id: string,
  sessionIds: readonly SessionId[] = [],
  createdAt = '2026-01-01T00:00:00.000Z',
): WorkspaceView {
  return {
    workspaceId: wid(id),
    isDefault: false, isBuiltIn: false,
    kind: 'folder',
    path: `/w/${id}`,
    title: id,
    sessionIds,
    files: null,
    shared: false,
    createdAt,
    updatedAt: createdAt,
    trashedAt: null,
  }
}

/**
 * The built-in Chats registration as the Host projects it: virtual, so it
 * carries no directory of its own for its chats to sit in.
 */
function chats(sessionIds: readonly SessionId[] = []): WorkspaceView {
  return {
    workspaceId: wid('chats'),
    isDefault: true, isBuiltIn: true,
    kind: 'virtual',
    path: null,
    title: 'Chats',
    sessionIds,
    files: null,
    shared: false,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    trashedAt: null,
  }
}

function summary(id: string, overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id: sid(id),
    createdAt: 0,
    displayTitle: id, title: id,
    running: false,
    blank: false,
    updatedAt: 0,
    ...overrides,
  }
}

function sessionState(
  summaries: readonly SessionSummary[] = [],
  current?: SessionId,
  phase: SessionListState['phase'] = 'ready',
): SessionListState {
  return {
    ids: summaries.map(item => item.id),
    byId: Object.fromEntries(summaries.map(item => [item.id, item])),
    current,
    phase,
    subagentsByParent: {},
    jobsBySession: {},
    currentAddress: undefined,
  }
}

function workspaceState(
  items: WorkspaceSnapshot['items'] = [],
  archivedSessionIds: readonly SessionId[] = [],
  phase: WorkspaceSnapshot['phase'] = 'ready',
): WorkspaceSnapshot {
  return {
    items,
    archivedSessionIds, trashedSessions: [],
    phase,
    state: phase === 'ready' ? 'idle' : 'loading',
    error: null,
  }
}

class MutableSource<T> {
  private readonly listeners = new Set<() => void>()

  constructor(private value: T) {}

  getSnapshot(): T {
    return this.value
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  set(value: T): void {
    this.value = value
    for (const listener of [...this.listeners]) listener()
  }

  update(update: (value: T) => T): void {
    this.set(update(this.value))
  }

  listenersSnapshot(): readonly (() => void)[] {
    return [...this.listeners]
  }
}

class FakeSessionSnapshot {
  private readonly listeners = new Set<() => void>()

  constructor(private openState: 'cold' | 'loading' | 'open' | 'error' = 'cold') {}

  getSnapshot(): { openState: 'cold' | 'loading' | 'open' | 'error' } {
    return { openState: this.openState }
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  setOpenState(openState: 'cold' | 'loading' | 'open' | 'error'): void {
    this.openState = openState
    for (const listener of [...this.listeners]) listener()
  }
}

class FakeSessions {
  readonly list: MutableSource<SessionListState>
  readonly create: ReturnType<typeof vi.fn<ISessions['create']>>
  readonly open: ReturnType<typeof vi.fn<(id: SessionId) => void>>
  readonly expectOpen = vi.fn<(id: SessionId) => void>()
  readonly clear: ReturnType<typeof vi.fn<() => void>>
  /** These fixtures hold no subagent conversation, so no address resolves to a parent. */
  readonly subagentAddress = vi.fn<ISessions['subagentAddress']>(() => undefined)
  readonly faces = new Map<SessionId, FakeSessionSnapshot>()

  constructor(initial: SessionListState) {
    this.list = new MutableSource(initial)
    this.create = vi.fn<ISessions['create']>(async options =>
      options?.sessionId ?? sid(`created-${String(options?.workspaceId ?? 'none')}`))
    this.open = vi.fn((id: SessionId) => {
      this.list.update(state => ({ ...state, current: id }))
    })
    this.clear = vi.fn(() => {
      this.list.update(state => ({ ...state, current: undefined }))
    })
  }

  binding(id: SessionId): { session: FakeSessionSnapshot } | undefined {
    const session = this.faces.get(id)
    return session === undefined ? undefined : { session }
  }

  face(
    id: SessionId,
    openState: 'cold' | 'loading' | 'open' | 'error' = 'cold',
  ): FakeSessionSnapshot {
    const existing = this.faces.get(id)
    if (existing !== undefined) return existing
    const created = new FakeSessionSnapshot(openState)
    this.faces.set(id, created)
    return created
  }
}

class FakeSessionUrl implements SessionUrlNavigation {
  readonly pushes: Array<SessionId | undefined> = []
  readonly replacements: Array<SessionId | undefined> = []
  private readonly listeners = new Set<() => void>()
  /** False while the address is another surface's, as `/i/<id>` is. */
  private owned = true

  constructor(private current?: SessionId) {}

  ownsAddress(): boolean {
    return this.owned
  }

  registerStart(): () => void {
    return () => {}
  }

  readStart(): string | undefined {
    return undefined
  }

  matchStart(): string | undefined {
    return undefined
  }

  pushStart(): void {}

  subscribeAddress(): () => void {
    return () => {}
  }

  read(): SessionId | undefined {
    return this.owned ? this.current : undefined
  }

  // Like the browser projection, writes leave another surface's address alone.
  push(sessionId: SessionId | undefined): void {
    if (!this.owned) return
    this.current = sessionId
    this.pushes.push(sessionId)
  }

  replace(sessionId: SessionId | undefined): void {
    if (!this.owned) return
    this.current = sessionId
    this.replacements.push(sessionId)
  }

  /** Browser Back/Forward onto another surface's address. */
  leave(): void {
    this.owned = false
    for (const listener of [...this.listeners]) listener()
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  navigate(sessionId: SessionId | undefined): void {
    this.owned = true
    this.current = sessionId
    for (const listener of [...this.listeners]) listener()
  }
}

class FakeWorkspaces implements IWorkspaces {
  readonly list: MutableSource<WorkspaceSnapshot>
  readonly archiveCalls: SessionId[] = []
  onArchive: IWorkspaces['archiveSession'] = async (sessionId) => {
    this.list.update(state => ({
      ...state,
      archivedSessionIds: [...state.archivedSessionIds, sessionId],
    }))
  }

  declare readonly create: IWorkspaces['create']
  declare readonly rename: IWorkspaces['rename']
  declare readonly bind: IWorkspaces['bind']
  declare readonly getFiles: IWorkspaces['getFiles']
  declare readonly conflicts: IWorkspaces['conflicts']
  declare readonly resolveConflict: IWorkspaces['resolveConflict']
  declare readonly delete: IWorkspaces['delete']
  declare readonly insertBefore: IWorkspaces['insertBefore']
  declare readonly insertSessionBefore: IWorkspaces['insertSessionBefore']

  constructor(initial: WorkspaceSnapshot) {
    this.list = new MutableSource(initial)
  }

  archiveSession(sessionId: SessionId): Promise<void> {
    this.archiveCalls.push(sessionId)
    return this.onArchive(sessionId)
  }

  unarchiveSession(): Promise<void> {
    return Promise.resolve()
  }

  trash(): Promise<void> {
    return Promise.resolve()
  }

  restore(): Promise<void> {
    return Promise.resolve()
  }
}

const listing: DirectoryListing = {
  path: '/home/u',
  home: '/home/u',
  crumbs: [{ name: '/', path: '/', hidden: false }],
  entries: [{ name: 'project', path: '/home/u/project', hidden: false }],
  truncated: false,
}

/** The directory-picking Remote namespace, recorded and scripted per case. */
class FakeDirectoryPicker {
  readonly calls: { method: string; payload: unknown }[] = []

  onPick: () => Promise<RemoteResult<string | null>> = () => Promise.resolve({ ok: true, value: null })
  onList: () => Promise<RemoteResult<DirectoryListing>> = () => Promise.resolve({ ok: true, value: listing })
  onCreateDirectory: () => Promise<RemoteResult<string>> =
    () => Promise.resolve({ ok: true, value: '/home/u/new' })

  readonly remote: ClientRemote['directoryPicker'] = {
    pick: () => this.record('pick', {}, this.onPick()),
    list: (path?: string) => this.record('list', { path }, this.onList()),
    createDirectory: (path: string, name: string) =>
      this.record('createDirectory', { path, name }, this.onCreateDirectory()),
  }

  callsOf(method: string): unknown[] {
    return this.calls.filter(call => call.method === method).map(call => call.payload)
  }

  private record<T>(method: string, payload: unknown, result: Promise<T>): Promise<T> {
    this.calls.push({ method, payload })
    return result
  }
}

interface BenchOptions {
  readonly workspaces?: WorkspaceSnapshot
  readonly sessions?: SessionListState
  readonly sessionUrl?: FakeSessionUrl
  /** A real address-bar projection, for cases that read start addresses; it replaces the fake. */
  readonly browserUrl?: SessionUrlNavigation
}

function bench(options: BenchOptions = {}) {
  const ctx = new Context()
  const directoryPicker = new FakeDirectoryPicker()
  const workspaces = new FakeWorkspaces(options.workspaces ?? workspaceState([], [], 'pending'))
  const sessions = new FakeSessions(options.sessions ?? sessionState([], undefined, 'pending'))
  const sessionUrl = options.sessionUrl ?? new FakeSessionUrl()
  const uiWorkspace = new UiWorkspaceService(
    ctx,
    directoryPicker.remote,
    workspaces,
    sessions as unknown as ISessions,
    options.browserUrl ?? sessionUrl,
  )
  return { ctx, directoryPicker, sessions, sessionUrl, uiWorkspace, workspaces }
}

async function flush(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
}

describe('UiWorkspaceService', () => {
  it('projects Session selection into history and follows browser navigation', async () => {
    const first = summary('first')
    const second = summary('second')
    const requested = new FakeSessionUrl(second.id)
    const routed = bench({
      sessions: sessionState([first, second], first.id),
      workspaces: workspaceState([workspace('one', [first.id, second.id])]),
      sessionUrl: requested,
    })
    expect(routed.sessions.open).toHaveBeenCalledWith(second.id)
    expect(routed.sessionUrl.pushes).toEqual([])

    routed.sessions.open(first.id)
    expect(routed.sessionUrl.pushes).toEqual([first.id])
    routed.sessionUrl.navigate(second.id)
    expect(routed.sessions.open).toHaveBeenLastCalledWith(second.id)
    expect(routed.sessionUrl.pushes).toEqual([first.id])
    routed.sessionUrl.navigate(undefined)
    // An address naming no chat starts a New Session, exactly as the New
    // Session action does: the selection is replaced rather than cleared, so
    // the page keeps a composer.
    expect(routed.sessions.clear).not.toHaveBeenCalled()
    await flush()
    expect(routed.sessions.create).toHaveBeenCalledWith({ workspaceId: wid('one') })
    await vi.waitFor(() => {
      expect(routed.sessions.open).toHaveBeenLastCalledWith(sid('created-one'))
    })

    routed.sessionUrl.navigate(sid('missing'))
    // The unknown id leaves the address bar, and the Session it replaced stays
    // selected.
    expect(routed.sessionUrl.replacements).toEqual([sid('created-one')])
    expect(routed.sessions.open.mock.calls.map(call => call[0])).toEqual([
      second.id, first.id, second.id, sid('created-one'),
    ])

    await routed.ctx.fiber.dispose()
    routed.sessionUrl.navigate(first.id)
    expect(routed.sessions.open).toHaveBeenCalledTimes(4)
  })

  it('leaves another surface\'s address alone and resumes on the chat\'s', () => {
    const first = summary('first')
    const second = summary('second')
    const routed = bench({
      sessions: sessionState([first, second], first.id),
      workspaces: workspaceState([workspace('one', [first.id, second.id])]),
    })
    expect(routed.sessionUrl.replacements).toEqual([first.id])

    // Back into Imagine: no New Session starts, and a selection change made
    // meanwhile writes no chat address over it.
    routed.sessionUrl.leave()
    routed.sessions.open(second.id)
    expect(routed.sessions.create).not.toHaveBeenCalled()
    expect(routed.sessionUrl.pushes).toEqual([])

    // Forward to a chat address: navigation follows it again.
    routed.sessionUrl.navigate(first.id)
    expect(routed.sessions.open).toHaveBeenLastCalledWith(first.id)
  })

  it('creates the chat an opening address names before any Session has it', async () => {
    // Following a New Session link in a new window is the case this serves: the
    // address was published before the chat existed, so the id it names is not
    // in the list yet and the window must claim it rather than fall back.
    const existing = summary('existing')
    const linked = sid('session-linked')
    const b = bench({
      sessions: sessionState([existing], existing.id),
      workspaces: workspaceState([workspace('home', [existing.id])]),
      sessionUrl: new FakeSessionUrl(linked),
    })
    b.sessions.create.mockImplementation(async options => options?.sessionId ?? sid('host-minted'))

    await vi.waitFor(() => {
      expect(b.sessions.open).toHaveBeenLastCalledWith(linked)
    })
    // The address's own id is the one created, so the new window shows the chat
    // the link promised instead of the previously current Session.
    expect(b.sessions.create).toHaveBeenCalledWith({
      workspaceId: wid('home'),
      sessionId: linked,
    })
    // Claimed outright: the URL is kept, never rewritten away.
    expect(b.sessionUrl.replacements).toEqual([])
  })

  it('opens the chat a moved chat\'s old address now belongs to, and takes the address there', async () => {
    // A notification or another window can still name the id a chat had before it was shared: the Host answers
    // the creation with the chat that holds its log.
    const existing = summary('existing')
    const old = sid('session-old')
    const moved = sid('session-moved')
    const b = bench({
      workspaces: workspaceState([workspace('home', [existing.id])]),
      sessionUrl: new FakeSessionUrl(old),
    })
    b.sessions.create.mockImplementation(async () => moved)
    b.sessions.list.update(() => sessionState([existing], existing.id))

    await vi.waitFor(() => {
      expect(b.sessions.open).toHaveBeenLastCalledWith(moved)
    })
    expect(b.sessions.create).toHaveBeenCalledWith({ workspaceId: wid('home'), sessionId: old })
    // Replaced, not pushed: Back must not return to the old address and land here again.
    expect(b.sessionUrl.replacements).toEqual([moved])
  })

  it('abandons an opening address it cannot claim', async () => {
    // The lists have arrived but no Workspace exists to host the chat, so there
    // is nothing to create and the window must not present a URL naming a
    // Session that will never exist.
    const b = bench({
      sessions: sessionState([], undefined, 'ready'),
      workspaces: workspaceState([], [], 'ready'),
      sessionUrl: new FakeSessionUrl(sid('session-orphan')),
    })
    await flush()
    expect(b.sessions.create).not.toHaveBeenCalled()
    expect(b.sessionUrl.replacements).toEqual([undefined])
  })

  it('asks for the first page of the chat its opening address names while both lists are still loading', () => {
    const named = bench({ sessionUrl: new FakeSessionUrl(sid('named')) })
    expect(named.sessions.expectOpen).toHaveBeenCalledExactlyOnceWith(sid('named'))
    expect(named.sessions.open).not.toHaveBeenCalled()

    expect(bench().sessions.expectOpen).not.toHaveBeenCalled()
  })

  it('leaves the selection alone when the opening address already names it', () => {
    // Reconciling the first address must not re-open the Session the shell
    // already restored: that would push a second history entry for it.
    const first = summary('first')
    const b = bench({
      sessions: sessionState([first], first.id),
      workspaces: workspaceState([workspace('one', [first.id])]),
      sessionUrl: new FakeSessionUrl(first.id),
    })
    expect(b.sessions.open).not.toHaveBeenCalled()
    expect(b.sessionUrl.pushes).toEqual([])
  })

  it('ignores Back and Forward before the shell settles, while the list reloads, and on the current Session', () => {
    const first = summary('first')
    const url = new FakeSessionUrl(first.id)
    const b = bench({
      sessions: sessionState([first], first.id, 'pending'),
      workspaces: workspaceState([workspace('one', [first.id])], [], 'pending'),
      sessionUrl: url,
    })

    // Before the first lists arrive there is no selection to reconcile a
    // history entry against; the address is answered once they do.
    url.navigate(sid('early'))
    expect(b.sessions.open).not.toHaveBeenCalled()
    expect(b.sessions.clear).not.toHaveBeenCalled()

    b.workspaces.list.set(workspaceState([workspace('one', [first.id])]))
    b.sessions.list.set(sessionState([first], first.id))
    b.sessions.open.mockClear()

    // A history entry naming the Session already selected asks for no move.
    url.navigate(first.id)
    expect(b.sessions.open).not.toHaveBeenCalled()
    expect(b.sessions.clear).not.toHaveBeenCalled()

    // A reloading list cannot say whether the requested Session exists, so the
    // address is left alone until it settles again.
    b.sessions.list.set(sessionState([first], first.id, 'pending'))
    url.navigate(sid('while-pending'))
    expect(b.sessions.open).not.toHaveBeenCalled()
    expect(b.sessions.clear).not.toHaveBeenCalled()
  })

  it('replaces the initial entry before pushing later Session changes', () => {
    const first = summary('first')
    const second = summary('second')
    const b = bench({
      sessions: sessionState([first, second], first.id),
      workspaces: workspaceState([workspace('one', [first.id, second.id])]),
    })
    expect(b.sessionUrl.replacements).toEqual([first.id])
    b.sessions.open(second.id)
    b.sessions.clear()
    expect(b.sessionUrl.pushes).toEqual([second.id, undefined])
  })

  it('reuses only an unarchived member blank and coalesces concurrent creation', async () => {
    const b = bench()
    const memberBlank = sid('member-blank')
    const archivedBlank = sid('archived-blank')
    const summaries: readonly SessionSummary[] = [
      summary('stray', { blank: true, cwd: '/w/alpha' }),
      summary('member-blank', { blank: true, cwd: '/w/alpha' }),
      summary('active', { cwd: '/w/beta' }),
      summary('archived-blank', { blank: true, cwd: '/w/gamma' }),
    ]
    b.workspaces.list.set(workspaceState([
      workspace('alpha', [memberBlank]),
      workspace('beta', [sid('active')]),
      workspace('gamma', [archivedBlank]),
    ], [archivedBlank]))
    b.sessions.list.set({
      ...sessionState(summaries, memberBlank),
      ids: [sid('missing'), ...summaries.map(item => item.id)],
    })

    await expect(Promise.all([
      b.uiWorkspace.connectWorkspace(wid('alpha')),
      b.uiWorkspace.connectWorkspace(wid('alpha')),
    ])).resolves.toEqual([memberBlank, memberBlank])
    expect(b.sessions.create).not.toHaveBeenCalled()

    const creation = Promise.withResolvers<SessionId>()
    b.sessions.create.mockImplementation(() => creation.promise)
    const first = b.uiWorkspace.connectWorkspace(wid('beta'))
    const second = b.uiWorkspace.connectWorkspace(wid('beta'))
    expect(b.sessions.create).toHaveBeenCalledTimes(1)
    creation.resolve(sid('fresh-beta'))
    await expect(Promise.all([first, second])).resolves.toEqual([sid('fresh-beta'), sid('fresh-beta')])

    b.sessions.create.mockImplementation(async options => sid(`fresh-${String(options?.workspaceId)}`))
    await expect(b.uiWorkspace.connectWorkspace(wid('gamma'))).resolves.toBe(sid('fresh-gamma'))
    expect(b.sessions.create).toHaveBeenLastCalledWith({ workspaceId: wid('gamma') })
    await expect(b.uiWorkspace.connectWorkspace(wid('ghost')))
      .rejects.toThrow('uiWorkspace.connectWorkspace: unknown workspace ghost')
  })

  it('in a shared project\'s workspace, reuses only a blank it created with the same privacy', async () => {
    // A shared project's workspace also lists the other members' chats, so their blank chat is never adopted.
    const othersBlank = sid('others-blank')
    const b = bench({
      sessions: sessionState([summary('others-blank', { blank: true, cwd: '/w/project' })], othersBlank),
      workspaces: workspaceState([{ ...workspace('project', [othersBlank]), shared: true }]),
    })
    b.sessions.create.mockImplementation(async options => sid(options?.private === true ? 'mine-private' : 'mine-shared'))

    await expect(b.uiWorkspace.connectWorkspace(wid('project'))).resolves.toBe(sid('mine-shared'))
    expect(b.sessions.create).toHaveBeenLastCalledWith({ workspaceId: wid('project') })
    await expect(b.uiWorkspace.connectWorkspace(wid('project'), undefined, true)).resolves.toBe(sid('mine-private'))
    expect(b.sessions.create).toHaveBeenLastCalledWith({ workspaceId: wid('project'), private: true })

    const created = [summary('others-blank', { blank: true, cwd: '/w/project' }),
      summary('mine-shared', { blank: true, cwd: '/w/project' }), summary('mine-private', { blank: true, cwd: '/w/project' })]
    b.workspaces.list.set(workspaceState([{ ...workspace('project', created.map(item => item.id)), shared: true }]))
    b.sessions.list.set(sessionState(created, othersBlank))
    await expect(b.uiWorkspace.connectWorkspace(wid('project'), undefined, true)).resolves.toBe(sid('mine-private'))
    await expect(b.uiWorkspace.connectWorkspace(wid('project'))).resolves.toBe(sid('mine-shared'))
    expect(b.sessions.create).toHaveBeenCalledTimes(2)

    b.uiWorkspace.startPrivateSession(wid('project'))
    await vi.waitFor(() => {
      expect(b.sessions.open).toHaveBeenLastCalledWith(sid('mine-private'))
    })
  })

  it('reuses the built-in Chats blank, whose chats have no directory to match', async () => {
    // Chats is virtual: every chat in it is accounted to it while sharing no
    // directory with it, so a cwd equality would never hold and each New
    // Session would create a second empty chat and strand unsent text in the
    // first one — the reported difference from a folder Workspace.
    const blank = sid('chats-blank')
    const b = bench({
      sessions: sessionState([
        summary('chats-blank', { blank: true }),
        summary('chats-active'),
      ], blank),
      workspaces: workspaceState([chats([blank, sid('chats-active')])]),
    })

    await expect(b.uiWorkspace.connectWorkspace(wid('chats'))).resolves.toBe(blank)
    expect(b.sessions.create).not.toHaveBeenCalled()
  })

  it('targets an explicit, current-session, then recent Workspace and reports failed starts', async () => {
    const current = summary('current', { cwd: '/w/current-home', updatedAt: 1 })
    const recent = summary('recent', { cwd: '/w/recent-home', updatedAt: 2 })
    const b = bench({
      sessions: sessionState([current, recent], current.id),
      workspaces: workspaceState([
        workspace('current-home', [current.id]),
        workspace('recent-home', [recent.id]),
      ]),
    })
    b.sessions.create.mockImplementation(async options => sid(`opened-${String(options?.workspaceId)}`))

    b.uiWorkspace.startSession(wid('recent-home'))
    await vi.waitFor(() => {
      expect(b.sessions.open).toHaveBeenLastCalledWith(sid('opened-recent-home'))
    })

    b.sessions.open(current.id)
    b.uiWorkspace.startSession()
    await vi.waitFor(() => {
      expect(b.sessions.open).toHaveBeenLastCalledWith(sid('opened-current-home'))
    })

    b.sessions.clear()
    b.uiWorkspace.startSession()
    await vi.waitFor(() => {
      expect(b.sessions.open).toHaveBeenLastCalledWith(sid('opened-recent-home'))
    })

    const empty = bench()
    empty.uiWorkspace.startSession()
    // With no Workspace to target, the New Session is created outside one:
    // clearing the selection instead would leave a page with no composer.
    await vi.waitFor(() => {
      expect(empty.sessions.open).toHaveBeenLastCalledWith(sid('created-none'))
    })
    expect(empty.sessions.create).toHaveBeenCalledWith({})
    expect(empty.sessions.clear).not.toHaveBeenCalled()

    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    b.sessions.create.mockRejectedValueOnce(new Error('create failed'))
    b.uiWorkspace.startSession(wid('recent-home'))
    await vi.waitFor(() => {
      expect(warning).toHaveBeenCalledWith('new session failed:', expect.any(Error))
    })
  })

  it('creates a link-named Session under the id the link published', async () => {
    // The New Session control is a real anchor, so the id has to exist before
    // there is a Session to name: the address is minted up front and the Host
    // is then asked to create exactly that chat.
    const home = summary('home', { cwd: '/w/home', updatedAt: 1 })
    const b = bench({
      sessions: sessionState([home], home.id),
      workspaces: workspaceState([workspace('home', [home.id])]),
    })
    b.sessions.create.mockImplementation(async options => options?.sessionId ?? sid('minted-by-host'))

    const target = b.uiWorkspace.newSessionHref()
    // A bare path for the address bar, and the prefixed id the client carries.
    expect(target.href).toBe(`/c/${target.sessionId.slice('session-'.length)}`)
    expect(target.sessionId.startsWith('session-')).toBe(true)

    b.uiWorkspace.startSession(undefined, target.sessionId)
    await vi.waitFor(() => {
      expect(b.sessions.open).toHaveBeenLastCalledWith(target.sessionId)
    })
    // Created under the published id rather than a Host-minted one, so the
    // address that was opened and the Session that appears are the same chat.
    expect(b.sessions.create).toHaveBeenLastCalledWith({
      workspaceId: wid('home'),
      sessionId: target.sessionId,
    })
  })

  it('re-arms the New Session address on every ask', async () => {
    // A link nobody activates must not reserve an id, and a link that has been
    // activated must stop naming a live Session, so each ask is a fresh chat.
    const home = summary('home', { cwd: '/w/home', updatedAt: 1 })
    const b = bench({
      sessions: sessionState([home], home.id),
      workspaces: workspaceState([workspace('home', [home.id])]),
    })

    const first = b.uiWorkspace.newSessionHref()
    const second = b.uiWorkspace.newSessionHref()

    expect(first.sessionId).not.toBe(second.sessionId)
    expect(first.href).not.toBe(second.href)
    expect(first.href).toMatch(/^\/c\/[0-9a-f-]{36}$/)
  })

  it('opens the recent Workspace after both baselines arrive', async () => {
    const b = bench()
    b.sessions.create.mockResolvedValue(sid('initial'))

    const stableFirst = workspace('stable-first', [], '2026-01-01T00:00:00.000Z')
    const recent = workspace('recent', [], '2026-01-02T00:00:00.000Z')
    b.workspaces.list.set(workspaceState([stableFirst, recent]))
    expect(b.sessions.create).not.toHaveBeenCalled()
    b.sessions.list.set(sessionState())

    await vi.waitFor(() => {
      expect(b.sessions.open).toHaveBeenCalledWith(sid('initial'))
    })
    expect(b.sessions.create).toHaveBeenCalledWith({ workspaceId: wid('recent') })
    expect(b.workspaces.list.getSnapshot().items.map(item => item.workspaceId)).toEqual([
      wid('stable-first'), wid('recent'),
    ])
  })

  it('uses Workspace creation time when members are absent and preserves Host tie order', async () => {
    const b = bench()
    b.sessions.create.mockResolvedValue(sid('initial'))

    b.workspaces.list.set(workspaceState([
      workspace('newest', [sid('missing')], '2026-03-01T00:00:00.000Z'),
      workspace('same-time', [], '2026-03-01T00:00:00.000Z'),
      workspace('older', [], '2026-01-01T00:00:00.000Z'),
    ]))
    b.sessions.list.set(sessionState())

    await vi.waitFor(() => {
      expect(b.sessions.open).toHaveBeenCalledWith(sid('initial'))
    })
    expect(b.sessions.create).toHaveBeenCalledWith({ workspaceId: wid('newest') })
  })

  it('retries failed initial selection and never overwrites a later selection', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const b = bench()
    let attempts = 0
    b.sessions.create.mockImplementation(() => ++attempts === 1
      ? Promise.reject(new Error('attach exploded'))
      : Promise.resolve(sid('retry')))
    b.workspaces.list.set(workspaceState([workspace('recent')]))
    b.sessions.list.set(sessionState())
    await vi.waitFor(() => {
      expect(warning).toHaveBeenCalledWith('initial workspace selection failed:', expect.any(Error))
    })
    b.workspaces.list.update(state => ({ ...state, items: [...state.items] }))
    await vi.waitFor(() => {
      expect(b.sessions.open).toHaveBeenCalledWith(sid('retry'))
    })
    expect(attempts).toBe(2)

    const changed = bench()
    const pending = Promise.withResolvers<SessionId>()
    changed.sessions.create.mockImplementation(() => pending.promise)
    changed.workspaces.list.set(workspaceState([workspace('recent')]))
    changed.sessions.list.set(sessionState())
    await vi.waitFor(() => { expect(changed.sessions.create).toHaveBeenCalledOnce() })
    changed.sessions.open(sid('manual'))
    pending.resolve(sid('automatic'))
    await flush()
    expect(changed.sessions.open).toHaveBeenCalledTimes(1)
    expect(changed.sessions.open).toHaveBeenCalledWith(sid('manual'))
  })

  it('abandons the retry once a Session is selected by other means', async () => {
    // A failed connect returns initial navigation to waiting. If a Session is
    // selected before the next reconcile, that selection is the shell's
    // starting point and nothing may connect a Workspace over it.
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const b = bench()
    b.sessions.create.mockRejectedValue(new Error('attach exploded'))
    b.workspaces.list.set(workspaceState([workspace('recent')]))
    b.sessions.list.set(sessionState())
    await vi.waitFor(() => {
      expect(warning).toHaveBeenCalledWith('initial workspace selection failed:', expect.any(Error))
    })
    expect(b.sessions.create).toHaveBeenCalledOnce()

    const selected = summary('selected')
    b.sessions.list.set(sessionState([selected], selected.id))
    await flush()
    expect(b.sessions.create).toHaveBeenCalledOnce()
  })

  it('stops initial navigation when its Cordis lifetime is disposed', async () => {
    const success = bench()
    const resolved = Promise.withResolvers<SessionId>()
    success.sessions.create.mockImplementation(() => resolved.promise)
    success.workspaces.list.set(workspaceState([workspace('recent')]))
    success.sessions.list.set(sessionState())
    await vi.waitFor(() => { expect(success.sessions.create).toHaveBeenCalledOnce() })
    await success.ctx.fiber.dispose()
    resolved.resolve(sid('late'))
    await flush()
    expect(success.sessions.open).not.toHaveBeenCalled()
    success.workspaces.list.set(workspaceState([workspace('ignored')]))
    expect(success.sessions.create).toHaveBeenCalledOnce()

    const failure = bench()
    const rejected = Promise.withResolvers<SessionId>()
    failure.sessions.create.mockImplementation(() => rejected.promise)
    failure.workspaces.list.set(workspaceState([workspace('recent')]))
    failure.sessions.list.set(sessionState())
    await vi.waitFor(() => { expect(failure.sessions.create).toHaveBeenCalledOnce() })
    const staleReconciles = failure.workspaces.list.listenersSnapshot()
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await failure.ctx.fiber.dispose()
    rejected.reject(new Error('late failure'))
    await flush()
    for (const reconcile of staleReconciles) reconcile()
    expect(warning).not.toHaveBeenCalled()
    expect(failure.sessions.create).toHaveBeenCalledOnce()
  })

  it('keeps a current Session open once it enters the archive baseline', async () => {
    const current = summary('current')
    const idle = summary('idle')
    const b = bench({
      sessions: sessionState([current, idle], current.id),
      workspaces: workspaceState([workspace('one', [current.id, idle.id])]),
    })

    // Neither another Session nor the selected one entering the archive set
    // replaces what the reader is reading: the conversation offers to
    // unarchive it instead.
    b.workspaces.list.update(state => ({ ...state, archivedSessionIds: [idle.id] }))
    b.workspaces.list.update(state => ({ ...state, archivedSessionIds: [idle.id, current.id] }))
    await flush()
    expect(b.sessions.create).not.toHaveBeenCalled()
    expect(b.sessions.clear).not.toHaveBeenCalled()

    // A Session that was already in the archive set when the shell read it
    // stays open the same way.
    const inherited = bench({
      sessions: sessionState([current], current.id),
      workspaces: workspaceState([workspace('one', [current.id])], [current.id]),
    })
    expect(inherited.sessions.create).not.toHaveBeenCalled()
    expect(inherited.sessionUrl.replacements).toEqual([current.id])
  })

  it('forwards archive commands and preserves failures', async () => {
    const idle = sid('idle')
    const b = bench()

    await b.uiWorkspace.archiveSession(idle)
    expect(b.workspaces.archiveCalls).toEqual([idle])

    b.workspaces.onArchive = () => Promise.reject(new Error('archive rejected'))
    await expect(b.uiWorkspace.archiveSession(idle)).rejects.toThrow('archive rejected')
    expect(b.workspaces.archiveCalls).toEqual([idle, idle])
  })

  it('passes directory operations to the Host and preserves structured browse failures', async () => {
    const b = bench()
    b.directoryPicker.onPick = () => Promise.resolve({ ok: true, value: '/w/alpha' })
    await expect(b.uiWorkspace.pickDirectory()).resolves.toBe('/w/alpha')
    b.directoryPicker.onPick = () => Promise.resolve({ ok: true, value: null })
    await expect(b.uiWorkspace.pickDirectory()).resolves.toBeNull()
    expect(b.directoryPicker.callsOf('pick')).toEqual([{}, {}])

    await expect(b.uiWorkspace.listDirectory()).resolves.toEqual(listing)
    await expect(b.uiWorkspace.listDirectory('/home/u')).resolves.toEqual(listing)
    expect(b.directoryPicker.callsOf('list')).toEqual([{ path: undefined }, { path: '/home/u' }])
    await expect(b.uiWorkspace.createDirectory('/home/u', 'new')).resolves.toBe('/home/u/new')
    expect(b.directoryPicker.callsOf('createDirectory')).toEqual([{ path: '/home/u', name: 'new' }])
    b.directoryPicker.onPick = () => Promise.resolve({
      ok: false, error: new RemoteError('gateway/internal', 'no chooser', {}),
    })
    await expect(b.uiWorkspace.pickDirectory()).rejects.toThrow('directory picker failed: no chooser')
    b.directoryPicker.onList = () => Promise.resolve({
      ok: false, error: new RemoteError('directory-picker/unreadable', 'denied', { path: '/private' }),
    })
    const listFailure = b.uiWorkspace.listDirectory('/private')
    await expect(listFailure).rejects.toBeInstanceOf(DirectoryBrowseError)
    await expect(listFailure).rejects.toMatchObject({ rpcError: { code: 'directory-picker/unreadable' } })
    b.directoryPicker.onCreateDirectory = () => Promise.resolve({
      ok: false, error: new RemoteError('directory-picker/exists', 'taken', { path: '/home/u/new' }),
    })
    await expect(b.uiWorkspace.createDirectory('/home/u', 'new')).rejects.toMatchObject({
      rpcError: { code: 'directory-picker/exists' },
    })
  })
})

/** A browser address bar the real URL projection reads and writes. */
function browserAt(path: string): SessionUrlWindow {
  const location = { href: `http://127.0.0.1:3080${path}` }
  return {
    location,
    history: {
      pushState: (_data, _unused, url) => { if (url != null) location.href = new URL(String(url), location.href).href },
      replaceState: (_data, _unused, url) => { if (url != null) location.href = new URL(String(url), location.href).href },
    },
    addEventListener: () => {},
    removeEventListener: () => {},
  }
}

describe('UiWorkspaceService start pages', () => {
  const BOT = '/bots/3a2b1c0d-5e6f-4a7b-8c9d-0e1f2a3b4c5d'

  it('resolves each start address to its claim\'s key, composer, and placeholder', () => {
    const browser = browserAt('/')
    const { uiWorkspace } = bench({ browserUrl: new BrowserSessionUrlNavigation(() => browser) })
    uiWorkspace.registerStartAddress('/bots/runs', { composer: false })
    uiWorkspace.registerStartAddress('/bots/:id', { composerPlaceholder: () => 'Change this bot' })
    expect(uiWorkspace.startPage('/bots/runs')).toEqual({ key: '/bots/runs', composer: false, composerPlaceholder: undefined })
    expect(uiWorkspace.startPage(BOT)).toEqual({ key: '/bots/:id', composer: true, composerPlaceholder: 'Change this bot' })
    expect(uiWorkspace.startPage('/bots/new')).toBeUndefined()
  })

  it('frames only the message sent from the blank Session the open start page shows', () => {
    const blank = summary('blank', { blank: true })
    const other = summary('other')
    const browser = browserAt('/')
    const { uiWorkspace } = bench({
      sessions: sessionState([blank, other], blank.id),
      workspaces: workspaceState([workspace('one', [blank.id, other.id])]),
      browserUrl: new BrowserSessionUrlNavigation(() => browser),
    })
    const frame = vi.fn((path: string, text: string) => `@[Radar](avn-bot:${path.slice(path.lastIndexOf('/') + 1)}) ${text}`)
    uiWorkspace.registerStartAddress('/bots/:id', { frameMessage: frame })
    // Before the page is open nothing is framed.
    expect(uiWorkspace.frameMessage(blank.id, 'run at 7')).toBe('run at 7')
    uiWorkspace.openStartAddress(BOT)
    expect(uiWorkspace.frameMessage(blank.id, 'run at 7')).toBe('@[Radar](avn-bot:3a2b1c0d-5e6f-4a7b-8c9d-0e1f2a3b4c5d) run at 7')
    expect(frame).toHaveBeenCalledWith(BOT, 'run at 7')
    expect(uiWorkspace.frameMessage(other.id, 'run at 7')).toBe('run at 7')
  })
})

describe('UiWorkspaceService.whenInitialDataReady', () => {
  async function pendingFlag(ready: Promise<void>): Promise<{ settled: boolean; ready: Promise<void> }> {
    let settled = false
    const tracked = ready.then(() => { settled = true })
    await flush()
    return {
      get settled() { return settled },
      ready: tracked,
    }
  }

  it('creates the shell\'s first chat, then settles once its history opens', async () => {
    const b = bench({
      sessions: sessionState(),
      workspaces: workspaceState(),
    })
    // A ready shell with nothing to show opens a chat rather than an empty
    // page, and readiness holds until that chat's history is there to read.
    await vi.waitFor(() => {
      expect(b.sessions.open).toHaveBeenLastCalledWith(sid('created-none'))
    })
    const wait = await pendingFlag(b.uiWorkspace.whenInitialDataReady())
    expect(wait.settled).toBe(false)

    b.sessions.face(sid('created-none')).setOpenState('open')
    b.sessions.list.update(state => ({ ...state }))
    await wait.ready
    expect(wait.settled).toBe(true)
    await expect(b.uiWorkspace.whenInitialDataReady()).resolves.toBeUndefined()
  })

  it('holds until the selected Session history opens', async () => {
    const first = summary('first')
    const b = bench({
      sessions: sessionState([first], first.id, 'pending'),
      workspaces: workspaceState([workspace('one', [first.id])], [], 'pending'),
    })
    b.sessions.face(first.id, 'loading')
    const wait = await pendingFlag(b.uiWorkspace.whenInitialDataReady())
    expect(wait.settled).toBe(false)

    b.workspaces.list.set(workspaceState([workspace('one', [first.id])]))
    b.sessions.list.set(sessionState([first], first.id))
    await flush()
    expect(wait.settled).toBe(false)

    b.sessions.face(first.id).setOpenState('open')
    await wait.ready
    expect(wait.settled).toBe(true)
  })

  it('attaches a Session face that appears after selection', async () => {
    const first = summary('first')
    const b = bench({
      sessions: sessionState([first], first.id),
      workspaces: workspaceState([workspace('one', [first.id])]),
    })
    const wait = await pendingFlag(b.uiWorkspace.whenInitialDataReady())
    expect(wait.settled).toBe(false)
    b.sessions.face(first.id, 'loading')
    b.sessions.list.update(state => ({ ...state }))
    await flush()
    expect(wait.settled).toBe(false)
    b.sessions.face(first.id).setOpenState('open')
    await wait.ready
  })

  it('resolves when the selected Session history fails', async () => {
    const first = summary('first')
    const b = bench({
      sessions: sessionState([first], first.id),
      workspaces: workspaceState([workspace('one', [first.id])]),
    })
    b.sessions.face(first.id, 'loading')
    const wait = await pendingFlag(b.uiWorkspace.whenInitialDataReady())
    expect(wait.settled).toBe(false)
    b.sessions.face(first.id).setOpenState('error')
    await wait.ready
  })

  it('resolves on a Workspace stream failure without waiting for navigation', async () => {
    const b = bench({
      sessions: sessionState(),
      workspaces: {
        ...workspaceState([], [], 'pending'),
        state: 'error',
      },
    })
    await expect(b.uiWorkspace.whenInitialDataReady()).resolves.toBeUndefined()
  })

  it('holds through initial Workspace connect until that Session history opens', async () => {
    const b = bench()
    const created = sid('initial')
    b.sessions.create.mockResolvedValue(created)
    b.sessions.face(created, 'loading')
    const wait = await pendingFlag(b.uiWorkspace.whenInitialDataReady())
    expect(wait.settled).toBe(false)

    b.workspaces.list.set(workspaceState([workspace('recent')]))
    b.sessions.list.set(sessionState())
    await vi.waitFor(() => {
      expect(b.sessions.open).toHaveBeenCalledWith(created)
    })
    await flush()
    expect(wait.settled).toBe(false)

    b.sessions.face(created).setOpenState('open')
    await wait.ready
  })

  it('settles once, so a later disposal neither re-resolves nor unsubscribes twice', async () => {
    // Readiness and Cordis disposal both run the same settle. The second one
    // has to be inert: it would otherwise call disposers already run.
    const first = summary('first')
    const b = bench({
      sessions: sessionState([first], first.id, 'pending'),
      workspaces: workspaceState([workspace('one', [first.id])], [], 'pending'),
    })
    b.sessions.face(first.id, 'loading')
    const wait = await pendingFlag(b.uiWorkspace.whenInitialDataReady())
    b.workspaces.list.set(workspaceState([workspace('one', [first.id])]))
    b.sessions.list.set(sessionState([first], first.id))
    b.sessions.face(first.id).setOpenState('open')
    await wait.ready

    await b.ctx.fiber.dispose()
    await expect(b.uiWorkspace.whenInitialDataReady()).resolves.toBeUndefined()
  })

  it('resolves when its Cordis lifetime is disposed', async () => {
    const b = bench()
    const wait = await pendingFlag(b.uiWorkspace.whenInitialDataReady())
    expect(wait.settled).toBe(false)
    await b.ctx.fiber.dispose()
    await wait.ready
  })
})

describe('Move to workspace targets', () => {
  /** A Session in `home`, with `older` and `newer` Workspaces whose own Sessions were last active at 10 and 20. */
  function threeWorkspaces() {
    const moving = summary('moving', { updatedAt: 5 })
    const olderChat = summary('older-chat', { updatedAt: 10 })
    const newerChat = summary('newer-chat', { updatedAt: 20 })
    return bench({
      sessions: sessionState([moving, olderChat, newerChat], moving.id),
      workspaces: workspaceState([
        chats(),
        workspace('home', [moving.id]),
        workspace('older', [olderChat.id]),
        workspace('newer', [newerChat.id]),
      ]),
    })
  }

  it('lists the built-in Workspace first, then the rest by last activity, before the browser reports its order', () => {
    const b = threeWorkspaces()
    const targets = b.uiWorkspace.moveTargets(sid('moving')).getSnapshot()
    expect(targets.map(target => target.workspaceId)).toEqual([wid('chats'), wid('newer'), wid('older')])
  })

  it('leaves out a Workspace in the Trash, which the sidebar does not list', () => {
    const moving = summary('moving', { updatedAt: 5 })
    const b = bench({
      sessions: sessionState([moving], moving.id),
      workspaces: workspaceState([
        chats(),
        workspace('home', [moving.id]),
        workspace('kept', []),
        { ...workspace('trashed', []), trashedAt: '2026-12-20T00:00:00.000Z' },
      ]),
    })
    const targets = b.uiWorkspace.moveTargets(sid('moving')).getSnapshot()
    expect(targets.map(target => target.workspaceId)).toEqual([wid('chats'), wid('kept')])
  })

  it('follows the group order the browser reports, as in manual order', () => {
    const b = threeWorkspaces()
    const source = b.uiWorkspace.moveTargets(sid('moving'))
    const listener = vi.fn()
    const unsubscribe = source.subscribe(listener)
    b.uiWorkspace.setGroupOrder([wid('chats'), wid('older'), wid('home'), wid('newer')])

    expect(listener).toHaveBeenCalled()
    expect(source.getSnapshot().map(target => target.workspaceId)).toEqual([wid('chats'), wid('older'), wid('newer')])
    unsubscribe()
  })

  it('re-orders when activity moves while no browser order is reported', () => {
    const b = threeWorkspaces()
    const source = b.uiWorkspace.moveTargets(sid('moving'))
    const first = source.getSnapshot()
    b.sessions.list.update(state => ({
      ...state,
      byId: { ...state.byId, [sid('older-chat')]: summary('older-chat', { updatedAt: 30 }) },
    }))

    expect(source.getSnapshot().map(target => target.workspaceId)).toEqual([wid('chats'), wid('older'), wid('newer')])
    expect(source.getSnapshot()).not.toBe(first)
    // An unchanged order keeps the same array, so the menu does not re-render.
    const settled = source.getSnapshot()
    b.sessions.list.update(state => ({ ...state }))
    expect(source.getSnapshot()).toBe(settled)
  })

  it('offers a shared project\'s chat no Workspace to move to', () => {
    const b = threeWorkspaces()
    const source = b.uiWorkspace.moveTargets(sid('moving'))
    expect(source.getSnapshot()).not.toHaveLength(0)
    b.sessions.list.update(state => ({
      ...state,
      byId: { ...state.byId, [sid('moving')]: { ...state.byId[sid('moving')]!, shared: true } },
    }))

    expect(source.getSnapshot()).toHaveLength(0)
    expect(source.getSnapshot()).toBe(source.getSnapshot())
  })
})
