import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OpenInvitation } from '@aeven/client-ui-auth-aeven'
import { InvitationJoin, type InvitationHost, type JoinedProject } from '../src/client/invitation.ts'

const ID = 'i'.repeat(32)
const invitation: OpenInvitation = {
  offerId: ID, status: 'pending', projectId: 'p1', projectKind: 'workspace', title: 'Plan', from: { name: 'Sam' },
  email: 'mia@example.test', registered: true,
}
const project: JoinedProject = {
  projectId: 'p1', title: 'Plan', kind: 'workspace', linkedWorkspaceId: 'w1', sessionId: null, syncing: true,
  members: [{ name: 'Sam', role: 'owner', imageUrl: 'http://media.test/sam.png' }, { name: 'Mia', role: 'member' }],
}

/** A joining flow over calls a test scripts, and a way to report a change. */
function bench(overrides: Partial<InvitationHost> = {}) {
  const listeners = new Set<() => void>()
  const host = {
    read: vi.fn<InvitationHost['read']>(async () => invitation),
    email: vi.fn<InvitationHost['email']>(() => 'Mia@Example.test'),
    accept: vi.fn<InvitationHost['accept']>(async () => undefined),
    decline: vi.fn<InvitationHost['decline']>(async () => true),
    projects: vi.fn<InvitationHost['projects']>(async () => [project]),
    open: vi.fn<InvitationHost['open']>(() => true),
    follow: vi.fn<InvitationHost['follow']>((listener) => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    }),
    switchAccount: vi.fn<InvitationHost['switchAccount']>(),
    ...overrides,
  }
  const join = new InvitationJoin(host, { retryMs: 100, lockedMs: 1_000, keyMs: 400 })
  return { host, join, listeners, change: () => { for (const listener of [...listeners]) listener() } }
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

