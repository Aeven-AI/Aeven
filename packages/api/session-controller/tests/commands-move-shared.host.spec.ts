/**
 * Moving a chat into a workspace linked to a shared project: the move that shares it makes the new chat the project's,
 * also for a chat already in that workspace, a plain move keeps it the caller's own, and a chat that already belongs to
 * a project never moves, since erasing the source would erase every member's copy.
 */
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@aeven/agent'
import type { Agent } from '@aeven/agent'
import SessionStore, { SessionId } from '@aeven/session'
import type { WorkspaceId } from '@aeven/workspace'
import { describe, expect, it, vi } from 'vitest'
import type { ApiSessionAgentController } from '../src/agent.ts'
import { SessionCommandController } from '../src/commands.ts'

const SOURCE = SessionId('source-session')
const TARGET = 'ws-target' as WorkspaceId

async function harness(options: { linked?: string; sourceProject?: string; outsider?: boolean; inTarget?: boolean } = {}) {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  await ctx.plugin(AgentRegistry)
  const source = ctx.sessions.create(SOURCE, {
    meta: { owner: 'owner-1', ...options.sourceProject === undefined ? {} : { project: options.sourceProject } },
  })
  const attachSession = vi.fn(() => Promise.resolve())
  const target = { id: TARGET, owner: 'owner-1', isBuiltIn: false, isDefault: false, path: '/shared-chats/rain', sessionIds: options.inTarget === true ? [SOURCE] : [], status: () => Promise.resolve('ok'), attachSession }
  ctx.provide('workspaceRegistry', {
    get: (id: WorkspaceId) => (id === TARGET ? target : undefined),
    list: () => [target],
    forgetSession: () => Promise.resolve(),
  } as never)
  ctx.on('workspace/shared-project', id => (id === TARGET ? options.linked : undefined))
  ctx.provide('identityUsers', { actingUser: () => ({ id: 'owner-1' }), mayAccess: () => true } as never)
  ctx.provide('sessionQuery', {
    observeSession: () => Promise.resolve({ header: source.header, events: [], inheritedEventCount: 0, [Symbol.dispose]: () => {} }),
  } as never)
  ctx.provide('sessionPersistence', { erase: () => Promise.resolve(true) } as never)
  ctx.provide('llm', { prepareAccount: () => Promise.resolve(), listProviders: () => [{ id: 'fixture' }] } as never)
  ctx.provide('agentDefaultModel', { servedSelection: () => ({ provider: 'fixture', model: 'fixture-model' }) } as never)
  const created = vi.spyOn(ctx.agents, 'create').mockImplementation(request => Promise.resolve({ id: request.sessionId } as never))
  const agents = {
    composeAgent: () => Promise.resolve({ setup: undefined }),
    presetForObservation: () => undefined,
    own: (agent: Agent) => agent,
    release: () => Promise.resolve(),
    // An outsider is no member of the project; the source chat stays its own.
    callerMayAccess: (state: { owner?: string }) => options.outsider !== true || state.owner !== undefined,
  } as unknown as ApiSessionAgentController
  const controller = new SessionCommandController(ctx, agents, '/workspace')
  return { controller, created, attachSession }
}

describe('moving a chat into a shared chat\'s workspace', () => {
  it('makes the moved chat the project\'s when the move shares it, and keeps it the caller\'s own otherwise', async () => {
    const shared = await harness({ linked: 'project-1' })
    const { sessionId } = await shared.controller.move({ sessionId: SOURCE, workspaceId: TARGET, shared: true })
    expect(shared.created.mock.calls[0]?.[0].meta).toMatchObject({ owner: 'owner-1', project: 'project-1', cwd: '/shared-chats/rain' })
    expect(shared.attachSession).toHaveBeenCalledWith(sessionId)

    const plain = await harness({ linked: 'project-1' })
    await plain.controller.move({ sessionId: SOURCE, workspaceId: TARGET })
    expect(plain.created.mock.calls[0]?.[0].meta).not.toHaveProperty('project')
  })

  it('shares a chat of the workspace with its project in place, and refuses a plain move into the same workspace', async () => {
    const inPlace = await harness({ linked: 'project-1', inTarget: true })
    const { sessionId } = await inPlace.controller.move({ sessionId: SOURCE, workspaceId: TARGET, shared: true })
    expect(inPlace.created.mock.calls[0]?.[0].meta).toMatchObject({ owner: 'owner-1', project: 'project-1', cwd: '/shared-chats/rain' })
    expect(inPlace.attachSession).toHaveBeenCalledWith(sessionId)

    const plain = await harness({ linked: 'project-1', inTarget: true })
    await expect(plain.controller.move({ sessionId: SOURCE, workspaceId: TARGET }))
      .rejects.toMatchObject({ code: 'session/move-unavailable', details: { reason: 'same-workspace' } })
    expect(plain.created).not.toHaveBeenCalled()
  })

  it('refuses to share into a workspace linked to no project, for a non-member, and to move a chat a project already holds', async () => {
    const unlinked = await harness()
    await expect(unlinked.controller.move({ sessionId: SOURCE, workspaceId: TARGET, shared: true }))
      .rejects.toMatchObject({ code: 'session/move-unavailable', details: { reason: 'not-shared' } })
    const outsider = await harness({ linked: 'project-1', outsider: true })
    await expect(outsider.controller.move({ sessionId: SOURCE, workspaceId: TARGET, shared: true }))
      .rejects.toMatchObject({ code: 'workspace/not-found' })
    const held = await harness({ linked: 'project-1', sourceProject: 'project-0' })
    await expect(held.controller.move({ sessionId: SOURCE, workspaceId: TARGET }))
      .rejects.toMatchObject({ code: 'session/move-unavailable', details: { reason: 'shared-chat' } })
    for (const refused of [unlinked, outsider, held]) expect(refused.created).not.toHaveBeenCalled()
  })
})
