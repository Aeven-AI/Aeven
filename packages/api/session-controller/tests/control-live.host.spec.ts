/**
 * A session's live state across devices of one account: the device writing it shares whether a turn runs and what
 * waits in its queue, and clears it once nothing is live; a device showing a session another device writes turns
 * that shared state into the same queue frames and running status its own sessions produce.
 */
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { Inbox } from '@aeven/agent'
import type { Agent } from '@aeven/agent'
import { createUserMessage } from '@aeven/llm'
import SessionStore, { SessionId } from '@aeven/session'
import SessionProjectionRegistry from '@aeven/session-projection'
import { describe, expect, it, vi } from 'vitest'
import { SessionControlController } from '../src/control.ts'

async function harness(options: { owner?: string; handoff?: boolean; remoteTurnEndMs?: number } = {}) {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  await ctx.plugin(AgentRegistry)
  await ctx.plugin(SessionProjectionRegistry)
  const session = ctx.sessions.create(SessionId('live-session'), options.owner === undefined ? {} : { meta: { owner: options.owner } })
  const inbox = new Inbox(session, { inserted: () => {}, discarded: () => {}, claimed: () => {} })
  const agent = { id: session.id, session, inbox, status: 'idle', ctx } as Agent
  ctx.agents.register(agent)
  const published: Array<[string, string, unknown]> = []
  let shared: unknown
  let lapsed: unknown
  if (options.handoff !== false) {
    ctx.provide('sessionHandoff', {
      publishLive: (owner: string, id: string, live: unknown) => { published.push([owner, id, live]) },
      liveOf: () => shared,
      lapsedLiveOf: () => lapsed,
      pendingInputs: () => [],
    } as never)
  }
  // This Host's copy of a session another device writes, as imports have filled it so far.
  const imported: Array<{ type: string; data: unknown }> = []
  ctx.provide('sessionQuery', {
    observeSession: () => Promise.resolve({ events: [...imported], [Symbol.dispose]: () => {} }),
  } as never)
  const control = new SessionControlController(ctx, 1_000, 100, options.remoteTurnEndMs ?? 60_000)
  return {
    ctx, control, agent, inbox, published, imported,
    share: (value: unknown) => { shared = value },
    lapse: (value: unknown) => { lapsed = value },
  }
}

const message = (text: string) => createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } })

