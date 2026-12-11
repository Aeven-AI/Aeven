import { Context } from '@deepseek-ai/cordis'
import AgentRegistry, { Inbox } from '@aeven/agent'
import type { Agent, ModelSelectionRef } from '@aeven/agent'
import { AttachmentError, AttachmentId } from '@aeven/attachment'
import type { ImageAttachmentRef } from '@aeven/attachment'
import { createAssistantMessage, createUserMessage, MessageId } from '@aeven/llm'
import SessionStore, { SessionId, SessionLogOffset, SessionSeq } from '@aeven/session'
import type { SessionEvent, SessionHeader } from '@aeven/session'
import { describe, expect, it, vi } from 'vitest'
import { ApiSessionAgentController } from '../src/agent.ts'
import { SessionCommandController } from '../src/commands.ts'
import type { SessionRequestId } from '../src/types.ts'
import { installSessionReadTestServices, testSessionPersistence } from './test-remote.ts'

async function commandHarness(): Promise<{
  ctx: Context
  controller: SessionCommandController
  agent: Agent
  inbox: Inbox
  steer: ReturnType<typeof vi.fn>
  cancel: ReturnType<typeof vi.fn>
}> {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  await ctx.plugin(AgentRegistry)
  const session = ctx.sessions.create(SessionId('commands-session'), { meta: { cwd: '/workspace' } })
  const inbox = new Inbox(session, { inserted: () => {}, discarded: () => {}, claimed: () => {} })
  const steer = vi.fn()
  const cancel = vi.fn()
  const agent = {
    id: session.id,
    session,
    inbox,
    status: 'running',
    ctx,
    steer,
    followup: vi.fn(),
    cancel,
  } as unknown as Agent
  ctx.agents.register(agent)
  ctx.provide('workspaceRegistry', { get: () => undefined, list: () => [], sessionProject: () => undefined } as never)
  ctx.provide('agentDefaultModel', {
    currentSelection: () => ({ provider: 'fixture', model: 'fixture-model' }),
    servedSelection: () => ({ provider: 'fixture', model: 'fixture-model' }),
    saveSelection: () => Promise.resolve(),
  } as never)
  const selection: ModelSelectionRef = {
    current: { provider: 'fixture', model: 'fixture-model' },
    assembled: undefined,
  }
  const agents = {
    resolveAgent: () => Promise.resolve({ agent }),
    selectionFor: () => selection,
    serializeImageAdmission: <Value>(_agent: Agent, operation: () => Promise<Value>) => operation(),
    composeAgent: () => Promise.resolve({ setup: () => {} }),
    callerMayAccess: () => true,
  } as unknown as ApiSessionAgentController
  return { ctx, controller: new SessionCommandController(ctx, agents, '/workspace'), agent, inbox, steer, cancel }
}

async function expectFailure(operation: Promise<unknown>, code: string): Promise<void> {
  await expect(operation).rejects.toMatchObject({ code })
}

