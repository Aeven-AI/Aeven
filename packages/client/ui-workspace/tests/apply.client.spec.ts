// @vitest-environment jsdom
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import { SlotRegistry } from '@aeven/client-ui-renderer/client'
import { RemoteError, TestRemote } from '@aeven/client-test-runtime'
import { LocaleRuntime } from '@aeven/client-locale/client'
import { apply, inject } from '@aeven/client-ui-workspace/client'
import type {
  WorkspaceBrowserInjected, WorkspaceHeaderActionsInjected, WorkspaceHeaderSearchInjected,
  WorkspacePickerInjected,
} from '@aeven/client-ui-workspace/client'
import { WorkspaceBrowser } from '../src/client/rows/WorkspaceBrowser.tsx'
import { WorkspacePicker } from '../src/client/WorkspacePicker.tsx'
import { apply as hostApply } from '../src/index.ts'

async function bench() {
  const ctx = new Context()
  await ctx.plugin(SlotRegistry).await()
  const create = vi.fn(async (input: { name: string } | { path: string }) => ({
    workspaceId: 'ws-new' as never,
    path: 'name' in input ? `/projects/${input.name}` : input.path,
    title: 'new', sessionIds: [], createdAt: '0', updatedAt: '0',
  }))
  const rename = vi.fn(async () => ({}))
  const insertSessionBefore = vi.fn(async () => ({}))
  const open = vi.fn()
  const clear = vi.fn()
  const search = vi.fn(async () => ({
    ok: true as const,
    value: { items: [{ sessionId: 'session' as never, snippet: 'match' }], hasMore: false },
  }))
  const renameSession = vi.fn(async (title: string) => ({ ok: true, value: { title, seq: 1 } }))
  const binding = vi.fn(() => ({ session: { rename: renameSession } }))
  const fork = vi.fn(async () => 'forked' as never)
  const subscribe = () => () => {}
  let items: readonly unknown[] = []
  const bind = vi.fn(async () => ({}))
  ctx.provide('workspaces', {
    list: {
      getSnapshot: () => ({
        items, archivedSessionIds: [], state: 'idle', phase: 'ready', error: null,
      }),
      subscribe,
    },
    create,
    rename,
    bind,
    delete: vi.fn(async () => undefined),
    insertBefore: vi.fn(async () => undefined),
    archiveSession: vi.fn(async () => undefined),
    insertSessionBefore,
  } as never)
  ctx.provide('sessions', {
    list: {
      getSnapshot: () => ({
        ids: [], byId: {}, current: undefined, phase: 'ready',
        subagentsByParent: {}, jobsBySession: {}, currentAddress: undefined,
      }),
      subscribe,
    },
    create: vi.fn(async () => 'created' as never),
    open,
    clear,
    search,
    searchResultLimit: 20,
    binding,
    fork,
  } as never)
  const pickDirectory = vi.fn(() => Promise.resolve({ ok: true as const, value: '/projects/picked' }))
  const directoryPicker = { pick: pickDirectory }
  Object.assign(new TestRemote(ctx, { workspace: {}, session: {} }), { directoryPicker })
  ctx.provide('remote.directoryPicker', directoryPicker as never)
  const locale = new LocaleRuntime(ctx)
  // These specs assert the shipped Chinese copy. There is no jsdom `window`
  // in this lane, so browser-language detection never runs and the locale
  // comes from FALLBACK_LOCALE (en): state the asserted locale explicitly.
  locale.setLocale('zh')
  ctx.provide('locale', locale)
  return {
    ctx, slots: ctx.get('slots') as SlotRegistry, locale, create, rename, bind,
    setItems: (next: readonly unknown[]) => { items = next },
    insertSessionBefore, open, clear, search, renameSession, binding, fork, pickDirectory,
  }
}

type HoleName =
  | 'sidebar.header.leading'
  | 'sidebar.header.action'
  | 'sidebar.workspaces'
  | 'conversation.hero.workspace'
  | 'conversation.empty.workspace'

