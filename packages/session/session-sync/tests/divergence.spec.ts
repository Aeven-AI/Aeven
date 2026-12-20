/**
 * What each device ends with when two devices of one account write without hearing each other: one turn's history
 * whole and the other's prompts asked again, a rename made while the account did not sync here, an index entry written
 * on two devices at once, and a mirror whose first start failed.
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { brotliDecompressSync } from 'node:zlib'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import type { SessionEvent, SessionId } from '@aeven/session'
import type { Sync } from '@aeven/sync'
import { MemorySyncNetwork, type MemorySyncDevice } from '../../../sync/sync/tests/memory.ts'
import SessionSync from '../src/index.ts'
import { SessionMirror, type SessionSyncTuning } from '../src/mirror.ts'
import { MemoryPersistence } from './persistence.ts'

const OWNER = 'owner-1'
const ID = 'chat' as SessionId
const tuning: SessionSyncTuning = {
  publishConcurrency: 4, compressionQuality: 4,
  publishMs: 20, scanMs: 20, batchBytes: 100_000, backfillDays: 30, liveMs: 5, tailEvents: 2_000, pauseMs: 0, outboxLimit: 1000,
  publishTimeoutMs: 120_000,
  runnerLease: { ttlMs: 30_000, renewMs: 10_000 },
  inputGraceMs: 20, remoteFallbackMs: 300, presenceWindowMs: 150_000, inputExpiryMs: 1_000,
  attachmentWaitMs: 1_000, attachmentRetryMs: 10, attachmentRequestTtlMs: 60_000,
  importConcurrency: 4,
  withdrawErasures: [],
}
const mirrors: SessionMirror[] = []
afterEach(async () => { await Promise.all(mirrors.splice(0).map(mirror => mirror.dispose())) })

/** Append one event to a stored log. */
function log(home: MemoryPersistence, type: string, data: object, time = 0): void {
  const stored = home.logs.get(ID)!
  stored.events.push({ type, seq: stored.events.length, time, data } as unknown as SessionEvent)
  stored.revision++
}

/** One device of the account; like a real one, it keeps stream batches while offline and sends them in order later. */
class Device {
  readonly home = new MemoryPersistence()
  readonly asked: string[] = []
  readonly sync: Sync
  mirror!: SessionMirror
  private readonly held: Uint8Array[] = []
  private readonly send: (payload: Uint8Array) => Promise<void>

  constructor(readonly link: MemorySyncDevice) {
    this.sync = link.asSync()
    const append = this.sync.appendStream.bind(this.sync)
    this.send = payload => append(OWNER, `sessions/${ID}`, payload)
    this.sync.appendStream = (_owner, _name, payload) => {
      if (link.state === 'online') return this.send(payload)
      this.held.push(payload)
      return Promise.resolve()
    }
  }

  async start(): Promise<void> {
    this.mirror = new SessionMirror(OWNER, this.sync, this.home as never, tuning, vi.fn(), undefined, undefined, (_id, input) => {
      const { requestId, title, model } = input.request as { requestId?: string; title?: string; model?: string }
      this.asked.push(requestId ?? `${input.operation}:${String(title ?? model)}`)
      // The Host's answer is not part of these specs; it gives the lease back when it ends.
      return this.mirror.endChange(ID)
    })
    mirrors.push(this.mirror)
    await this.mirror.start()
  }

  async connect(): Promise<void> {
    this.link.setState('online')
    for (const payload of this.held.splice(0)) await this.send(payload)
    this.mirror.reconnected()
  }

  /** Run one turn of a prompt and `answers` answer events. */
  async turn(requestId: string, answers: number): Promise<void> {
    expect(await this.mirror.claim(ID)).toEqual({ claimed: true })
    await this.mirror.holdRunner(ID, true)
    log(this.home, 'user/message', { id: `m-${requestId}`, content: [{ type: 'text', text: requestId }], source: { kind: 'user', rpcId: requestId } })
    for (let index = 0; index < answers; index++) log(this.home, 'assistant/message', { text: `${requestId} ${String(index)}` })
    await this.mirror.holdRunner(ID, false)
  }

  /** What the stored log says, one line per event. */
  said(): string[] {
    return (this.home.logs.get(ID)?.events ?? []).map(({ data }) => {
      const { source, text, title } = data as unknown as { source?: { rpcId?: string }; text?: string; title?: string }
      return source?.rpcId ?? title ?? text ?? ''
    })
  }
}

