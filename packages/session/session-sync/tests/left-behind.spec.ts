/**
 * What a device did while the account went on without it: a chat moved meanwhile keeps the prompts and inputs sent to
 * its old copy, a rename or model change on a dropped history returns unless the account changed it later, a chat
 * erased while sync was off stays erased after a restart, and a Host that stopped mid-turn leaves no running mark.
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { SessionEvent, SessionId } from '@aeven/session'
import { MemorySyncNetwork, type MemorySyncDevice } from '../../../sync/sync/tests/memory.ts'
import SessionSync, { type Config } from '../src/index.ts'
import { SessionMirror, type SessionSyncTuning } from '../src/mirror.ts'
import { MemoryPersistence } from './persistence.ts'

const OWNER = 'owner-1'
const tuning: SessionSyncTuning = {
  publishConcurrency: 4, compressionQuality: 4,
  publishMs: 20, scanMs: 20, batchBytes: 2_000, backfillDays: 30, liveMs: 5, tailEvents: 2_000, pauseMs: 0, outboxLimit: 1000,
  publishTimeoutMs: 120_000,
  runnerLease: { ttlMs: 30_000, renewMs: 10_000 },
  inputGraceMs: 20, remoteFallbackMs: 300, presenceWindowMs: 150_000, inputExpiryMs: 1_000,
  attachmentWaitMs: 1_000, attachmentRetryMs: 10, attachmentRequestTtlMs: 60_000,
  importConcurrency: 4,
  withdrawErasures: [],
}
const mirrors: SessionMirror[] = []
afterEach(async () => { await Promise.all(mirrors.splice(0).map(mirror => mirror.dispose())) })

/** One input a device applied. */
interface Applied {
  session: string
  operation: string
  request: Record<string, unknown>
}

/** A started mirror, the inputs it applied, and an erase of synced copies as the Host does it. */
async function started(device: MemorySyncDevice, home: MemoryPersistence): Promise<{ mirror: SessionMirror; applied: Applied[] }> {
  const applied: Applied[] = []
  const mirror = new SessionMirror(OWNER, device.asSync(), home as never, tuning, vi.fn(), undefined, undefined,
    (session, input) => {
      applied.push({ session, operation: input.operation, request: input.request as Record<string, unknown> })
      return Promise.resolve()
    }, undefined, undefined, undefined, undefined, undefined, undefined, async (id) => { await home.erase(id) })
  mirrors.push(mirror)
  await mirror.start()
  return { mirror, applied }
}

/** Append one event to a stored log. */
function log(home: MemoryPersistence, id: string, type: string, data: object, time = 0): void {
  const stored = home.logs.get(id)!
  stored.events.push({ type, seq: stored.events.length, time, data } as unknown as SessionEvent)
  stored.revision++
}

const prompt = (rpcId: string): object => ({ id: `m-${rpcId}`, content: [{ type: 'text', text: rpcId }], source: { kind: 'user', rpcId } })

/** Two devices holding one chat of three events; the second one's stream batches wait while it is offline. */
async function pair(id: string) {
  const network = new MemorySyncNetwork()
  const homeA = new MemoryPersistence()
  const homeB = new MemoryPersistence()
  homeA.start(id, Date.now(), 3)
  const deviceA = network.device()
  const deviceB = network.device()
  const a = await started(deviceA, homeA)
  const b = await started(deviceB, homeB)
  await vi.waitFor(() => { expect(homeB.logs.get(id)?.events.length).toBe(3) })
  return { network, homeA, homeB, deviceA, deviceB, a, b }
}

/** Move a chat on device A as the session controller does: the log under a new id, then the source erased. */
async function move(home: MemoryPersistence, mirror: SessionMirror, from: string, to: string): Promise<void> {
  const source = home.logs.get(from)!
  await home.create({ ...source.header, id: to as SessionId })
  await home.append(to, source.events.map(event => ({ ...event })))
  await home.erase(from)
  mirror.erased(from as SessionId, 'local', to as SessionId)
  await mirror.publish()
}

