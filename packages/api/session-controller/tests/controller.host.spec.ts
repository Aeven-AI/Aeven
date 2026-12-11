import { Context } from '@deepseek-ai/cordis'
import AgentRegistry from '@aeven/agent'
import type { Agent } from '@aeven/agent'
import { createUserMessage } from '@aeven/llm'
import SessionStore, { SessionId, SessionLogOffset } from '@aeven/session'
import type { SessionEvent, SessionHeader } from '@aeven/session'
import { RemoteError } from '@aeven/typert-protocol'
import { describe, expect, it, vi } from 'vitest'
import SessionController from '../src/index.ts'
import type { ApiSessionAgentController } from '../src/agent.ts'
import { createSessionTestController, testSessionPersistence } from './test-remote.ts'

const defaults = {
  defaultModelSelection: () => ({ provider: 'fixture', model: 'fixture-model' }),
  cwd: '/tmp',
}

describe('SessionController facade', () => {
  it('applies input another device forwarded as the session\'s owner, and reports one it could not apply', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(AgentRegistry)
    ctx.provide('sessionPersistence', testSessionPersistence(ctx, {}) as never)
    const controller = createSessionTestController(ctx, defaults)
    const apply = vi.fn((_id: unknown, _input: unknown) => Promise.resolve())
    ;(controller as unknown as { commands: { applyForwarded: typeof apply } }).commands.applyForwarded = apply
    const answer = vi.spyOn((controller as unknown as { controlState: { interactions: { answer: () => void } } }).controlState.interactions, 'answer')
    ctx.emit('session-handoff/input', 'owner-1', SessionId('s'), { operation: 'interaction', request: { id: 'i-1', answer: 'rejected' } })
    ctx.emit('session-handoff/input', 'owner-1', SessionId('s'), { operation: 'interaction', request: { id: 7 } })
    expect(answer).toHaveBeenCalledExactlyOnceWith('i-1', 'rejected')
    const input = { operation: 'cancel', request: {} }
    await ctx.parallel('session-handoff/input', 'owner-1', SessionId('s'), input)
    expect(apply).toHaveBeenCalledWith('s', input)
    const runAs = vi.fn((_user: unknown, work: () => Promise<void>) => work())
    ctx.provide('identityUsers', { runAs } as never)
    apply.mockRejectedValueOnce(new Error('agent busy'))
    // An input this device cannot apply fails the dispatch, so the account's inbox keeps it for another device.
    const declined = await ctx.parallel('session-handoff/input', 'owner-1', SessionId('s'), input)
      .then(() => undefined, (error: unknown) => error)
    expect(declined).toBeInstanceOf(AggregateError)
    if (!(declined instanceof AggregateError)) throw new Error('expected AggregateError')
    expect(declined.errors.map((error: unknown) => (error as Error).message)).toEqual(['agent busy'])
    expect(runAs).toHaveBeenCalledWith({ id: 'owner-1' }, expect.any(Function))
  })

  it('puts the tools note before a message asked again as a step takes it', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(AgentRegistry)
    ctx.provide('sessionPersistence', testSessionPersistence(ctx, {}) as never)
    createSessionTestController(ctx, defaults)
    const message = createUserMessage({
      content: [{ type: 'text', text: 'send it' }], source: { kind: 'user', rpcId: 'r' as never, resent: true, ranThere: ['bash'] },
    })
    const decision = await ctx.waterfall(
      'agent/pre-step', { agent: { session: { header: {} } }, messages: [message], turn: 1, step: 2, signal: new AbortController().signal } as never,
      () => Promise.resolve({ kind: 'enter' as const, messages: [message] }),
    )
    expect(decision).toMatchObject({ messages: [{ source: { kind: 'plugin', plugin: 'api-session-controller' } }, message] })
  })

  it('tells each account whose reach into a shared workspace changed to read its Session list again, once', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(AgentRegistry)
    ctx.provide('sessionPersistence', testSessionPersistence(ctx, {}) as never)
    createSessionTestController(ctx, defaults)
    const reach = vi.fn()
    ctx.on('api-session/reach', reach)
    ctx.emit('workspace/sharing', 'ws-shared' as never, ['removed-member', 'joined-member', 'removed-member'])
    expect(reach.mock.calls).toEqual([['removed-member'], ['joined-member']])
  })

  it('takes no call of a former member into a shared chat\'s step, and drops their queue and stops their turn once removed', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(AgentRegistry)
    ctx.provide('sessionPersistence', testSessionPersistence(ctx, {}) as never)
    createSessionTestController(ctx, defaults)
    ctx.provide('identityUsers', { mayReach: (_state: unknown, caller: { id: string }) => caller.id !== 'former' } as never)
    const call = (account: string) => createUserMessage({
      content: [{ type: 'text', text: `@aeven from ${account}` }], source: { kind: 'user', sender: { account } },
    })
    const header = { owner: 'owner', project: 'p-1' }
    const step = async (messages: ReturnType<typeof call>[], number: number) => await ctx.waterfall(
      'agent/pre-step', { agent: { session: { header, snapshotEvents: () => [] } }, messages, turn: 1, step: number, signal: new AbortController().signal } as never,
      () => Promise.resolve({ kind: 'enter' as const, messages }),
    )
    // A turn opened only by a former member's call takes nothing, so no model call runs on their account.
    expect(await step([call('former')], 1)).toEqual({ kind: 'enter', messages: [] })
    const mixed = await step([call('former'), call('member')], 1)
    expect(mixed.kind === 'enter' && mixed.messages.map(message => message.content)).not.toContainEqual(call('former').content)
    expect(mixed.kind === 'enter' && mixed.messages.map(message => message.content)).toContainEqual(call('member').content)

    const queued = [call('former'), call('member')]
    const agent = {
      session: { header, turnSender: () => ({ account: 'former' }) },
      inbox: { nextTurn: queued, nextStep: [], remove: vi.fn() },
      status: 'running',
      cancel: vi.fn(),
    }
    vi.spyOn(ctx.agents, 'list').mockReturnValue([agent as never])
    ctx.emit('workspace/sharing', 'ws-shared' as never, ['member'])
    expect(agent.inbox.remove).not.toHaveBeenCalled()
    expect(agent.cancel).not.toHaveBeenCalled()
    ctx.emit('workspace/sharing', 'ws-shared' as never, ['former'])
    expect(agent.inbox.remove.mock.calls).toEqual([[queued[0]!.id]])
    expect(agent.cancel).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: 'hook' }), { keepInbox: true })
  })

  it('lists a chat for every reader once its first member message or turn ends its blank state, and moves it up on each message', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(AgentRegistry)
    ctx.provide('sessionPersistence', testSessionPersistence(ctx, {}) as never)
    createSessionTestController(ctx, defaults)
    const added = vi.fn()
    const activity = vi.fn()
    ctx.on('api-session/added', added)
    ctx.on('api-session/activity', activity)
    const said = (text: string) => createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user', sender: { account: 'member-2' } } })

    const shared = ctx.sessions.create(SessionId('shared-chat'), { meta: { owner: 'member-2', project: 'p-1' } })
    added.mockClear()
    const first = shared.append('group/message', said('who brings the watering cans?'))
    expect(added.mock.calls).toEqual([[expect.objectContaining({ sessionId: shared.id, blank: false })]])
    expect(activity).toHaveBeenLastCalledWith(shared.id, first.time)
    const second = shared.append('group/message', said('I will'))
    shared.append('turn/start', { turn: 1 })
    expect(added).toHaveBeenCalledOnce()
    expect(activity).toHaveBeenLastCalledWith(shared.id, second.time)

    // A chat of one account leaves its blank state at its first turn, which its other tabs learn the same way.
    const own = ctx.sessions.create(SessionId('own-chat'), { meta: { owner: 'owner' } })
    added.mockClear()
    own.append('turn/start', { turn: 1 })
    own.append('turn/start', { turn: 2 })
    expect(added.mock.calls).toEqual([[expect.objectContaining({ sessionId: own.id, blank: false })]])
  })

  it('inspects for a member who joined later only what they may read of a chat that hides its earlier history', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(AgentRegistry)
    const sessionId = SessionId('shared-chat')
    const header: SessionHeader = { version: 0, id: sessionId, createdAt: 1, isSeeded: false, owner: 'owner', project: 'p-1' }
    const event = (type: string, seq: number, time: number, data: unknown) => ({ type, seq, time, data }) as SessionEvent
    const events = [
      event('turn/start', 0, 1_000, { turn: 1 }),
      event('group/history', 1, 1_500, { shared: false, changedBy: { account: 'owner' } }),
      event('turn/start', 2, 3_000, { turn: 2 }),
    ]
    ctx.provide('sessionPersistence', testSessionPersistence(ctx, {
      list: () => Promise.resolve([header]),
      inspect: () => Promise.resolve({ meta: header, inheritedEventCount: SessionLogOffset(0), events }),
    }) as never)
    const start = { current: 2_000 as number | undefined }
    ctx.provide('identityUsers', { actingUser: () => ({ id: 'late' }), mayReach: () => true, historyStart: () => start.current } as never)
    const controller = createSessionTestController(ctx, defaults)

    expect((await controller.inspect(sessionId)).events.map(read => read.seq)).toEqual([2])
    // The project's owner, the chat's creator and a member who joined before read all of it.
    start.current = undefined
    expect((await controller.inspect(sessionId)).events.map(read => read.seq)).toEqual([0, 1, 2])
  })

  it('does not require the Tools service', () => {
    expect(SessionController.inject).not.toContain('tools')
  })

  it('owns Host service methods and publishes Agent lifecycle projections', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(AgentRegistry)
    const sessionId = SessionId('controller-session')
    const header: SessionHeader = {
      version: 0,
      id: sessionId,
      createdAt: 1,
      cwd: '/workspace',
      isSeeded: false,
    }
    const events: SessionEvent[] = []
    const inspect = vi.fn(() => Promise.resolve({
      meta: header,
      inheritedEventCount: SessionLogOffset(0),
      events,
    }))
    ctx.provide('sessionPersistence', testSessionPersistence(ctx, {
      list: () => Promise.resolve([header]),
      inspect,
    }) as never)
    const controller = createSessionTestController(ctx, defaults)
    const status = vi.fn()
    const failure = vi.fn()
    const activity = vi.fn()
    ctx.on('api-session/status', status)
    ctx.on('api-session/error', failure)
    ctx.on('api-session/activity', activity)

    await expect(controller.inspect(sessionId)).resolves.toEqual({
      meta: header,
      inheritedEventCount: SessionLogOffset(0),
      events,
    })
    expect(inspect).toHaveBeenCalledOnce()

    const session = ctx.sessions.create(sessionId, { meta: header })
    const agent = {
      id: sessionId,
      session,
      status: 'idle',
      ctx,
    } as Agent
    ctx.agents.register(agent)
    const consumeSelection = vi.spyOn(
      (controller as unknown as { agents: ApiSessionAgentController }).agents,
      'consumeSelection',
    )

    await expect(controller.resolveAgent(sessionId)).resolves.toEqual({ agent })
    await expect(controller.inspect(sessionId)).resolves.toEqual({
      meta: header,
      inheritedEventCount: SessionLogOffset(0),
      events,
    })
    expect(inspect).toHaveBeenCalledOnce()
    ctx.emit('agent/status', { agent, status: 'running' })
    ctx.emit('agent/error', { agent, turn: 1, step: 0, error: new Error('fixture failure') })
    session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: 'hello' }],
      source: { kind: 'user' },
    }), { surfaceOp: 'append' })
    expect(status).toHaveBeenCalledWith(sessionId, true)
    expect(failure).toHaveBeenCalledWith(sessionId, expect.stringContaining('fixture failure'))
    expect(activity).toHaveBeenCalledWith(sessionId, expect.any(Number))
    session.append('request/header', {
      header: { config: { provider: 'fixture', model: 'fixture-model' } },
      reason: 'initial',
    })
    expect(consumeSelection).toHaveBeenCalledWith(
      agent, 'fixture', 'fixture-model', undefined,
    )
    const unowned = ctx.sessions.create(SessionId('controller-unowned'), {
      meta: { cwd: '/workspace' },
    })
    unowned.append('request/header', {
      header: { config: { provider: 'fixture', model: 'other-model' } },
      reason: 'initial',
    })
    expect(consumeSelection).toHaveBeenCalledTimes(1)

    const abort = new AbortController()
    const iterator = controller.follow({
      address: { kind: 'session', sessionId },
    }, abort.signal)[Symbol.asyncIterator]()
    await expect(iterator.next()).resolves.toMatchObject({
      done: false,
      value: { type: 'snapshot', cursor: 1 },
    })
    abort.abort()
    await expect(iterator.next()).resolves.toEqual({ done: true, value: undefined })
  })

  it.each(['success', 'domain-error', 'throw'] as const)(
    'promotes a prepared follow observation in the background: %s',
    async (outcome) => {
      const ctx = new Context()
      await ctx.plugin(SessionStore)
      await ctx.plugin(AgentRegistry)
      const sessionId = SessionId(`background-${outcome}`)
      const header: SessionHeader = {
        version: 0, id: sessionId, createdAt: 1, cwd: '/workspace', isSeeded: false,
      }
      ctx.provide('sessionPersistence', testSessionPersistence(ctx, {
        list: () => Promise.resolve([header]),
        inspect: () => Promise.resolve({
          meta: header,
          inheritedEventCount: SessionLogOffset(0),
          events: [],
        }),
      }) as never)
      const controller = createSessionTestController(ctx, defaults)
      const agents = (controller as unknown as { agents: ApiSessionAgentController }).agents
      const apiError = vi.fn()
      ctx.on('api-session/error', apiError)
      const logError = vi.spyOn(ctx.logger, 'error').mockImplementation(() => {})
      const live = { id: sessionId, session: { id: sessionId }, ctx, status: 'idle' } as unknown as Agent
      const resolve = vi.spyOn(agents, 'resolveObservedAgent')
      if (outcome === 'success') resolve.mockResolvedValue({ agent: live })
      else if (outcome === 'domain-error') {
        resolve.mockResolvedValue({
          error: new RemoteError('gateway/internal', 'activation unavailable', {}),
        })
      } else {
        resolve.mockRejectedValue(new Error('activation crashed'))
      }
      const abort = new AbortController()
      const iterator = controller.follow({
        address: { kind: 'session', sessionId },
      }, abort.signal)[Symbol.asyncIterator]()

      await expect(iterator.next()).resolves.toMatchObject({ value: { type: 'snapshot' } })
      const waiting = iterator.next()
      await vi.waitFor(() => { expect(resolve).toHaveBeenCalledOnce() })
      if (outcome === 'domain-error') {
        await vi.waitFor(() => {
          expect(apiError).toHaveBeenCalledWith(sessionId, 'activation unavailable')
        })
      } else if (outcome === 'throw') {
        await vi.waitFor(() => {
          expect(logError).toHaveBeenCalledWith(expect.stringContaining('activation crashed'))
        })
      } else {
        expect(apiError).not.toHaveBeenCalled()
      }
      abort.abort()
      await expect(waiting).resolves.toMatchObject({ done: true })
      await ctx.fiber.dispose()
    },
  )

  it('waits for an admitted background promotion during teardown', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    await ctx.plugin(AgentRegistry)
    const sessionId = SessionId('background-disposal')
    const header: SessionHeader = {
      version: 0, id: sessionId, createdAt: 1, cwd: '/workspace', isSeeded: false,
    }
    ctx.provide('sessionPersistence', testSessionPersistence(ctx, {
      list: () => Promise.resolve([header]),
      inspect: () => Promise.resolve({
        meta: header,
        inheritedEventCount: SessionLogOffset(0),
        events: [],
      }),
    }) as never)
    const controller = createSessionTestController(ctx, defaults)
    const agents = (controller as unknown as { agents: ApiSessionAgentController }).agents
    const started = Promise.withResolvers<undefined>()
    const release = Promise.withResolvers<undefined>()
    vi.spyOn(agents, 'resolveObservedAgent').mockImplementation(async () => {
      started.resolve(undefined)
      await release.promise
      return {
        agent: { id: sessionId, session: { id: sessionId }, ctx, status: 'idle' } as unknown as Agent,
      }
    })
    const iterator = controller.follow({
      address: { kind: 'session', sessionId },
    }, new AbortController().signal)[Symbol.asyncIterator]()

    await expect(iterator.next()).resolves.toMatchObject({ value: { type: 'snapshot' } })
    const waiting = iterator.next()
    await started.promise
    let disposed = false
    const disposal = ctx.fiber.dispose().then(() => { disposed = true })
    await Promise.resolve()
    expect(disposed).toBe(false)

    release.resolve(undefined)
    await disposal
    await expect(waiting).resolves.toMatchObject({ done: true })
  })
})
