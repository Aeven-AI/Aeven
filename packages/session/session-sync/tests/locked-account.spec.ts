/**
 * A Host whose copy of the account's sync is locked, such as a passkey account whose key this Host lost, still
 * continues the account's conversations it holds as copies, and its turns reach the account's other devices once the
 * key unlocks.
 */
import { SessionId } from '@aeven/session'
import type { Session } from '@aeven/session'
import { createUserMessage, type Message } from '@aeven/llm'
import { expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { MemorySyncNetwork, type MemorySyncDevice } from '../../../sync/sync/tests/memory.ts'
import { host } from './harness.ts'

/** Sync between two in-process devices runs on timers; suite load can outlast waitFor's 1 s default. */
const SYNC_WAIT = { timeout: 10_000 }

/**
 * Append one complete turn with a user message.
 * @param session - the log to append to.
 * @param turn - the turn number.
 * @param text - what the user said.
 */
function appendTurn(session: Session, turn: number, text: string): void {
  session.append('turn/start', { turn })
  session.append('user/message', createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }), { surfaceOp: 'append' })
  session.append('turn/end', { turn, reason: { kind: 'completed' } })
}

/**
 * @param ctx - a Host.
 * @param id - the conversation.
 * @returns the text of each user message its durable log holds, in order.
 */
async function said(ctx: Context, id: SessionId): Promise<string[]> {
  const { events } = await ctx.sessionPersistence.readFrom(id, 0 as never)
  return events.filter(event => event.type === 'user/message')
    .map(event => ((event.data as unknown as Message).content[0] as { text: string }).text)
}

/**
 * Run one turn on a Host the way a prompt does: claim the conversation, open it for writing or start it, append,
 * and flush.
 * @param ctx - the Host.
 * @param id - the conversation.
 * @param turn - the turn number.
 * @param text - what the user said.
 */
async function runTurn(ctx: Context, id: SessionId, turn: number, text: string): Promise<void> {
  expect(await ctx.sessionHandoff.claim('account', id)).toEqual({ claimed: true })
  await ctx.sessionHandoff.holdRunner('account', id, true)
  const session = await ctx.sessionPersistence.snapshot(id) === undefined
    ? ctx.sessions.prepare(id, { meta: { owner: 'account' } })
    : (await ctx.sessionPersistence.prepare(id)).session
  const leave = ctx.sessions.enter(session)
  ctx.sessions.announce(session)
  appendTurn(session, turn, text)
  await ctx.parallel('session/flush', session)
  await ctx.sessionHandoff.holdRunner('account', id, false)
  leave()
}

/**
 * Start a conversation on the desktop and let the Host import it as a copy, then lock the account's sync on the
 * Host: its mirror stops and none starts again until the key unlocks.
 * @returns both Hosts, the Host's device, and the conversation.
 */
async function lockedCopy(): Promise<{ desktop: Context; cloud: Context; device: MemorySyncDevice; id: SessionId }> {
  const network = new MemorySyncNetwork()
  const device = network.device()
  const desktop = await host(network.device())
  const cloud = await host(device)
  const id = SessionId('locked-conversation')
  await runTurn(desktop, id, 1, 'from the desktop')
  await vi.waitFor(async () => { expect(await said(cloud, id)).toEqual(['from the desktop']) }, SYNC_WAIT)
  expect((await cloud.sessionPersistence.snapshot(id))?.header.replica).toBe(true)
  device.setState('starting')
  cloud.emit('sync/reset', 'account')
  await vi.waitFor(() => { expect(cloud.sessionHandoff.devicesOf('account')).toBeUndefined() }, SYNC_WAIT)
  return { desktop, cloud, device, id }
}

it('continues a copy while the account key is locked here and publishes the turn once it unlocks', async () => {
  const { desktop, cloud, device, id } = await lockedCopy()
  await runTurn(cloud, id, 2, 'from the cloud, locked')
  expect((await cloud.sessionPersistence.snapshot(id))?.header.replica).toBeUndefined()
  expect(await said(cloud, id)).toEqual(['from the desktop', 'from the cloud, locked'])

  device.setState('online')
  cloud.emit('sync/status', 'account')
  await vi.waitFor(async () => { expect(await said(desktop, id)).toEqual(['from the desktop', 'from the cloud, locked']) }, SYNC_WAIT)
}, 30_000)

it('asks a prompt sent while locked again when another device continued the conversation meanwhile', async () => {
  const { desktop, cloud, device, id } = await lockedCopy()
  await runTurn(desktop, id, 2, 'from the desktop, later')
  await runTurn(cloud, id, 2, 'from the cloud, locked')
  const asked: unknown[] = []
  cloud.on('session-handoff/input', (_owner, sessionId, input) => {
    if (sessionId === id) asked.push(input.request)
    return Promise.resolve()
  })

  device.setState('online')
  cloud.emit('sync/status', 'account')
  // The account's history keeps the desktop's turn; the cloud's turn leaves the log and its prompt is asked again.
  await vi.waitFor(async () => { expect(await said(cloud, id)).toEqual(['from the desktop', 'from the desktop, later']) }, SYNC_WAIT)
  await vi.waitFor(() => { expect(JSON.stringify(asked)).toContain('from the cloud, locked') }, SYNC_WAIT)
}, 30_000)

it('claims through the account mirror when the account syncs here but its first status has not arrived yet', async () => {
  const network = new MemorySyncNetwork()
  const device = network.device()
  const cloud = await host(device, {}, { account: 'other' })
  const id = SessionId('early-conversation')
  expect(cloud.sessionHandoff.devicesOf('account')).toBeUndefined()
  await runTurn(cloud, id, 1, 'right after start')
  // The mirror runs, held the claim, and publishes the turn to the account's other devices.
  expect(cloud.sessionHandoff.devicesOf('account')).toBeDefined()
  await vi.waitFor(() => { expect(network.streams.get(network.key('account', `sessions/${id}`))).toBeDefined() }, SYNC_WAIT)
}, 30_000)
