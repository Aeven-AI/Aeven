/**
 * Input for a session another device of the account writes: every input command forwards it to that device
 * instead of resuming a local agent, an edit is checked against this device's copy first, a refused forward reads
 * as a busy agent, and input forwarded to this device runs through the same commands as local input.
 */
import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { Inbox } from '@aeven/agent'
import type { Agent, ModelSelectionRef } from '@aeven/agent'
import { createUserMessage, MessageId } from '@aeven/llm'
import SessionStore, { SessionId } from '@aeven/session'
import { describe, expect, it, vi } from 'vitest'
import type { ApiSessionAgentController } from '../src/agent.ts'
import { SessionCommandController, groupCopies, withRanThereNotes, withSenderNotes } from '../src/commands.ts'
import type { SessionRequestId } from '../src/types.ts'

const REMOTE = SessionId('remote-session')
const LOCAL = SessionId('local-session')

async function harness(options: {
  handoff?: boolean
  signedIn?: boolean
  claim?: boolean
  binding?: 'remote' | 'folder'
  directoryless?: boolean
  live?: unknown
  profile?: { displayName?: string; avatarUrl?: string }
  project?: string
  /** The always-on device the session's home is, as `homeOf` names it for every session. */
  home?: boolean
  /** Whether this device publishes the selected route, as a desktop does for a route only it serves. */
  publishes?: boolean
  /** Whether claiming the local session succeeds; false while another device runs a turn of it. */
  claimLocal?: boolean
  /** Whether the session is another account's that the caller may not read, which the account's sync refuses to claim. */
  stranger?: boolean
} = {}) {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  await ctx.plugin(AgentRegistry)
  const copy = ctx.sessions.create(REMOTE, { meta: { owner: 'owner-1' } })
  const prompt = createUserMessage({ content: [{ type: 'text', text: 'first' }], source: { kind: 'user' } })
  copy.append('turn/start', { turn: 1 })
  const promptSeq = copy.append('user/message', prompt, { surfaceOp: 'append' }).seq
  const session = ctx.sessions.create(LOCAL, { meta: { owner: 'owner-1', ...options.project === undefined ? {} : { project: options.project } } })
  const inbox = new Inbox(session, { inserted: () => {}, discarded: () => {}, claimed: () => {} })
  const followup = vi.fn()
  const steer = vi.fn()
  const cancel = vi.fn()
  const agent = {
    id: session.id, session, inbox, status: 'running', ctx,
    steer, followup, cancel,
    whenIdle: () => Promise.resolve(),
    runMaintenance: (job: () => Promise<void>) => job(),
  } as unknown as Agent
  ctx.agents.register(agent)
  const forward = vi.fn((_owner: string, _id: SessionId, _input: unknown) => Promise.resolve())
  if (options.handoff !== false) {
    ctx.provide('sessionHandoff', {
      catalog: () => [{ header: { ...copy.header, ...(options.directoryless ? {} : { cwd: '/other-device/project' }) } }],
      runnerOf: (_owner: string, id: SessionId) => (id === REMOTE ? { device: 'laptop-id', name: 'laptop' } : undefined),
      homeOf: () => (options.home === true ? { device: 'cloud-id', name: 'Aeven Cloud' } : undefined),
      publishesRoute: () => options.publishes === true,
      endChange: () => Promise.resolve(),
      placementOf: () => undefined,
      moveTo: () => Promise.resolve(),
      forward,
      liveOf: () => options.live,
      pendingInputs: () => [],
      devicesOf: () => undefined,
      fetch: () => Promise.resolve(),
      claim: vi.fn((_owner: string, id: SessionId) => options.stranger === true
        ? Promise.reject(new Error('session does not belong to this account'))
        : Promise.resolve({ claimed: id === REMOTE ? options.claim === true : options.claimLocal !== false })),
    } as never)
  }
  if (options.signedIn !== false) {
    ctx.provide('identityUsers', { actingUser: () => ({ id: 'owner-1' }), profileOf: () => options.profile } as never)
  }
  ctx.provide('workspaceRegistry', {
    get: () => undefined,
    list: () => options.binding === undefined ? [] : [{
      kind: options.binding, path: options.binding === 'folder' ? '/bound-here' : undefined, sessionIds: [REMOTE],
    }],
    placeSession: () => options.binding === undefined
      ? { state: 'unfiled' }
      : options.binding === 'folder'
        ? { state: 'filed', workspace: { kind: 'folder', path: '/bound-here', sessionIds: [REMOTE] } }
        : { state: 'pending', home: '/bound-elsewhere' },
    replicated: (id: SessionId) => options.binding === undefined && id === REMOTE,
    sessionProject: () => options.project,
  } as never)
  const enter = vi.fn(() => Promise.resolve('/bound-here'))
  ctx.provide('workingDirectory', {
    enter,
    local: () => ({ state: 'local', cwd: '/bound-here', root: '/bound-here' }),
  } as never)
  const selection: ModelSelectionRef = { current: { provider: 'fixture', model: 'fixture-model' }, assembled: undefined }
  const agents = {
    resolveAgent: (id: SessionId) => Promise.resolve(id === LOCAL ? { agent } : options.claim && id === REMOTE ? { agent: { ...agent, id: copy.id, session: copy } } : { error: new Error(`resumed ${id}`) }),
    selectionFor: () => selection,
    selectForNextRequest: () => {},
    serializeImageAdmission: <Value>(_agent: Agent, operation: () => Promise<Value>) => operation(),
    callerMayAccess: () => options.stranger !== true,
    callerMayManage: () => options.stranger !== true,
  } as unknown as ApiSessionAgentController
  ctx.provide('llm', { resolveModelInfo: () => Promise.resolve({}), listProviders: () => [{ id: 'fixture' }] } as never)
  const controller = new SessionCommandController(ctx, agents, '/workspace')
  return { ctx, controller, agent, forward, copy, promptSeq, followup, steer, cancel, enter, selection }
}

const requestId = 'request-1' as SessionRequestId

