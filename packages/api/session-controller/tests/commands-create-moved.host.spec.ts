/**
 * Creating under an id the account erased: an address, a notification or another device can still name a chat a move
 * replaced. The creation answers with the chat that holds its log and creates nothing; an id of a deleted chat is
 * refused, since account sync never lists an erased id on the account's other devices.
 */
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@aeven/agent'
import SessionStore, { SessionId } from '@aeven/session'
import { describe, expect, it, vi } from 'vitest'
import type { ApiSessionAgentController } from '../src/agent.ts'
import { SessionCommandController } from '../src/commands.ts'

const MOVED = SessionId('session-moved')
const REPLACEMENT = SessionId('session-replacement')
const DELETED = SessionId('session-deleted')
const FRESH = SessionId('session-fresh')

async function harness(options: { replacementDeleted?: boolean; signedIn?: boolean; folders?: boolean } = {}) {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  await ctx.plugin(AgentRegistry)
  ctx.provide('workspaceRegistry', { defaultWorkspaceId: undefined, sessionWorkspace: () => undefined } as never)
  ctx.provide('identityUsers', {
    actingUser: () => (options.signedIn === false ? undefined : { id: 'owner-1' }),
    mayAccess: () => true,
  } as never)
  if (options.folders !== undefined) ctx.provide('workingDirectory', { folders: options.folders } as never)
  const erased = new Set<SessionId>([DELETED, ...options.replacementDeleted === true ? [REPLACEMENT] : []])
  const movedTo = vi.fn((owner: string, id: SessionId) => (owner === 'owner-1' && id === MOVED ? REPLACEMENT : undefined))
  ctx.provide('sessionHandoff', { movedTo, isErased: (_owner: string, id: SessionId) => erased.has(id) } as never)
  const ensureSession = vi.fn((id: SessionId) => Promise.resolve({ session: { id } }))
  const agents = { ensureSession, presetForSession: () => undefined } as unknown as ApiSessionAgentController
  return { controller: new SessionCommandController(ctx, agents, '/workspace'), ensureSession, movedTo }
}

describe('creating a chat in a directory the caller names', () => {
  it('is refused on a Host that manages every directory itself, and creates nothing', async () => {
    const hosted = await harness({ folders: false })
    await expect(hosted.controller.create({ cwd: '/accounts/someone-else' })).rejects.toMatchObject({ code: 'gateway/bad-request' })
    await expect(hosted.controller.create({ sessionId: FRESH, cwd: '/etc' })).rejects.toMatchObject({ code: 'gateway/bad-request' })
    expect(hosted.ensureSession).not.toHaveBeenCalled()

    const desktop = await harness({ folders: true })
    await expect(desktop.controller.create({ sessionId: FRESH, cwd: '/workspace' })).resolves.toEqual({ sessionId: FRESH })
  })
})

describe('creating a chat under an id the account erased', () => {
  it('answers a moved id with the chat that holds its log and creates nothing', async () => {
    const { controller, ensureSession } = await harness()
    await expect(controller.create({ sessionId: MOVED })).resolves.toEqual({ sessionId: REPLACEMENT, movedFrom: MOVED })
    expect(ensureSession).not.toHaveBeenCalled()
  })

  it('refuses the id of a deleted chat, and a moved id whose replacement was deleted', async () => {
    const { controller, ensureSession } = await harness()
    await expect(controller.create({ sessionId: DELETED })).rejects.toMatchObject({ code: 'session/not-found' })
    const gone = await harness({ replacementDeleted: true })
    await expect(gone.controller.create({ sessionId: MOVED })).rejects.toMatchObject({ code: 'session/not-found' })
    expect(ensureSession).not.toHaveBeenCalled()
    expect(gone.ensureSession).not.toHaveBeenCalled()
  })

  it('creates an id the account never erased, a chat with no requested id, and any id while nobody is signed in', async () => {
    const { controller, ensureSession, movedTo } = await harness()
    await expect(controller.create({ sessionId: FRESH, cwd: '/workspace' })).resolves.toEqual({ sessionId: FRESH })
    const unnamed = await controller.create({ cwd: '/workspace' })
    expect(unnamed.movedFrom).toBeUndefined()
    expect(ensureSession).toHaveBeenCalledTimes(2)
    // No requested id means nothing to look up.
    expect(movedTo).toHaveBeenCalledTimes(1)
    const local = await harness({ signedIn: false })
    await expect(local.controller.create({ sessionId: MOVED, cwd: '/workspace' })).resolves.toEqual({ sessionId: MOVED })
  })
})