describe('Session queue commands', () => {
  it('edits, removes, steers, and rejects stale queue occurrences', async () => {
    const { ctx, controller, agent, inbox, steer, cancel } = await commandHarness()
    const queued = createUserMessage({ content: [{ type: 'text', text: 'queued' }], source: { kind: 'user' } })
    const nextStep = createUserMessage({ content: [{ type: 'text', text: 'step' }], source: { kind: 'user' } })
    inbox.append('next-turn', queued)
    inbox.append('next-step', nextStep)

    await expectFailure(Promise.resolve().then(() => controller.updateQueue({
      sessionId: agent.id,
      itemId: queued.id,
      action: {
        kind: 'edit',
        content: [{
          type: 'image',
          attachment: {
            attachmentId: AttachmentId('att-edit'), mediaType: 'image/png', bytes: 1, width: 1, height: 1,
          },
        }],
      },
    })), 'session/attachment-invalid')
    for (const content of [[], [{ type: 'text' as const, text: ' \t\n' }]]) {
      await expectFailure(Promise.resolve().then(() => controller.updateQueue({
        sessionId: agent.id,
        itemId: queued.id,
        action: { kind: 'edit', content },
      })), 'gateway/bad-request')
    }
    expect(inbox.nextTurn[0]?.content).toEqual([{ type: 'text', text: 'queued' }])
    await expectFailure(Promise.resolve().then(() => controller.updateQueue({
      sessionId: SessionId('missing'), itemId: queued.id, action: { kind: 'remove' },
    })), 'session/queue-item-not-found')
    await expectFailure(Promise.resolve().then(() => controller.updateQueue({
      sessionId: agent.id, itemId: MessageId('missing'), action: { kind: 'remove' },
    })), 'session/queue-item-not-found')
    await expectFailure(Promise.resolve().then(() => controller.updateQueue({
      sessionId: agent.id, itemId: nextStep.id, action: { kind: 'steer' },
    })), 'session/steer-unavailable')

    Object.assign(agent, { status: 'idle' })
    await expectFailure(Promise.resolve().then(() => controller.updateQueue({
      sessionId: agent.id, itemId: queued.id, action: { kind: 'steer' },
    })), 'session/steer-unavailable')
    expect(controller.updateQueue({
      sessionId: agent.id,
      itemId: queued.id,
      action: { kind: 'edit', content: [{ type: 'text', text: 'edited' }] },
    })).toEqual({ accepted: true })
    expect(inbox.nextTurn[0]?.content).toEqual([{ type: 'text', text: 'edited' }])
    expect(controller.updateQueue({
      sessionId: agent.id, itemId: nextStep.id, action: { kind: 'remove' },
    })).toEqual({ accepted: true })

    Object.assign(agent, { status: 'running' })
    const steered = inbox.nextTurn[0]
    if (steered === undefined) throw new Error('missing edited queue item')
    expect(controller.updateQueue({
      sessionId: agent.id, itemId: steered.id, action: { kind: 'steer' },
    })).toEqual({ accepted: true })
    expect(steer).toHaveBeenCalledWith(steered)

    await expectFailure(Promise.resolve().then(() => controller.cancel({
      sessionId: SessionId('missing'),
    })), 'session/not-found')
    expect(controller.cancel({ sessionId: agent.id })).toEqual({ accepted: true })
    expect(cancel).toHaveBeenCalledWith({ kind: 'user' }, { keepInbox: true })
    await ctx.fiber.dispose()
  })

  it('lets only the account that queued a shared project\'s message edit, steer or withdraw it', async () => {
    const { ctx, controller, agent, inbox, steer } = await commandHarness()
    let acting = 'ada'
    ctx.provide('identityUsers', { actingUser: () => ({ id: acting }), profileOf: () => undefined } as never)
    const cas = createUserMessage({ content: [{ type: 'text', text: 'from Cas' }], source: { kind: 'user', sender: { account: 'cas', name: 'Cas' } } })
    const ada = createUserMessage({ content: [{ type: 'text', text: 'from Ada' }], source: { kind: 'user', sender: { account: 'ada', name: 'Ada' } } })
    inbox.append('next-turn', cas)
    inbox.append('next-turn', ada)

    for (const action of [{ kind: 'edit', content: [{ type: 'text', text: 'changed' }] }, { kind: 'steer' }, { kind: 'remove' }] as const) {
      await expectFailure(Promise.resolve().then(() => controller.updateQueue({ sessionId: agent.id, itemId: cas.id, action })), 'session/queue-item-not-found')
    }
    expect(inbox.nextTurn.map(message => message.id)).toEqual([cas.id, ada.id])
    expect(steer).not.toHaveBeenCalled()
    expect(controller.updateQueue({ sessionId: agent.id, itemId: ada.id, action: { kind: 'remove' } })).toEqual({ accepted: true })

    acting = 'cas'
    expect(controller.updateQueue({
      sessionId: agent.id, itemId: cas.id, action: { kind: 'edit', content: [{ type: 'text', text: 'changed' }] },
    })).toEqual({ accepted: true })
    expect(inbox.nextTurn[0]?.content).toEqual([{ type: 'text', text: 'changed' }])
    await ctx.fiber.dispose()
  })
})

