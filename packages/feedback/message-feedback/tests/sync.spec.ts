/**
 * Message feedback across two devices of one account: a rating made on one device appears on the other, a
 * removal travels the same way, the newer change wins, and feedback on a Session without an account stays
 * on its device.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { MessageId } from '@aeven/llm/brand'
import type { SessionId } from '@aeven/session'
import { MemorySyncNetwork, type MemorySyncDevice } from '../../../sync/sync/tests/memory.ts'
import type { SyncedFeedback } from '../src/sync.ts'
import { messageFixture, setupHarness, type TestHarness } from './helpers.ts'

const OWNER = 'owner-1'
const harnesses: TestHarness[] = []
afterEach(async () => { await Promise.all(harnesses.splice(0).map(value => value.dispose())) })

async function device(sync: MemorySyncDevice, cwd: string, owner: string | null = OWNER) {
  const harness = await setupHarness()
  harnesses.push(harness)
  harness.ctx.provide('sync', sync.asSync())
  const fixture = messageFixture('shared', { createdAt: 5, cwd, ...owner === null ? {} : { owner } })
  harness.persistence.persist(fixture.session)
  harness.ctx.emit('sync/status', OWNER)
  return { ...harness, fixture }
}

const items = async (harness: TestHarness, sessionId: SessionId) => {
  const listed = await harness.ctx.messageFeedback.list({ sessionId })
  return listed.ok ? listed.value.items : []
}

describe('message feedback sync', () => {
  it('carries a rating and its removal to the account\'s other device, whatever folder each device files it under', async () => {
    const network = new MemorySyncNetwork()
    const a = await device(network.device(), '/Users/a/project')
    const b = await device(network.device(), '/home/b/project')
    const messageId = a.fixture.assistantMessageIds[0]
    const put = await a.ctx.messageFeedback.put({ sessionId: a.fixture.session.id, messageId, rating: 'positive', note: 'nice', ifVersion: null })
    if (!put.ok) throw new Error('put failed')
    await vi.waitFor(async () => { expect(await items(b, b.fixture.session.id)).toMatchObject([{ messageId, rating: 'positive', note: 'nice' }]) })
    const [copy] = await items(b, b.fixture.session.id)
    await b.ctx.messageFeedback.delete({ sessionId: b.fixture.session.id, messageId, ifVersion: copy!.version })
    await vi.waitFor(async () => { expect(await items(a, a.fixture.session.id)).toEqual([]) })
  })

  it('keeps the newer change and ignores entries it cannot use', async () => {
    const network = new MemorySyncNetwork()
    const a = await device(network.device(), '/a')
    const messageId = a.fixture.assistantMessageIds[0]
    const put = await a.ctx.messageFeedback.put({ sessionId: a.fixture.session.id, messageId, rating: 'negative', ifVersion: null })
    if (!put.ok) throw new Error('put failed')
    const writer = await network.device().asSync().openDocument(OWNER, 'feedback')
    const map = writer.doc.getMap<SyncedFeedback>('messages')
    const older: SyncedFeedback = { sessionCreatedAt: 5, item: { ...put.value, rating: 'positive', updatedAt: put.value.updatedAt - 1 }, changedAt: put.value.updatedAt - 1 }
    map.set(`shared\n${messageId}`, older)
    map.set(`shared\n${messageId}`, { sessionCreatedAt: 5, changedAt: put.value.updatedAt - 1 })
    map.set(`shared\n${'absent' as MessageId}`, { sessionCreatedAt: 5, changedAt: Date.now() })
    map.set('no-separator', { sessionCreatedAt: 5, changedAt: Date.now() })
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(await items(a, a.fixture.session.id)).toMatchObject([{ messageId, rating: 'negative' }])

    const table = (a.ctx.messageFeedback as unknown as { table: { put: () => Promise<void> } }).table
    const failing = vi.spyOn(table, 'put').mockRejectedValueOnce(new Error('disk full'))
    map.set(`shared\n${messageId}`, { sessionCreatedAt: 5, changedAt: put.value.updatedAt + 10 })
    await vi.waitFor(() => { expect(failing).toHaveBeenCalled() })
    expect(await items(a, a.fixture.session.id)).toMatchObject([{ messageId, rating: 'negative' }])
  })

  it('keeps a rating changed on a device whose clock is behind the one that gave it', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const network = new MemorySyncNetwork()
      const ahead = await device(network.device(), '/a')
      const behind = await device(network.device(), '/b')
      behind.persistence.persist(ahead.fixture.session)
      const messageId = ahead.fixture.assistantMessageIds[0]
      const now = Date.now()
      vi.setSystemTime(now + 300_000)
      await ahead.ctx.messageFeedback.put({ sessionId: ahead.fixture.session.id, messageId, rating: 'positive', ifVersion: null })
      await vi.waitFor(async () => { expect(await items(behind, behind.fixture.session.id)).toMatchObject([{ rating: 'positive' }]) })
      vi.setSystemTime(now + 60_000)
      const [given] = await items(behind, behind.fixture.session.id)
      await behind.ctx.messageFeedback.put({ sessionId: behind.fixture.session.id, messageId, rating: 'negative', ifVersion: given!.version })
      await vi.waitFor(async () => { expect(await items(ahead, ahead.fixture.session.id)).toMatchObject([{ rating: 'negative' }]) })
    } finally {
      vi.useRealTimers()
    }
  })

  it('publishes ratings given before the account synced here, and a removal made while its document could not open', async () => {
    const network = new MemorySyncNetwork()
    const early = network.device('starting')
    const a = await device(early, '/a')
    const b = await device(network.device(), '/b')
    const sessionId = a.fixture.session.id
    const [first, second] = a.fixture.assistantMessageIds
    b.persistence.persist(a.fixture.session)
    const other = messageFixture('not-owned', { owner: 'owner-2' })
    a.persistence.persist(other.session)
    await a.ctx.messageFeedback.put({ sessionId: other.session.id, messageId: other.assistantMessageIds[0], rating: 'positive', ifVersion: null })
    await a.ctx.messageFeedback.put({ sessionId, messageId: first, rating: 'positive', ifVersion: null })
    const given = await b.ctx.messageFeedback.put({ sessionId, messageId: second, rating: 'negative', ifVersion: null })
    if (!given.ok) throw new Error('put failed')
    early.state = 'online'
    a.ctx.emit('sync/status', OWNER)
    await vi.waitFor(async () => { expect((await items(b, sessionId)).map(item => item.messageId).sort()).toEqual([first, second].sort()) })
    await vi.waitFor(async () => { expect(await items(a, sessionId)).toHaveLength(2) })
    const { doc } = await early.asSync().openDocument(OWNER, 'feedback')
    expect([...doc.getMap('messages').keys()].some(key => key.startsWith('not-owned'))).toBe(false)

    // The account's documents started over, and this device waits for the new key.
    early.state = 'starting'
    a.ctx.emit('sync/reset', OWNER)
    const held = (await items(a, sessionId)).find(item => item.messageId === second)
    await a.ctx.messageFeedback.delete({ sessionId, messageId: second, ifVersion: held!.version })
    early.state = 'online'
    a.ctx.emit('sync/status', OWNER)
    await vi.waitFor(async () => { expect((await items(b, sessionId)).map(item => item.messageId)).toEqual([first]) })
    expect((await items(a, sessionId)).map(item => item.messageId)).toEqual([first])
  })

  it('opens with the later of two changes made apart, though the earlier one hid it before this device opened', async () => {
    const a = await device(new MemorySyncNetwork().device(), '/a')
    const messageId = a.fixture.assistantMessageIds[0]
    const put = await a.ctx.messageFeedback.put({ sessionId: a.fixture.session.id, messageId, rating: 'positive', ifVersion: null })
    if (!put.ok) throw new Error('put failed')
    const network = new MemorySyncNetwork()
    await network.writeApart(OWNER, 'feedback', 'messages', `shared\n${messageId}`, {
      later: { sessionCreatedAt: 5, item: put.value, changedAt: put.value.updatedAt },
      earlier: { sessionCreatedAt: 5, changedAt: put.value.updatedAt - 1 },
    })
    const late = await device(network.device(), '/b')
    await vi.waitFor(async () => { expect(await items(late, late.fixture.session.id)).toMatchObject([{ messageId, rating: 'positive' }]) })
  })

  it('keeps feedback on a Session without an account on its device, and waits for a vault it can open', async () => {
    const network = new MemorySyncNetwork()
    const unowned = await device(network.device(), '/a', null)
    const messageId = unowned.fixture.assistantMessageIds[0]
    await unowned.ctx.messageFeedback.put({ sessionId: unowned.fixture.session.id, messageId, rating: 'positive', ifVersion: null })
    const reader = await network.device().asSync().openDocument(OWNER, 'feedback')
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(reader.doc.getMap('messages').size).toBe(0)

    const idle = await device(network.device('disabled'), '/b')
    expect(await items(idle, idle.fixture.session.id)).toEqual([])
    const sync = network.device().asSync()
    const open = sync.openDocument.bind(sync)
    const opening = vi.fn(open).mockRejectedValueOnce(new Error('locked'))
    sync.openDocument = opening
    const retried = await setupHarness()
    harnesses.push(retried)
    retried.ctx.provide('sync', sync)
    const fixture = messageFixture('mine', { owner: OWNER })
    retried.persistence.persist(fixture.session)
    retried.ctx.emit('sync/status', OWNER)
    await vi.waitFor(() => { expect(opening).toHaveBeenCalledTimes(1) })
    await new Promise(resolve => setTimeout(resolve, 0))
    retried.ctx.emit('sync/status', OWNER)
    await retried.ctx.messageFeedback.put({ sessionId: fixture.session.id, messageId: fixture.assistantMessageIds[0], rating: 'positive', ifVersion: null })
    await vi.waitFor(() => { expect(reader.doc.getMap('messages').size).toBe(1) })
  })
})