describe('a chat moved while another device was away', () => {
  it('asks the turn that device ran on its old copy in the moved chat', async () => {
    const { homeA, homeB, deviceB, a, b } = await pair('old')
    deviceB.setState('offline')
    expect(await b.mirror.claim('old' as SessionId)).toEqual({ claimed: true })
    log(homeB, 'old', 'user/message', prompt('offline'))
    await move(homeA, a.mirror, 'old', 'new')
    deviceB.setState('online')
    b.mirror.reconnected()
    const everywhere = (): Applied[] => [...a.applied, ...b.applied]
    await vi.waitFor(() => { expect(everywhere()).toMatchObject([{ session: 'new', operation: 'prompt', request: { requestId: 'offline' } }]) })
    await vi.waitFor(() => { expect(homeB.logs.has('old')).toBe(false) })
  })

  it('applies a message that still waited for the old chat in the moved one, and drops its Stop', async () => {
    const { network, homeA, deviceB, a, b } = await pair('old')
    const { doc } = await network.device().asSync().openDocument(OWNER, 'sessions/inbox')
    deviceB.setState('offline')
    await b.mirror.forward('old' as SessionId, { operation: 'cancel', request: {} })
    await move(homeA, a.mirror, 'old', 'new')
    // Queued by a device that had not heard of the move.
    doc.getMap('inputs').set('0000000000000001:late', {
      session: 'old', from: 'away', at: Date.now(), input: { operation: 'prompt', request: { requestId: 'late', content: [] } },
    })
    deviceB.setState('online')
    b.mirror.reconnected()
    await vi.waitFor(() => {
      expect([...a.applied, ...b.applied]).toMatchObject([{ session: 'new', operation: 'prompt', request: { requestId: 'late' } }])
    })
    await vi.waitFor(() => { expect(doc.getMap('inputs').size).toBe(0) })
  })
})

describe('a history the account did not accept', () => {
  /** Rename and pick a model on B without a connection, while A continues the chat. */
  async function diverge(later: (home: MemoryPersistence) => void) {
    const devices = await pair('chat')
    const { homeA, homeB, deviceB, a, b } = devices
    deviceB.setState('offline')
    expect(await b.mirror.claim('chat' as SessionId)).toEqual({ claimed: true })
    log(homeB, 'chat', 'session/title', { title: 'Mine', messageSeqs: [], source: { kind: 'user' } }, 100)
    log(homeB, 'chat', 'model/selection', { provider: 'p', model: 'mine' }, 100)
    expect(await a.mirror.claim('chat' as SessionId)).toEqual({ claimed: true })
    await a.mirror.holdRunner('chat' as SessionId, true)
    homeA.add('chat', 1)
    later(homeA)
    await a.mirror.holdRunner('chat' as SessionId, false)
    deviceB.setState('online')
    b.mirror.reconnected()
    await vi.waitFor(() => { expect(homeB.logs.get('chat')!.events).toEqual(homeA.logs.get('chat')!.events) })
    return (): Applied[] => [a, b].flatMap(device => device.applied)
  }

  it('sets this device\'s rename and model again', async () => {
    const applied = await diverge((home) => {
      log(home, 'chat', 'session/title', { title: 'Generated', messageSeqs: [], source: { kind: 'fallback' } }, 200)
    })
    const both = [
      { session: 'chat', operation: 'rename', request: { title: 'Mine', late: true, saw: 'Generated' } },
      { session: 'chat', operation: 'select-model', request: { provider: 'p', model: 'mine', late: true, saw: null } },
    ]
    await vi.waitFor(() => { expect(applied()).toMatchObject(both) })
  })

  it('leaves a rename and model the account changed later', async () => {
    const applied = await diverge((home) => {
      log(home, 'chat', 'session/title', { title: 'Theirs', messageSeqs: [], source: { kind: 'user' } }, 200)
      log(home, 'chat', 'model/selection', { provider: 'p', model: 'theirs' }, 200)
    })
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(applied()).toEqual([])
  })
})