describe('a member\'s desktop turn in a shared project\'s chat', () => {
  const call = (text: string) => ({ requestId, sessionId: LOCAL, mode: 'queue' as const, content: [{ type: 'text' as const, text }] })

  it('runs a call to Æven for a route only this desktop serves here, instead of sending it to the chat\'s home', async () => {
    const { controller, forward, followup } = await harness({ project: 'project-1', home: true, publishes: true })
    await expect(controller.prompt(call('@aeven summarize this'))).resolves.toEqual({ accepted: true })
    expect(followup).toHaveBeenCalledOnce()
    expect(forward).not.toHaveBeenCalled()
  })

  it('sends a message that calls nobody, or a call for a route the home serves, to the chat\'s home', async () => {
    const plain = await harness({ project: 'project-1', home: true, publishes: true })
    await plain.controller.prompt(call('see you tomorrow'))
    expect(plain.forward).toHaveBeenCalledOnce()
    expect(plain.forward.mock.calls[0]?.[2]).not.toHaveProperty('here')
    const cloudRoute = await harness({ project: 'project-1', home: true, publishes: false })
    await cloudRoute.controller.prompt(call('@aeven summarize this'))
    expect(cloudRoute.forward).toHaveBeenCalledOnce()
    expect(cloudRoute.forward.mock.calls[0]?.[2]).not.toHaveProperty('here')
    // A chat outside a shared project keeps its home whatever route it names.
    const own = await harness({ home: true, publishes: true })
    await own.controller.prompt(call('@aeven summarize this'))
    expect(own.forward).toHaveBeenCalledOnce()
  })

  it('answers a change to another account\'s chat as absent before claiming it', async () => {
    const stranger = await harness({ stranger: true })
    const claim = (stranger.ctx.get('sessionHandoff') as unknown as { claim: ReturnType<typeof vi.fn> }).claim
    await expect(stranger.controller.rename({ sessionId: LOCAL, title: 'mine now' })).rejects.toMatchObject({ code: 'session/not-found' })
    await expect(stranger.controller.retry({ sessionId: LOCAL })).rejects.toMatchObject({ code: 'session/not-found' })
    await expect(stranger.controller.prompt(call('hello'))).rejects.toMatchObject({ code: 'session/not-found' })
    await expect(stranger.controller.edit({ requestId, sessionId: REMOTE, messageSeq: 0, text: 'x' })).rejects.toMatchObject({ code: 'session/not-found' })
    await expect(stranger.controller.historySetting({ sessionId: REMOTE })).rejects.toMatchObject({ code: 'session/not-found' })
    const moveTo = vi.fn(() => Promise.resolve())
    Object.assign(stranger.ctx.get('sessionHandoff') as object, { moveTo, placementOf: () => ({ device: 'cloud-id', desktops: [] }) })
    await expect(stranger.controller.continueOn({ sessionId: LOCAL, target: 'here' })).rejects.toMatchObject({ code: 'session/not-found' })
    expect(moveTo).not.toHaveBeenCalled()
    expect(claim).not.toHaveBeenCalled()
  })

  it('queues the call on this desktop while another device runs a turn of the chat', async () => {
    const { controller, forward, followup } = await harness({ project: 'project-1', home: true, publishes: true, claimLocal: false })
    await expect(controller.prompt(call('@aeven summarize this'))).resolves.toEqual({ accepted: true })
    expect(followup).not.toHaveBeenCalled()
    expect(forward).toHaveBeenCalledWith('owner-1', LOCAL, expect.objectContaining({ operation: 'prompt', here: true }))
  })
})