/** Devices holding one chat of three events. */
async function devices(count: number): Promise<{ network: MemorySyncNetwork; all: Device[] }> {
  const network = new MemorySyncNetwork()
  const all = Array.from({ length: count }, () => new Device(network.device()))
  all[0]!.home.start(ID, Date.now(), 3)
  for (const device of all) await device.start()
  await vi.waitFor(() => { for (const device of all) expect(device.said()).toHaveLength(3) })
  return { network, all }
}

const lines = (requestId: string, answers: number): string[] =>
  [requestId, ...Array.from({ length: answers }, (_, index) => `${requestId} ${String(index)}`)]

/** The fold rule of every build so far, over a stream: the accepted events. */
function folded(network: MemorySyncNetwork): SessionEvent[] {
  const accepted: SessionEvent[] = []
  let claim: string | undefined
  for (const { payload } of network.streams.get(`sessions/${ID}`)!) {
    const batch = JSON.parse(brotliDecompressSync(payload).toString('utf8')) as
      { first: number; events: SessionEvent[]; claim?: string; base?: number }
    if (batch.claim !== undefined && batch.claim !== claim && batch.first !== batch.base) continue
    const events = batch.events.filter(event => event.seq >= accepted.length)
    if (events[0]?.seq !== accepted.length) continue
    accepted.push(...events)
    claim = batch.claim ?? claim
  }
  return accepted
}

describe('two turns written from the same position', () => {
  it('keeps only the turn that reached the account first, and asks the other one\'s prompt again', async () => {
    const { network, all } = await devices(3)
    // Neither device wrote the chat before, so each starts a claim of its own at the same position.
    const [c, a, b] = all as [Device, Device, Device]
    a.link.setState('offline')
    b.link.setState('offline')
    // The turn that loses is the longer one, so its end lies past the winner's.
    await a.turn('from-a', 6)
    await b.turn('from-b', 2)
    await b.connect()
    await a.connect()
    await vi.waitFor(() => { expect(all.flatMap(device => device.asked)).toEqual(['from-a']) })
    for (const device of all) await vi.waitFor(() => { expect(device.said().slice(3)).toEqual(lines('from-b', 2)) })
    expect(c.home.logs.get(ID)!.events).toEqual(a.home.logs.get(ID)!.events)
    // A device on an earlier build folds the same stream to the same history.
    expect(folded(network)).toEqual(c.home.logs.get(ID)!.events)
  })

  it('keeps every turn one device ran offline, in order', async () => {
    const { network, all } = await devices(2)
    const [a, b] = all as [Device, Device]
    a.link.setState('offline')
    await a.turn('one', 3)
    await a.turn('two', 2)
    await a.mirror.dispose()
    await a.start()
    await a.turn('three', 1)
    await a.connect()
    await vi.waitFor(() => { expect(b.said().slice(3)).toEqual([...lines('one', 3), ...lines('two', 2), ...lines('three', 1)]) })
    expect(a.said()).toEqual(b.said())
    expect(all.flatMap(device => device.asked)).toEqual([])
    expect(folded(network)).toEqual(b.home.logs.get(ID)!.events)
  })

  it('asks again a prompt whose device held an unpublished event below it', async () => {
    const { all } = await devices(2)
    // The other device published the chat, so this one's claim starts at its own turn.
    const [b, a] = all as [Device, Device]
    a.link.setState('offline')
    // The end of an earlier turn, stored just before the app quit and never published.
    log(a.home, 'assistant/message', { text: 'unpublished' })
    await a.mirror.dispose()
    await a.start()
    await a.turn('from-a', 1)
    await b.turn('from-b', 1)
    await a.connect()
    await vi.waitFor(() => { expect(a.said().slice(3)).toEqual(lines('from-b', 1)) })
    await vi.waitFor(() => { expect(all.flatMap(device => device.asked)).toEqual(['from-a']) })
  })

  it('delivers the turns written after a rejected one whose end lay further', async () => {
    const { all } = await devices(3)
    const [c, a, b] = all as [Device, Device, Device]
    a.link.setState('offline')
    b.link.setState('offline')
    await a.turn('from-a', 12)
    await b.turn('from-b', 1)
    await b.connect()
    await a.connect()
    for (const device of all) await vi.waitFor(() => { expect(device.said().slice(3)).toEqual(lines('from-b', 1)) })
    await b.turn('next', 1)
    for (const device of all) {
      await vi.waitFor(() => { expect(device.said().slice(3)).toEqual([...lines('from-b', 1), ...lines('next', 1)]) })
    }
    expect(c.home.logs.get(ID)!.events).toEqual(b.home.logs.get(ID)!.events)
  })

  it('appends no part of one turn to another on the local network', async () => {
    const { all } = await devices(3)
    const [a, b, c] = all as [Device, Device, Device]
    for (const device of all) {
      device.link.lan = true
      device.link.relay = false
    }
    // B hears nothing of A's turn, so it writes from the same position; C hears both.
    b.link.lan = false
    await a.turn('from-a', 2)
    await vi.waitFor(() => { expect(c.said().slice(3)).toEqual(lines('from-a', 2)) })
    await b.turn('from-b', 6)
    // A later turn of A still reaches C, after everything B sent.
    await a.turn('later', 1)
    await vi.waitFor(() => { expect(c.said()).toContain('later 0') })
    expect(c.said().slice(3)).toEqual([...lines('from-a', 2), ...lines('later', 1)])
  })
})