describe('live session state across devices', () => {
  it('shares a running turn and its queue, and clears them once nothing is live', async () => {
    const { ctx, agent, inbox, published } = await harness({ owner: 'owner-1' })
    ;(agent as { status: string }).status = 'running'
    ctx.emit('agent/status', { agent, status: 'running' } as never)
    const queued = message('next')
    inbox.append('next-turn', queued)
    inbox.remove(queued.id)
    ;(agent as { status: string }).status = 'idle'
    ctx.emit('agent/status', { agent, status: 'idle' } as never)
    const queueLength = (live: unknown): number | undefined =>
      (live === undefined ? undefined : (live as { queue: unknown[] }).queue.length)
    const shared = published.map(([owner, id, live]): [string, string, number | undefined] => [owner, id, queueLength(live)])
    expect(shared).toEqual([
      ['owner-1', 'live-session', 0], ['owner-1', 'live-session', 1], ['owner-1', 'live-session', 0], ['owner-1', 'live-session', undefined],
    ])
  })

  it('shares which turn runs, also when one queued turn follows another', async () => {
    const { ctx, agent, published } = await harness({ owner: 'owner-1' })
    ;(agent as { status: string }).status = 'running'
    agent.session.append('turn/start', { turn: 1 })
    ctx.emit('agent/status', { agent, status: 'running' } as never)
    agent.session.append('turn/start', { turn: 2 })
    expect(published.map(([, , live]) => (live as { turn?: number }).turn).at(-1)).toBe(2)
  })

  it('marks a queued message as waiting only once the running turn has taken its own input', async () => {
    const { ctx, agent, inbox, published } = await harness({ owner: 'owner-1' })
    const waiting = (): unknown => (published.at(-1)?.[2] as { queue: { waiting?: true }[] }).queue.map(item => item.waiting ?? false)
    const own = message('own')
    inbox.append('next-turn', own)
    ;(agent as { status: string }).status = 'running'
    // Starting: the message is still queued and about to be taken.
    ctx.emit('agent/status', { agent, status: 'running' } as never)
    expect(waiting()).toEqual([false])
    agent.session.append('turn/start', { turn: 1 })
    expect(waiting()).toEqual([false])
    inbox.claim('next-turn', 1)
    inbox.append('next-turn', message('from another device'))
    expect(waiting()).toEqual([true])
    // What the turn took and has not logged yet is named, so other devices keep showing it.
    const claimed = (): unknown => (published.at(-1)?.[2] as { claimed?: unknown }).claimed
    expect(claimed()).toEqual([own.id])
    agent.session.append('user/message', own, { surfaceOp: 'append' })
    inbox.append('next-turn', message('later'))
    expect(claimed()).toBeUndefined()
    // A finished turn holds nothing back.
    agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    ctx.emit('agent/status', { agent, status: 'running' } as never)
    expect(waiting()).toEqual([false, false])
  })

  it('passes on what another device picked up, and lists failures a connecting client has not seen', async () => {
    const { ctx, control, share } = await harness({ owner: 'owner-1' })
    const failure = { id: 'f-1', sessionId: SessionId('remote-session'), reason: 'edit', text: 'reworded' }
    Object.assign(ctx.get('sessionHandoff') as object, { inputFailures: () => [failure] })
    ctx.provide('identityUsers', { actingUser: () => ({ id: 'owner-1' }), mayAccess: () => true, mayReach: () => true } as never)
    const abort = new AbortController()
    const iterator = control.control(abort.signal)[Symbol.asyncIterator]()
    expect((await iterator.next()).value).toMatchObject({ type: 'baseline', value: { failures: [failure] } })
    share({ running: true, queue: [], claimed: ['m-1', 7], turn: 4 })
    ctx.emit('session-handoff/live', 'owner-1', SessionId('remote-session'))
    expect((await iterator.next()).value).toMatchObject({ type: 'queue', claimed: ['m-1'], turn: 4 })
    abort.abort()
  })

  it('shares nothing for a session without an account or without a handoff provider', async () => {
    const unowned = await harness()
    unowned.ctx.emit('agent/status', { agent: unowned.agent, status: 'running' } as never)
    expect(unowned.published).toEqual([])
    const alone = await harness({ owner: 'owner-1', handoff: false })
    expect(() => { alone.ctx.emit('agent/status', { agent: alone.agent, status: 'running' } as never) }).not.toThrow()
  })

  it('shows another device\'s running turn and queue for the session it writes', async () => {
    const { ctx, control, share } = await harness({ owner: 'owner-1' })
    const status = vi.fn()
    ctx.on('api-session/status', status)
    const abort = new AbortController()
    const iterator = control.control(abort.signal)[Symbol.asyncIterator]()
    await iterator.next()
    const queued = message('from the laptop')
    share({ running: true, queue: [{ id: queued.id, placement: 'queued', message: { id: queued.id, content: [] } }], interactions: [] })
    ctx.emit('session-handoff/live', 'owner-1', SessionId('remote-session'))
    const frame = await iterator.next()
    expect(frame.value).toMatchObject({ type: 'queue', sessionId: 'remote-session', items: [{ id: queued.id }] })
    expect(status).toHaveBeenCalledWith('remote-session', true)
    share('not an object')
    ctx.emit('session-handoff/live', 'owner-1', SessionId('remote-session'))
    expect((await iterator.next()).value).toMatchObject({ type: 'queue', items: [] })
    expect(status).toHaveBeenLastCalledWith('remote-session', false)
    share({ running: true, queue: 'nope' })
    ctx.emit('session-handoff/live', 'owner-1', SessionId('remote-session'))
    expect((await iterator.next()).value).toMatchObject({ type: 'queue', items: [] })
    abort.abort()
  })
})

