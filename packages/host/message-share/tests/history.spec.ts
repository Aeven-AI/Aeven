/**
 * A member who joined a shared project's chat after a message was written finds nothing to share of it while the chat
 * hides its earlier history, including when the message is found only after the live Session is flushed.
 */
import { Context } from '@deepseek-ai/cordis'
import { createAssistantMessage, createUserMessage } from '@aeven/llm'
import SessionStore, { Session, SessionId, type SessionEvent } from '@aeven/session'
import { afterEach, describe, expect, it, vi } from 'vitest'
import MessageShareService from '../src/index.ts'

const contexts: Context[] = []
afterEach(async () => {
  vi.useRealTimers()
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
})

/** A chat whose answer was written at `answeredAt`, logged as `events` show it, and the service over it. */
async function mount(events: () => readonly SessionEvent[], options: { flushes?: boolean } = {}) {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(SessionStore)
  const id = SessionId('chat')
  const inspect = vi.fn(async () => ({ meta: { id, owner: 'owner', project: 'p-1' }, events: events() }))
  ctx.provide('sessionPersistence', { snapshot: async () => ({}), inspect } as never)
  ctx.provide('credentials', { resolve: async () => undefined } as never)
  ctx.provide('identityUsers', { actingUser: () => ({ id: 'late' }), mayReach: () => true, historyStart: () => 2_000 } as never)
  if (options.flushes === true) {
    Object.assign(ctx.sessions, { get: () => ({ id }), flush: async () => true })
  }
  await ctx.plugin(MessageShareService, { apiUrl: 'https://api.aeven.test', workspaceMount: '/workspace' } as never)
  const service = ctx.get('messageShare' as never) as unknown as MessageShareService
  return { service, inspect, id }
}

describe('sharing a message of a shared project\'s chat', () => {
  it('finds no message written before the member joined while the chat hides earlier history, flushed or not', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(1_000)
    const session = Session.create(SessionId('chat'), [], { version: 0, id: SessionId('chat'), createdAt: 1_000, isSeeded: false })
    session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'plan?' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    const answer = createAssistantMessage({ content: [{ type: 'text', text: 'The plan, before they joined' }], source: { provider: 'p', model: 'm' } })
    session.append('assistant/message', { turn: 1, step: 1, message: answer }, { surfaceOp: 'append' })
    ;(session.append as unknown as (type: string, data: unknown) => void)('group/history', { shared: false, changedBy: { account: 'owner' } })
    vi.setSystemTime(2_000)
    session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'hello' }], source: { kind: 'user' } }), { surfaceOp: 'append' })

    for (const flushes of [false, true]) {
      const { service, inspect, id } = await mount(() => session.snapshotEvents(), { flushes })
      await expect(service.preview({ sessionId: id, messageId: answer.id })).resolves.toEqual({
        ok: false, error: { code: 'target-not-found' },
      })
      expect(inspect).toHaveBeenCalledTimes(flushes ? 2 : 1)
    }
  })
})
