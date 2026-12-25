/**
 * A shared message embeds the pictures its Markdown names from the folders the sharing account owns, and from no other
 * account's workspace on the same Host.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { createAssistantMessage, createUserMessage } from '@aeven/llm'
import SessionStore, { Session, SessionId } from '@aeven/session'
import { afterEach, describe, expect, it } from 'vitest'
import MessageShareService from '../src/index.ts'

const contexts: Context[] = []
const servers: Server[] = []
const folders: string[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose()
  for (const server of servers.splice(0)) await new Promise<void>((resolve) => { server.close(() => { resolve() }) })
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true })
})

/** A folder holding one picture file. */
async function folder(): Promise<string> {
  const path = await mkdtemp(join(tmpdir(), 'avn-share-pictures-'))
  folders.push(path)
  await writeFile(join(path, 'shot.png'), 'picture')
  return path
}

describe('pictures of a shared message', () => {
  it('come from the sharing account\'s own workspaces, by path and by workspace address, and from no other account\'s', async () => {
    const [mine, theirs] = [await folder(), await folder()]
    const bodies: Array<{ response: string; images: unknown[] }> = []
    const server = createServer((req, res) => {
      const chunks: Buffer[] = []
      req.on('data', (chunk: Buffer) => { chunks.push(chunk) })
      req.on('end', () => {
        bodies.push(JSON.parse(Buffer.concat(chunks).toString('utf8')) as { response: string; images: unknown[] })
        res.writeHead(201, { 'Content-Type': 'application/json' }).end(JSON.stringify({
          shareId: 'abcdefghijklmnopqrstuv', url: 'https://aeven.test/s/abcdefghijklmnopqrstuv',
          card: 'https://aeven.test/s/abcdefghijklmnopqrstuv/og-v2.png', kind: 'message', title: 'Shots',
          sessionId: 'chat', messageId: 'm', createdAt: 1, updatedAt: 2,
        }))
      })
    })
    servers.push(server)
    await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
    const apiUrl = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`

    const ctx = new Context()
    contexts.push(ctx)
    await ctx.plugin(SessionStore)
    const id = SessionId('chat')
    const session = Session.create(id, [], { version: 0, id, createdAt: 1_000, isSeeded: false })
    session.append('user/message', createUserMessage({ content: [{ type: 'text', text: 'shots?' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
    const text = [
      `![a](${join(mine, 'shot.png')})`, '![b](/workspace/w-mine/shot.png)',
      `![c](${join(theirs, 'shot.png')})`, '![d](/workspace/w-theirs/shot.png)',
    ].join('\n\n')
    const answer = createAssistantMessage({ content: [{ type: 'text', text }], source: { provider: 'p', model: 'm' } })
    session.append('assistant/message', { turn: 1, step: 1, message: answer }, { surfaceOp: 'append' })
    ctx.provide('sessionPersistence', { snapshot: async () => ({}), inspect: async () => ({ meta: { id, owner: 'owner' }, events: session.snapshotEvents() }) } as never)
    ctx.provide('credentials', { resolve: async () => ({ value: 'token-a' }) } as never)
    ctx.provide('identityUsers', { actingUser: () => ({ id: 'owner' }), mayReach: () => true, historyStart: () => 0 } as never)
    ctx.provide('workspaceRegistry', { list: () => [
      { id: 'w-mine', kind: 'folder', owner: 'owner', path: mine },
      { id: 'w-theirs', kind: 'folder', owner: 'other', path: theirs },
    ] } as never)
    await ctx.plugin(MessageShareService, { apiUrl, workspaceMount: '/workspace' } as never)

    const result = await (ctx.get('messageShare') as MessageShareService).create({ sessionId: id, messageId: answer.id })
    expect(result.ok).toBe(true)
    expect(bodies).toHaveLength(1)
    expect(bodies[0]?.images).toHaveLength(2)
    expect(bodies[0]?.response).not.toContain(theirs)
    expect(bodies[0]?.response).not.toContain('w-theirs')
  })
})