describe('Session prompt commands', () => {
  it('rejects a prompt whose content carries no text and no attachment', async () => {
    const { ctx, controller, agent } = await commandHarness()
    // The first thing `prompt` reads: content that is empty, or whitespace
    // only, is a bad request rather than an empty user message. `updateQueue`'s
    // edit action carries the same guard, so both sides of it stay admitted.
    const contents: Parameters<typeof controller.prompt>[0]['content'][] = [
      [],
      [{ type: 'text', text: ' \t\n' }],
    ]
    for (const [index, content] of contents.entries()) {
      await expectFailure(controller.prompt({
        requestId: `prompt-${String(index)}` as SessionRequestId,
        sessionId: agent.id,
        mode: 'queue',
        content,
      }), 'gateway/bad-request')
    }
    await ctx.fiber.dispose()
  })

  it('admits one request once, whichever path delivers it again', async () => {
    const { ctx, controller, agent } = await commandHarness()
    ctx.provide('llm', { listProviders: () => [{ id: 'fixture' }] } as never)
    const followup = vi.spyOn(agent, 'followup')
    const prompt = (requestId: string) => controller.prompt({
      requestId: requestId as SessionRequestId,
      sessionId: agent.id,
      mode: 'queue',
      content: [{ type: 'text', text: 'second' }],
    })
    // The typing device queued the request and the account inbox carried it to the device running the turn, which
    // logged it as queued input.
    agent.session.append('agent/inbox/spliced', {
      target: 'next-step',
      start: 0,
      inserted: [createUserMessage({ content: [{ type: 'text', text: 'second' }], source: { kind: 'user', rpcId: 'request-d' } })],
    })
    await expect(prompt('request-d')).resolves.toEqual({ accepted: true })
    expect(followup).not.toHaveBeenCalled()
    await expect(prompt('request-e')).resolves.toEqual({ accepted: true })
    expect(followup).toHaveBeenCalledOnce()
    await ctx.fiber.dispose()
  })

  it.each(['queue', 'steer'] as const)('admits concurrent %s deliveries of one request once', async (mode) => {
    const { ctx, controller, agent, inbox, steer } = await commandHarness()
    ctx.provide('llm', { listProviders: () => [{ id: 'fixture' }] } as never)
    const followup = vi.spyOn(agent, 'followup').mockImplementation((message) => { inbox.append('next-turn', message) })
    steer.mockImplementation((message) => { inbox.append('next-step', message as never) })
    const request = {
      requestId: 'request-concurrent' as SessionRequestId,
      sessionId: agent.id,
      mode,
      content: [{ type: 'text' as const, text: 'once' }],
    }
    // Both calls pass the first log check before either admits; the re-check after attachment admission catches the second.
    await expect(Promise.all([controller.prompt(request), controller.prompt(request)]))
      .resolves.toEqual([{ accepted: true }, { accepted: true }])
    expect(followup).toHaveBeenCalledTimes(mode === 'queue' ? 1 : 0)
    expect(steer).toHaveBeenCalledTimes(mode === 'steer' ? 1 : 0)
    expect(inbox.nextTurn.length + inbox.nextStep.length).toBe(1)
    await ctx.fiber.dispose()
  })
})

function imageRef(id: string): ImageAttachmentRef {
  return {
    attachmentId: AttachmentId(id),
    mediaType: 'image/png',
    bytes: 1,
    width: 1,
    height: 1,
  }
}

function event(type: string, seq: SessionSeq, data: unknown): SessionEvent {
  return { type, seq, time: seq + 1, data } as SessionEvent
}

async function persistedController(
  events: SessionEvent[],
  readImage: (ref: ImageAttachmentRef) => Promise<{ ref: ImageAttachmentRef; data: Uint8Array }>,
): Promise<{ ctx: Context; controller: SessionCommandController; sessionId: SessionId }> {
  const ctx = new Context()
  await ctx.plugin(SessionStore)
  const sessionId = SessionId('cold-attachment')
  const meta: SessionHeader = {
    version: 0,
    id: sessionId,
    createdAt: 1,
    cwd: '/workspace',
    isSeeded: false,
  }
  ctx.provide('sessionPersistence', testSessionPersistence(ctx, {
    list: () => Promise.resolve([meta]),
    inspect: () => Promise.resolve({
      meta,
      inheritedEventCount: SessionLogOffset(0),
      events,
    }),
  }) as never)
  installSessionReadTestServices(ctx)
  ctx.provide('attachments', { readImage } as never)
  const agents = {
    resolveAgent: vi.fn(),
    callerMayAccess: () => true,
  } as unknown as ApiSessionAgentController
  return { ctx, controller: new SessionCommandController(ctx, agents, '/workspace'), sessionId }
}