describe('a setting changed while the account did not sync here', () => {
  it.each([
    { what: 'rename', type: 'session/title', data: { title: 'Mine', messageSeqs: [], source: { kind: 'user' } } },
    { what: 'model change', type: 'model/selection', data: { provider: 'p', model: 'mine' } },
  ])('publishes a $what without waiting for a turn', async ({ type, data }) => {
    const { all } = await devices(2)
    const [a, b] = all as [Device, Device]
    await b.mirror.dispose()
    log(b.home, type, data, 100)
    await b.start()
    await vi.waitFor(() => { expect(a.home.logs.get(ID)!.events.at(-1)).toMatchObject({ type, data }) })
    if (type === 'session/title') expect(a.mirror.catalog()[0]?.title).toBe('Mine')
  })

  const settings = [
    { what: 'rename', type: 'session/title', of: (name: string) => ({ title: name, messageSeqs: [], source: { kind: 'user' } }) },
    { what: 'model change', type: 'model/selection', of: (name: string) => ({ provider: 'p', model: name }) },
  ]
  /** The last setting of a type in a device's log. */
  const last = (device: Device, type: string): unknown =>
    device.home.logs.get(ID)!.events.findLast(event => (event.type as string) === type)?.data

  it.each(settings)('never publishes an old $what over a newer one another device set meanwhile', async ({ type, of }) => {
    const { network, all } = await devices(3)
    const [a, b, c] = all as [Device, Device, Device]
    await b.mirror.dispose()
    log(b.home, type, of('old'), 100)
    b.sync.setLocalValue(OWNER, `session-sync/${ID}`, JSON.stringify({
      ...JSON.parse(b.sync.localValue(OWNER, `session-sync/${ID}`)!) as object, mine: { claim: 'unsynced', base: 3 },
    }))
    expect(await a.mirror.claim(ID)).toEqual({ claimed: true })
    log(a.home, type, of('new'), 200)
    await a.mirror.publish()
    await a.mirror.endChange(ID)
    await vi.waitFor(() => { expect(last(c, type)).toEqual(of('new')) })
    await b.start()
    await vi.waitFor(() => { expect(b.home.logs.get(ID)!.events).toEqual(a.home.logs.get(ID)!.events) })
    await (b.mirror as unknown as { settling: Promise<void> | undefined }).settling
    expect(JSON.stringify(folded(network))).not.toContain('old')
    expect(all.flatMap(device => device.asked)).toEqual([])
  })

  it.each(settings)('asks for a newer $what again that arrives after an older one was published', async ({ type, of }) => {
    const { all } = await devices(3)
    const [a, b, c] = all as [Device, Device, Device]
    // C sets the newer value without a connection, so nothing tells B of it when B publishes its older one.
    c.link.setState('offline')
    expect(await c.mirror.claim(ID)).toEqual({ claimed: true })
    log(c.home, type, of('new'), 200)
    await c.mirror.publish()
    await b.mirror.dispose()
    log(b.home, type, of('old'), 100)
    await b.start()
    await vi.waitFor(() => { expect(last(a, type)).toEqual(of('old')) })
    await c.connect()
    await vi.waitFor(() => { expect(all.flatMap(device => device.asked)).toEqual([type === 'session/title' ? 'rename:new' : 'select-model:new']) })
  })

  it('leaves the head to a turn running elsewhere and asks for the rename again after it', async () => {
    const { all } = await devices(2)
    const [a, b] = all as [Device, Device]
    await b.mirror.dispose()
    log(b.home, 'session/title', { title: 'Mine', messageSeqs: [], source: { kind: 'user' } }, 100)
    expect(await a.mirror.claim(ID)).toEqual({ claimed: true })
    await a.mirror.holdRunner(ID, true)
    log(a.home, 'assistant/message', { text: 'running' })
    const claimed = vi.spyOn(b.sync, 'acquireLease')
    await b.start()
    await vi.waitFor(() => { expect(claimed).toHaveBeenCalled() })
    await a.mirror.holdRunner(ID, false)
    await vi.waitFor(() => { expect(b.said().slice(3)).toEqual(['running']) })
    expect(a.said()).toEqual(b.said())
    await vi.waitFor(() => { expect(all.flatMap(device => device.asked)).toEqual(['rename:Mine']) })
  })
})