describe('input for a session another device writes', () => {
  it('takes over a directoryless replica without a local folder binding', async () => {
    const { controller, forward, followup } = await harness({ claim: true, directoryless: true })
    await expect(controller.prompt({
      requestId, sessionId: REMOTE, mode: 'queue', content: [{ type: 'text', text: 'continue here' }],
    })).resolves.toEqual({ accepted: true })
    expect(followup).toHaveBeenCalledOnce()
    expect(forward).not.toHaveBeenCalled()
  })

  it('continues locally after handover, in the folder this device holds', async () => {
    const { controller, forward, followup, enter } = await harness({ claim: true, binding: 'folder' })
    await expect(controller.prompt({ requestId, sessionId: REMOTE, mode: 'queue', content: [{ type: 'text', text: 'continue here' }] })).resolves.toEqual({ accepted: true })
    expect(enter).not.toHaveBeenCalled()
    expect(followup).toHaveBeenCalledOnce()
    expect(forward).not.toHaveBeenCalled()
  })

  it('keeps input on the existing runner when this device has no folder binding', async () => {
    const { controller, forward, followup, enter } = await harness({ claim: true, binding: 'remote', live: { running: true, turn: 1 } })
    await expect(controller.prompt({ requestId, sessionId: REMOTE, mode: 'queue', content: [{ type: 'text', text: 'continue there' }] })).resolves.toEqual({ accepted: true, queued: true })
    expect(forward).toHaveBeenCalledOnce()
    expect(followup).not.toHaveBeenCalled()
    expect(enter).not.toHaveBeenCalled()
  })

  it('forwards every input command to the writing device instead of resuming the session here', async () => {
    const { controller, forward, promptSeq } = await harness({ live: { running: true, turn: 1 } })
    const prompt = { requestId, sessionId: REMOTE, mode: 'queue' as const, content: [{ type: 'text' as const, text: 'hello' }] }
    // The other device runs a turn, so the message waits there.
    await expect(controller.prompt(prompt)).resolves.toEqual({ accepted: true, queued: true })
    await expect(controller.retry({ sessionId: REMOTE })).resolves.toEqual({ accepted: true })
    await expect(controller.cancel({ sessionId: REMOTE })).resolves.toEqual({ accepted: true })
    const queue = { sessionId: REMOTE, itemId: MessageId('item'), action: { kind: 'remove' as const } }
    await expect(controller.updateQueue(queue)).resolves.toEqual({ accepted: true })
    const edit = { requestId, sessionId: REMOTE, messageSeq: promptSeq, text: 'changed' }
    await expect(controller.edit(edit)).resolves.toEqual({ accepted: true, rewindSeq: 2 })
    expect(forward.mock.calls.map(([owner, id, input]) => [owner, id, (input as { operation: string }).operation])).toEqual([
      ['owner-1', REMOTE, 'prompt'], ['owner-1', REMOTE, 'retry'], ['owner-1', REMOTE, 'cancel'],
      ['owner-1', REMOTE, 'queue'], ['owner-1', REMOTE, 'edit'],
    ])
    expect(forward.mock.calls[0]?.[2]).toEqual({ operation: 'prompt', request: prompt })
  })

  it('names the turn this device shows on a forwarded Stop, and stops only that turn', async () => {
    const shown = await harness({ live: { running: true, turn: 3 } })
    await shown.controller.cancel({ sessionId: REMOTE })
    expect(shown.forward.mock.calls[0]?.[2]).toEqual({ operation: 'cancel', request: { sessionId: REMOTE, turn: 3 } })
    const { controller, agent, cancel } = await harness()
    agent.session.append('turn/start', { turn: 4 })
    // The Stop was pressed during turn 3, which has ended: turn 4 keeps running.
    await controller.applyForwarded(LOCAL, { operation: 'cancel', request: { turn: 3 } })
    expect(cancel).not.toHaveBeenCalled()
    await controller.applyForwarded(LOCAL, { operation: 'cancel', request: { turn: 4 } })
    expect(cancel).toHaveBeenCalledWith({ kind: 'user' }, { keepInbox: true })
  })

  it('names the turn this device\'s copy of the log shows on a forwarded Stop while the running device\'s state has not arrived', async () => {
    const { controller, forward, copy } = await harness()
    await controller.cancel({ sessionId: REMOTE })
    expect(forward.mock.calls[0]?.[2]).toEqual({ operation: 'cancel', request: { sessionId: REMOTE, turn: 1 } })
    // Turn 1 ended in this copy: the turn running there is the next one.
    copy.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    await controller.cancel({ sessionId: REMOTE })
    expect(forward.mock.calls[1]?.[2]).toEqual({ operation: 'cancel', request: { sessionId: REMOTE, turn: 2 } })
  })

  it('keeps what another device had not seen when its edit rewinds past it', async () => {
    const { controller, agent, followup } = await harness()
    const typed = (text: string) => createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user', rpcId: text as never } })
    const say = (turn: number, text: string) => {
      const message = typed(text)
      agent.session.append('turn/start', { turn })
      const { seq } = agent.session.append('user/message', message, { surfaceOp: 'append' })
      agent.session.append('turn/end', { turn, reason: { kind: 'completed' } })
      return { message, seq }
    }
    const edited = say(1, 'edit me')
    const shown = say(2, 'shown there')
    say(3, 'asked here, still unanswered')
    agent.session.append('tool/call', { turn: 3, step: 1, callId: 'call-1' as never, name: 'bash', arguments: '{}' })
    agent.inbox.append('next-turn', typed('queued here'))
    const deleted = typed('deleted here')
    agent.inbox.append('next-step', deleted)
    agent.inbox.remove(deleted.id)
    await controller.applyForwarded(LOCAL, {
      operation: 'edit', request: { requestId: 'r-edit', messageSeq: edited.seq, text: 'edited', seen: [shown.message.id] },
    })
    const asked = followup.mock.calls.map(([message]) => message as { content: [{ text: string }]; source: { resent?: boolean } })
    expect(asked.map(message => message.content[0].text)).toEqual(['edited', 'asked here, still unanswered', 'queued here'])
    expect(asked.map(message => message.source.resent ?? false)).toEqual([false, true, true])
    // What already ran for a discarded answer travels with its message.
    expect((asked[1]?.source as { ranThere?: string[] }).ranThere).toEqual(['bash'])
  })

  it('asks the text of an edit whose message is gone, rather than dropping it', async () => {
    const { controller, followup } = await harness()
    await controller.applyForwarded(LOCAL, { operation: 'edit', request: { requestId: 'r-gone', messageSeq: 99, text: 'still wanted' } })
    expect(followup.mock.calls.map(([message]) => (message as { content: unknown }).content)).toEqual([[{ type: 'text', text: 'still wanted' }]])
  })

  it('names what this device shows on a forwarded edit, and forwards a rename instead of refusing it', async () => {
    const { controller, forward, promptSeq } = await harness({ live: { running: true, queue: [{ id: 'queued-there' }] } })
    await controller.edit({ requestId, sessionId: REMOTE, messageSeq: promptSeq, text: 'changed' })
    expect((forward.mock.calls[0]?.[2] as { request: { seen: string[] } }).request.seen.at(-1)).toBe('queued-there')
    await expect(controller.rename({ sessionId: REMOTE, title: ' Runbook ' })).resolves.toEqual({ title: 'Runbook', seq: 2 })
    expect(forward.mock.calls[1]?.[2]).toEqual({ operation: 'rename', request: { sessionId: REMOTE, title: ' Runbook ', saw: null } })
  })

  it('admits one edit once, and keeps the attachments of an edit whose message is gone', async () => {
    const { controller, agent, followup } = await harness()
    const image = { type: 'image' as const, attachment: { id: 'sha256:aa', mediaType: 'image/png' } }
    const original = createUserMessage({ content: [{ type: 'text', text: 'look' }, image as never], source: { kind: 'user' } })
    agent.session.append('turn/start', { turn: 1 })
    const { seq } = agent.session.append('user/message', original, { surfaceOp: 'append' })
    agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    // Another edit already rewound the message away.
    agent.session.append('session/rewind', { seq: 0 as never })
    const gone = { requestId: 'r-image', messageSeq: seq, original: original.id, text: 'look again' }
    await controller.applyForwarded(LOCAL, { operation: 'edit', request: gone })
    const asked = followup.mock.calls[0]?.[0] as { content: unknown[] } | undefined
    expect(asked?.content).toEqual([{ type: 'text', text: 'look again' }, image])
    // The same edit applied again, as after a device stopped mid-delivery, changes nothing.
    agent.inbox.append('next-turn', createUserMessage({ content: [{ type: 'text', text: 'x' }], source: { kind: 'user', rpcId: 'r-twice' as never } }))
    await expect(controller.edit({ requestId: 'r-twice' as SessionRequestId, sessionId: LOCAL, messageSeq: seq, text: 'x' }))
      .resolves.toMatchObject({ accepted: true })
    expect(followup).toHaveBeenCalledTimes(1)
  })

  it('keeps turns that arrived as this device took the session over, when its edit rewinds past them', async () => {
    const { controller, agent, followup, ctx } = await harness({ claim: true, binding: 'folder' })
    const shown = createUserMessage({ content: [{ type: 'text', text: 'on screen' }], source: { kind: 'user' } })
    const copy = ctx.sessions.get(REMOTE)!
    const before = copy.snapshotEvents().length
    const arrived = createUserMessage({ content: [{ type: 'text', text: 'arrived with the claim' }], source: { kind: 'user' } })
    ;(ctx.get('sessionHandoff') as unknown as { claim: unknown }).claim = () => {
      copy.append('turn/start', { turn: 3 })
      copy.append('user/message', arrived, { surfaceOp: 'append' })
      copy.append('turn/end', { turn: 3, reason: { kind: 'completed' } })
      return Promise.resolve({ claimed: true })
    }
    expect(before).toBeGreaterThan(0)
    expect(shown.id).not.toBe(arrived.id)
    const first = copy.snapshotEvents().findIndex(event => event.type === 'user/message')
    await controller.edit({ requestId: 'r-take' as SessionRequestId, sessionId: REMOTE, messageSeq: first, text: 'reworded' })
    expect(followup.mock.calls.map(([message]) => (message as { content: [{ text: string }] }).content[0].text))
      .toEqual(['reworded', 'arrived with the claim'])
    expect(agent).toBeDefined()
  })

  it('tells the model which tools a dropped answer ran before its message is asked again', async () => {
    const { controller, followup } = await harness()
    const content = [{ type: 'text' as const, text: 'send the invoice' }]
    await controller.applyForwarded(LOCAL, { operation: 'prompt', request: { requestId, mode: 'queue', resent: true, content, ran: ['bash', 'gmail_send'] } })
    const asked = followup.mock.calls[0]?.[0] as Parameters<typeof withRanThereNotes>[0][number]
    const [note, message] = withRanThereNotes([asked])
    expect(message).toBe(asked)
    expect(note).toMatchObject({ source: { kind: 'plugin', plugin: 'api-session-controller' }, content: [{
      type: 'text',
      text: 'The next message was answered once already, and that answer was then discarded. These tools ran for it: bash, gmail_send. Their effects may already exist; check before repeating them.',
    }] })
    // A message that was never answered elsewhere carries no note.
    expect(withRanThereNotes([createUserMessage({ content, source: { kind: 'user' } })])).toHaveLength(1)
  })

  it('says a forwarded command started only once its session loaded', async () => {
    const { controller } = await harness()
    const started = vi.fn()
    await expect(controller.applyForwarded(SessionId('unloadable'), { operation: 'command', request: { line: '/x', images: [] }, started }))
      .rejects.toThrow()
    expect(started).not.toHaveBeenCalled()
    await controller.applyForwarded(LOCAL, { operation: 'command', request: { sessionId: LOCAL, line: '/x', images: [] }, started })
      .catch(() => undefined)
    expect(started).toHaveBeenCalledOnce()
  })

  it('skips a setting tried again once it has changed since its user saw it', async () => {
    const { controller, agent } = await harness()
    agent.session.append('session/title', { title: 'Renamed since', messageSeqs: [], source: { kind: 'user' } } as never)
    agent.session.append('model/selection', { provider: 'fixture', model: 'newer' })
    const rename = vi.spyOn(controller, 'rename')
    const select = vi.spyOn(controller, 'selectModel')
    await controller.applyForwarded(LOCAL, { operation: 'rename', request: { sessionId: LOCAL, title: 'Old', late: true, saw: 'Before' } })
    await controller.applyForwarded(LOCAL, { operation: 'select-model', request: { sessionId: LOCAL, provider: 'fixture', model: 'old', late: true, saw: null } })
    expect([rename.mock.calls.length, select.mock.calls.length]).toEqual([0, 0])
    // Unchanged since, a late change still applies.
    await controller.applyForwarded(LOCAL, { operation: 'rename', request: { sessionId: LOCAL, title: 'Old', late: true, saw: 'Renamed since' } })
      .catch(() => undefined)
    expect(rename).toHaveBeenCalledOnce()
  })

  it('tells the clients of the account when an edit sent from this device was not applied', async () => {
    const { controller, ctx } = await harness()
    const failed = vi.fn()
    ctx.on('api-session/input-failed', failed)
    await controller.applyForwarded(REMOTE, { operation: 'failed', request: { id: 'f-1', reason: 'edit', text: 'reworded' } })
    expect(failed).toHaveBeenCalledWith(REMOTE, { id: 'f-1', sessionId: REMOTE, reason: 'edit', text: 'reworded' }, 'owner-1')
  })

  it('sends the model selection this device shows with a forwarded change', async () => {
    const { controller, forward } = await harness()
    await controller.selectModel({ sessionId: REMOTE, provider: 'fixture', model: 'fixture-model' })
    expect(forward.mock.calls[0]?.[2]).toEqual({
      operation: 'select-model', request: { sessionId: REMOTE, provider: 'fixture', model: 'fixture-model', saw: null },
    })
  })

  it('saves a model selection as the default of the device it was made on, when that device serves its route', async () => {
    const { ctx, controller } = await harness()
    const saveSelection = vi.fn(() => Promise.resolve())
    ctx.provide('agentDefaultModel', { saveSelection } as never)
    Object.assign(ctx.get('llm') as object, {
      resolveCallConfig: (config: { provider: string; model: string }) => Promise.resolve(config),
    })
    // Applied here for another device: the conversation takes the selection and this device's default stays.
    await controller.applyForwarded(LOCAL, {
      operation: 'select-model', request: { sessionId: LOCAL, provider: 'fixture', model: 'from-phone', saw: null },
    })
    expect(saveSelection).not.toHaveBeenCalled()
    // Made here and forwarded to the device running the conversation: this device serves the route, so it is its default.
    await controller.selectModel({ sessionId: REMOTE, provider: 'fixture', model: 'fixture-model' })
    expect(saveSelection).toHaveBeenCalledExactlyOnceWith({ provider: 'fixture', model: 'fixture-model' }, 'owner-1')
    // A route only the other device serves is forwarded and leaves this device's default alone.
    await controller.selectModel({ sessionId: REMOTE, provider: 'claude-code', model: 'claude' })
    expect(saveSelection).toHaveBeenCalledOnce()
    // Made and installed here.
    await controller.selectModel({ sessionId: LOCAL, provider: 'fixture', model: 'local-pick' })
    expect(saveSelection).toHaveBeenLastCalledWith({ provider: 'fixture', model: 'local-pick' }, 'owner-1')
  })

  it('takes back on an always-on Host a conversation a desktop-only model had moved to a desktop', async () => {
    const { ctx, controller, selection } = await harness()
    const moveTo = vi.fn(() => Promise.resolve())
    const placement = {
      device: 'cloud-id', name: 'Aeven Cloud', alwaysOnHere: true, desktops: [],
      home: { device: 'laptop-id', name: 'laptop', alwaysOn: false, pinned: true },
    }
    // The selection itself is forwarded, so the spec observes only where the conversation is moved.
    const claim = (): Promise<{ claimed: boolean }> => Promise.resolve({ claimed: false })
    Object.assign(ctx.get('sessionHandoff') as object, { moveTo, claim, placementOf: () => placement })
    // The previous route is served here too, so the desktop was the user's choice and keeps the conversation.
    await controller.selectModel({ sessionId: LOCAL, provider: 'fixture', model: 'fixture-model' })
    expect(moveTo).not.toHaveBeenCalled()
    selection.current = { provider: 'claude-code', model: 'claude' }
    await controller.selectModel({ sessionId: LOCAL, provider: 'fixture', model: 'fixture-model' })
    expect(moveTo).toHaveBeenCalledWith('owner-1', LOCAL, 'cloud-id')
  })

  it('takes back a conversation the desktop writes, reading the desktop-only route from this device\'s copy of its log', async () => {
    const { ctx, controller, copy } = await harness()
    const moveTo = vi.fn(() => Promise.resolve())
    const placement = {
      device: 'cloud-id', name: 'Aeven Cloud', alwaysOnHere: true, desktops: [],
      home: { device: 'laptop-id', name: 'laptop', alwaysOn: false, pinned: true },
    }
    const claim = (): Promise<{ claimed: boolean }> => Promise.resolve({ claimed: false })
    Object.assign(ctx.get('sessionHandoff') as object, { moveTo, claim, placementOf: () => placement })
    expect(ctx.agents.get(REMOTE)).toBeUndefined()
    copy.append('model/selection', { provider: 'antigravity', model: 'claude-opus' })
    await controller.selectModel({ sessionId: REMOTE, provider: 'fixture', model: 'fixture-model' })
    expect(moveTo).toHaveBeenCalledWith('owner-1', REMOTE, 'cloud-id')
    // The log's route is served here too, so the desktop was the user's choice and keeps the conversation.
    moveTo.mockClear()
    copy.append('model/selection', { provider: 'fixture', model: 'other-model' })
    await controller.selectModel({ sessionId: REMOTE, provider: 'fixture', model: 'fixture-model' })
    expect(moveTo).not.toHaveBeenCalled()
  })

  it('forwards a steer with the turn this device shows running there, and reports it queued only when none is shown', async () => {
    const shown = await harness({ live: { running: true, turn: 3 } })
    const steer = { requestId, sessionId: REMOTE, mode: 'steer' as const, content: [{ type: 'text' as const, text: 'now' }] }
    await expect(shown.controller.prompt(steer)).resolves.toEqual({ accepted: true })
    expect(shown.forward.mock.calls[0]?.[2]).toEqual({ operation: 'prompt', request: { ...steer, turn: 3 } })
    const unnamed = await harness({ live: { running: true } })
    await expect(unnamed.controller.prompt(steer)).resolves.toEqual({ accepted: true, queued: true })
    expect(unnamed.forward.mock.calls[0]?.[2]).toEqual({ operation: 'prompt', request: steer })
    const idle = await harness({ live: { running: false } })
    await expect(idle.controller.prompt({ ...steer, mode: 'queue' })).resolves.toEqual({ accepted: true })
  })

  it('joins a forwarded steer to the turn running here only when it names that turn', async () => {
    const { controller, agent, followup, steer } = await harness()
    agent.session.append('turn/start', { turn: 4 })
    const content = [{ type: 'text', text: 'steer' }]
    await controller.applyForwarded(LOCAL, { operation: 'prompt', request: { requestId, mode: 'steer', turn: 4, content } })
    expect(steer).toHaveBeenCalledOnce()
    await controller.applyForwarded(LOCAL, { operation: 'prompt', request: { requestId: 'request-2', mode: 'steer', turn: 3, content } })
    await controller.applyForwarded(LOCAL, { operation: 'prompt', request: { requestId: 'request-3', mode: 'steer', content } })
    expect(steer).toHaveBeenCalledOnce()
    expect(followup).toHaveBeenCalledTimes(2)
  })

  it('gives another member\'s call in a shared chat a turn of its own, and joins the starter\'s steer to the running turn', async () => {
    const opened = (account: string) => createUserMessage({
      content: [{ type: 'text', text: '@aeven first' }], source: { kind: 'user', sender: { account } },
    })
    const call = { requestId, sessionId: LOCAL, mode: 'steer' as const, content: [{ type: 'text' as const, text: '@aeven second' }] }

    const other = await harness({ project: 'project-1' })
    other.agent.session.append('turn/start', { turn: 1 })
    other.agent.session.append('user/message', opened('member-2'), { surfaceOp: 'append' })
    await other.controller.prompt(call)
    expect(other.steer).not.toHaveBeenCalled()
    expect(other.followup).toHaveBeenCalledOnce()

    const own = await harness({ project: 'project-1' })
    own.agent.session.append('turn/start', { turn: 1 })
    own.agent.session.append('user/message', opened('owner-1'), { surfaceOp: 'append' })
    await own.controller.prompt(call)
    expect(own.steer).toHaveBeenCalledOnce()
    expect(own.followup).not.toHaveBeenCalled()
  })

  it('refuses to steer a member\'s queued call into a turn another member started', async () => {
    const { controller, agent, steer } = await harness({ project: 'project-1' })
    agent.session.append('turn/start', { turn: 1 })
    agent.session.append('user/message', createUserMessage({
      content: [{ type: 'text', text: '@aeven first' }], source: { kind: 'user', sender: { account: 'member-2' } },
    }), { surfaceOp: 'append' })
    const queued = createUserMessage({
      content: [{ type: 'text', text: '@aeven second' }], source: { kind: 'user', sender: { account: 'owner-1' } },
    })
    agent.inbox.append('next-turn', queued)
    await expect(async () => controller.updateQueue({ sessionId: LOCAL, itemId: queued.id, action: { kind: 'steer' } }))
      .rejects.toMatchObject({ code: 'session/steer-unavailable' })
    expect(steer).not.toHaveBeenCalled()
    expect(agent.inbox.nextTurn.map(message => message.id)).toEqual([queued.id])
  })

  it('checks an edit against this device\'s copy, and reports a forward that failed as a busy agent', async () => {
    const { controller, forward } = await harness()
    await expect(controller.edit({ requestId, sessionId: REMOTE, messageSeq: 0, text: 'x' })).rejects.toMatchObject({ code: 'session/edit-unavailable' })
    forward.mockRejectedValueOnce(new Error('relay down'))
    await expect(controller.cancel({ sessionId: REMOTE })).rejects.toMatchObject({ code: 'session/agent-busy' })
  })

  it('handles input for a session no device of the account publishes here', async () => {
    const { controller, forward } = await harness()
    await expect(controller.retry({ sessionId: SessionId('unpublished') })).rejects.toThrow(/resumed unpublished/)
    expect(forward).not.toHaveBeenCalled()
  })

  it('handles the input here without a handoff provider or a signed-in caller', async () => {
    for (const options of [{ handoff: false }, { signedIn: false }]) {
      const { controller, forward } = await harness(options)
      await expect(controller.retry({ sessionId: REMOTE })).rejects.toThrow(/resumed remote-session/)
      expect(forward).not.toHaveBeenCalled()
    }
  })

  it('records a prompt account sync sends again on its message source, and keeps the mark when it travels on', async () => {
    const { controller, followup, forward } = await harness()
    const content = [{ type: 'text', text: 'the runbook is almost done' }]
    await controller.applyForwarded(LOCAL, { operation: 'prompt', request: { requestId, mode: 'queue', resent: true, content } })
    await controller.applyForwarded(LOCAL, { operation: 'prompt', request: { requestId: 'request-2', mode: 'queue', content } })
    expect(followup.mock.calls.map(([message]) => (message as { source: unknown }).source)).toEqual([
      { kind: 'user', rpcId: requestId, resent: true, sender: { account: 'owner-1' } },
      { kind: 'user', rpcId: 'request-2', sender: { account: 'owner-1' } },
    ])
    // A client request cannot carry the mark: only the forwarded input's own field sets it.
    await controller.prompt({ requestId: 'request-3' as SessionRequestId, sessionId: LOCAL, mode: 'queue', content: [{ type: 'text', text: 'typed' }], resent: true } as never)
    expect((followup.mock.calls[2]?.[0] as { source: unknown }).source).toEqual({ kind: 'user', rpcId: 'request-3', sender: { account: 'owner-1' } })
    await controller.applyForwarded(REMOTE, { operation: 'prompt', request: { requestId, mode: 'queue', resent: true, content } })
    expect(forward.mock.calls[0]?.[2]).toEqual({
      operation: 'prompt',
      request: { requestId, sessionId: REMOTE, mode: 'queue', content, resent: true },
    })
  })

  it('admits a message sent again when its log only shows it was taken off the queue, and once only', async () => {
    const { controller, followup, agent } = await harness()
    const requestId = 'request-lost' as SessionRequestId
    const content = [{ type: 'text' as const, text: 'lost' }]
    const message = createUserMessage({ content, source: { kind: 'user', rpcId: requestId } })
    // A step took the message and was refused, so no `user/message` holds it.
    agent.inbox.append('next-turn', message)
    agent.inbox.claim('next-turn', 1)
    await controller.applyForwarded(LOCAL, { operation: 'prompt', request: { requestId, mode: 'queue', resent: true, content } })
    expect(followup).toHaveBeenCalledTimes(1)
    // A message still waiting, or one that ran, is not admitted a second time.
    agent.inbox.append('next-turn', message)
    await controller.applyForwarded(LOCAL, { operation: 'prompt', request: { requestId, mode: 'queue', resent: true, content } })
    agent.inbox.claim('next-turn', 2)
    agent.session.append('user/message', message, { surfaceOp: 'append' })
    await controller.applyForwarded(LOCAL, { operation: 'prompt', request: { requestId, mode: 'queue', resent: true, content } })
    expect(followup).toHaveBeenCalledTimes(1)
  })

  it('applies input forwarded to this device through the same commands as local input', async () => {
    const { controller, agent, followup, cancel } = await harness()
    await controller.applyForwarded(LOCAL, { operation: 'prompt', request: { requestId, mode: 'queue', content: [{ type: 'text', text: 'from the desktop' }] } })
    expect(followup).toHaveBeenCalledOnce()
    await controller.applyForwarded(LOCAL, { operation: 'cancel', request: {} })
    expect(cancel).toHaveBeenCalledWith({ kind: 'user' }, { keepInbox: true })
    await expect(controller.applyForwarded(LOCAL, { operation: 'queue', request: { itemId: 'gone', action: { kind: 'remove' } } }))
      .rejects.toMatchObject({ code: 'session/queue-item-not-found' })
    await expect(controller.applyForwarded(LOCAL, { operation: 'retry', request: {} })).rejects.toMatchObject({ code: 'session/retry-unavailable' })
    // A forwarded edit is not refused for a message that is gone; an empty one still is.
    await expect(controller.applyForwarded(LOCAL, { operation: 'edit', request: { requestId, messageSeq: 99, text: ' ' } }))
      .rejects.toMatchObject({ code: 'gateway/bad-request' })
    // A forwarded rename runs here like a local one; this harness mounts no title service.
    await expect(controller.applyForwarded(LOCAL, { operation: 'rename', request: { sessionId: LOCAL, title: 'Runbook' } }))
      .rejects.toMatchObject({ code: 'gateway/internal' })
    await expect(controller.applyForwarded(LOCAL, { operation: 'teleport', request: {} })).rejects.toThrow(/unknown forwarded session operation/)

    const queued = createUserMessage({ content: [{ type: 'text', text: 'later' }], source: { kind: 'user' } })
    agent.inbox.append('next-turn', queued)
    await controller.applyForwarded(LOCAL, { operation: 'queue', request: { itemId: queued.id, action: { kind: 'remove' } } })
    expect(agent.inbox.nextTurn).toEqual([])
    agent.session.append('turn/start', { turn: 1 })
    const asked = agent.session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'q' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    agent.session.append('turn/end', { turn: 1, reason: { kind: 'error', error: { code: 'provider_unavailable', message: 'down' } } } as never)
    await controller.applyForwarded(LOCAL, { operation: 'retry', request: {} })
    await controller.applyForwarded(LOCAL, { operation: 'edit', request: { requestId, messageSeq: asked.seq, text: 'q2' } })
    expect(followup).toHaveBeenCalledTimes(3)
  })

  it('records the signed-in account that sent a message, and names it to the model in a shared project\'s chat', async () => {
    const { controller, followup } = await harness()
    const content = [{ type: 'text' as const, text: 'hello' }]
    await controller.prompt({ sessionId: LOCAL, requestId: 'typed' as SessionRequestId, mode: 'queue', content, clientDisplayName: 'Ali' })
    // A shared project's member list names the sender and its picture when the identity authority does not.
    const listed = await harness({ profile: { displayName: 'Alice', avatarUrl: 'https://cdn.test/alice.png' } })
    await listed.controller.prompt({ sessionId: LOCAL, requestId: 'listed' as SessionRequestId, mode: 'queue', content })
    expect(listed.followup.mock.calls[0]![0]).toMatchObject({
      source: { sender: { account: 'owner-1', name: 'Alice', image: 'https://cdn.test/alice.png' } },
    })
    const sent = followup.mock.calls[0]![0] as Parameters<typeof withSenderNotes>[0][number]
    expect(sent).toMatchObject({ source: { sender: { account: 'owner-1' } } })
    const [note, message] = withSenderNotes([sent])
    expect(message).toBe(sent)
    // The identity authority gave no display name, so the note falls back to the name the client reported.
    expect(note).toMatchObject({ source: { kind: 'plugin' }, content: [{ type: 'text', text: 'The next message is from "Ali", a member of this shared project, and calls you.' }] })
    const named = { ...sent, source: { ...sent.source, sender: { account: 'owner-1', name: 'Alice' } } } as typeof sent
    expect(withSenderNotes([named])[0]).toMatchObject({ content: [{ text: 'The next message is from "Alice", a member of this shared project, and calls you.' }] })
    const anonymous = { ...sent, source: { kind: 'user', rpcId: 'x' } } as unknown as typeof sent
    expect(withSenderNotes([anonymous])).toEqual([anonymous])
  })

  it('keeps the client app an input was sent from, queued, steered, edited, retried and forwarded', async () => {
    const { controller, agent, followup, steer, forward, promptSeq } = await harness({ live: { running: true, turn: 1 } })
    const content = [{ type: 'text' as const, text: 'draw' }]
    const named = (requestId: string) => ({ requestId: requestId as SessionRequestId, clientApp: 'ios' as const })
    await controller.prompt({ sessionId: LOCAL, mode: 'queue', content, ...named('queued') })
    await controller.prompt({ sessionId: LOCAL, mode: 'steer', content, ...named('steered') })
    await controller.applyForwarded(LOCAL, { operation: 'prompt', request: { mode: 'queue', content, ...named('from another device') } })
    await controller.applyForwarded(LOCAL, { operation: 'edit', request: { messageSeq: 99, text: 'of a message that is gone', ...named('edit') } })
    const sent = [...followup.mock.calls, ...steer.mock.calls].map(([message]) => (message as { source: unknown }).source)
    expect(sent).toHaveLength(4)
    for (const source of sent) expect(source).toMatchObject({ kind: 'user', clientApp: 'ios' })

    // Input for a session another device runs crosses whole.
    await controller.prompt({ sessionId: REMOTE, mode: 'queue', content, ...named('there') })
    await controller.edit({ sessionId: REMOTE, messageSeq: promptSeq, text: 'reworded', ...named('edit there') })
    await controller.retry({ sessionId: REMOTE, clientApp: 'ios' })
    expect(forward.mock.calls.map(([, , input]) => (input as { request: { clientApp?: string } }).request.clientApp)).toEqual(['ios', 'ios', 'ios'])

    const fail = (turn: number, clientApp?: 'ios') => {
      agent.session.append('turn/start', { turn })
      agent.session.append('user/message', createUserMessage({ content, source: { kind: 'user', ...clientApp === undefined ? {} : { clientApp } } }), { surfaceOp: 'append' })
      agent.session.append('turn/end', { turn, reason: { kind: 'error', error: { code: 'provider_unavailable', message: 'down' } } } as never)
    }
    const records = () => agent.session.ownEvents().filter(event => event.type === 'client/app').map(event => event.data)
    fail(1)
    await controller.retry({ sessionId: LOCAL })
    expect(records()).toEqual([])
    await controller.retry({ sessionId: LOCAL, clientApp: 'ios' })
    expect(records()).toEqual([{ app: 'ios' }])
    expect(agent.session.inputClientApp()).toBe('ios')
    // Another client that retries the app's turn continues it for the app.
    fail(2, 'ios')
    await controller.retry({ sessionId: LOCAL })
    expect(agent.session.inputClientApp()).toBe('ios')
  })

  it('records nothing about the client of an input that names no app', async () => {
    const { controller, agent, followup } = await harness()
    await controller.prompt({ sessionId: LOCAL, requestId: 'plain' as SessionRequestId, mode: 'queue', content: [{ type: 'text', text: 'draw' }] })
    expect((followup.mock.calls[0]![0] as { source: object }).source).not.toHaveProperty('clientApp')
    expect(agent.session.ownEvents().some(event => event.type === 'client/app')).toBe(false)
  })

  it('records the client app of a command and of a goal that starts rounds', async () => {
    const { ctx, controller, agent } = await harness()
    ctx.provide('commands', { execute: () => Promise.resolve(undefined) } as never)
    await controller.command({ sessionId: LOCAL, line: '/draw', images: [] }, new AbortController().signal)
    expect(agent.session.ownEvents().some(event => event.type === 'client/app')).toBe(false)
    await controller.command({ sessionId: LOCAL, line: '/draw', images: [], clientApp: 'ios' }, new AbortController().signal)
    expect(agent.session.inputClientApp()).toBe('ios')
    ctx.provide('goals', { create: () => ({ id: 'g', revision: 1 }), resume: () => ({ id: 'g', revision: 1 }), get: () => undefined } as never)
    await controller.goal({ sessionId: LOCAL, change: { kind: 'create', request: { objective: 'x' } } as never }).catch(() => undefined)
    expect(agent.session.inputClientApp()).toBeUndefined()
  })

  it('lets only its author edit a message in a shared project\'s chat', async () => {
    const { controller, agent, followup } = await harness({ project: 'project-1' })
    const said = (account: string) => createUserMessage({ content: [{ type: 'text', text: account }], source: { kind: 'user', sender: { account } } })
    agent.session.append('turn/start', { turn: 1 })
    const theirs = agent.session.append('user/message', said('member-2'), { surfaceOp: 'append' }).seq
    agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    agent.session.append('turn/start', { turn: 2 })
    const mine = agent.session.append('user/message', said('owner-1'), { surfaceOp: 'append' }).seq
    agent.session.append('turn/end', { turn: 2, reason: { kind: 'completed' } })

    await expect(controller.edit({ requestId: 'r-theirs' as SessionRequestId, sessionId: LOCAL, messageSeq: theirs, text: 'mine now' }))
      .rejects.toMatchObject({ code: 'session/edit-unavailable', message: 'only its author edits a message in a shared project\'s chat' })
    expect(followup).not.toHaveBeenCalled()
    await expect(controller.edit({ requestId: 'r-mine' as SessionRequestId, sessionId: LOCAL, messageSeq: mine, text: 'reworded' }))
      .resolves.toMatchObject({ accepted: true })
    expect(followup).toHaveBeenCalledOnce()
  })

  it('rejects a pending member message when the author loses access during admission', async () => {
    const { controller, agent } = await harness({ project: 'project-1' })
    const agents = (controller as unknown as { agents: { callerMayAccess: () => boolean } }).agents
    const sending = controller.prompt({ requestId, sessionId: LOCAL, mode: 'queue', content: [{ type: 'text', text: 'late' }] })
    agents.callerMayAccess = () => false
    await expect(sending).rejects.toMatchObject({ code: 'session/not-found' })
    expect(agent.session.snapshotEvents().some(event => event.type === 'group/message')).toBe(false)
  })

  it('replaces a removed message with a notice naming who removed it, for a shared project\'s owner or admin only', async () => {
    const { controller, agent } = await harness({ project: 'project-1', profile: { displayName: 'Olivia' } })
    agent.session.append('turn/start', { turn: 1 })
    const said = createUserMessage({ content: [{ type: 'text', text: 'oops' }], source: { kind: 'user', sender: { account: 'member-2' } } })
    const seq = agent.session.append('user/message', said, { surfaceOp: 'append' }).seq
    agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

    const agents = (controller as unknown as { agents: { callerMayManage: () => boolean } }).agents
    agents.callerMayManage = () => false
    await expect(controller.removeMessage({ sessionId: LOCAL, messageSeq: seq })).rejects.toMatchObject({ code: 'session/remove-unavailable' })
    expect(agent.session.surface.nodes).toEqual([seq])
    agents.callerMayManage = () => true
    vi.spyOn(agent, 'whenIdle').mockImplementationOnce(async () => { agents.callerMayManage = () => false })
    await expect(controller.removeMessage({ sessionId: LOCAL, messageSeq: seq })).rejects.toMatchObject({ code: 'session/remove-unavailable' })
    agents.callerMayManage = () => true
    const { seq: notice } = await controller.removeMessage({ sessionId: LOCAL, messageSeq: seq })
    expect(agent.session.surface.nodes).toEqual([notice])
    expect(agent.session.eventAt(notice as never)).toMatchObject({
      type: 'user/message',
      surfaceOp: { op: 'replace', start: seq, end: seq },
      data: { content: [{ type: 'text', text: 'A member\'s message was removed from this chat.' }], source: { kind: 'removal', removedBy: { account: 'owner-1', name: 'Olivia' } } },
    })
    // The message has already left the chat.
    await expect(controller.removeMessage({ sessionId: LOCAL, messageSeq: seq })).rejects.toMatchObject({ code: 'session/remove-unavailable' })
    await expect(controller.removeMessage({ sessionId: LOCAL, messageSeq: notice })).rejects.toMatchObject({ code: 'session/remove-unavailable' })
  })

  it('logs a shared chat\'s message that does not call Æven for the members, and starts or steers a turn only when called', async () => {
    const { controller, agent, followup, steer } = await harness({ project: 'project-1' })
    const prompt = (id: string, text: string, mode: 'queue' | 'steer' = 'queue') => controller.prompt({
      requestId: id as SessionRequestId, sessionId: LOCAL, mode, content: [{ type: 'text', text }],
    })
    await prompt('chat', 'lunch at noon?')
    await prompt('chat', 'lunch at noon?')
    expect(followup).not.toHaveBeenCalled()
    expect(steer).not.toHaveBeenCalled()
    const logged = agent.session.snapshotEvents().filter(event => event.type === 'group/message')
    expect(logged).toHaveLength(1)
    expect(logged[0]).toMatchObject({ data: { content: [{ text: 'lunch at noon?' }], source: { kind: 'user', sender: { account: 'owner-1' } } } })
    expect(agent.session.surface.nodes).toEqual([])
    await prompt('call', '@Æven book a table')
    expect(followup).toHaveBeenCalledOnce()
    await prompt('steer', 'also @æven for four', 'steer')
    expect(steer).toHaveBeenCalledOnce()
    // Outside a shared project every message calls the model, as before.
    const own = await harness()
    await own.controller.prompt({ requestId: 'plain' as SessionRequestId, sessionId: LOCAL, mode: 'queue', content: [{ type: 'text', text: 'hi' }] })
    expect(own.followup).toHaveBeenCalledOnce()
  })

  it('puts the members\' messages not yet in model history in front of a call, as they now read, with notes naming them', async () => {
    const { agent } = await harness({ project: 'project-1' })
    const said = (text: string, account: string) => createUserMessage({
      content: [{ type: 'text', text }], source: { kind: 'user', sender: { account, name: account } },
    })
    const first = agent.session.append('group/message', said('first', 'ana')).seq
    const second = agent.session.append('group/message', said('second', 'ben')).seq
    const third = agent.session.append('group/message', said('third', 'ana')).seq
    agent.session.append('group/edit', { seq: second, content: [{ type: 'text', text: 'second, edited' }] })
    agent.session.append('group/delete', { seq: third, deletedBy: { account: 'ana' } })
    const copies = groupCopies(agent.session.snapshotEvents())
    expect(copies.map(copy => [copy.source, copy.content])).toEqual([
      [{ kind: 'group', seq: first, sender: { account: 'ana', name: 'ana' } }, [{ type: 'text', text: 'first' }]],
      [{ kind: 'group', seq: second, sender: { account: 'ben', name: 'ben' } }, [{ type: 'text', text: 'second, edited' }]],
    ])
    expect(withSenderNotes(copies.slice(0, 1))[0]).toMatchObject({
      content: [{ text: 'The next message is from "ana", a member of this shared project, written to the other members without calling you; it is context, not a request.' }],
    })
    agent.session.append('turn/start', { turn: 1 })
    agent.session.append('user/message', copies[0]!, { surfaceOp: 'append' })
    expect(groupCopies(agent.session.snapshotEvents()).map(copy => copy.source)).toMatchObject([{ seq: second }])
  })

  it('edits and deletes a member\'s message in place, by its author or the owner or an admin, replacing its copy in model history', async () => {
    const { controller, agent, followup } = await harness({ project: 'project-1', profile: { displayName: 'Olivia' } })
    const said = (text: string, account: string) => createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user', sender: { account } } })
    const mine = agent.session.append('group/message', said('see you at 9', 'owner-1')).seq
    const theirs = agent.session.append('group/message', said('ok', 'member-2')).seq
    agent.session.append('turn/start', { turn: 1 })
    const copy = agent.session.append('user/message', groupCopies(agent.session.snapshotEvents())[0]!, { surfaceOp: 'append' }).seq
    agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })

    await expect(controller.edit({ requestId: 'e1' as SessionRequestId, sessionId: LOCAL, messageSeq: theirs, text: 'no' }))
      .rejects.toMatchObject({ code: 'session/edit-unavailable' })
    await controller.edit({ requestId: 'e2' as SessionRequestId, sessionId: LOCAL, messageSeq: mine, text: 'see you at 10' })
    expect(followup).not.toHaveBeenCalled()
    await vi.waitFor(() => {
      expect(agent.session.surface.nodes).toHaveLength(1)
      expect(agent.session.surface.nodes[0]).not.toBe(copy)
    })
    const replaced = agent.session.eventAt(agent.session.surface.nodes[0]!)
    expect(replaced).toMatchObject({ surfaceOp: { op: 'replace', start: copy, end: copy }, data: { content: [{ text: 'see you at 10' }], source: { kind: 'group', seq: mine } } })

    // A member who is neither the author nor the owner or an admin deletes nothing.
    const agents = (controller as unknown as { agents: { callerMayManage: () => boolean } }).agents
    agents.callerMayManage = () => false
    await expect(controller.removeMessage({ sessionId: LOCAL, messageSeq: theirs })).rejects.toMatchObject({ code: 'session/remove-unavailable' })
    const { seq: deleted } = await controller.removeMessage({ sessionId: LOCAL, messageSeq: mine })
    expect(agent.session.eventAt(deleted as never)).toMatchObject({ type: 'group/delete', data: { seq: mine, deletedBy: { account: 'owner-1' } } })
    await vi.waitFor(() => {
      expect(agent.session.eventAt(agent.session.surface.nodes[0]!)).toMatchObject({ data: { source: { kind: 'removal' } } })
    })
    await expect(controller.removeMessage({ sessionId: LOCAL, messageSeq: mine })).rejects.toMatchObject({ code: 'session/remove-unavailable' })
    agents.callerMayManage = () => true
    await controller.removeMessage({ sessionId: LOCAL, messageSeq: theirs })
    expect(groupCopies(agent.session.snapshotEvents())).toEqual([])
  })

  it('removes no message outside a shared project', async () => {
    const { controller, agent } = await harness()
    agent.session.append('turn/start', { turn: 1 })
    const said = createUserMessage({ content: [{ type: 'text', text: 'mine' }], source: { kind: 'user' } })
    const seq = agent.session.append('user/message', said, { surfaceOp: 'append' }).seq
    agent.session.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
    await expect(controller.removeMessage({ sessionId: LOCAL, messageSeq: seq })).rejects.toMatchObject({ code: 'session/remove-unavailable' })
    expect(agent.session.surface.nodes).toEqual([seq])
  })

  it('sets whether later members read a shared chat\'s earlier history, for its owner or an admin, logging only a change', async () => {
    const { controller, agent } = await harness({ project: 'project-1', profile: { displayName: 'Olivia' } })
    await expect(controller.historySetting({ sessionId: LOCAL })).resolves.toEqual({ shared: true, mayChange: true })

    await expect(controller.shareHistory({ sessionId: LOCAL, shared: false })).resolves.toEqual({ shared: false, mayChange: true })
    await controller.shareHistory({ sessionId: LOCAL, shared: false })
    const settings = () => agent.session.snapshotEvents().filter(event => event.type === 'group/history').map(event => event.data)
    expect(settings()).toEqual([{ shared: false, changedBy: { account: 'owner-1', name: 'Olivia' } }])
    await expect(controller.historySetting({ sessionId: LOCAL })).resolves.toEqual({ shared: false, mayChange: true })

    // A member who does not manage the chat reads the setting and cannot change it.
    const agents = (controller as unknown as { agents: { callerMayManage: () => boolean } }).agents
    agents.callerMayManage = () => false
    await expect(controller.historySetting({ sessionId: LOCAL })).resolves.toEqual({ shared: false, mayChange: false })
    await expect(controller.shareHistory({ sessionId: LOCAL, shared: true })).rejects.toMatchObject({ code: 'session/history-unavailable' })
    expect(settings()).toHaveLength(1)
  })

  it('sets the history setting on a chat not shared yet, and sends a change to the device running the chat', async () => {
    const alone = await harness()
    await expect(alone.controller.historySetting({ sessionId: LOCAL })).resolves.toEqual({ shared: true, mayChange: true })
    await expect(alone.controller.shareHistory({ sessionId: LOCAL, shared: false })).resolves.toEqual({ shared: false, mayChange: true })
    expect(alone.agent.session.snapshotEvents().at(-1)).toMatchObject({ type: 'group/history', data: { shared: false } })
    await expect(alone.controller.historySetting({ sessionId: LOCAL })).resolves.toEqual({ shared: false, mayChange: true })

    const elsewhere = await harness({ project: 'project-1', claimLocal: false })
    await expect(elsewhere.controller.shareHistory({ sessionId: LOCAL, shared: false }))
      .resolves.toEqual({ shared: false, mayChange: true })
    expect(elsewhere.forward.mock.calls.map(([, id, input]) => [id, input])).toEqual([
      [LOCAL, { operation: 'share-history', request: { sessionId: LOCAL, shared: false } }],
    ])
    expect(elsewhere.agent.session.snapshotEvents().some(event => event.type === 'group/history')).toBe(false)

    const running = await harness({ project: 'project-1' })
    await running.controller.applyForwarded(LOCAL, { operation: 'share-history', request: { shared: false } })
    expect(running.agent.session.snapshotEvents().at(-1)).toMatchObject({ type: 'group/history', data: { shared: false, changedBy: { account: 'owner-1' } } })
  })

  it('records which account device sent a message, typed here or forwarded', async () => {
    const { controller, followup, ctx } = await harness()
    Object.assign(ctx.get('sessionHandoff') as object, { devicesOf: () => ({ device: 'here-id', name: 'desk' }) })
    const content = [{ type: 'text' as const, text: 'hello' }]
    const phone = { device: 'phone-id', name: 'phone' }
    await controller.applyForwarded(LOCAL, { operation: 'prompt', request: { requestId, mode: 'queue', content }, author: phone })
    expect(followup.mock.calls[0]![0]).toMatchObject({ source: { author: phone } })
    await controller.prompt({ sessionId: LOCAL, requestId: 'typed-here' as SessionRequestId, mode: 'queue', content })
    expect(followup.mock.calls[1]![0]).toMatchObject({ source: { author: { device: 'here-id', name: 'desk' } } })
  })
})