/** Declare any subset of the holes with a single root registration ('root' is a single slot). */
function declare(slots: SlotRegistry, ...names: HoleName[]): () => void {
  const children = Object.fromEntries(names.map(name => [
    name,
    name === 'sidebar.header.action' ? { kind: 'list', scope: 'root' } : { kind: 'single', scope: 'root' },
  ]))
  return slots.register({ name: 'root', children } as never, () => null)
}

describe('ui-workspace apply', () => {
  it('keeps the host Loader entry inert', () => {
    expect(hostApply).not.toThrow()
  })

  it('declares the services it drives', () => {
    expect(inject).toEqual([
      'slots', 'sessions', 'workspaces', 'locale', 'remote', 'remote.directoryPicker', 'remote.workspace', 'remote.session',
    ])
  })

  it('registers browser and pickers for declarations arriving before or after apply', async () => {
    const before = await bench()
    declare(before.slots, 'sidebar.workspaces')
    await before.ctx.plugin({ inject: [...inject], apply }).await()
    expect(before.slots.entries('sidebar.workspaces')[0]!.component).toBe(WorkspaceBrowser)
    // Copy rides the standard locale seat: the entry declares the namespace
    // and apply registered both dictionaries.
    expect(before.slots.entries('sidebar.workspaces')[0]!.locale).toBe('workspace')
    expect(before.locale.bind('workspace')('session.new')).toBe('新会话')

    const after = await bench()
    await after.ctx.plugin({ inject: [...inject], apply }).await()
    declare(after.slots, 'conversation.hero.workspace', 'conversation.empty.workspace')
    await Promise.resolve()
    expect(after.slots.entries('conversation.hero.workspace')[0]!.component).toBe(WorkspacePicker)
    // expect(after.slots.entries('conversation.empty.workspace')[0]!.component).toBe(WorkspacePicker)
  })

  it('opens the folder chooser at the workspace being linked', async () => {
    const b = await bench()
    declare(b.slots, 'sidebar.workspaces')
    await b.ctx.plugin({ inject: [...inject], apply }).await()
    const browser = (b.slots.entries('sidebar.workspaces')[0]!.inject as () => WorkspaceBrowserInjected)()

    b.setItems([{ workspaceId: 'ws-linked', kind: 'folder', path: '/projects/mine' }])
    browser.bindWorkspace('ws-linked' as never)
    await vi.waitFor(() => { expect(b.bind).toHaveBeenCalledWith('ws-linked', '/projects/picked') })
    // The row's own folder, so a second link cannot inherit the first one's pick.
    expect(b.pickDirectory).toHaveBeenCalledWith('/projects/mine')

    b.setItems([{ workspaceId: 'ws-virtual', kind: 'virtual' }])
    browser.bindWorkspace('ws-virtual' as never)
    await vi.waitFor(() => { expect(b.bind).toHaveBeenCalledWith('ws-virtual', '/projects/picked') })
    expect(b.pickDirectory).toHaveBeenLastCalledWith(undefined)
  })

  it('routes browser actions and picker creation to the services', async () => {
    const b = await bench()
    declare(b.slots, 'sidebar.header.leading', 'sidebar.header.action', 'sidebar.workspaces', 'conversation.hero.workspace')
    await b.ctx.plugin({ inject: [...inject], apply }).await()
    const startSession = vi.spyOn(b.ctx.uiWorkspace, 'startSession').mockImplementation(() => undefined)

    const browser = (b.slots.entries('sidebar.workspaces')[0]!.inject as () => WorkspaceBrowserInjected)()
    // Both arms delegate to the shared Session navigation action. Neither names
    // an id: the action reuses a never-prompted chat before creating one.
    browser.startSession('ws' as never)
    expect(startSession).toHaveBeenCalledWith('ws')
    browser.startSession()
    expect(startSession).toHaveBeenLastCalledWith(undefined)
    // A row's link address is minted by the same service the sidebar's is.
    const target = browser.newSessionHref()
    expect(target.href).toBe(`/c/${target.sessionId.slice('session-'.length)}`)
    browser.open('session' as never)
    expect(b.open).toHaveBeenCalledWith('session')
    const search = (b.slots.entries('sidebar.header.leading')[0]!.inject as () => WorkspaceHeaderSearchInjected)()
    const signal = new AbortController().signal
    await expect(search.searchSessions('match', signal)).resolves.toEqual({
      items: [{ sessionId: 'session', snippet: 'match' }],
      hasMore: false,
    })
    expect(b.search).toHaveBeenCalledWith('match', signal)
    expect(search.searchResultLimit).toBe(20)
    await browser.renameSession('session' as never, 'renamed session')
    expect(b.binding).toHaveBeenCalledWith('session')
    expect(b.renameSession).toHaveBeenCalledWith('renamed session')
    await browser.renameWorkspace('ws' as never, 'renamed')
    expect(b.rename).toHaveBeenCalledWith('ws', 'renamed')
    await browser.insertSessionBefore('ws' as never, 's1' as never, 's2' as never)
    expect(b.insertSessionBefore).toHaveBeenCalledWith('ws', 's1', 's2')
    const picker = (b.slots.entries('conversation.hero.workspace')[0]!.inject as () => WorkspacePickerInjected)()
    await picker.createWorkspace({ path: '/tmp/project' })
    expect(b.create).toHaveBeenCalledWith({ path: '/tmp/project' })
  })

  it('sends copies through the projectOffer Remote and folds its refusals into the dialog outcomes', async () => {
    const b = await bench()
    declare(b.slots, 'sidebar.workspaces')
    await b.ctx.plugin({ inject: [...inject], apply }).await()
    const browser = (b.slots.entries('sidebar.workspaces')[0]!.inject as () => WorkspaceBrowserInjected)()
    // Without the Remote the deployment sends no copies.
    expect(browser.canSendCopy()).toBe(false)
    await expect(browser.sendCopy('ws' as never, 'friend@example.com', [])).resolves.toBe('failed')

    const answers: unknown[] = [
      { ok: true, value: { ok: true, value: { offerId: 'offer', mailed: true } } },
      { ok: false, error: { code: 'transport', message: 'gone' } },
      ...['invalid-email', 'too-large', 'limit', 'locked', 'workspace-not-found', 'unavailable']
        .map(code => ({ ok: true, value: { ok: false, error: { code } } })),
    ]
    const sendCopy = vi.fn(async () => answers.shift())
    const transfer = vi.fn(async () => ({ ok: true, value: { ok: true, value: { offerId: 'offer', mailed: true } } }))
    b.ctx.provide('remote.projectOffer', { sendCopy, transfer } as never)
    expect(browser.canSendCopy()).toBe(true)
    const outcomes = []
    for (let i = 0; i < 8; i++) outcomes.push(await browser.sendCopy('ws' as never, 'friend@example.com', []))
    expect(outcomes).toEqual(['sent', 'failed', 'invalid-email', 'too-large', 'limit', 'locked', 'failed', 'failed'])
    expect(sendCopy).toHaveBeenCalledWith({ workspaceId: 'ws', email: 'friend@example.com' })

    await expect(browser.transfer('ws' as never, 'friend@example.com', ['s1' as never])).resolves.toBe('sent')
    expect(transfer).toHaveBeenCalledWith({ workspaceId: 'ws', email: 'friend@example.com', chats: ['s1'] })
    expect(sendCopy).toHaveBeenCalledTimes(8)
  })

  it('works together through the projectOffer Remote, sharing a Workspace before its first invitation', async () => {
    const b = await bench()
    declare(b.slots, 'sidebar.workspaces')
    await b.ctx.plugin({ inject: [...inject], apply }).await()
    const browser = (b.slots.entries('sidebar.workspaces')[0]!.inject as () => WorkspaceBrowserInjected)()
    await expect(browser.together.load({ kind: 'workspace' as const, workspaceId: 'ws' as never })).resolves.toBe('failed')

    const member = { userId: 'u2', name: 'Elizabeth', role: 'member' }
    const invitation = { offerId: 'o2', email: 'later@example.com', role: 'member' }
    const listed = (members: unknown[], invites: unknown[] = [invitation]) => ({
      ok: true, value: { ok: true, value: { projects: [{ projectId: 'p1', title: 'Plan', workspaceId: 'ws', role: 'owner', self: 'u1', members, invites, syncing: true }] } },
    })
    const owner = { userId: 'u1', name: 'Olivier', role: 'owner' }
    const remote = {
      projects: vi.fn(async () => listed([owner, member])),
      share: vi.fn(async () => ({ ok: true, value: { ok: true, value: { projectId: 'p1' } } })),
      invite: vi.fn(async () => ({ ok: true, value: { ok: true, value: { offerId: 'o1', mailed: true } } })),
      setRole: vi.fn(async () => ({ ok: true, value: { ok: false, error: { code: 'not-allowed' } } })),
      removeMember: vi.fn(async () => ({ ok: true, value: { ok: true, value: { projects: [] } } })),
      cancelInvite: vi.fn(async () => ({ ok: true, value: listed([owner, member], []).value })),
    }
    b.ctx.provide('remote.projectOffer', remote as never)
    const expected = { projectId: 'p1', role: 'owner', self: 'u1', members: [owner, member], invites: [invitation] }
    await expect(browser.together.load({ kind: 'workspace' as const, workspaceId: 'ws' as never })).resolves.toEqual(expected)
    await expect(browser.together.load({ kind: 'workspace', workspaceId: 'other' as never })).resolves.toBeNull()
    await expect(browser.together.invite({ kind: 'workspace' as const, workspaceId: 'ws' as never }, 'friend@example.com', 'member', undefined)).resolves.toEqual(expected)
    expect(remote.share).toHaveBeenCalledWith({ workspaceId: 'ws' })
    expect(remote.invite).toHaveBeenCalledWith({ projectId: 'p1', email: 'friend@example.com', role: 'member' })
    // A project the dialog already shows is not shared again.
    await browser.together.invite({ kind: 'workspace' as const, workspaceId: 'ws' as never }, 'other@example.com', 'member', 'p1')
    expect(remote.share).toHaveBeenCalledOnce()
    await expect(browser.together.setRole('p1', 'u2', 'admin')).resolves.toBe('not-allowed')
    await expect(browser.together.cancelInvite('p1', 'o2')).resolves.toEqual({ ...expected, invites: [] })
    expect(remote.cancelInvite).toHaveBeenCalledWith({ offerId: 'o2' })
    // Leaving answers no project.
    await expect(browser.together.remove('p1', 'u2')).resolves.toBeNull()
  })

  it('shares a chat on its own before its first invitation, opens the chat that replaces it, and finds its project after', async () => {
    const b = await bench()
    declare(b.slots, 'sidebar.workspaces')
    await b.ctx.plugin({ inject: [...inject], apply }).await()
    const browser = (b.slots.entries('sidebar.workspaces')[0]!.inject as () => WorkspaceBrowserInjected)()
    const owner = { userId: 'u1', name: 'Olivier', role: 'owner' }
    let shared = false
    const remote = {
      chatSharing: vi.fn(async () => ({ ok: true, value: { ok: true, value: { shareable: true, projectId: shared ? 'p-chat' : null } } })),
      shareChat: vi.fn(async () => {
        shared = true
        return { ok: true, value: { ok: true, value: { projectId: 'p-chat', sessionId: 'moved' } } }
      }),
      projects: vi.fn(async () => ({
        ok: true, value: { ok: true, value: { projects: [{ projectId: 'p-chat', title: 'Rain', workspaceId: 'ws-rain', kind: 'chat', role: 'owner', self: 'u1', members: [owner], invites: [], syncing: true }] } },
      })),
      share: vi.fn(),
      invite: vi.fn(async () => ({ ok: true, value: { ok: true, value: { offerId: 'o1', mailed: true } } })),
    }
    b.ctx.provide('remote.projectOffer', remote as never)
    const { open } = b
    const chat = { kind: 'chat' as const, sessionId: 'source' as never, title: 'Rain' }

    await expect(browser.together.load(chat)).resolves.toBeNull()
    await expect(browser.together.invite(chat, 'friend@example.com', 'member', undefined))
      .resolves.toEqual({ projectId: 'p-chat', role: 'owner', self: 'u1', members: [owner], invites: [] })
    expect(remote.shareChat).toHaveBeenCalledWith({ sessionId: 'source', title: 'Rain' })
    expect(remote.share).not.toHaveBeenCalled()
    expect(remote.invite).toHaveBeenCalledWith({ projectId: 'p-chat', email: 'friend@example.com', role: 'member' })
    expect(open).toHaveBeenCalledWith('moved')
    await expect(browser.together.load({ ...chat, sessionId: 'moved' as never })).resolves.toMatchObject({ projectId: 'p-chat' })
  })

  it('declares the two directory-flow holes and reports their occupancy per surface', async () => {
    const b = await bench()
    // The header holes are the sidebar shell's; the bench owns their
    // declaration because it mounts this plugin alone.
    declare(b.slots, 'sidebar.header.action', 'sidebar.workspaces', 'conversation.hero.workspace')
    await b.ctx.plugin({ inject: [...inject], apply }).await()
    // Registration declared the child holes (declaration = render authorization).
    expect(b.slots.spec('sidebar.header.action.directoryFlow')).toMatchObject({ kind: 'single' })
    expect(b.slots.spec('conversation.hero.workspace.directoryFlow')).toMatchObject({ kind: 'single' })

    const header = (b.slots.entries('sidebar.header.action')[0]!.inject as () => WorkspaceHeaderActionsInjected)()
    const browser = (b.slots.entries('sidebar.workspaces')[0]!.inject as () => WorkspaceBrowserInjected)()
    const picker = (b.slots.entries('conversation.hero.workspace')[0]!.inject as () => WorkspacePickerInjected)()
    expect(header.hooks.directoryFlow.getSnapshot()).toBe(false)
    expect(browser.hooks.hostInfo.getSnapshot()).toMatchObject({ home: undefined })
    expect(picker.hooks.directoryFlow.getSnapshot()).toBe(false)
    // A flow occupant flips exactly its own surface, and the source notifies.
    const notified = vi.fn()
    const unsubscribe = header.hooks.directoryFlow.subscribe(notified)
    const dispose = b.slots.register({ name: 'sidebar.header.action.directoryFlow' } as never, () => null)
    expect(header.hooks.directoryFlow.getSnapshot()).toBe(true)
    expect(picker.hooks.directoryFlow.getSnapshot()).toBe(false)
    await Promise.resolve()
    expect(notified).toHaveBeenCalled()
    dispose()
    expect(header.hooks.directoryFlow.getSnapshot()).toBe(false)
    unsubscribe()
  })

  it('rejects the header search callback on a Session Controller business error', async () => {
    const b = await bench()
    b.search.mockImplementationOnce(async () => ({
      ok: false,
      error: new RemoteError('gateway/internal', 'index unavailable', {}),
    }) as never)
    declare(b.slots, 'sidebar.header.leading')
    await b.ctx.plugin({ inject: [...inject], apply }).await()
    const search = (b.slots.entries('sidebar.header.leading')[0]!.inject as () => WorkspaceHeaderSearchInjected)()
    await expect(search.searchSessions('needle', new AbortController().signal))
      .rejects.toThrow('index unavailable')
  })

  it('unregisters every entry on teardown', async () => {
    const b = await bench()
    declare(b.slots, 'sidebar.workspaces', 'conversation.hero.workspace', 'conversation.empty.workspace')
    const fiber = b.ctx.plugin({ inject: [...inject], apply })
    await fiber.await()
    await fiber.dispose()
    expect(b.slots.entries('sidebar.workspaces')).toHaveLength(0)
    expect(b.slots.entries('conversation.hero.workspace')).toHaveLength(0)
    // expect(b.slots.entries('conversation.empty.workspace')).toHaveLength(0)
  })
})
