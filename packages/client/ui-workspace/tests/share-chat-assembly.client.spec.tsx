// @vitest-environment jsdom
/**
 * The Share chat dialog through the assembled browser (real apply, real WorkspaceBrowser): the conversation's options
 * menu asks for it by dialog request, it opens titled for the chat, and its first invitation shares the chat through the
 * projectOffer Remote, opens the chat that replaces it, and invites into the project; a later invitation names the
 * project and shares nothing again.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, waitFor } from '@testing-library/react'
import type { WorkspaceId } from '@aeven/api-workspace-controller/client'
import type { SessionId } from '@aeven/session/types'
import type { PropsRenderSlots } from '@aeven/client-ui-slots'
import { SlotTestRuntime, TestRemote, usePinnedBrowserLanguages } from '@aeven/client-test-runtime'
import { LocaleRuntime } from '@aeven/client-locale/client'
import { apply, inject } from '@aeven/client-ui-workspace/client'

usePinnedBrowserLanguages('zh-CN')

const SID = 's1' as SessionId

afterEach(cleanup)
beforeEach(() => {
  localStorage.clear()
  Element.prototype.scrollIntoView = vi.fn()
})

function SidebarFrame({ renderSlot }: PropsRenderSlots<'sidebar.workspaces'>) {
  return <>{renderSlot('sidebar.workspaces', { wide: true, expandSidebar: () => {} })}</>
}

describe('Share chat through the assembled browser', () => {
  it('opens for the chat, shares it at the first invitation and opens its replacement, and invites again by project', async () => {
    const runtime = await SlotTestRuntime.create()
    runtime.releaseWorkspaceSource()
    const directoryPicker = {}
    Object.assign(new TestRemote(runtime.ctx, { workspace: {}, session: {} }), { directoryPicker })
    runtime.ctx.provide('remote.directoryPicker', directoryPicker as never)
    const owner = { userId: 'u1', name: 'Olivier', role: 'owner' }
    const friend = { userId: 'u2', name: 'Elizabeth', role: 'member' }
    const ok = <T,>(value: T) => ({ ok: true, value: { ok: true, value } })
    const projectOffer = {
      chatSharing: vi.fn(async () => ok({ shareable: true, projectId: null })),
      shareChat: vi.fn(async () => ok({ projectId: 'p-chat', sessionId: 'moved' })),
      invite: vi.fn(async () => ok({ offerId: 'o1', mailed: true })),
      projects: vi.fn(async () => ok({
        projects: [{ projectId: 'p-chat', title: 'Rain', workspaceId: 'ws-rain', kind: 'chat', role: 'owner', self: 'u1', members: [owner, friend], invites: [], syncing: true }],
      })),
      share: vi.fn(),
    }
    runtime.ctx.provide('remote.projectOffer', projectOffer as never)
    const locale = new LocaleRuntime(runtime.ctx)
    runtime.ctx.provide('locale', locale)
    runtime.slots.installLocale(locale)
    await runtime.sessions.add({ id: SID, summary: { displayTitle: 'Rain', title: 'Rain', blank: false, cwd: '/w/chats' }, session: {} })
    await runtime.workspaces.update((draft) => {
      draft.items = [{
        workspaceId: 'w1' as WorkspaceId, title: 'Chats', path: null, sessionIds: [SID], shared: false,
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z', trashedAt: null,
      }] as never
    })
    await runtime.root.declare({ 'sidebar.workspaces': { kind: 'single', scope: 'root' } } as never, SidebarFrame as never)
    await runtime.mount({ inject: [...inject], apply })
    const view = runtime.renderRoot()
    const uiWorkspace = runtime.ctx.get('uiWorkspace')
    if (uiWorkspace === undefined) throw new Error('uiWorkspace is not provided')
    await expect(uiWorkspace.chatShareable(SID)).resolves.toBe(true)
    // The test runtime opens only the sessions it holds; the chat the Host makes stands in for itself here.
    const open = vi.spyOn(runtime.ctx.get('sessions')!, 'open').mockImplementation(() => {})

    act(() => { uiWorkspace.requestSessionDialog({ dialog: 'share', sessionId: SID, title: 'Rain' }) })
    const dialog = await view.findByRole('dialog')
    expect(dialog.textContent).toContain('分享对话')
    expect(dialog.textContent).toContain('邀请他人加入对话“Rain”。')
    fireEvent.change(view.getByLabelText('邮箱地址'), { target: { value: 'friend@example.com' } })
    fireEvent.click(view.getByRole('button', { name: '邀请' }))
    await waitFor(() => { expect(dialog.textContent).toContain('Elizabeth') })
    expect(projectOffer.shareChat).toHaveBeenCalledWith({ sessionId: SID, title: 'Rain' })
    expect(projectOffer.invite).toHaveBeenCalledWith({ projectId: 'p-chat', email: 'friend@example.com', role: 'member' })
    expect(open).toHaveBeenCalledWith('moved')

    fireEvent.change(view.getByLabelText('邮箱地址'), { target: { value: 'other@example.com' } })
    fireEvent.click(view.getByRole('button', { name: '邀请' }))
    await waitFor(() => { expect(projectOffer.invite).toHaveBeenCalledTimes(2) })
    expect(projectOffer.shareChat).toHaveBeenCalledOnce()
    expect(projectOffer.share).not.toHaveBeenCalled()
    await runtime.dispose()
  })
})
