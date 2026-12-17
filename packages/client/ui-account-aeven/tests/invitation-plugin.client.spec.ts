// @vitest-environment jsdom
/**
 * The invitation flow as the account plugin wires it: an address from a mail link joins on arrival and is taken off the
 * address bar, a notification's invitation asks first, and the joined workspace or chat opens through the chat surface.
 */
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SlotRegistry } from '@aeven/client-ui-renderer/client'
import { stubSettingsScope } from '@aeven/client-test-runtime'
import { apply as applyLocale, inject as localeInject } from '@aeven/client-locale/client'
import type { AevenReader, OpenInvitation } from '@aeven/client-ui-auth-aeven'
import { apply, inject } from '../src/client/index.ts'
import type { InvitationDialogInjected } from '../src/client/InvitationDialog.tsx'

const ID = 'a'.repeat(32)
const invitation: OpenInvitation = {
  offerId: ID, status: 'pending', projectId: 'p1', projectKind: 'workspace', title: 'Plan', from: { name: 'Sam' },
  email: 'mia@example.test', registered: true,
}
const ok = (value: unknown) => ({ ok: true, value: { ok: true, value } })
const listed = (project: object = {}) => ok({
  projects: [{ projectId: 'p1', title: 'Plan', kind: 'workspace', linkedWorkspaceId: 'w1', sessionId: null, syncing: true, members: [], ...project }],
})

async function mount(reader: Partial<AevenReader>, project?: object) {
  ;(globalThis as { __AVN_AEVEN_READER__?: unknown }).__AVN_AEVEN_READER__ = {
    userId: 'u-1', email: 'mia@example.test', onLocale: () => () => {}, onNotifications: () => () => {},
    invitation: vi.fn(async () => invitation), pictureUrl: (path: string) => `https://media.test${path}`, mfa: () => Promise.resolve({ enabled: false }), signOut: async () => {}, ...reader,
  }
  const ctx = new Context()
  await ctx.plugin(SlotRegistry).await()
  ctx.provide('connection', { api: { settings: {} }, isLoopback: false } as never)
  ctx.provide('remote', { $on: () => () => {} } as never)
  ctx.provide('settingsScope', { bind: () => stubSettingsScope().scope } as never)
  await ctx.plugin({ inject: localeInject, apply: applyLocale }).await()
  ctx.slots.register({ name: 'root', children: { 'shell.overlay': { kind: 'list', scope: 'root' } } } as never, () => null)
  const startSession = vi.fn()
  const openChat = vi.fn()
  ctx.provide('workspaces', { list: { getSnapshot: () => ({ items: [{ workspaceId: 'w1' }] }), subscribe: () => () => {} } } as never)
  ctx.provide('sessions', { list: { getSnapshot: () => ({ ids: ['session-9'] }), subscribe: () => () => {} }, open: openChat } as never)
  ctx.provide('uiWorkspace' as never, { startSession } as never)
  await ctx.plugin({ inject: [...inject], apply }).await()
  const remote = {
    accept: vi.fn(async () => ok({ projectId: 'p1' })),
    decline: vi.fn(async () => ok({ declined: true })),
    projects: vi.fn(async () => listed(project)),
  }
  ctx.provide('remote.projectOffer', remote as never)
  const entry = ctx.slots.entries('shell.overlay').find(item => item.options.id === 'invitation')
  const face = entry?.inject?.() as unknown as InvitationDialogInjected | undefined
  return { ctx, remote, startSession, openChat, face }
}

afterEach(() => {
  delete (globalThis as { __AVN_AEVEN_READER__?: unknown }).__AVN_AEVEN_READER__
  window.history.replaceState(null, '', '/')
})

describe('the invitation the app opens with', () => {
  it('joins from the mail link, clears the address, and opens the workspace', async () => {
    window.history.replaceState(null, '', `/invite/${ID}`)
    const b = await mount({})
    expect(window.location.pathname).toBe('/')
    await vi.waitFor(() => { expect(b.startSession).toHaveBeenCalledWith('w1') })
    expect(b.remote.accept).toHaveBeenCalledWith({ offerId: ID })
    expect(b.face?.hooks.invitation.getSnapshot()).toBeNull()
  })

  it('opens the shared chat itself for an invitation to a chat', async () => {
    window.history.replaceState(null, '', `/invite/${ID}`)
    const b = await mount({ invitation: async () => ({ ...invitation, projectKind: 'chat' }) }, { kind: 'chat', sessionId: 'session-9' })
    await vi.waitFor(() => { expect(b.openChat).toHaveBeenCalledWith('session-9') })
    expect(b.startSession).not.toHaveBeenCalled()
  })

  it('asks first when a notification opened the address', async () => {
    window.history.replaceState(null, '', `/invite/${ID}?review`)
    const b = await mount({})
    await vi.waitFor(() => { expect(b.face?.hooks.invitation.getSnapshot()).toMatchObject({ kind: 'review' }) })
    expect(b.remote.accept).not.toHaveBeenCalled()
  })

  it('leaves every other address alone', async () => {
    window.history.replaceState(null, '', '/c/some-chat')
    const b = await mount({})
    expect(window.location.pathname).toBe('/c/some-chat')
    expect(b.face?.hooks.invitation.getSnapshot()).toBeNull()
  })
})

describe('an invitation while the app runs', () => {
  it('waits for a member who has not opened the app, showing their picture', async () => {
    const b = await mount({}, { syncing: false, linkedWorkspaceId: null, members: [{ userId: 'u-2', name: 'Sam', role: 'owner', image: '/user-images/sam.webp' }] })
    b.ctx.emit('invitation/open', ID)
    await vi.waitFor(() => { expect(b.face?.hooks.invitation.getSnapshot()).toMatchObject({ kind: 'review' }) })
    b.face?.accept()
    await vi.waitFor(() => {
      expect(b.face?.hooks.invitation.getSnapshot()).toEqual({
        kind: 'waiting', projectKind: 'workspace', title: 'Plan', from: { name: 'Sam', imageUrl: 'https://media.test/user-images/sam.webp' },
      })
    }, { timeout: 6_000 })
    expect(b.startSession).not.toHaveBeenCalled()
  }, 10_000)

  it('asks after a tapped notification, and joins on Accept', async () => {
    const b = await mount({})
    b.ctx.emit('invitation/open', ID)
    await vi.waitFor(() => { expect(b.face?.hooks.invitation.getSnapshot()).toMatchObject({ kind: 'review' }) })
    b.face?.accept()
    await vi.waitFor(() => { expect(b.startSession).toHaveBeenCalledWith('w1') })
  })

  it('declines it, and closes', async () => {
    const b = await mount({})
    b.ctx.emit('invitation/open', ID)
    await vi.waitFor(() => { expect(b.face?.hooks.invitation.getSnapshot()).toMatchObject({ kind: 'review' }) })
    b.face?.decline()
    await vi.waitFor(() => { expect(b.face?.hooks.invitation.getSnapshot()).toBeNull() })
    expect(b.remote.decline).toHaveBeenCalledWith({ offerId: ID })
    expect(b.remote.accept).not.toHaveBeenCalled()
  })
})