describe('a Host that stopped in the middle of a turn', () => {
  it('clears the running mark of its chats when it starts again', async () => {
    const network = new MemorySyncNetwork()
    const home = new MemoryPersistence()
    home.start('cut', Date.now(), 2)
    const device = network.device()
    const first = await started(device, home)
    const other = await started(network.device(), new MemoryPersistence())
    expect(await first.mirror.claim('cut' as SessionId)).toEqual({ claimed: true })
    await first.mirror.holdRunner('cut' as SessionId, true)
    log(home, 'cut', 'turn/start', { turn: 1 })
    await first.mirror.publish()
    const { doc } = await network.device().asSync().openDocument(OWNER, 'sessions/index')
    const running = (): unknown => (doc.getMap('sessions').get('cut') as { running?: unknown }).running
    await vi.waitFor(() => { expect(other.mirror.turnElsewhere('cut' as SessionId)).toMatchObject({ device: device.id }) })
    expect(running()).toBe(true)
    // The process ends without disposing; nothing of it runs on.
    await mirrors.splice(mirrors.indexOf(first.mirror), 1)[0]!.dispose()
    const entry = doc.getMap('sessions').get('cut') as object
    doc.getMap('sessions').set('cut', { ...entry, running: true, writer: device.id })
    await started(device, home)
    await vi.waitFor(() => { expect(running()).toBe(false) })
    expect(other.mirror.turnElsewhere('cut' as SessionId)).toBeUndefined()
  })
})

describe('copying a whole chat', () => {
  it('is refused while this device cannot hear the account\'s other devices, unless it is the only one', async () => {
    const { deviceB, b } = await pair('chat')
    const { doc } = await deviceB.asSync().openDocument(OWNER, 'devices')
    doc.getMap('names').set(deviceB.id, { name: 'here' })
    deviceB.setState('offline')
    await expect(b.mirror.fetch('chat' as SessionId, undefined, true)).resolves.toBeUndefined()
    doc.getMap('names').set('elsewhere', { name: 'there' })
    await expect(b.mirror.fetch('chat' as SessionId, undefined, true)).rejects.toThrow(/offline/)
    await expect(b.mirror.fetch('chat' as SessionId)).resolves.toBeUndefined()
    deviceB.setState('online')
    await expect(b.mirror.fetch('chat' as SessionId, undefined, true)).resolves.toBeUndefined()
  })
})

describe('a chat erased while its account does not sync here', () => {
  it('is erased on the other devices once sync is on, also after a restart', async () => {
    const root = await mkdtemp(join(tmpdir(), 'avn-waiting-erasures-'))
    onTestFinished(() => rm(root, { recursive: true, force: true }))
    const network = new MemorySyncNetwork()
    const home = new MemoryPersistence()
    home.start('gone', Date.now(), 3)
    home.start('kept', Date.now(), 3)
    await started(network.device(), home)
    const copy = new MemoryPersistence()
    const device = network.device('disabled')
    const config = { ...tuning, publishMs: 250, scanMs: 250, inputGraceMs: 100, publishedRoutes: [], waitingErasuresFile: join(root, 'state', 'waiting.json') } as Config
    const boot = async () => {
      const ctx = new Context()
      ctx.provide('sync', device.asSync())
      ctx.provide('sessionPersistence', copy as never)
      const fiber = ctx.plugin(SessionSync, config)
      await fiber
      return { ctx, fiber }
    }
    const before = await boot()
    const { header } = home.logs.get('gone')!
    before.ctx.emit('session-persistence/erased', header, [], 'local', undefined)
    await before.fiber.dispose()

    const after = await boot()
    device.setState('online')
    after.ctx.emit('sync/status', OWNER)
    await vi.waitFor(() => { expect(home.logs.has('gone')).toBe(false) })
    expect(home.logs.has('kept')).toBe(true)
    await vi.waitFor(() => { expect(copy.logs.has('kept')).toBe(true) })
    expect(copy.logs.has('gone')).toBe(false)
    await after.fiber.dispose()
  })
})