describe('InvitationJoin', () => {
  it('joins from a mail link without a question and opens the project', async () => {
    const b = bench()
    const opening = b.join.open(ID, false)
    expect(b.join.state.getSnapshot()).toEqual({ kind: 'joining' })
    await opening
    expect(b.host.accept).toHaveBeenCalledWith(ID)
    expect(b.host.open).toHaveBeenCalledWith(project)
    expect(b.join.state.getSnapshot()).toBeNull()
    expect(b.listeners.size).toBe(0)
  })

  it('asks first after a tapped notification, and joins or declines on the answer', async () => {
    const b = bench()
    await b.join.open(ID, true)
    expect(b.join.state.getSnapshot()).toEqual({ kind: 'review', invitation })
    expect(b.host.accept).not.toHaveBeenCalled()
    b.join.accept()
    await vi.runAllTimersAsync()
    expect(b.host.open).toHaveBeenCalledOnce()

    await b.join.open(ID, true)
    b.join.decline()
    await vi.runAllTimersAsync()
    expect(b.host.decline).toHaveBeenCalledWith(ID)
    expect(b.join.state.getSnapshot()).toBeNull()
  })

  it('never joins another address\'s invitation, and offers to switch accounts', async () => {
    const b = bench({ email: () => 'other@example.test' })
    await b.join.open(ID, false)
    expect(b.join.state.getSnapshot()).toEqual({ kind: 'other-account', invitation, email: 'other@example.test' })
    expect(b.host.accept).not.toHaveBeenCalled()
    b.join.switchAccount()
    expect(b.host.switchAccount).toHaveBeenCalledWith(ID)

    const none = bench({ email: () => undefined })
    await none.join.open(ID, false)
    expect(none.join.state.getSnapshot()).toEqual({ kind: 'other-account', invitation })
  })

  it('waits for a member\'s device when the key is not here, and opens the project once it is', async () => {
    let syncing = false
    const b = bench({ projects: async () => [{ ...project, syncing }] })
    await b.join.open(ID, false)
    // A member's device usually answers at once, so the wait is named only after a moment.
    expect(b.join.state.getSnapshot()).toEqual({ kind: 'joining', title: 'Plan' })
    await vi.advanceTimersByTimeAsync(400)
    expect(b.join.state.getSnapshot()).toEqual({ kind: 'waiting', projectKind: 'workspace', title: 'Plan', from: { name: 'Sam', imageUrl: 'http://media.test/sam.png' } })
    syncing = true
    b.change()
    await vi.runAllTimersAsync()
    expect(b.host.open).toHaveBeenCalledOnce()
    expect(b.join.state.getSnapshot()).toBeNull()
  })

  it('names the wait when the clock runs a moment behind the timer', async () => {
    const b = bench({ projects: async () => [{ ...project, syncing: false }] })
    await b.join.open(ID, false)
    vi.setSystemTime(Date.now() - 1)
    await vi.advanceTimersByTimeAsync(400)
    expect(b.join.state.getSnapshot()).toMatchObject({ kind: 'waiting' })
  })

  it('opens nothing once the reader closed the wait', async () => {
    let syncing = false
    const b = bench({ projects: async () => [{ ...project, syncing }] })
    await b.join.open(ID, false)
    await vi.advanceTimersByTimeAsync(400)
    b.join.close()
    syncing = true
    b.change()
    await vi.runAllTimersAsync()
    expect(b.host.open).not.toHaveBeenCalled()
    expect(b.listeners.size).toBe(0)
  })

  it('stays on the progress until the page lists the workspace or chat', async () => {
    const b = bench({ open: vi.fn().mockReturnValueOnce(false).mockReturnValue(true) })
    await b.join.open(ID, false)
    expect(b.join.state.getSnapshot()).toEqual({ kind: 'joining', title: 'Plan' })
    b.change()
    await vi.advanceTimersByTimeAsync(0)
    expect(b.join.state.getSnapshot()).toBeNull()
  })

  it('opens the project of an invitation the reader answered before, and says any other is closed', async () => {
    const settled = { offerId: ID, status: 'accepted', projectId: 'p1', projectKind: 'workspace' } as const
    const mine = bench({ read: async () => settled })
    await mine.join.open(ID, false)
    expect(mine.host.open).toHaveBeenCalledWith(project)

    for (const overrides of [{ read: async () => settled, projects: async () => [] }, { read: async () => undefined }]) {
      const b = bench(overrides)
      await b.join.open(ID, false)
      expect(b.join.state.getSnapshot()).toEqual({ kind: 'gone' })
    }
  })

  it('repeats an accept while sync still connects, then asks to turn it on', async () => {
    const soon = bench({ accept: vi.fn().mockResolvedValueOnce('locked').mockResolvedValue(undefined) })
    void soon.join.open(ID, false)
    await vi.advanceTimersByTimeAsync(100)
    expect(soon.host.open).toHaveBeenCalledOnce()

    const never = bench({ accept: vi.fn(async () => 'locked' as const) })
    void never.join.open(ID, false)
    await vi.advanceTimersByTimeAsync(1_100)
    expect(never.join.state.getSnapshot()).toEqual({ kind: 'failed', failure: 'locked' })
  })

  it('says when the API cannot be reached, and tries again when asked', async () => {
    const b = bench({ read: vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(invitation) })
    await b.join.open(ID, false)
    expect(b.join.state.getSnapshot()).toEqual({ kind: 'failed', failure: 'failed' })
    b.join.retry()
    await vi.runAllTimersAsync()
    expect(b.host.open).toHaveBeenCalledOnce()
  })

  it('opens the project when another device accepted meanwhile', async () => {
    const settled = { offerId: ID, status: 'accepted', projectId: 'p1', projectKind: 'workspace' } as const
    const b = bench({ accept: async () => 'failed', read: vi.fn().mockResolvedValueOnce(invitation).mockResolvedValue(settled) })
    await b.join.open(ID, false)
    expect(b.host.open).toHaveBeenCalledWith(project)
  })

  it('lets a newer invitation replace the one before', async () => {
    let first: ((value: OpenInvitation) => void) | undefined
    const b = bench({ read: vi.fn().mockReturnValueOnce(new Promise((resolve) => { first = resolve })).mockResolvedValue(undefined) })
    void b.join.open(ID, false)
    await b.join.open('j'.repeat(32), false)
    first?.(invitation)
    await vi.runAllTimersAsync()
    expect(b.host.accept).not.toHaveBeenCalled()
    expect(b.join.state.getSnapshot()).toEqual({ kind: 'gone' })
  })

  it('follows an invitation accepted in Notifications to its project', async () => {
    const b = bench()
    await b.join.arrive('p1', 'Plan', 'Sam')
    expect(b.host.accept).not.toHaveBeenCalled()
    expect(b.host.open).toHaveBeenCalledWith(project)
  })
})