describe('a turn another device finished', () => {
  const remote = SessionId('remote-session')
  const running = { running: true, queue: [], interactions: [], turn: 3 }
  const start = async (options: { remoteTurnEndMs?: number } = {}) => {
    const bench = await harness({ owner: 'owner-1', ...options })
    const status = vi.fn()
    bench.ctx.on('api-session/status', status)
    bench.imported.push({ type: 'turn/end', data: { turn: 2 } })
    bench.share(running)
    bench.ctx.emit('session-handoff/live', 'owner-1', remote)
    expect(status).toHaveBeenLastCalledWith('remote-session', true)
    return { ...bench, status }
  }

  it('keeps showing as running until its end is in this device\'s copy of the log', async () => {
    const { ctx, control, imported, share, status } = await start()
    // The device cleared its running state; its events have not arrived.
    share(undefined)
    ctx.emit('session-handoff/live', 'owner-1', remote)
    imported.push({ type: 'turn/start', data: { turn: 3 } })
    ctx.emit('session-handoff/imported', 'owner-1', remote)
    await new Promise((resolve) => { setImmediate(resolve) })
    expect(status).toHaveBeenLastCalledWith('remote-session', true)
    expect(control.awaitsEnd(remote)).toBe(true)
    imported.push({ type: 'turn/end', data: { turn: 3 } })
    ctx.emit('session-handoff/imported', 'owner-1', remote)
    await vi.waitFor(() => { expect(status).toHaveBeenLastCalledWith('remote-session', false) })
    expect(control.awaitsEnd(remote)).toBe(false)
  })

  it('stops showing as running at once when its end arrived first', async () => {
    const { ctx, imported, share, status } = await start()
    imported.push({ type: 'turn/start', data: { turn: 3 } }, { type: 'turn/end', data: { turn: 3 } })
    share(undefined)
    ctx.emit('session-handoff/live', 'owner-1', remote)
    await vi.waitFor(() => { expect(status).toHaveBeenLastCalledWith('remote-session', false) })
  })

  it('stops showing as running after the time limit when its end never arrives', async () => {
    const { ctx, share, status } = await start({ remoteTurnEndMs: 20 })
    share(undefined)
    ctx.emit('session-handoff/live', 'owner-1', remote)
    expect(status).toHaveBeenLastCalledWith('remote-session', true)
    await vi.waitFor(() => { expect(status).toHaveBeenLastCalledWith('remote-session', false) })
  })

  it('is not waited for when the device stopped confirming it mid-turn', async () => {
    const { ctx, control, share, lapse, status } = await start()
    share(undefined)
    lapse({ runner: { device: 'd-1', name: 'laptop' }, live: running })
    ctx.emit('session-handoff/live', 'owner-1', remote)
    expect(status).toHaveBeenLastCalledWith('remote-session', false)
    expect(control.awaitsEnd(remote)).toBe(false)
  })

  it('gives way to the next turn that device starts', async () => {
    const { ctx, control, share, status } = await start()
    share(undefined)
    ctx.emit('session-handoff/live', 'owner-1', remote)
    share({ ...running, turn: 4 })
    ctx.emit('session-handoff/live', 'owner-1', remote)
    expect(status).toHaveBeenLastCalledWith('remote-session', true)
    expect(control.awaitsEnd(remote)).toBe(false)
  })
})

describe('messages no device has applied yet', () => {
  const author = { device: 'phone-id', name: 'phone' }
  const content = [{ type: 'text', text: 'from the phone' }]

  it('follow the queue of a running turn, with their sender, until the queue holds them', async () => {
    const { ctx, control, share } = await harness({ owner: 'owner-1' })
    const pending = [{ sessionId: 'remote', requestId: 'r-phone', content, author, at: 1, resent: true }]
    Object.assign(ctx.get('sessionHandoff') as object, { pendingInputs: () => pending })
    const abort = new AbortController()
    const frames: Array<{ type: string; items?: unknown }> = []
    const reading = (async () => { for await (const frame of control.control(abort.signal)) frames.push(frame) })()
    await vi.waitFor(() => { expect(frames).toHaveLength(1) })
    const queues = (): unknown[] => frames.flatMap(frame => frame.type === 'queue' ? [frame.items] : [])
    const row = {
      id: 'r-phone', placement: 'queued', rpcId: 'r-phone', pending: true, author, resent: true,
      message: { id: 'r-phone', content },
    }
    ctx.emit('session-handoff/inputs', 'owner-1', 'remote' as never)
    // With no turn running it starts the next turn as soon as a device takes it, so it is not listed as queued.
    await vi.waitFor(() => { expect(queues().at(-1)).toEqual([]) })
    // A turn running on another device keeps it waiting; once that device's queue holds it, it shows once.
    share({ running: true, queue: [], interactions: [] })
    ctx.emit('session-handoff/inputs', 'owner-1', 'remote' as never)
    await vi.waitFor(() => { expect(queues().at(-1)).toEqual([{ ...row, waiting: true }]) })
    const held = { id: 'm1', placement: 'queued', rpcId: 'r-phone', message: { id: 'm1', content } }
    share({ running: true, queue: [held], interactions: [] })
    ctx.emit('session-handoff/inputs', 'owner-1', 'remote' as never)
    await vi.waitFor(() => { expect(queues().at(-1)).toEqual([held]) })
    abort.abort()
    await reading
  })

  it('are not listed as waiting while the device running the turn applies them', async () => {
    const { ctx, control, share } = await harness({ owner: 'owner-1' })
    // The message that started the turn stays in the inbox, marked taken, until that device has applied it.
    const pending = [{ sessionId: 'remote', requestId: 'r-phone', content, author, at: 1, taken: true }]
    Object.assign(ctx.get('sessionHandoff') as object, { pendingInputs: () => pending })
    const abort = new AbortController()
    const frames: Array<{ type: string; items?: unknown }> = []
    const reading = (async () => { for await (const frame of control.control(abort.signal)) frames.push(frame) })()
    await vi.waitFor(() => { expect(frames).toHaveLength(1) })
    share({ running: true, queue: [], interactions: [], claimed: ['m1'], turn: 1 })
    ctx.emit('session-handoff/live', 'owner-1', 'remote' as never)
    await vi.waitFor(() => { expect(frames.at(-1)).toMatchObject({ type: 'queue', items: [] }) })
    abort.abort()
    await reading
  })
})
