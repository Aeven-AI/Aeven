import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@aeven/agent'
import type { Agent, AgentHandle, CreateAgentOptions } from '@aeven/agent'
import type {} from '@aeven/agent-presets'
import { createUserMessage } from '@aeven/llm'
import SessionStore, { SessionId } from '@aeven/session'
import { RemoteError } from '@aeven/typert-protocol'
import type { Workspace, WorkspaceId } from '@aeven/workspace'
import { describe, expect, it, vi } from 'vitest'
import {
  ApiSessionAgentController,
  ApiSessionCwdConflict,
} from '../src/agent.ts'
import { SessionCommandController } from '../src/commands.ts'
import { installSessionReadTestServices, testSessionPersistence } from './test-remote.ts'

async function expectFailure(operation: Promise<unknown>, code: string): Promise<void> {
  await expect(operation).rejects.toMatchObject({ code })
}

function controllerAgents(overrides: object = {}): ApiSessionAgentController {
  return {
    ensureSession: () => Promise.resolve(),
    composeAgent: () => Promise.resolve({ setup: () => {} }),
    presetForSession: () => undefined,
    presetForObservation: () => undefined,
    callerMayAccess: () => true,
    own: (handle: AgentHandle) => handle.agent,
    ...overrides,
  } as unknown as ApiSessionAgentController
}

async function baseContext(): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  await ctx.plugin(AgentRegistry)
  installSessionReadTestServices(ctx)
  ctx.provide('agentDefaultModel', {
    currentSelection: () => ({ provider: 'fixture', model: 'fixture-model' }),
    servedSelection: () => ({ provider: 'fixture', model: 'fixture-model' }),
    saveSelection: () => Promise.resolve(),
  } as never)
  ctx.provide('llm', { listProviders: () => [{ id: 'fixture' }], prepareAccount: () => Promise.resolve() } as never)
  return ctx
}