describe('Session attachment authorization', () => {
  it('finds references in direct, message, inserted, nested, and streamed content', async () => {
    const nested = imageRef('nested')
    const message = imageRef('message')
    const inserted = imageRef('inserted')
    const streamed = imageRef('streamed')
    const events = [
      { ...event('fixture/direct', SessionSeq(0), {
        content: [null, [], { type: 'tool-result', content: [{ type: 'text', text: 'none' }] }, {
          type: 'tool-result', content: [{ type: 'image', attachment: nested }],
        }],
      }), ignorable: true as const },
      { ...event('assistant/message', SessionSeq(1), {
        turn: 1,
        step: 1,
        message: createAssistantMessage({
          content: [{ type: 'image', attachment: message }],
          source: { provider: 'fixture', model: 'fixture' },
        }),
      }), surfaceOp: 'append' as const },
      event('agent/inbox/spliced', SessionSeq(2), {
        target: 'next-turn',
        start: 0,
        inserted: [createUserMessage({
          content: [{ type: 'image', attachment: inserted }],
          source: { kind: 'user' },
        })],
      }),
      event('assistant/chunk', SessionSeq(3), {
        turn: 1,
        step: 1,
        chunk: { type: 'block-end', index: 0, block: { type: 'image', attachment: streamed } },
      }),
    ]
    const readImage = vi.fn((ref: ImageAttachmentRef) => Promise.resolve({ ref, data: Uint8Array.of(1) }))
    const { ctx, controller, sessionId } = await persistedController(events, readImage)

    for (const ref of [nested, message, inserted, streamed]) {
      await expect(controller.attachment({ sessionId, attachmentId: ref.attachmentId }))
        .resolves.toEqual({ attachment: ref, data: 'AQ==' })
    }
    expect(readImage).toHaveBeenCalledTimes(4)
    await ctx.fiber.dispose()
  })

  it('serves a member who joined later no image logged before they joined while the chat hides earlier history', async () => {
    const before = imageRef('before')
    const after = imageRef('after')
    const said = (seq: number, ref: ImageAttachmentRef) => ({
      ...event('user/message', SessionSeq(seq), createUserMessage({ content: [{ type: 'image', attachment: ref }], source: { kind: 'user' } })),
      surfaceOp: 'append' as const,
    })
    // Event times are seq + 1, so a member who joined at time 3 reads from seq 2 on.
    const events = [said(0, before), event('turn/start', SessionSeq(1), { turn: 1 }), said(2, after)]
    const readImage = vi.fn((ref: ImageAttachmentRef) => Promise.resolve({ ref, data: Uint8Array.of(1) }))
    const { ctx, controller, sessionId } = await persistedController(events, readImage)
    ctx.provide('identityUsers', { actingUser: () => ({ id: 'late' }), historyStart: () => 3 } as never)

    await expect(controller.attachment({ sessionId, attachmentId: before.attachmentId })).resolves.toMatchObject({ attachment: before })
    events.push(event('group/history', SessionSeq(3), { shared: false, changedBy: { account: 'owner' } }))
    await expectFailure(controller.attachment({ sessionId, attachmentId: before.attachmentId }), 'session/attachment-invalid')
    await expect(controller.referencedImage(sessionId, before.attachmentId)).resolves.toBeUndefined()
    await expect(controller.referencedOriginal(sessionId, before.attachmentId)).resolves.toBeUndefined()
    await expect(controller.attachment({ sessionId, attachmentId: after.attachmentId })).resolves.toMatchObject({ attachment: after })
    await expect(controller.referencedOriginal(sessionId, after.attachmentId)).resolves.toEqual({ mediaType: 'image/png' })
    await ctx.fiber.dispose()
  })

  it('maps missing persistence identities and attachment backend failures', async () => {
    const noPersistence = new Context()
    await noPersistence.plugin(SessionStore)
    installSessionReadTestServices(noPersistence)
    const noPersistenceController = new SessionCommandController(
      noPersistence,
      { resolveAgent: vi.fn() } as unknown as ApiSessionAgentController,
      '/workspace',
    )
    await expectFailure(noPersistenceController.attachment({
      sessionId: SessionId('missing'), attachmentId: AttachmentId('att'),
    }), 'session/not-found')

    const missing = new Context()
    await missing.plugin(SessionStore)
    missing.provide('sessionPersistence', testSessionPersistence(missing, {
      list: () => Promise.resolve([]),
      inspect: vi.fn(),
    }) as never)
    installSessionReadTestServices(missing)
    const missingController = new SessionCommandController(
      missing,
      { resolveAgent: vi.fn() } as unknown as ApiSessionAgentController,
      '/workspace',
    )
    await expectFailure(missingController.attachment({
      sessionId: SessionId('missing'), attachmentId: 'att' as never,
    }), 'session/not-found')

    for (const thrown of [
      new AttachmentError('stored image is unavailable', 'ATTACHMENT_NOT_FOUND'),
      new Error('backend offline'),
    ]) {
      const ref = imageRef(`failure-${thrown.name}`)
      const fixture = await persistedController(
        [event('fixture/content', SessionSeq(0), { content: [{ type: 'image', attachment: ref }] })],
        () => Promise.reject(thrown),
      )
      await expectFailure(fixture.controller.attachment({
        sessionId: fixture.sessionId,
        attachmentId: ref.attachmentId,
      }), thrown instanceof AttachmentError ? 'session/attachment-invalid' : 'gateway/internal')
      await fixture.ctx.fiber.dispose()
    }
  })

  it('maps a cold observation failure to an internal authorization error', async () => {
    const ctx = new Context()
    await ctx.plugin(SessionStore)
    installSessionReadTestServices(ctx)
    vi.spyOn(ctx.sessionQuery, 'observeSession').mockRejectedValue(new Error('storage offline'))
    const controller = new SessionCommandController(
      ctx,
      { resolveAgent: vi.fn() } as unknown as ApiSessionAgentController,
      '/workspace',
    )

    await expectFailure(controller.attachment({
      sessionId: SessionId('unreadable'), attachmentId: AttachmentId('att'),
    }), 'gateway/internal')
    await ctx.fiber.dispose()
  })
})