describe('an index entry written on two devices at once', () => {
  it('keeps the newest published position and title beside the other device\'s move', async () => {
    const { network, all } = await devices(2)
    const [a, b] = all as [Device, Device]
    const index = async (device: Device) => (await device.sync.openDocument(OWNER, 'sessions/index')).doc
    const [docA, docB] = [await index(a), await index(b)]
    // Yjs keeps the entry of the higher writer id, which here belongs to the device that only moves the chat.
    const [writer, mover] = docA.clientID > docB.clientID ? [b, a] : [a, b]
    const names = (await mover.sync.openDocument(OWNER, 'devices')).doc.getMap('names')
    names.set('desktop', { name: 'desktop', seenAt: Date.now() })
    const third = new Device(network.device())
    mover.link.setState('offline')
    await mover.mirror.moveTo(ID, 'desktop')
    expect(await writer.mirror.claim(ID)).toEqual({ claimed: true })
    log(writer.home, 'session/title', { title: 'Newest', messageSeqs: [], source: { kind: 'user' } })
    await writer.mirror.publish()
    const entry = (await index(writer)).getMap('sessions')
    await vi.waitFor(() => { expect(entry.get(ID)).toMatchObject({ next: 4 }) })
    // Only the index changes here: the mover's connection does not count as coming back, which settles every chat.
    mover.link.setState('online')
    for (const device of [writer, mover]) {
      const sessions = (await index(device)).getMap('sessions')
      await vi.waitFor(() => { expect(sessions.get(ID)).toMatchObject({ next: 4, title: 'Newest', writer: 'desktop', pinned: true }) })
    }
    await vi.waitFor(() => { expect(mover.said()).toEqual(writer.said()) })
    await third.start()
    await vi.waitFor(() => { expect(third.said()).toEqual(writer.said()) })
  })
})

describe('a mirror that could not start', () => {
  it.each(['account', 'project'] as const)('starts again on its own in the scope of the %s, and closes what it opened', async (kind) => {
    const root = await mkdtemp(join(tmpdir(), 'avn-mirror-start-'))
    onTestFinished(() => rm(root, { recursive: true, force: true }))
    const network = new MemorySyncNetwork()
    const device = network.device()
    const sync = device.asSync()
    const scope = kind === 'account' ? OWNER : sync.joinProject('p', OWNER, new Uint8Array(32))
    const open = sync.openDocument.bind(sync)
    let failures = 2
    let handles = 0
    sync.openDocument = async (owner, name) => {
      if (owner === scope && name === 'sessions/live' && failures > 0) {
        failures--
        throw new Error('the store is busy')
      }
      const handle = await open(owner, name)
      handles++
      return { ...handle, close: () => { handles-- } }
    }
    const home = new MemoryPersistence()
    home.start(ID, Date.now(), 3, kind === 'account' ? {} : { project: 'p' })
    const ctx = new Context()
    ctx.provide('sync', sync)
    ctx.provide('sessionPersistence', home as never)
    const spy = vi.spyOn(ctx.logger, 'warn').mockImplementation(() => undefined)
    const fiber = ctx.plugin(SessionSync, { ...tuning, publishMs: 250, scanMs: 250, inputGraceMs: 100, publishedRoutes: [], waitingErasuresFile: join(root, 'waiting.json') })
    await fiber
    ctx.emit(kind === 'account' ? 'sync/status' : 'sync/project-status', scope)
    await vi.waitFor(() => { expect(network.streams.get(network.key(scope, `sessions/${ID}`))).toBeDefined() }, { timeout: 3_000 })
    expect(failures).toBe(0)
    expect(ctx.sessionHandoff.shared(OWNER, ID)).toBe(true)
    await fiber.dispose()
    expect(handles).toBe(0)
    spy.mockRestore()
  })
})
