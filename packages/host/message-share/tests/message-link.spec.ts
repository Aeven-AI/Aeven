/**
 * The share dialog opens on a message's existing link: `messageLink` finds it through the Aeven API's message lookup,
 * with the URL of the card the API stored, and answers null for a message without one.
 */
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Context } from '@deepseek-ai/cordis'
import { createAssistantMessage, createUserMessage } from '@aeven/llm'
import SessionStore, { Session, SessionId } from '@aeven/session'
import { afterEach, describe, expect, it } from 'vitest'
import MessageShareService from '../src/index.ts'

const contexts: Context[] = []
const servers: Server[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const server of servers.splice(0)) await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
})

/** The Aeven API's message lookup on a loopback port, holding a link for the message `linked.id` names; it records each lookup. */
async function api(linked: { id: string }): Promise<{ url: string; lookups: unknown[] }> {
  const lookups: unknown[] = []
  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => { chunks.push(chunk) })
    req.on('end', () => {
      if (req.url !== '/api/shares/lookup') {
        res.writeHead(404).end()
        return
      }
      const { messages } = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { messages: Array<{ sessionId: string; messageId: string }> }
      lookups.push(messages)
      const items = messages.filter(message => message.messageId === linked.id).map(message => ({
        shareId: 'abcdefghijklmnopqrstuv', url: 'https://aeven.test/s/abcdefghijklmnopqrstuv',
        card: 'https://aeven.test/s/abcdefghijklmnopqrstuv/og-v2.png', kind: 'message', title: 'The plan',
        sessionId: message.sessionId, messageId: message.messageId, createdAt: 1, updatedAt: 2,
      }))
      res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ items }))
    })
  })
  servers.push(server)
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  return { url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`, lookups }
}

/** A chat with two answers, and the service over it. */
async function mount(apiUrl: string) {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(SessionStore)
  const id = SessionId('chat')
  const session = Session.create(id, [], { version: 0, id, createdAt: 1_000, isSeeded: false })
  const answers = ['The plan', 'Another answer'].map((text) => {
    session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'plan?' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    const answer = createAssistantMessage({ content: [{ type: 'text', text }], source: { provider: 'p', model: 'm' } })
    session.append('assistant/message', { turn: 1, step: 1, message: answer }, { surfaceOp: 'append' })
    return answer.id
  })
  ctx.provide('sessionPersistence', { snapshot: async () => ({}), inspect: async () => ({ meta: { id, owner: 'owner' }, events: session.snapshotEvents() }) } as never)
  ctx.provide('credentials', { resolve: async () => ({ value: 'token-a' }) } as never)
  ctx.provide('identityUsers', { actingUser: () => ({ id: 'owner' }), mayReach: () => true, historyStart: () => 0 } as never)
  await ctx.plugin(MessageShareService, { apiUrl } as never)
  return { service: ctx.get('messageShare') as MessageShareService, id, answers: answers as [typeof answers[0], typeof answers[0]] }
}

describe('a message\'s existing link', () => {
  it('is found with its stored card, and a message without a link has none', async () => {
    const linked = { id: '' }
    const server = await api(linked)
    const { service, id, answers } = await mount(server.url)
    linked.id = answers[0]

    await expect(service.messageLink({ sessionId: id, messageId: answers[0] })).resolves.toMatchObject({
      ok: true,
      value: { link: { url: 'https://aeven.test/s/abcdefghijklmnopqrstuv', card: 'https://aeven.test/s/abcdefghijklmnopqrstuv/og-v2.png', kind: 'message' } },
    })
    expect(server.lookups[0]).toEqual([{ sessionId: 'chat', messageId: answers[0] }])
    await expect(service.messageLink({ sessionId: id, messageId: answers[1] })).resolves.toEqual({ ok: true, value: { link: null } })
  })
})