describe('Session creation failures', () => {
  it('mints an identity with the default cwd when no explicit target is supplied', async () => {
    const ctx = await baseContext()
    ctx.provide('workspaceRegistry', { get: () => undefined, list: () => [] } as never)
    const ensureSession = vi.fn((sessionId: SessionId, cwd: string) => {
      const session = ctx.sessions.create(sessionId, { meta: { cwd } })
      return Promise.resolve({ id: sessionId, session } as Agent)
    })
    const controller = new SessionCommandController(
      ctx,
      controllerAgents({ ensureSession }),
      '/default-workspace',
    )

    const created = await controller.create({})

    expect(created.sessionId).toMatch(/^session-/)
    expect(created).not.toHaveProperty('agentPreset')
    expect(ensureSession).toHaveBeenCalledWith(
      created.sessionId,
      '/default-workspace',
      false,
      undefined,
      undefined,
    )
    await ctx.fiber.dispose()
  })

  it('shares a chat created in a workspace linked to a shared project unless the caller keeps it private', async () => {
    const ctx = await baseContext()
    const workspace = { id: 'workspace-1' as WorkspaceId, path: '/projects/plan', attachSession: () => Promise.resolve() } as unknown as Workspace
    ctx.provide('workspaceRegistry', { get: () => workspace, list: () => [workspace] } as never)
    ctx.on('workspace/shared-project', id => (id === workspace.id ? 'p-1' : undefined))
    let member = true
    const ensureSession = vi.fn((sessionId: SessionId, ..._rest: unknown[]) =>
      Promise.resolve({ id: sessionId, session: ctx.sessions.create(sessionId) } as Agent))
    const callerMayAccess = vi.fn((_header: unknown) => member)
    const controller = new SessionCommandController(ctx, controllerAgents({ ensureSession, callerMayAccess }), '/default')

    await controller.create({ workspaceId: workspace.id })
    expect(ensureSession.mock.calls[0]?.[4]).toBe('p-1')
    expect(callerMayAccess).toHaveBeenCalledWith({ project: 'p-1' })
    await controller.create({ workspaceId: workspace.id, private: true })
    expect(ensureSession.mock.calls[1]?.[4]).toBeUndefined()

    // An account the project no longer lists keeps private chats there and shares none.
    member = false
    await expectFailure(controller.create({ workspaceId: workspace.id }), 'workspace/not-found')
    await controller.create({ workspaceId: workspace.id, private: true })
    expect(ensureSession).toHaveBeenCalledTimes(3)
  })

  it('resumes a session another workspace files without filing it in the named one too', async () => {
    const ctx = await baseContext()
    const attached: string[] = []
    const workspace = { id: 'workspace-1' as WorkspaceId, path: '/workspace', attachSession: (id: string) => { attached.push(id); return Promise.resolve() } } as unknown as Workspace
    const home = { id: 'workspace-2' as WorkspaceId } as unknown as Workspace
    ctx.provide('workspaceRegistry', { get: () => workspace, list: () => [workspace, home], sessionWorkspace: () => home } as never)
    const ensureSession = vi.fn((sessionId: SessionId, ..._rest: unknown[]) =>
      Promise.resolve({ id: sessionId, session: ctx.sessions.create(sessionId) } as Agent))
    const controller = new SessionCommandController(ctx, controllerAgents({ ensureSession }), '/default')

    await controller.create({ sessionId: SessionId('resumed'), workspaceId: workspace.id })
    expect(ensureSession).toHaveBeenCalledTimes(1)
    expect(attached).toEqual([])
    await ctx.fiber.dispose()
  })

  it('maps missing Workspaces and attachment failures', async () => {
    const missing = await baseContext()
    missing.provide('workspaceRegistry', { get: () => undefined, list: () => [] } as never)
    const missingController = new SessionCommandController(
      missing,
      controllerAgents(),
      '/default',
    )
    await expectFailure(missingController.create({
      workspaceId: 'missing' as WorkspaceId,
    }), 'workspace/not-found')
    await missing.fiber.dispose()

    const failed = await baseContext()
    const workspace = {
      id: 'workspace-1' as WorkspaceId,
      path: '/workspace',
      attachSession: () => Promise.reject(new Error('read-only workspace')),
    } as unknown as Workspace
    failed.provide('workspaceRegistry', {
      get: () => workspace,
      list: () => [workspace],
      sessionWorkspace: () => undefined,
    } as never)
    const failedController = new SessionCommandController(
      failed,
      controllerAgents(),
      '/default',
    )
    await expectFailure(failedController.create({
      sessionId: SessionId('workspace-session'),
      workspaceId: workspace.id,
    }), 'session/workspace-attach-failed')
    await failed.fiber.dispose()
  })

  it.each([
    {
      error: new RemoteError(
        'agent-preset/invalid',
        'agent-presets: preset "broken" failed to mount: invalid composition',
        { agentPreset: 'broken', reason: 'invalid composition' },
      ),
      code: 'agent-preset/invalid',
    },
    {
      error: new ApiSessionCwdConflict(SessionId('cwd-less'), '/requested', undefined),
      code: 'session/conflict',
    },
    {
      error: new ApiSessionCwdConflict(SessionId('wrong-cwd'), '/requested', '/stored'),
      code: 'session/conflict',
    },
    {
      error: new Error('factory unavailable'),
      code: 'gateway/internal',
    },
  ])('maps $code creation failures', async ({ error, code }) => {
    const ctx = await baseContext()
    ctx.provide('workspaceRegistry', { get: () => undefined, list: () => [] } as never)
    const controller = new SessionCommandController(
      ctx,
      controllerAgents({ ensureSession: () => Promise.reject(error) }),
      '/default',
    )

    await expectFailure(controller.create({
      sessionId: SessionId('failed-create'), cwd: '/requested',
    }), code)
    await ctx.fiber.dispose()
  })

  it('rejects contradictory create targets', async () => {
    const ctx = await baseContext()
    const controller = new SessionCommandController(ctx, controllerAgents(), '/default')

    await expectFailure(controller.create({
      workspaceId: 'workspace-1' as WorkspaceId,
      cwd: '/workspace',
    }), 'gateway/bad-request')
    await ctx.fiber.dispose()
  })

  it('reports a pathless-workspace adoption conflict with a null requested cwd', async () => {
    const ctx = await baseContext()
    ctx.provide('workspaceRegistry', { get: () => undefined, list: () => [] } as never)
    // Adopting a Session that records a cwd into a workspace with no directory
    // asks for no location at all, so the conflict has to report `null` rather
    // than the string "undefined" a caller would have to parse.
    const controller = new SessionCommandController(
      ctx,
      controllerAgents({
        ensureSession: () => Promise.reject(
          new ApiSessionCwdConflict(SessionId('into-pathless'), undefined, '/stored'),
        ),
      }),
      '/default',
    )

    await expect(controller.create({ sessionId: SessionId('into-pathless') })).rejects.toMatchObject({
      code: 'session/conflict',
      details: { sessionId: 'into-pathless', requestedCwd: null, existingCwd: '/stored' },
    })
    await ctx.fiber.dispose()
  })

})

