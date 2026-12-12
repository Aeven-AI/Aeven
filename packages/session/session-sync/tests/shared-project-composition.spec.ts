/**
 * A shared project's chat through Loader compositions of two members' desktops, each signed in to its own account:
 * the chat one member creates is filed into the workspace the other member's desktop links to the project, and the
 * input the other member sends there is applied as that member, on that member's desktop only.
 */
import { createUserMessage } from '@aeven/llm'
import { SessionId, SessionLogOffset } from '@aeven/session'
import { expect, it, vi } from 'vitest'
import { MemorySyncNetwork } from '../../../sync/sync/tests/memory.ts'
import { folder, host } from './harness.ts'

const PROJECT = 'b'.repeat(32)
const SYNC = 'inputGraceMs: 100, remoteFallbackMs: 300'

/**
 * Boot both members' desktops, have member A run one turn of a project chat, and wait for the chat in B's workspace.
 * @returns both Hosts and the chat's id.
 */
async function sharedChat(): Promise<{ a: Awaited<ReturnType<typeof host>>; b: Awaited<ReturnType<typeof host>>; id: SessionId }> {
  const network = new MemorySyncNetwork(true)
  const links = new Map<string, string>()
  const a = await host(network.device(), { user: 'member-a' }, { account: 'member-a', links, sync: SYNC })
  const b = await host(network.device(), { user: 'member-b' }, { account: 'member-b', links, sync: SYNC })
  const linked = await b.workspaceRegistry.create(await folder(), 'Launch plan', 'member-b')
  links.set(linked.id, PROJECT)
  for (const [ctx, member] of [[a, 'member-a'], [b, 'member-b']] as const) {
    ctx.emit('sync/project-status', ctx.sync.joinProject(PROJECT, member, new Uint8Array(32)))
  }

  const id = SessionId('shared-plan')
  const created = a.sessions.prepare(id, { meta: { owner: 'member-a', project: PROJECT } })
  const leave = a.sessions.enter(created)
  a.sessions.announce(created)
  a.on('session-handoff/released', (_owner, sessionId) => { if (sessionId === id) leave() })
  expect(await a.sessionHandoff.claim('member-a', id)).toEqual({ claimed: true })
  await a.sessionHandoff.holdRunner('member-a', id, true)
  created.append('turn/start', { turn: 1 })
  created.append('user/message', createUserMessage({ content: [{ type: 'text', text: '@aeven draft the plan' }], source: { kind: 'user' } }), { surfaceOp: 'append' })
  created.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
  await a.sessionHandoff.holdRunner('member-a', id, false)

  // The chat reaches member B's desktop through the project, filed in B's workspace linked to it.
  await vi.waitFor(() => { expect(b.workspaceRegistry.sessionHome(id)).toBe(linked.id) })
  await vi.waitFor(async () => {
    const copy = await b.sessionPersistence.readFrom(id, SessionLogOffset(0))
    expect(copy.events.filter(event => event.type === 'user/message')).toHaveLength(1)
    expect(copy.meta).toMatchObject({ owner: 'member-a', project: PROJECT, replica: true })
  })
  expect(b.sessionHandoff.catalog('member-b').map(entry => entry.header.id)).toEqual([id])
  return { a, b, id }
}

it('files a member\'s shared chat into the other member\'s linked workspace and applies that member\'s input as theirs', async () => {
  const { a, b, id } = await sharedChat()
  const applied: string[] = []
  for (const [ctx, device] of [[a, 'A'], [b, 'B']] as const) {
    ctx.on('session-handoff/input', (owner, sessionId, input) => {
      applied.push(`${device}:${owner}:${sessionId}:${input.operation}`)
      return Promise.resolve()
    })
  }
  await b.sessionHandoff.forward('member-b', id, {
    operation: 'prompt', request: { requestId: 'from-b', content: [{ type: 'text', text: 'what about Friday?' }] },
  })
  await vi.waitFor(() => { expect(applied).toEqual([`B:member-b:${id}:prompt`]) })
  // Member A's desktop never took member B's turn while it waited.
  await new Promise((resolve) => { setTimeout(resolve, 400) })
  expect(applied).toEqual([`B:member-b:${id}:prompt`])
})

it('keeps a member\'s forwarded credentials out of the project\'s inbox and gives them to the device that applies the input', async () => {
  const { a, b, id } = await sharedChat()
  const token = 'dummy-member-b-token'
  const applying: PromiseWithResolvers<void> = Promise.withResolvers()
  const received: Array<Readonly<Record<string, string>> | undefined> = []
  b.on('session-handoff/input', async (_owner, _sessionId, input) => {
    received.push(input.credentials)
    await applying.promise
  })
  await b.sessionHandoff.forward('member-b', id, {
    operation: 'prompt', request: { requestId: 'from-b', content: [{ type: 'text', text: 'what about Friday?' }] },
    credentials: { AEVEN_TOKEN: token },
  })
  try {
    await vi.waitFor(() => { expect(received).toEqual([{ AEVEN_TOKEN: token }]) })
    // Member A's desktop holds the project's inbox with B's input, and no credential of B's in it.
    const inbox = await a.sync.openDocument(`project-${PROJECT}`, 'sessions/inbox')
    const inputs = JSON.stringify(inbox.doc.getMap('inputs').toJSON())
    expect(inputs).toContain('from-b')
    expect(inputs).not.toContain(token)
    // B's own account scope holds them, under the project's entry.
    const own = await b.sync.openDocument('member-b', 'sessions/inbox')
    expect(JSON.stringify(own.doc.getMap('credentials').toJSON())).toContain(token)
  } finally {
    applying.resolve()
  }
})