function completedSession(
  ctx: Context,
  id: string,
  cwd?: string,
  lineage: { parentSession?: SessionId; origin?: 'subagent' } = {},
) {
  const session = ctx.sessions.create(SessionId(id), {
    meta: { ...(cwd === undefined ? {} : { cwd }), ...lineage },
  })
  session.append('turn/start', { turn: 1 })
  session.append('user/message', createUserMessage({
    content: [{ type: 'text', text: 'work' }], source: { kind: 'user' },
  }), { surfaceOp: 'append' })
  session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  return session
}

function resolvedHandle(ctx: Context, sessionId: SessionId): AgentHandle {
  return {
    agent: { id: sessionId, status: 'idle', ctx } as Agent,
    dispose: () => Promise.resolve(),
  }
}

describe('Session fork failures', () => {
  it('maps missing cold sources with and without persistence', async () => {
    const withoutPersistence = await baseContext()
    withoutPersistence.provide('workspaceRegistry', { list: () => [] } as never)
    const unavailableController = new SessionCommandController(
      withoutPersistence, controllerAgents(), '/default',
    )
    await expectFailure(unavailableController.fork({
      sessionId: SessionId('missing'),
    }), 'session/not-found')
    await withoutPersistence.fiber.dispose()

    const missing = await baseContext()
    missing.provide('workspaceRegistry', { list: () => [] } as never)
    missing.provide('sessionPersistence', testSessionPersistence(missing, {
      list: () => Promise.resolve([]),
      inspect: vi.fn(),
    }) as never)
    const missingController = new SessionCommandController(missing, controllerAgents(), '/default')
    await expectFailure(missingController.fork({
      sessionId: SessionId('missing'),
    }), 'session/not-found')
    await missing.fiber.dispose()
  })

  it('maps an observation failure to an internal fork error', async () => {
    const ctx = await baseContext()
    ctx.provide('workspaceRegistry', { list: () => [] } as never)
    vi.spyOn(ctx.sessionQuery, 'observeSession').mockRejectedValue(new Error('storage offline'))
    const controller = new SessionCommandController(ctx, controllerAgents(), '/default')

    await expectFailure(controller.fork({ sessionId: SessionId('unreadable') }), 'gateway/internal')
    await ctx.fiber.dispose()
  })

  it('rejects a Session with no completed turn', async () => {
    const ctx = await baseContext()
    ctx.provide('workspaceRegistry', { list: () => [] } as never)
    const source = ctx.sessions.create(SessionId('empty-source'))
    const controller = new SessionCommandController(ctx, controllerAgents(), '/default')

    await expectFailure(controller.fork({ sessionId: source.id }), 'session/fork-unavailable')
    await ctx.fiber.dispose()
  })

  it('maps lineage lookup and Agent creation failures', async () => {
    const lineage = await baseContext()
    lineage.provide('workspaceRegistry', { list: () => [] } as never)
    vi.spyOn(lineage.sessionQuery, 'traceSession')
      .mockRejectedValue(new Error('lineage unavailable'))
    const child = completedSession(lineage, 'subagent-source', '/workspace', {
      parentSession: SessionId('parent'),
      origin: 'subagent',
    })
    const lineageController = new SessionCommandController(lineage, controllerAgents(), '/default')
    await expectFailure(lineageController.fork({ sessionId: child.id }), 'gateway/internal')
    await lineage.fiber.dispose()

    const creation = await baseContext()
    creation.provide('workspaceRegistry', { list: () => [] } as never)
    const source = completedSession(creation, 'creation-source', '/workspace')
    vi.spyOn(creation.agents, 'create').mockRejectedValue(new Error('factory failed'))
    const creationController = new SessionCommandController(creation, controllerAgents(), '/default')
    await expectFailure(creationController.fork({ sessionId: source.id }), 'gateway/internal')
    await creation.fiber.dispose()
  })

  it('omits absent cwd and preset metadata before reporting Workspace attachment failure', async () => {
    const ctx = await baseContext()
    const source = completedSession(ctx, 'workspace-source')
    const workspace = {
      id: 'workspace-1' as WorkspaceId,
      sessionIds: [source.id],
      attachSession: () => Promise.reject(new Error('workspace write failed')),
    } as unknown as Workspace
    ctx.provide('workspaceRegistry', { list: () => [workspace] } as never)
    const create = vi.spyOn(ctx.agents, 'create').mockImplementation(
      (options: CreateAgentOptions) => Promise.resolve(resolvedHandle(ctx, options.sessionId)),
    )
    const controller = new SessionCommandController(ctx, controllerAgents(), '/default')

    await expectFailure(controller.fork({ sessionId: source.id }), 'session/workspace-attach-failed')
    const options = create.mock.calls[0]?.[0]
    if (options === undefined) throw new Error('Agent creation was not attempted')
    expect(options.meta).not.toHaveProperty('cwd')
    expect(options.meta).not.toHaveProperty('agentPreset')
    await ctx.fiber.dispose()
  })

  it('gives a member\'s fork of a project chat to that member, in the member\'s own copy of the project', async () => {
    const ctx = await baseContext()
    const source = ctx.sessions.create(SessionId('project-source'), { meta: { cwd: '/projects/plan', owner: 'alice', project: 'p-1' } })
    source.append('turn/start', { turn: 1 })
    source.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    const attached: Record<string, string[]> = { alice: [], bob: [] }
    const copy = (owner: string) => ({
      id: `ws-${owner}` as WorkspaceId, owner, sessionIds: owner === 'alice' ? [source.id] : [],
      attachSession: (id: string) => { attached[owner]?.push(id); return Promise.resolve() },
    }) as unknown as Workspace
    ctx.provide('workspaceRegistry', { list: () => [copy('alice'), copy('bob')] } as never)
    ctx.on('workspace/shared-project', id => (id.startsWith('ws-') ? 'p-1' : undefined))
    ctx.provide('identityUsers', { actingUser: () => ({ id: 'bob' }), historyStart: () => Date.now() + 60_000 } as never)
    const create = vi.spyOn(ctx.agents, 'create').mockImplementation(
      (options: CreateAgentOptions) => Promise.resolve(resolvedHandle(ctx, options.sessionId)),
    )
    const controller = new SessionCommandController(ctx, controllerAgents(), '/default')

    const forked = await controller.fork({ sessionId: source.id })
    expect(create.mock.calls[0]?.[0].meta).toMatchObject({ owner: 'bob', cwd: '/projects/plan' })
    expect(create.mock.calls[0]?.[0].meta).not.toHaveProperty('project')
    expect(attached).toEqual({ alice: [], bob: [forked.sessionId] })
    source.append('group/history', { shared: false, changedBy: { account: 'alice' } })
    await expect(controller.fork({ sessionId: source.id })).rejects.toMatchObject({ code: 'session/fork-unavailable' })
    expect(create).toHaveBeenCalledOnce()
    await ctx.fiber.dispose()
  })

  it('carries the composed Agent preset into the child metadata', async () => {
    const ctx = await baseContext()
    ctx.provide('workspaceRegistry', { list: () => [] } as never)
    const source = completedSession(ctx, 'preset-source', '/workspace')
    const create = vi.spyOn(ctx.agents, 'create').mockImplementation(
      (options: CreateAgentOptions) => Promise.resolve(resolvedHandle(ctx, options.sessionId)),
    )
    const controller = new SessionCommandController(ctx, controllerAgents({
      composeAgent: () => Promise.resolve({ agentPreset: 'minimal', setup: () => {} }),
    }), '/default')

    const forked = await controller.fork({ sessionId: source.id })
    expect(forked.sessionId).toMatch(/^session-/)
    const options = create.mock.calls[0]?.[0]
    if (options === undefined) throw new Error('Agent creation was not attempted')
    expect(options.meta?.agentPreset).toBe('minimal')
    await ctx.fiber.dispose()
  })
})
