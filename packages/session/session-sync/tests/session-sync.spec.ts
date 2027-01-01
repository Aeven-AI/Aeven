/**
 * Conversation history across two devices of one account: each session is published by the device that
 * created it and imported elsewhere event for event; old sessions stay home; imported sessions are not
 * published again; gaps, offline reads, and persistence failures are reported rather than imported.
 */
import { brotliCompressSync, brotliDecompressSync } from 'node:zlib'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionEvent, SessionId } from '@aeven/session'
import { MemorySyncNetwork, type MemorySyncDevice } from '../../../sync/sync/tests/memory.ts'
import SessionSync from '../src/index.ts'
import { SessionMirror, type SessionFilingRequest, type SessionSyncTuning } from '../src/mirror.ts'
import { MemoryAttachments } from './attachments.ts'
import { MemoryPersistence } from './persistence.ts'

const OWNER = 'owner-1'
const DAY = 86_400_000

const tuning: SessionSyncTuning = {
  publishConcurrency: 4, compressionQuality: 4,
  publishMs: 20, scanMs: 20, batchBytes: 2_000, backfillDays: 30, liveMs: 5, tailEvents: 2_000, pauseMs: 0, outboxLimit: 1000,
  publishTimeoutMs: 120_000,
  runnerLease: { ttlMs: 30_000, renewMs: 10_000 },
  inputGraceMs: 100, remoteFallbackMs: 300, presenceWindowMs: 150_000, inputExpiryMs: 1_000,
  attachmentWaitMs: 1_000, attachmentRetryMs: 10, attachmentRequestTtlMs: 60_000,
  importConcurrency: 4,
  withdrawErasures: [],
}
const mirrors: SessionMirror[] = []
afterEach(async () => { await Promise.all(mirrors.splice(0).map(mirror => mirror.dispose())) })

function mirror(device: MemorySyncDevice, persistence: MemoryPersistence, warn = vi.fn()): { mirror: SessionMirror; warn: typeof warn } {
  const created = new SessionMirror(OWNER, device.asSync(), persistence as never, tuning, warn)
  mirrors.push(created)
  return { mirror: created, warn }
}

/** A device on which reading one conversation's stream takes until `release` is called. */
function slowToOpen(network: MemorySyncNetwork, id: string): { device: ReturnType<MemorySyncDevice['asSync']>; release: () => void } {
  const device = network.device().asSync()
  const read = device.readStream.bind(device)
  let release!: () => void
  const released = new Promise<void>((resolve) => { release = resolve })
  vi.spyOn(device, 'readStream').mockImplementation(async (...args) => {
    if (args[1] === `sessions/${id}`) await released
    return read(...args)
  })
  return { device, release }
}

const count = (persistence: MemoryPersistence, id: string): number => persistence.logs.get(id)?.events.length ?? 0

describe('session mirror', () => {
  it('shares one listing between the interval scans of every account, and lists anew for any other publication', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'Date'] })
    try {
      const network = new MemorySyncNetwork()
      const home = new MemoryPersistence()
      home.start('alice-chat', Date.now(), 2, { owner: 'alice' })
      home.start('bob-chat', Date.now(), 2, { owner: 'bob' })
      const slow = { ...tuning, scanMs: 60_000 }
      const alice = new SessionMirror('alice', network.device().asSync(), home as never, slow, vi.fn())
      const bob = new SessionMirror('bob', network.device().asSync(), home as never, slow, vi.fn())
      mirrors.push(alice, bob)
      type Passes = { publishing: Promise<void> | undefined }
      const settled = async (mirror: SessionMirror): Promise<void> => { await (mirror as unknown as Passes).publishing }
      await alice.start()
      await settled(alice)
      await vi.advanceTimersByTimeAsync(30_000)
      // Bob's mirror starts half an interval later, so its scans fall between Alice's.
      await bob.start()
      await settled(bob)
      const listing = vi.spyOn(home, 'listSnapshots')
      await vi.advanceTimersByTimeAsync(30_000)
      await settled(alice)
      await vi.advanceTimersByTimeAsync(30_000)
      await settled(bob)
      // Alice's scan reads the listing Bob's start began half an interval before; Bob's scan, a whole interval after
      // that listing, lists anew.
      expect(listing).toHaveBeenCalledTimes(1)
      await alice.publish()
      expect(listing).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps initialization-only drafts local until they contain a message', async () => {
    const network = new MemorySyncNetwork()
    const home = new MemoryPersistence()
    home.start('blank', Date.now(), 1)
    home.logs.get('blank')!.events[0] = { type: 'sandbox/mode', seq: 0, time: 0, data: { mode: 'off' } } as never
    const a = mirror(network.device(), home).mirror
    await a.start()
    await a.publish()
    expect(a.catalog()).toEqual([])
    expect(network.streams.size).toBe(0)
    home.add('blank', 1)
    await a.publish()
    expect(network.streams.get('sessions/blank')).toBeDefined()
    expect(a.catalog().map(entry => entry.header.id)).toContain('blank')
    const batches = network.streams.get('sessions/blank')!.length
    home.add('blank', 1)
    home.logs.get('blank')!.events.at(-1)!.type = 'session/end-seed'
    await a.publish()
    expect(network.streams.get('sessions/blank')).toHaveLength(batches)
    home.add('blank', 1)
    await a.publish()
    expect(network.streams.get('sessions/blank')!.length).toBeGreaterThan(batches)
  })

  it('counts all discovered history before publication and leaves unchanged idle sessions alone', async () => {
    const network = new MemorySyncNetwork()
    const home = new MemoryPersistence()
    for (const id of ['one', 'two', 'three']) home.start(id, Date.now(), 2)
    let release!: () => void
    const blocked = new Promise<void>((resolve) => { release = resolve })
    const original = home.readFrom.bind(home)
    const read = vi.spyOn(home, 'readFrom').mockImplementation(async (id, from) => {
      await blocked
      return original(id, from)
    })
    const a = new SessionMirror(OWNER, network.device().asSync(), home as never,
      { ...tuning, publishMs: 60_000, scanMs: 60_000 }, vi.fn())
    mirrors.push(a)
    try {
      await a.start()
      await vi.waitFor(() => { expect(read).toHaveBeenCalledTimes(1) })
      expect(a.progress()).toEqual({ sessionsPending: 3, sessionsTotal: 3 })
    } finally {
      release()
    }
    await a.publish()
    expect(a.progress()).toEqual({ sessionsPending: 0, sessionsTotal: 3 })
    const published = [...network.streams].map(([name, batches]) => [name, batches.length])
    read.mockClear()
    await a.publish()
    await a.publish()
    expect(read).not.toHaveBeenCalled()
    expect([...network.streams].map(([name, batches]) => [name, batches.length])).toEqual(published)
    expect(a.progress()).toEqual({ sessionsPending: 0, sessionsTotal: 3 })
  })

  it('counts history downloads until they are stored and notifies progress listeners', async () => {
    const network = new MemorySyncNetwork()
    const homeA = new MemoryPersistence()
    homeA.start('recent', Date.now(), 2)
    homeA.start('older', Date.now() - 90 * DAY, 2)
    const a = mirror(network.device(), homeA).mirror
    await a.start()
    await a.publish()
    const device = network.device().asSync()
    const read = device.readStream.bind(device)
    let release!: () => void
    const blocked = new Promise<void>((resolve) => { release = resolve })
    const reads = vi.spyOn(device, 'readStream').mockImplementation(async (...args) => {
      await blocked
      return read(...args)
    })
    const changed = vi.fn()
    const homeB = new MemoryPersistence()
    const b = new SessionMirror(OWNER, device, homeB as never, tuning, vi.fn(),
      undefined, undefined, undefined, undefined, undefined, undefined, changed)
    mirrors.push(b)
    try {
      await b.start()
      await vi.waitFor(() => { expect(reads).toHaveBeenCalled() })
      expect(b.progress()).toEqual({ sessionsPending: 1, sessionsTotal: 1 })
      changed.mockClear()
    } finally {
      release()
    }
    await vi.waitFor(() => { expect(b.progress()).toEqual({ sessionsPending: 0, sessionsTotal: 1 }) })
    expect(count(homeB, 'recent')).toBe(2)
    expect(count(homeB, 'older')).toBe(0)
    expect(changed).toHaveBeenCalled()
    homeA.add('recent', 1)
    await a.publish()
    await vi.waitFor(() => { expect(count(homeB, 'recent')).toBe(3) })
    expect(b.progress()).toEqual({ sessionsPending: 0, sessionsTotal: 1 })
  })

  it('lists older conversation metadata before downloading bodies, and fetches one when opened', async () => {
    const network = new MemorySyncNetwork()
    const homeA = new MemoryPersistence()
    homeA.start('archived-history', Date.now() - 90 * DAY, 4)
    const a = mirror(network.device(), homeA).mirror
    const homeB = new MemoryPersistence()
    const b = mirror(network.device(), homeB).mirror
    await a.start()
    await b.start()
    await vi.waitFor(() => { expect(b.catalog().map(entry => entry.header.id)).toContain('archived-history') })
    expect(count(homeB, 'archived-history')).toBe(0)
    await b.fetch('archived-history' as never)
    expect(count(homeB, 'archived-history')).toBe(4)
    expect(homeB.logs.get('archived-history')!.events).toEqual(homeA.logs.get('archived-history')!.events)
  })

  it('opens a conversation whose background import waits for another one being opened', async () => {
    const network = new MemorySyncNetwork()
    const homeA = new MemoryPersistence()
    homeA.start('opened-first', Date.now() - 90 * DAY, 2)
    const a = mirror(network.device(), homeA).mirror
    const { device, release } = slowToOpen(network, 'opened-first')
    const homeB = new MemoryPersistence()
    const b = new SessionMirror(OWNER, device, homeB as never, tuning, vi.fn())
    mirrors.push(b)
    await a.start()
    await a.publish()
    await b.start()
    await vi.waitFor(() => { expect(b.catalog().map(entry => entry.header.id)).toContain('opened-first') })
    const first = b.fetch('opened-first' as never)
    try {
      const read = vi.spyOn(homeB, 'snapshot')
      homeA.start('opened-second', Date.now(), 3)
      await a.publish()
      // Its background import has begun, and waits for the conversation being opened.
      await vi.waitFor(() => { expect(read.mock.calls.map(([id]) => id)).toContain('opened-second') })
      await new Promise((resolve) => { setTimeout(resolve, 50) })
      expect(count(homeB, 'opened-second')).toBe(0)
      const opened = b.fetch('opened-second' as never).then(() => 'opened')
      expect(await Promise.race([opened, new Promise((resolve) => { setTimeout(() => { resolve('waits') }, 2_000) })])).toBe('opened')
      expect(count(homeB, 'opened-second')).toBe(3)
    } finally {
      release()
    }
    await first
    expect(count(homeB, 'opened-first')).toBe(2)
  })

  it('takes and ends a turn while another conversation is being opened', async () => {
    const network = new MemorySyncNetwork()
    const homeA = new MemoryPersistence()
    homeA.start('opening', Date.now() - 90 * DAY, 2)
    const a = mirror(network.device(), homeA).mirror
    const { device, release } = slowToOpen(network, 'opening')
    const homeB = new MemoryPersistence()
    homeB.start('answering', Date.now(), 3)
    const b = new SessionMirror(OWNER, device, homeB as never, tuning, vi.fn())
    mirrors.push(b)
    await a.start()
    await a.publish()
    await b.start()
    await b.publish()
    await vi.waitFor(() => { expect(b.catalog().map(entry => entry.header.id)).toContain('opening') })
    const opening = b.fetch('opening' as never)
    try {
      const turn = async (): Promise<string> => {
        expect(await b.claim('answering' as never)).toEqual({ claimed: true })
        await b.holdRunner('answering' as never, true)
        homeB.add('answering', 2)
        await b.holdRunner('answering' as never, false)
        return 'ended'
      }
      expect(await Promise.race([turn(), new Promise((resolve) => { setTimeout(() => { resolve('waits') }, 2_000) })])).toBe('ended')
    } finally {
      release()
    }
    await opening
    expect(count(homeB, 'opening')).toBe(2)
  })

  it('continues its claim when a turn reads the history between two parts of a change being published', async () => {
    const network = new MemorySyncNetwork()
    const homeA = new MemoryPersistence()
    homeA.start('parts', Date.now(), 3)
    const a = mirror(network.device(), homeA).mirror
    await a.start()
    await a.publish()
    const device = network.device().asSync()
    const homeB = new MemoryPersistence()
    const released = vi.fn(() => Promise.resolve())
    const b = new SessionMirror(OWNER, device, homeB as never, { ...tuning, publishMs: 60_000, scanMs: 60_000 }, vi.fn(),
      undefined, undefined, undefined, undefined, released)
    mirrors.push(b)
    await b.start()
    await vi.waitFor(() => { expect(count(homeB, 'parts')).toBe(3) })
    expect(await b.claim('parts' as never)).toEqual({ claimed: true })
    await b.endChange('parts' as never)
    // The turn's read of the history ends before the change is sent, and the change is sent before the turn goes on.
    const read = device.readStream.bind(device)
    let change: (() => Promise<void>) | undefined = async () => {
      homeB.add('parts', 2)
      await b.publish()
    }
    device.readStream = async (...args) => {
      const answer = await read(...args)
      const sending = change
      change = undefined
      await sending?.()
      return answer
    }
    expect(await b.claim('parts' as never)).toEqual({ claimed: true })
    expect(change).toBeUndefined()
    await b.holdRunner('parts' as never, true)
    homeB.add('parts', 2)
    await b.holdRunner('parts' as never, false)
    expect(released).not.toHaveBeenCalled()
    await vi.waitFor(() => { expect(count(homeA, 'parts')).toBe(7) })
    expect(homeA.logs.get('parts')!.events).toEqual(homeB.logs.get('parts')!.events)
    const claims = network.streams.get('sessions/parts')!
      .map(({ payload }) => (JSON.parse(brotliDecompressSync(payload).toString()) as { claim: string }).claim)
    expect(new Set(claims).size).toBe(2)
  })

  it('asks a change again that its agent stored while another device took the conversation over', async () => {
    const network = new MemorySyncNetwork()
    const homeA = new MemoryPersistence()
    homeA.start('overtaken', Date.now(), 3)
    const a = mirror(network.device(), homeA).mirror
    await a.start()
    await a.publish()
    const homeB = new MemoryPersistence()
    const selection = { provider: 'aeven', model: 'chosen' }
    const asked: unknown[] = []
    const b = new SessionMirror(OWNER, network.device().asSync(), homeB as never, { ...tuning, publishMs: 60_000, scanMs: 60_000 }, vi.fn(),
      undefined, undefined, (_id, input) => {
        asked.push(input)
        return Promise.resolve()
      }, undefined, () => {
        // Stopping the agent stores what it had not stored yet.
        homeB.add('overtaken', 1)
        Object.assign(homeB.logs.get('overtaken')!.events.at(-1)!, { type: 'model/selection', data: selection })
        return Promise.resolve()
      })
    mirrors.push(b)
    await b.start()
    await vi.waitFor(() => { expect(count(homeB, 'overtaken')).toBe(3) })
    expect(await b.claim('overtaken' as never)).toEqual({ claimed: true })
    await b.endChange('overtaken' as never)
    expect(await a.claim('overtaken' as never)).toEqual({ claimed: true })
    homeA.add('overtaken', 2)
    await a.publish()
    await a.endChange('overtaken' as never)
    await vi.waitFor(() => { expect(count(homeB, 'overtaken')).toBe(5) })
    await vi.waitFor(() => {
      expect(asked).toContainEqual(expect.objectContaining({ operation: 'select-model', request: expect.objectContaining(selection) as unknown }))
    })
  })

  it('takes the next turn at once while the finished turn\'s account publication is still running', async () => {
    const network = new MemorySyncNetwork()
    const home = new MemoryPersistence()
    home.start('next-turn', Date.now(), 3)
    const sync = network.device().asSync()
    // After the turn, the account's outbox takes long to publish and the lease cannot be renewed meanwhile, as on an
    // account that syncs much more than this conversation.
    let publishing = false
    let published!: () => void
    const publication = new Promise<void>((resolve) => { published = resolve })
    const slow = new Proxy(sync, {
      get(target, key) {
        if (key === 'synchronize') return () => publication
        if (key === 'acquireLease' && publishing) return () => Promise.reject(new Error('not connected to the relay'))
        const value = Reflect.get(target, key) as unknown
        return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value
      },
    })
    const lease = { ttlMs: 1_000, renewMs: 200 }
    const a = new SessionMirror(OWNER, slow, home as never, { ...tuning, runnerLease: lease }, vi.fn())
    mirrors.push(a)
    await a.start()
    expect(await a.claim('next-turn' as never)).toEqual({ claimed: true })
    await a.holdRunner('next-turn' as never, true)
    home.add('next-turn', 2)
    publishing = true
    const released = a.holdRunner('next-turn' as never, false)
    // The lease lapses while the publication runs, so the claim below cannot use the lease it still held.
    await new Promise((resolve) => { setTimeout(resolve, lease.ttlMs + 300) })
    const waited = new Promise<'waited'>((resolve) => { setTimeout(() => { resolve('waited') }, 1_000) })
    expect(await Promise.race([a.claim('next-turn' as never), waited])).toEqual({ claimed: true })
    await a.holdRunner('next-turn' as never, true)
    publishing = false
    published()
    await released
    // The release the first turn started gave nothing up: the session still runs here.
    home.add('next-turn', 1)
    await a.holdRunner('next-turn' as never, false)
    expect(await a.claim('next-turn' as never)).toEqual({ claimed: true })
  })

  it('stops reading a stream whose rest continues a diverged copy until the index changes, and counts it as synced', async () => {
    const network = new MemorySyncNetwork()
    const homeA = new MemoryPersistence()
    homeA.start('diverged', Date.now(), 3)
    const a = mirror(network.device(), homeA).mirror
    await a.start()
    await a.publish()
    await vi.waitFor(() => { expect(network.streams.get('sessions/diverged')?.length).toBe(1) })
    // A device that held a truncated copy claims at event 1 while the accepted head is 3: its first batch only repeats
    // events the history holds, and every later batch of the claim starts past its base, so the fold rejects them all.
    const event = (seq: number): SessionEvent => ({ type: 'user/message', seq, time: 1, data: { text: 'other' } } as unknown as SessionEvent)
    const batch = (claim: string, base: number, seqs: number[]): Uint8Array =>
      new Uint8Array(brotliCompressSync(Buffer.from(JSON.stringify({ first: seqs[0], claim, base, events: seqs.map(event) }))))
    const writer = network.device().asSync()
    await writer.appendStream(OWNER, 'sessions/diverged', batch('diverged-claim', 1, [1, 2]))
    await writer.appendStream(OWNER, 'sessions/diverged', batch('diverged-claim', 1, [3, 4, 5, 6]))
    const index = await writer.openDocument(OWNER, 'sessions/index')
    const sessions = index.doc.getMap<Record<string, unknown>>('sessions')
    sessions.set('diverged', { ...sessions.get('diverged'), next: 7 })

    const deviceB = network.device().asSync()
    const reads = vi.spyOn(deviceB, 'readStream')
    const homeB = new MemoryPersistence()
    const { mirror: b, warn } = (() => {
      const warned = vi.fn()
      const created = new SessionMirror(OWNER, deviceB, homeB as never, tuning, warned)
      mirrors.push(created)
      return { mirror: created, warn: warned }
    })()
    await b.start()
    await vi.waitFor(() => { expect(count(homeB, 'diverged')).toBe(3) })
    await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith(expect.stringMatching(/diverged stops at event 3.*up to 7/)) })
    expect(b.progress()).toEqual({ sessionsPending: 0, sessionsTotal: 1 })
    // Changes that advertise no new history, such as a title, read nothing more.
    const settled = reads.mock.calls.length
    for (let i = 0; i < 5; i++) sessions.set('diverged', { ...sessions.get('diverged'), title: `renamed ${String(i)}` })
    await new Promise((resolve) => { setTimeout(resolve, 200) })
    expect(reads.mock.calls.length).toBe(settled)
    // A new `next` reads the stream again from where the last read ended.
    await writer.appendStream(OWNER, 'sessions/diverged', batch('diverged-claim', 1, [7]))
    sessions.set('diverged', { ...sessions.get('diverged'), next: 8 })
    await vi.waitFor(() => { expect(reads.mock.calls.length).toBeGreaterThan(settled) })
    await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith(expect.stringMatching(/up to 8/)) })
    expect(reads.mock.calls.at(-1)?.[2]).toBeGreaterThan(0)
    expect(count(homeB, 'diverged')).toBe(3)
    index.close()
  })

  it('keeps a running turn on its runner, then hands the complete log to the other device and back', async () => {
    const network = new MemorySyncNetwork()
    const homeA = new MemoryPersistence()
    const homeB = new MemoryPersistence()
    homeA.start('handover', Date.now(), 3)
    const releases: string[] = []
    const a = new SessionMirror(
      OWNER, network.device().asSync(), homeA as never, tuning, vi.fn(), undefined, undefined, undefined, undefined,
      async (id) => { releases.push(id) },
    )
    const b = mirror(network.device(), homeB).mirror
    mirrors.push(a)
    await a.start()
    await b.start()
    await vi.waitFor(() => { expect(count(homeB, 'handover')).toBe(3) })
    expect(await a.claim('handover' as never)).toEqual({ claimed: true })
    await a.holdRunner('handover' as never, true)
    expect(await b.claim('handover' as never)).toEqual({ claimed: false })
    homeA.add('handover', 2)
    await a.publish()
    await a.holdRunner('handover' as never, false)
    expect(await b.claim('handover' as never)).toEqual({ claimed: true })
    expect(count(homeB, 'handover')).toBe(5)
    expect(homeB.logs.get('handover')!.header.replica).toBeUndefined()
    await b.holdRunner('handover' as never, true)
    homeB.add('handover', 2)
    await b.holdRunner('handover' as never, false)
    // The device that lost the session takes back its log as a copy once the other device's turn lands.
    await vi.waitFor(() => { expect(count(homeA, 'handover')).toBe(7) })
    expect(homeA.logs.get('handover')!.header.replica).toBe(true)
    expect(releases).toEqual(['handover'])
    expect(homeA.logs.get('handover')!.events).toEqual(homeB.logs.get('handover')!.events)
    expect(await a.claim('handover' as never)).toEqual({ claimed: true })
    expect(homeA.logs.get('handover')!.header.replica).toBeUndefined()
    // The lease, not the running flag, keeps a session on its device: one that stops renewing it, such as a device
    // that fell asleep, no longer runs the turn.
    network.leases.get('sessions/handover')!.expiresAt = 0
    expect(await b.claim('handover' as never)).toEqual({ claimed: true })
  })

  it('claims while the relay is unreachable, reports a gap in the stream, and serializes simultaneous claims on one device', async () => {
    const network = new MemorySyncNetwork()
    const homeA = new MemoryPersistence()
    const homeB = new MemoryPersistence()
    homeA.start('gapped', Date.now(), 3)
    const a = mirror(network.device(), homeA).mirror
    const deviceB = network.device()
    const { mirror: b, warn } = mirror(deviceB, homeB)
    await a.start()
    await b.start()
    await vi.waitFor(() => { expect(count(homeB, 'gapped')).toBe(3) })
    deviceB.setState('offline')
    // An unreachable relay leaves the lease unanswered, so the device claims the session and the fold settles it.
    expect(await b.claim('gapped' as never)).toEqual({ claimed: true })
    // Two more turns publish while this device cannot hear them, and the batch between them never arrives.
    homeA.add('gapped', 3)
    await vi.waitFor(() => { expect(network.streams.get('sessions/gapped')!.length).toBe(2) })
    homeA.add('gapped', 3)
    await vi.waitFor(() => { expect(network.streams.get('sessions/gapped')!.length).toBe(3) })
    const published = network.streams.get('sessions/gapped')!
    network.streams.set('sessions/gapped', [published[0]!, published[2]!])
    deviceB.setState('online')
    // The hole is reported, and the turn continues on the log this device holds.
    expect(await b.claim('gapped' as never)).toEqual({ claimed: true })
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/before a turn failed.*missing events 3–5/))
    expect(homeB.logs.get('gapped')!.header.replica).toBeUndefined()
    homeB.add('gapped', 1)
    expect(await Promise.all([b.claim('gapped' as never), b.claim('gapped' as never)])).toEqual([{ claimed: true }, { claimed: true }])
  })

  it('keeps the relay lease when two first claims on one device overlap', async () => {
    const network = new MemorySyncNetwork()
    const home = new MemoryPersistence()
    home.start('overlap', Date.now(), 2)
    const device = network.device()
    const a = mirror(device, home).mirror
    await a.start()
    // Two inputs arrive together while no claim stands: the second waits behind the first and finds its claim.
    expect(await Promise.all([a.claim('overlap' as never), a.claim('overlap' as never)])).toEqual([{ claimed: true }, { claimed: true }])
    expect(network.leases.get('sessions/overlap')?.holder).toBe(device.id)
    await a.holdRunner('overlap' as never, true)
    expect(network.leases.get('sessions/overlap')?.holder).toBe(device.id)
  })

  it('gives a new conversation back after its first turn when a publication ran before its first message was stored', async () => {
    const network = new MemorySyncNetwork()
    const home = new MemoryPersistence()
    home.start('fresh', Date.now(), 1)
    home.logs.get('fresh')!.events[0] = { type: 'sandbox/mode', seq: 0, time: 0, data: { mode: 'off' } } as never
    const device = network.device()
    const a = mirror(device, home).mirror
    const b = mirror(network.device(), new MemoryPersistence()).mirror
    await a.start()
    await b.start()
    expect(await a.claim('fresh' as never)).toEqual({ claimed: true })
    await a.holdRunner('fresh' as never, true)
    // The log holds initialization events only, which stay here; the turn that started keeps its lease.
    await a.publish()
    expect(network.leases.get('sessions/fresh')?.holder).toBe(device.id)
    home.add('fresh', 2)
    await a.holdRunner('fresh' as never, false)
    expect(network.leases.get('sessions/fresh')).toBeUndefined()
    await vi.waitFor(async () => { expect(await b.claim('fresh' as never)).toEqual({ claimed: true }) })
  })

  it('watches no turn of another device any more once it stops', async () => {
    const network = new MemorySyncNetwork()
    const homeB = new MemoryPersistence()
    homeB.start('elsewhere', Date.now(), 2)
    const a = mirror(network.device(), new MemoryPersistence()).mirror
    const b = mirror(network.device(), homeB).mirror
    await a.start()
    await b.start()
    expect(await b.claim('elsewhere' as never)).toEqual({ claimed: true })
    await b.holdRunner('elsewhere' as never, true)
    b.publishLive('elsewhere' as never, { step: 1 })
    const { lapses } = a as unknown as { lapses: Map<string, unknown> }
    await vi.waitFor(() => { expect(lapses.size).toBe(1) })
    const stopped = a.dispose()
    b.publishLive('elsewhere' as never, { step: 2 })
    await stopped
    expect(lapses.size).toBe(0)
  })

  describe('a turn that takes a conversation while a publication of it is under way', () => {
    /** A device that starts with one conversation and stops at the publication's first read of its log. */
    const publishing = async (change: (home: MemoryPersistence) => void) => {
      const network = new MemorySyncNetwork()
      const home = new MemoryPersistence()
      home.start('underway', Date.now(), 1)
      change(home)
      let release!: () => void
      const blocked = new Promise<void>((resolve) => { release = resolve })
      const read = home.readFrom.bind(home)
      const reads = vi.spyOn(home, 'readFrom').mockImplementationOnce(async (id, from) => {
        const suffix = await read(id, from)
        await blocked
        return suffix
      })
      const device = network.device()
      const a = mirror(device, home).mirror
      await a.start()
      await vi.waitFor(() => { expect(reads).toHaveBeenCalled() })
      expect(await a.claim('underway' as never)).toEqual({ claimed: true })
      await a.holdRunner('underway' as never, true)
      release()
      await a.publish()
      return { network, home, device, a }
    }

    it('keeps the lease the turn renews when the publication finds nothing to send', async () => {
      const { network, home, device, a } = await publishing((stored) => {
        stored.logs.get('underway')!.events[0] = { type: 'sandbox/mode', seq: 0, time: 0, data: { mode: 'off' } } as never
      })
      expect(network.leases.get('sessions/underway')?.holder).toBe(device.id)
      home.add('underway', 2)
      await a.holdRunner('underway' as never, false)
      expect(network.leases.get('sessions/underway')).toBeUndefined()
    })

    it('sends every event once', async () => {
      const { network, home, a } = await publishing(() => {})
      home.add('underway', 2)
      await a.holdRunner('underway' as never, false)
      const sent = network.streams.get('sessions/underway')!.flatMap(({ payload }) =>
        (JSON.parse(brotliDecompressSync(payload).toString()) as { events: { seq: number }[] }).events.map(({ seq }) => seq))
      expect(sent).toEqual([0, 1, 2])
    })
  })

  it('asks a prompt again, marked as resent, when the turn that answered it never reached the account history', async () => {
    const network = new MemorySyncNetwork()
    const homeA = new MemoryPersistence()
    const homeB = new MemoryPersistence()
    homeA.start('split', Date.now(), 3)
    const delivered: Array<{ operation: string; request: unknown }> = []
    const collect = (_id: string, input: { operation: string; request: unknown }): Promise<void> => {
      delivered.push(input)
      return Promise.resolve()
    }
    const a = mirror(network.device(), homeA).mirror
    const deviceB = network.device()
    const b = new SessionMirror(OWNER, deviceB.asSync(), homeB as never, tuning, vi.fn(), undefined, undefined, collect)
    mirrors.push(b)
    await a.start()
    await b.start()
    await vi.waitFor(() => { expect(count(homeB, 'split')).toBe(3) })
    // B answers a prompt while it cannot reach the relay.
    deviceB.setState('offline')
    expect(await b.claim('split' as never)).toEqual({ claimed: true })
    await b.holdRunner('split' as never, true)
    const prompt = [{ type: 'text', text: 'the runbook is almost done' }]
    homeB.logs.get('split')!.events.push(
      { type: 'user/message', seq: 3, time: 0, data: { id: 'm-b', role: 'user', content: prompt, source: { kind: 'user', rpcId: 'r-b', clientTimeZone: 'Europe/Amsterdam', clientApp: 'ios' } } } as unknown as SessionEvent,
      { type: 'tool/call', seq: 4, time: 0, data: { name: 'bash' } } as unknown as SessionEvent,
      { type: 'assistant/message', seq: 5, time: 0, data: { text: 'noted' } } as unknown as SessionEvent,
    )
    homeB.logs.get('split')!.revision++
    // A runs its own turn at the same position, and the account history accepts it.
    expect(await a.claim('split' as never)).toEqual({ claimed: true })
    await a.holdRunner('split' as never, true)
    homeA.add('split', 2)
    await a.holdRunner('split' as never, false)
    deviceB.setState('online')
    await b.holdRunner('split' as never, false)
    await vi.waitFor(() => { expect(homeB.logs.get('split')!.events).toEqual(homeA.logs.get('split')!.events) })
    await vi.waitFor(() => { expect(delivered).toHaveLength(1) })
    expect(delivered[0]).toEqual({
      operation: 'prompt',
      request: { requestId: 'r-b', mode: 'queue', resent: true, content: prompt, ran: ['bash'], clientTimeZone: 'Europe/Amsterdam', clientApp: 'ios' },
      author: { device: deviceB.id, name: '' },
    })
  })

  it('asks the messages a diverged device still had queued, and not the ones its user deleted', async () => {
    const network = new MemorySyncNetwork()
    const homeA = new MemoryPersistence()
    const homeB = new MemoryPersistence()
    homeA.start('queued', Date.now(), 3)
    const delivered: Array<{ request: unknown }> = []
    const collect = (_id: string, input: { request: unknown }): Promise<void> => {
      delivered.push(input)
      return Promise.resolve()
    }
    const a = mirror(network.device(), homeA).mirror
    const deviceB = network.device()
    const b = new SessionMirror(OWNER, deviceB.asSync(), homeB as never, tuning, vi.fn(), undefined, undefined, collect)
    mirrors.push(b)
    await a.start()
    await b.start()
    await vi.waitFor(() => { expect(count(homeB, 'queued')).toBe(3) })
    deviceB.setState('offline')
    expect(await b.claim('queued' as never)).toEqual({ claimed: true })
    await b.holdRunner('queued' as never, true)
    const typed = (id: string): unknown => ({ id: `m-${id}`, role: 'user', content: [{ type: 'text', text: id }], source: { kind: 'user', rpcId: id } })
    const event = (type: string, seq: number, data: unknown): SessionEvent => ({ type, seq, time: 0, data } as unknown as SessionEvent)
    const splice = (seq: number, change: Record<string, unknown>): SessionEvent =>
      event('agent/inbox/spliced', seq, { target: 'next-turn', inserted: [], ...change })
    homeB.logs.get('queued')!.events.push(
      // One message ran a step, one still waits in the queue, and its user deleted a third.
      event('user/message', 3, typed('ran')),
      splice(4, { start: 0, inserted: [typed('waiting')] }),
      splice(5, { start: 1, inserted: [typed('deleted')] }),
      splice(6, { start: 1, removedCount: 1, outcome: 'canceled' }),
    )
    homeB.logs.get('queued')!.revision++
    expect(await a.claim('queued' as never)).toEqual({ claimed: true })
    await a.holdRunner('queued' as never, true)
    homeA.add('queued', 2)
    await a.holdRunner('queued' as never, false)
    deviceB.setState('online')
    await b.holdRunner('queued' as never, false)
    await vi.waitFor(() => { expect(homeB.logs.get('queued')!.events).toEqual(homeA.logs.get('queued')!.events) })
    await vi.waitFor(() => { expect(delivered.map(input => (input.request as { requestId: string }).requestId)).toEqual(['ran', 'waiting']) })
  })

  it('delivers input to one conversation, and Stop, while another input is still being applied', async () => {
    const network = new MemorySyncNetwork()
    const home = new MemoryPersistence()
    home.start('busy', Date.now(), 2)
    home.start('other', Date.now(), 2)
    const slow = Promise.withResolvers<undefined>()
    const started: string[] = []
    const deliver = (id: string, input: { operation: string }): Promise<undefined> => {
      started.push(`${id}:${input.operation}`)
      return input.operation === 'command' ? slow.promise : Promise.resolve(undefined)
    }
    const a = new SessionMirror(OWNER, network.device().asSync(), home as never, tuning, vi.fn(), undefined, undefined, deliver)
    mirrors.push(a)
    await a.start()
    expect(await a.claim('busy' as never)).toEqual({ claimed: true })
    await a.holdRunner('busy' as never, true)
    await a.forward('busy' as never, { operation: 'command', request: { line: '/compact' } })
    await vi.waitFor(() => { expect(started).toEqual(['busy:command']) })
    await a.forward('busy' as never, { operation: 'prompt', request: { requestId: 'r-next' } })
    await a.forward('busy' as never, { operation: 'cancel', request: {} })
    await a.forward('other' as never, { operation: 'prompt', request: { requestId: 'r-other' } })
    // Nothing waits behind the command: not Stop, not the next message, not the other conversation.
    await vi.waitFor(() => { expect([...started].sort()).toEqual(['busy:cancel', 'busy:command', 'busy:prompt', 'other:prompt']) })
    slow.resolve(undefined)
  })

  it('sorts a conversation\'s backlog of inputs once rather than again for every input it applies', async () => {
    const network = new MemorySyncNetwork()
    const home = new MemoryPersistence()
    home.start('backlog', Date.now(), 2)
    const first = Promise.withResolvers<undefined>()
    const delivered: string[] = []
    const deliver = (_id: string, input: { request: unknown }): Promise<undefined> => {
      delivered.push((input.request as { requestId: string }).requestId)
      return delivered.length === 1 ? first.promise : Promise.resolve(undefined)
    }
    const a = new SessionMirror(OWNER, network.device().asSync(), home as never, tuning, vi.fn(), undefined, undefined, deliver)
    mirrors.push(a)
    await a.start()
    expect(await a.claim('backlog' as never)).toEqual({ claimed: true })
    await a.holdRunner('backlog' as never, true)
    const sent = Array.from({ length: 150 }, (_, index) => `r-${String(index).padStart(3, '0')}`)
    await a.forward('backlog' as never, { operation: 'prompt', request: { requestId: sent[0] } })
    await vi.waitFor(() => { expect(delivered).toHaveLength(1) })
    for (const requestId of sent.slice(1)) await a.forward('backlog' as never, { operation: 'prompt', request: { requestId } })
    const compare = vi.spyOn(String.prototype, 'localeCompare')
    first.resolve(undefined)
    await vi.waitFor(() => { expect(delivered).toHaveLength(sent.length) })
    expect(delivered).toEqual(sent)
    // One sort of the backlog, not one per applied input.
    expect(compare.mock.calls.length).toBeLessThan(sent.length * 20)
    compare.mockRestore()
  })

  it('revisits the inbox on a timer only while an input waits in it', async () => {
    const network = new MemorySyncNetwork()
    const home = new MemoryPersistence()
    home.start('idle', Date.now(), 2)
    const held = Promise.withResolvers<undefined>()
    const a = new SessionMirror(OWNER, network.device().asSync(), home as never, tuning, vi.fn(), undefined, undefined, () => held.promise)
    mirrors.push(a)
    await a.start()
    const timer = (): unknown => (a as unknown as { inputTimer: unknown }).inputTimer
    expect(timer()).toBeUndefined()
    expect(await a.claim('idle' as never)).toEqual({ claimed: true })
    await a.forward('idle' as never, { operation: 'prompt', request: { requestId: 'r-1' } })
    expect(timer()).toBeDefined()
    held.resolve(undefined)
    await vi.waitFor(() => { expect(timer()).toBeUndefined() })
  })

  it('keeps a forwarded message until it is delivered, and tries a failed one again', async () => {
    const network = new MemorySyncNetwork()
    const home = new MemoryPersistence()
    home.start('retry', Date.now(), 2)
    const device = network.device()
    const waiting: number[] = []
    let attempts = 0
    const inbox = await device.asSync().openDocument(OWNER, 'sessions/inbox')
    const deliver = (): Promise<void> => {
      waiting.push(inbox.doc.getMap('inputs').size)
      return ++attempts === 1 ? Promise.reject(new Error('sign in again')) : Promise.resolve()
    }
    const a = new SessionMirror(
      OWNER, device.asSync(), home as never, { ...tuning, inputGraceMs: 100, inputExpiryMs: 300 }, vi.fn(), undefined, undefined, deliver,
    )
    mirrors.push(a)
    await a.start()
    await a.forward('retry' as never, { operation: 'prompt', request: { requestId: 'r-1' } })
    await vi.waitFor(() => { expect(attempts).toBe(2) }, { timeout: 5_000 })
    expect(waiting).toEqual([1, 1])
    await vi.waitFor(() => { expect(inbox.doc.getMap('inputs').size).toBe(0) })
    inbox.close()
  })

  it('forgets an input it could not apply once another device took it out of the inbox', async () => {
    const network = new MemorySyncNetwork()
    const home = new MemoryPersistence()
    home.start('taken', Date.now(), 2)
    const declining = vi.fn(() => Promise.reject(new Error('sign in again')))
    const a = new SessionMirror(
      OWNER, network.device().asSync(), home as never, { ...tuning, inputGraceMs: 50 }, vi.fn(), undefined, undefined, declining,
    )
    mirrors.push(a)
    await a.start()
    await a.forward('taken' as never, { operation: 'prompt', request: { requestId: 'r-1' } })
    await vi.waitFor(() => { expect(declining).toHaveBeenCalled() })
    const noted = a as unknown as { declined: Map<string, unknown> }
    expect(noted.declined.size).toBe(1)
    // Another device applies it and removes it from the account's inbox.
    const inbox = (await network.device().asSync().openDocument(OWNER, 'sessions/inbox')).doc.getMap('inputs')
    for (const key of [...inbox.keys()]) inbox.delete(key)
    await vi.waitFor(() => { expect(noted.declined.size).toBe(0) })
  })

  it('does not wait for a chosen device that is known to be away', async () => {
    const network = new MemorySyncNetwork()
    const home = new MemoryPersistence()
    home.start('away', Date.now(), 2)
    const device = network.device()
    const delivered: string[] = []
    const deliver = (_id: string, input: { request: unknown }): Promise<undefined> => {
      delivered.push((input.request as { requestId: string }).requestId)
      return Promise.resolve(undefined)
    }
    // The wait for a present device is far longer than this test.
    const a = new SessionMirror(
      OWNER, device.asSync(), home as never, { ...tuning, remoteFallbackMs: 60_000 }, vi.fn(), undefined, undefined, deliver,
    )
    mirrors.push(a)
    await a.start()
    const names = await device.asSync().openDocument(OWNER, 'devices')
    names.doc.getMap('names').set('shut-down', { name: 'laptop', seenAt: Date.now(), offline: true })
    names.doc.getMap('names').set('asleep', { name: 'desktop', seenAt: Date.now() - 2 * tuning.presenceWindowMs })
    names.doc.getMap('names').set('present', { name: 'mini', seenAt: Date.now() })
    const inbox = await device.asSync().openDocument(OWNER, 'sessions/inbox')
    const typedFor = (to: string): void => {
      inbox.doc.getMap('inputs').set(`${String(Date.now())}:${to}`, {
        session: 'away', input: { operation: 'prompt', request: { requestId: to } }, from: device.id, to, at: Date.now(),
      })
    }
    for (const to of ['present', 'shut-down', 'asleep']) typedFor(to)
    // Any input of this device runs the pass that reads the inbox.
    await a.forward('away' as never, { operation: 'prompt', request: { requestId: 'own' } })
    await vi.waitFor(() => { expect([...delivered].sort()).toEqual(['asleep', 'own', 'shut-down']) })
    names.close()
    inbox.close()
  })

  it('stops reading as running elsewhere once the running device quits or marks itself offline', async () => {
    const network = new MemorySyncNetwork()
    const homeA = new MemoryPersistence()
    homeA.start('quit', Date.now(), 2)
    const deviceA = network.device()
    const a = new SessionMirror(OWNER, deviceA.asSync(), homeA as never, tuning, vi.fn())
    const b = mirror(network.device(), new MemoryPersistence()).mirror
    await a.start()
    await b.start()
    expect(await a.claim('quit' as never)).toEqual({ claimed: true })
    await a.holdRunner('quit' as never, true)
    a.publishLive('quit' as never, { running: true })
    await vi.waitFor(() => { expect(b.runnerOf('quit' as never)).toBeDefined() })
    const names = await deviceA.asSync().openDocument(OWNER, 'devices')
    names.doc.getMap('names').set(deviceA.id, { name: 'laptop', offline: true })
    await vi.waitFor(() => { expect(b.runnerOf('quit' as never)).toBeUndefined() })
    names.doc.getMap('names').set(deviceA.id, { name: 'laptop' })
    await vi.waitFor(() => { expect(b.runnerOf('quit' as never)).toBeDefined() })
    await a.dispose()
    await vi.waitFor(() => { expect(b.runnerOf('quit' as never)).toBeUndefined() })
    expect(await b.claim('quit' as never)).toEqual({ claimed: true })
    names.close()
  })

  it('hands a running turn back before sleep and takes it again on waking, unless another device has it', async () => {
    const network = new MemorySyncNetwork()
    const home = new MemoryPersistence()
    home.start('sleep', Date.now(), 2)
    const deviceA = network.device()
    const released: string[] = []
    const a = new SessionMirror(
      OWNER, deviceA.asSync(), home as never, { ...tuning, runnerLease: { ttlMs: 30_000, renewMs: 100 } }, vi.fn(),
      undefined, undefined, undefined, undefined, async (id) => { released.push(id) },
    )
    mirrors.push(a)
    const b = mirror(network.device(), new MemoryPersistence()).mirror
    await a.start()
    await b.start()
    expect(await a.claim('sleep' as never)).toEqual({ claimed: true })
    await a.holdRunner('sleep' as never, true)
    a.publishLive('sleep' as never, { running: true })
    await vi.waitFor(() => { expect(b.runnerOf('sleep' as never)).toBeDefined() })
    a.suspend()
    await vi.waitFor(() => { expect(b.runnerOf('sleep' as never)).toBeUndefined() })
    await vi.waitFor(() => { expect(network.leases.get('sessions/sleep')?.holder).not.toBe(deviceA.id) })
    a.resume()
    await vi.waitFor(() => { expect(network.leases.get('sessions/sleep')?.holder).toBe(deviceA.id) })
    await vi.waitFor(() => { expect(b.runnerOf('sleep' as never)).toBeDefined() })
    expect(released).toEqual([])
    // Another device takes the conversation during the next sleep.
    a.suspend()
    await vi.waitFor(() => { expect(network.leases.get('sessions/sleep')?.holder).not.toBe(deviceA.id) })
    await vi.waitFor(async () => { expect(await b.claim('sleep' as never)).toEqual({ claimed: true }) })
    a.resume()
    await vi.waitFor(() => { expect(released).toEqual(['sleep']) })
  })

  it('asks an edit made on a diverged device again as that edit, and not what the edit had replaced', async () => {
    const network = new MemorySyncNetwork()
    const homeA = new MemoryPersistence()
    const homeB = new MemoryPersistence()
    const typed = (id: string): unknown => ({ id: `m-${id}`, role: 'user', content: [{ type: 'text', text: id }], source: { kind: 'user', rpcId: id } })
    const event = (type: string, seq: number, data: unknown): SessionEvent => ({ type, seq, time: 0, data } as unknown as SessionEvent)
    homeA.start('edited', Date.now(), 0)
    homeA.logs.get('edited')!.events.push(event('user/message', 0, typed('original')))
    homeA.add('edited', 1)
    const delivered: unknown[] = []
    const a = mirror(network.device(), homeA).mirror
    const deviceB = network.device()
    const b = new SessionMirror(
      OWNER, deviceB.asSync(), homeB as never, tuning, vi.fn(), undefined, undefined,
      (_id, input) => { delivered.push(input); return Promise.resolve() },
    )
    mirrors.push(b)
    await a.start()
    await b.start()
    await vi.waitFor(() => { expect(count(homeB, 'edited')).toBe(2) })
    deviceB.setState('offline')
    expect(await b.claim('edited' as never)).toEqual({ claimed: true })
    await b.holdRunner('edited' as never, true)
    homeB.logs.get('edited')!.events.push(
      // A prompt, its own edit, and then an edit of the shared first message.
      event('user/message', 2, typed('first try')),
      event('session/rewind', 3, { seq: 2 }),
      event('user/message', 4, typed('second try')),
      event('session/rewind', 5, { seq: 0 }),
      event('user/message', 6, { ...typed('rewritten') as object, source: { kind: 'user', rpcId: 'rewritten', clientApp: 'ios' } }),
    )
    homeB.logs.get('edited')!.revision++
    expect(await a.claim('edited' as never)).toEqual({ claimed: true })
    await a.holdRunner('edited' as never, true)
    homeA.add('edited', 2)
    await a.holdRunner('edited' as never, false)
    deviceB.setState('online')
    await b.holdRunner('edited' as never, false)
    await vi.waitFor(() => {
      expect(delivered).toEqual([{
        operation: 'edit',
        request: { requestId: 'rewritten', messageSeq: 0, original: 'm-original', text: 'rewritten', seen: ['m-original'], clientApp: 'ios' },
        author: { device: deviceB.id, name: '' },
      }])
    })
  })

  it('shows a waiting message with its sender on every device, until a device applies it', async () => {
    const network = new MemorySyncNetwork()
    const home = new MemoryPersistence()
    home.start('shared', Date.now(), 2)
    const deviceA = network.device()
    const deviceB = network.device()
    const changed: string[] = []
    const admit = Promise.withResolvers<undefined>()
    const authors: unknown[] = []
    const a = new SessionMirror(
      OWNER, deviceA.asSync(), home as never, tuning, vi.fn(), undefined, undefined,
      (_id, input) => { authors.push(input.author); return admit.promise },
    )
    const b = new SessionMirror(
      OWNER, deviceB.asSync(), new MemoryPersistence() as never, tuning, vi.fn(), undefined, undefined, undefined,
      undefined, undefined, undefined, undefined, undefined, (id) => { changed.push(id) },
    )
    mirrors.push(a, b)
    await a.start()
    await b.start()
    const names = await deviceA.asSync().openDocument(OWNER, 'devices')
    names.doc.getMap('names').set(deviceB.id, { name: 'phone' })
    const content = [{ type: 'text', text: 'from the phone' }]
    await b.forward('shared' as never, { operation: 'prompt', request: { requestId: 'r-phone', content } })
    await b.forward('shared' as never, { operation: 'rename', request: { title: 'not a message' } })
    const waiting = [{ sessionId: 'shared', requestId: 'r-phone', content, author: { device: deviceB.id, name: 'phone' } }]
    await vi.waitFor(() => { expect(a.pendingInputs('shared' as never)).toMatchObject(waiting) })
    expect(b.pendingInputs()).toMatchObject(waiting)
    expect(b.pendingInputs('other' as never)).toEqual([])
    await vi.waitFor(() => { expect(authors).toEqual([{ device: deviceB.id, name: 'phone' }]) })
    // While the other device applies it, the sender reads it as taken; the device applying it does not.
    await vi.waitFor(() => { expect(b.pendingInputs()).toMatchObject([{ requestId: 'r-phone', taken: true }]) })
    expect(a.pendingInputs('shared' as never)[0]?.taken).toBeUndefined()
    changed.length = 0
    admit.resolve(undefined)
    await vi.waitFor(() => { expect(b.pendingInputs()).toEqual([]) })
    // The sender hears that the message left the queue.
    expect(changed).toContain('shared')
    names.close()
  })

  it('shows and applies an input an older build queued, which names no more than its sending device', async () => {
    const network = new MemorySyncNetwork()
    const home = new MemoryPersistence()
    home.start('older', Date.now(), 2)
    const device = network.device()
    const delivered: string[] = []
    const admit = Promise.withResolvers<undefined>()
    const a = new SessionMirror(
      OWNER, device.asSync(), home as never, tuning, vi.fn(), undefined, undefined,
      (_id, input) => { delivered.push(input.operation); return admit.promise },
    )
    mirrors.push(a)
    await a.start()
    const inbox = await device.asSync().openDocument(OWNER, 'sessions/inbox')
    inbox.doc.getMap('inputs').set('0000000000000001:old', {
      session: 'older', from: device.id, at: 1,
      input: { operation: 'prompt', request: { requestId: 'r-old', content: [{ type: 'text', text: 'hi' }] } },
    })
    expect(a.pendingInputs('older' as never)).toMatchObject([{ requestId: 'r-old', author: { device: device.id, name: '' } }])
    // Any input of this device runs the pass that reads the inbox.
    await a.forward('older' as never, { operation: 'rename', request: { title: 't' } })
    await vi.waitFor(() => { expect(delivered).toContain('prompt') })
    admit.resolve(undefined)
    await vi.waitFor(() => { expect(inbox.doc.getMap('inputs').size).toBe(0) })
    inbox.close()
  })

  it('applies a move once the turn ends when the device running it does not apply moves', async () => {
    const network = new MemorySyncNetwork()
    const home = new MemoryPersistence()
    home.start('old-runner', Date.now(), 2)
    const deviceA = network.device()
    const deviceB = network.device()
    // No delivery: like a build that does not know a move, the running device leaves it in the inbox.
    const a = new SessionMirror(OWNER, deviceA.asSync(), home as never, tuning, vi.fn())
    const b = new SessionMirror(
      OWNER, deviceB.asSync(), new MemoryPersistence() as never, tuning, vi.fn(), undefined, undefined, () => Promise.resolve(),
    )
    mirrors.push(a, b)
    await a.start()
    await b.start()
    const names = await deviceA.asSync().openDocument(OWNER, 'devices')
    names.doc.getMap('names').set(deviceA.id, { name: 'laptop', seenAt: Date.now() })
    names.doc.getMap('names').set(deviceB.id, { name: 'desktop', seenAt: Date.now() })
    const index = await deviceB.asSync().openDocument(OWNER, 'sessions/index')
    const writer = (): string | undefined => index.doc.getMap<{ writer?: string }>('sessions').get('old-runner')?.writer
    await a.publish()
    await vi.waitFor(() => { expect(b.shared('old-runner' as never)).toBe(true) })
    expect(await a.claim('old-runner' as never)).toEqual({ claimed: true })
    await a.holdRunner('old-runner' as never, true)
    a.publishLive('old-runner' as never, { running: true })
    await vi.waitFor(() => { expect(b.runnerOf('old-runner' as never)).toBeDefined() })
    await b.moveTo('old-runner' as never, deviceB.id)
    home.logs.get('old-runner')!.events.push({ type: 'turn/start', seq: 2, time: 0, data: { turn: 1 } } as unknown as SessionEvent)
    home.logs.get('old-runner')!.revision++
    a.publishLive('old-runner' as never, undefined)
    await a.holdRunner('old-runner' as never, false)
    await vi.waitFor(() => { expect(writer()).toBe(deviceB.id) }, { timeout: 3_000 })
    names.close()
    index.close()
  })

  it('applies a move made while a turn runs once the turn ends, rather than refusing or losing it', async () => {
    const network = new MemorySyncNetwork()
    const home = new MemoryPersistence()
    home.start('move', Date.now(), 2)
    const deviceA = network.device()
    const deviceB = network.device()
    const none = (): Promise<undefined> => Promise.resolve(undefined)
    const a = new SessionMirror(OWNER, deviceA.asSync(), home as never, tuning, vi.fn(), undefined, undefined, none)
    const b = new SessionMirror(OWNER, deviceB.asSync(), new MemoryPersistence() as never, tuning, vi.fn(), undefined, undefined, none)
    mirrors.push(a, b)
    await a.start()
    await b.start()
    const names = await deviceA.asSync().openDocument(OWNER, 'devices')
    names.doc.getMap('names').set(deviceA.id, { name: 'laptop', seenAt: Date.now() })
    names.doc.getMap('names').set(deviceB.id, { name: 'desktop', seenAt: Date.now() })
    await a.publish()
    await vi.waitFor(() => { expect(b.shared('move' as never)).toBe(true) })
    expect(await a.claim('move' as never)).toEqual({ claimed: true })
    await a.holdRunner('move' as never, true)
    a.publishLive('move' as never, { running: true })
    await vi.waitFor(() => { expect(b.runnerOf('move' as never)).toBeDefined() })
    // Asked from the other device and from the running one: neither is refused.
    await b.moveTo('move' as never, deviceB.id)
    await a.moveTo('move' as never, deviceB.id)
    home.logs.get('move')!.events.push({ type: 'turn/start', seq: 2, time: 0, data: { turn: 1 } } as unknown as SessionEvent)
    home.logs.get('move')!.revision++
    a.publishLive('move' as never, undefined)
    await a.holdRunner('move' as never, false)
    const index = await deviceA.asSync().openDocument(OWNER, 'sessions/index')
    await vi.waitFor(() => {
      expect(index.doc.getMap<{ writer?: string }>('sessions').get('move')?.writer).toBe(deviceB.id)
    })
    names.close()
    index.close()
  })

  it('applies a move asked during another device\'s turn with the pinning the asking device decided', async () => {
    const network = new MemorySyncNetwork()
    const home = new MemoryPersistence()
    home.start('pin', Date.now(), 2)
    const deviceA = network.device()
    const deviceB = network.device()
    const none = (): Promise<undefined> => Promise.resolve(undefined)
    const a = new SessionMirror(OWNER, deviceA.asSync(), home as never, tuning, vi.fn(), undefined, undefined, none)
    const b = new SessionMirror(OWNER, deviceB.asSync(), new MemoryPersistence() as never, tuning, vi.fn(), undefined, undefined, none)
    mirrors.push(a)
    await a.start()
    await b.start()
    const names = await deviceA.asSync().openDocument(OWNER, 'devices')
    names.doc.getMap('names').set(deviceA.id, { name: 'laptop', seenAt: Date.now() })
    names.doc.getMap('names').set(deviceB.id, { name: 'desktop', seenAt: Date.now() })
    await a.publish()
    await vi.waitFor(() => { expect(b.shared('pin' as never)).toBe(true) })
    expect(await a.claim('pin' as never)).toEqual({ claimed: true })
    await a.holdRunner('pin' as never, true)
    a.publishLive('pin' as never, { running: true })
    await vi.waitFor(() => { expect(b.runnerOf('pin' as never)).toBeDefined() })
    // The desktop takes the conversation back to itself, which leaves it unpinned, and goes away before the turn ends:
    // the device that ran the turn applies the move.
    await b.moveTo('pin' as never, deviceB.id)
    await b.dispose()
    home.logs.get('pin')!.events.push({ type: 'turn/start', seq: 2, time: 0, data: { turn: 1 } } as unknown as SessionEvent)
    home.logs.get('pin')!.revision++
    a.publishLive('pin' as never, undefined)
    await a.holdRunner('pin' as never, false)
    const index = await deviceA.asSync().openDocument(OWNER, 'sessions/index')
    const entry = (): { writer?: string; pinned?: boolean } | undefined => index.doc.getMap<{ writer?: string; pinned?: boolean }>('sessions').get('pin')
    await vi.waitFor(() => { expect(entry()?.writer).toBe(deviceB.id) })
    expect(entry()?.pinned).toBeUndefined()
    names.close()
    index.close()
  })

  it('tries a failed rename again, but neither a command nor an edit', async () => {
    const network = new MemorySyncNetwork()
    const home = new MemoryPersistence()
    home.start('again', Date.now(), 2)
    const calls: string[] = []
    const requests = new Map<string, unknown[]>()
    const deliver = (_id: string, input: { operation: string; request: unknown }): Promise<undefined> => {
      calls.push(input.operation)
      requests.set(input.operation, [...requests.get(input.operation) ?? [], input.request])
      // The command fails after it started to run, which means it may have had effects.
      if (input.operation === 'command') (input as { started?: () => void }).started?.()
      return calls.filter(call => call === input.operation).length === 1 ? Promise.reject(new Error('offline')) : Promise.resolve(undefined)
    }
    const a = new SessionMirror(
      OWNER, network.device().asSync(), home as never, { ...tuning, inputGraceMs: 100, inputExpiryMs: 200 }, vi.fn(),
      undefined, undefined, deliver,
    )
    mirrors.push(a)
    await a.start()
    await a.forward('again' as never, { operation: 'command', request: {} })
    await a.forward('again' as never, { operation: 'edit', request: { requestId: 'r-e', text: 'reworded' } })
    await a.forward('again' as never, { operation: 'rename', request: { title: 'Runbook' } })
    await vi.waitFor(() => { expect(calls.filter(call => call === 'rename')).toHaveLength(2) }, { timeout: 5_000 })
    expect(calls.filter(call => call === 'command')).toHaveLength(1)
    expect(calls.filter(call => call === 'edit')).toHaveLength(1)
    // The device the edit came from is told what was not applied.
    // So is a command that failed after it started. Each is reported once and kept until seen.
    await vi.waitFor(() => { expect(a.inputFailures().map(failure => failure.reason).sort()).toEqual(['command', 'edit']) })
    expect(a.inputFailures().find(failure => failure.reason === 'edit')).toMatchObject({ sessionId: 'again', text: 'reworded' })
    for (const failure of a.inputFailures()) a.dismissInputFailure(failure.id)
    expect(a.inputFailures()).toEqual([])
    // A setting tried again says it is late.
    expect(requests.get('rename')).toEqual([{ title: 'Runbook' }, { title: 'Runbook', late: true }])
  })

  it('leaves an input another device is applying, and applies only the newest waiting rename', async () => {
    const network = new MemorySyncNetwork()
    const home = new MemoryPersistence()
    home.start('taken', Date.now(), 2)
    const device = network.device()
    const applied: unknown[] = []
    const slow = Promise.withResolvers<undefined>()
    const a = new SessionMirror(
      OWNER, device.asSync(), home as never, { ...tuning, inputExpiryMs: 300 }, vi.fn(), undefined, undefined,
      (_id, input) => {
        applied.push((input.request as { title?: string }).title ?? input.operation)
        return input.operation === 'prompt' ? slow.promise : Promise.resolve()
      },
    )
    mirrors.push(a)
    await a.start()
    const inbox = await device.asSync().openDocument(OWNER, 'sessions/inbox')
    const inputs = inbox.doc.getMap<{ taken?: { device: string; at: number } }>('inputs')
    await a.forward('taken' as never, { operation: 'prompt', request: { requestId: 'r-slow' } })
    // While it is applied the entry stays queued and says which device has it, past the time a mark stays fresh.
    await vi.waitFor(() => { expect([...inputs.values()].map(entry => entry.taken?.device)).toEqual([device.id]) })
    await new Promise((resolve) => { setTimeout(resolve, 500) })
    expect(Date.now() - [...inputs.values()][0]!.taken!.at).toBeLessThan(300)
    // Both renames wait behind the message; only the newest is applied.
    await a.forward('taken' as never, { operation: 'rename', request: { title: 'old' } })
    await a.forward('taken' as never, { operation: 'rename', request: { title: 'new' } })
    slow.resolve(undefined)
    await vi.waitFor(() => { expect(applied).toEqual(['prompt', 'new']) })
    await vi.waitFor(() => { expect(inputs.size).toBe(0) })
    // An entry another device took is left to it while its mark is fresh.
    inputs.set(`${String(Date.now())}:theirs`, {
      session: 'taken', input: { operation: 'prompt', request: { requestId: 'r-theirs' } }, from: device.id, at: Date.now(),
      taken: { device: 'other-device', at: Date.now() },
    } as never)
    await a.forward('taken' as never, { operation: 'rename', request: { title: 'later' } })
    await vi.waitFor(() => { expect(applied).toEqual(['prompt', 'new', 'later']) })
    expect([...inputs.keys()].filter(key => key.endsWith(':theirs'))).toHaveLength(1)
    inbox.close()
  })

  it('keeps a message a device tried and could not apply, past the time one nobody took is dropped', async () => {
    const network = new MemorySyncNetwork()
    const home = new MemoryPersistence()
    home.start('tried', Date.now(), 2)
    const device = network.device()
    let attempts = 0
    const a = new SessionMirror(
      OWNER, device.asSync(), home as never, { ...tuning, inputGraceMs: 100, inputExpiryMs: 300 }, vi.fn(), undefined, undefined,
      () => { attempts++; return Promise.reject(new Error('offline')) },
    )
    mirrors.push(a)
    await a.start()
    const inbox = await device.asSync().openDocument(OWNER, 'sessions/inbox')
    // An account never signed in to Aeven Web: an input for one desktop that nobody takes is dropped after a while.
    const queued = (key: string, extra: Record<string, unknown>): void => {
      inbox.doc.getMap('inputs').set(`${key}:x`, {
        session: 'tried', input: { operation: 'prompt', request: { requestId: key } }, from: 'other-device', to: 'other-device',
        at: Date.now() - 10_000, ...extra,
      })
    }
    queued('0000000000000001', {})
    queued('0000000000000002', { tried: true })
    // Typed on this device for a desktop that never took it: dropped from the queue, shown here as not sent.
    inbox.doc.getMap('inputs').set('0000000000000003:x', {
      session: 'tried', input: { operation: 'prompt', request: { requestId: 'r-3', content: [{ type: 'text', text: 'unsent words' }] } },
      from: device.id, to: 'other-device', at: Date.now() - 10_000,
    })
    await a.forward('tried' as never, { operation: 'prompt', request: { requestId: 'own' } })
    await vi.waitFor(() => { expect(attempts).toBeGreaterThan(1) }, { timeout: 5_000 })
    const keys = (): string[] => [...inbox.doc.getMap('inputs').keys()]
    expect(keys()).toContain('0000000000000002:x')
    expect(keys()).not.toContain('0000000000000001:x')
    await vi.waitFor(() => { expect(a.inputFailures()).toMatchObject([{ reason: 'unsent', text: 'unsent words' }]) })
    inbox.close()
  })

  it('asks a prompt again when the history moved on before this device published anything of its turn', async () => {
    const network = new MemorySyncNetwork()
    const homeA = new MemoryPersistence()
    const homeB = new MemoryPersistence()
    homeA.start('unsent', Date.now(), 3)
    const delivered: unknown[] = []
    const a = mirror(network.device(), homeA).mirror
    const deviceB = network.device()
    // B scans and publishes nothing on its own, so its turn has no record of a publication.
    const b = new SessionMirror(
      OWNER, deviceB.asSync(), homeB as never, { ...tuning, scanMs: 0, publishMs: 60_000 }, vi.fn(), undefined, undefined,
      (_id, input) => { delivered.push((input.request as { requestId: string }).requestId); return Promise.resolve() },
    )
    mirrors.push(b)
    await a.start()
    await b.start()
    await vi.waitFor(() => { expect(count(homeB, 'unsent')).toBe(3) })
    deviceB.setState('offline')
    expect(await b.claim('unsent' as never)).toEqual({ claimed: true })
    homeB.logs.get('unsent')!.events.push({
      type: 'user/message', seq: 3, time: 0,
      data: { id: 'm-u', content: [{ type: 'text', text: 'kept' }], source: { kind: 'user', rpcId: 'r-u' } },
    } as unknown as SessionEvent)
    homeB.logs.get('unsent')!.revision++
    expect(await a.claim('unsent' as never)).toEqual({ claimed: true })
    await a.holdRunner('unsent' as never, true)
    homeA.add('unsent', 2)
    await a.holdRunner('unsent' as never, false)
    deviceB.setState('online')
    await vi.waitFor(() => { expect(delivered).toEqual(['r-u']) }, { timeout: 3_000 })
  })

  it('applies a command again only when it failed before it started, keeping it queued until then', async () => {
    const network = new MemorySyncNetwork()
    const home = new MemoryPersistence()
    home.start('cmd', Date.now(), 2)
    const device = network.device()
    const queued: number[] = []
    let attempts = 0
    const inbox = await device.asSync().openDocument(OWNER, 'sessions/inbox')
    const a = new SessionMirror(
      OWNER, device.asSync(), home as never, { ...tuning, inputGraceMs: 100, inputExpiryMs: 300 }, vi.fn(), undefined, undefined,
      (_id, input) => {
        queued.push(inbox.doc.getMap('inputs').size)
        if (++attempts === 1) return Promise.reject(new Error('session not loaded'))
        input.started?.()
        queued.push(inbox.doc.getMap('inputs').size)
        return Promise.resolve()
      },
    )
    mirrors.push(a)
    await a.start()
    await a.forward('cmd' as never, { operation: 'command', request: { line: '/compact' } })
    await vi.waitFor(() => { expect(attempts).toBe(2) }, { timeout: 5_000 })
    // Queued while it had not started and kept, marked started, until it finished.
    expect(queued).toEqual([1, 1, 1])
    await vi.waitFor(() => { expect(inbox.doc.getMap('inputs').size).toBe(0) })
    inbox.close()
  })

  it('releases the leases a device left held when it stopped without cleaning up', async () => {
    const network = new MemorySyncNetwork()
    const home = new MemoryPersistence()
    home.start('crash', Date.now(), 2)
    const device = network.device()
    const crashed = mirror(device, home).mirror
    const other = mirror(network.device(), new MemoryPersistence()).mirror
    await crashed.start()
    await other.start()
    expect(await crashed.claim('crash' as never)).toEqual({ claimed: true })
    await crashed.holdRunner('crash' as never, true)
    crashed.publishLive('crash' as never, { running: true })
    await vi.waitFor(() => { expect(network.leases.get('sessions/crash')?.holder).toBe(device.id) })
    // The process ends without disposing; the same device starts again.
    const restarted = mirror(device, home).mirror
    await restarted.start()
    await vi.waitFor(() => { expect(network.leases.get('sessions/crash')?.holder).not.toBe(device.id) })
    await vi.waitFor(async () => { expect(await other.claim('crash' as never)).toEqual({ claimed: true }) })
  })

  it('reports a command its device stopped while running, and never runs it again', async () => {
    const network = new MemorySyncNetwork()
    const home = new MemoryPersistence()
    home.start('cut', Date.now(), 2)
    const device = network.device()
    const never = Promise.withResolvers<undefined>()
    const runs: string[] = []
    const first = new SessionMirror(OWNER, device.asSync(), home as never, tuning, vi.fn(), undefined, undefined,
      (_id, input) => { runs.push(input.operation); input.started?.(); return never.promise })
    await first.start()
    await first.forward('cut' as never, { operation: 'command', request: { line: '/deploy' } })
    await vi.waitFor(() => { expect(runs).toEqual(['command']) })
    // The process ends mid-command; the same device starts again.
    const restarted = new SessionMirror(OWNER, device.asSync(), home as never, tuning, vi.fn(), undefined, undefined,
      (_id, input) => { runs.push(input.operation); return Promise.resolve() })
    mirrors.push(restarted)
    await restarted.start()
    await vi.waitFor(() => { expect(restarted.inputFailures()).toMatchObject([{ reason: 'command', text: '/deploy' }]) })
    await vi.waitFor(() => { expect(runs).toEqual(['command', 'failed']) })
    never.resolve(undefined)
    await first.dispose()
  })

  it('asks again what two offline claims dropped, across a restart of the disconnected device', async () => {
    const network = new MemorySyncNetwork()
    const homeA = new MemoryPersistence()
    const homeB = new MemoryPersistence()
    homeA.start('twice', Date.now(), 3)
    const delivered: string[] = []
    const deliver = (_id: string, input: { request: unknown }): Promise<undefined> => {
      delivered.push((input.request as { requestId: string }).requestId)
      return Promise.resolve(undefined)
    }
    const a = mirror(network.device(), homeA).mirror
    const deviceB = network.device()
    // The relay takes a stream batch only from a connected device, which keeps it until then.
    const syncB = deviceB.asSync()
    const append = syncB.appendStream.bind(syncB)
    const held: Array<[string, string, Uint8Array]> = []
    syncB.appendStream = (owner, name, payload) => {
      if (deviceB.state === 'online') return append(owner, name, payload)
      held.push([owner, name, payload])
      return Promise.resolve()
    }
    const start = async (): Promise<SessionMirror> => {
      const created = new SessionMirror(OWNER, syncB, homeB as never, tuning, vi.fn(), undefined, undefined, deliver)
      mirrors.push(created)
      await created.start()
      return created
    }
    await a.start()
    let b = await start()
    await vi.waitFor(() => { expect(count(homeB, 'twice')).toBe(3) })
    /** One turn B answers without a connection. */
    const answer = async (rpcId: string): Promise<void> => {
      expect(await b.claim('twice' as never)).toEqual({ claimed: true })
      await b.holdRunner('twice' as never, true)
      const log = homeB.logs.get('twice')!
      log.events.push({
        type: 'user/message', seq: log.events.length, time: 0,
        data: { id: `m-${rpcId}`, content: [{ type: 'text', text: rpcId }], source: { kind: 'user', rpcId } },
      } as unknown as SessionEvent)
      log.revision++
      await b.holdRunner('twice' as never, false)
    }
    deviceB.setState('offline')
    await answer('first')
    await b.dispose()
    b = await start()
    await answer('second')
    // The account's history moves on from where B left it, then B returns.
    expect(await a.claim('twice' as never)).toEqual({ claimed: true })
    await a.holdRunner('twice' as never, true)
    homeA.add('twice', 3)
    await a.holdRunner('twice' as never, false)
    deviceB.setState('online')
    for (const batch of held.splice(0)) await append(...batch)
    b.reconnected()
    await vi.waitFor(() => { expect(delivered).toEqual(['first', 'second']) }, { timeout: 3_000 })
  })

  it('publishes recent sessions in batches, imports them on the other device, and follows new turns both ways', async () => {
    const network = new MemorySyncNetwork()
    const a = network.device()
    const b = network.device()
    const homeA = new MemoryPersistence()
    const homeB = new MemoryPersistence()
    homeA.start('recent', Date.now(), 60, { cwd: '/work' })
    homeA.start('seeded', Date.now(), 4, { isSeeded: true })
    homeA.start('old', Date.now() - 90 * DAY, 4)
    homeA.start('someone-else', Date.now(), 4, { owner: 'other' })
    await mirror(a, homeA).mirror.start()
    await mirror(b, homeB).mirror.start()
    await vi.waitFor(() => { expect(count(homeB, 'recent')).toBe(60) })
    expect(network.streams.get('sessions/recent')!.length).toBeGreaterThan(1)
    expect(homeB.logs.get('recent')!.events).toEqual(homeA.logs.get('recent')!.events)
    expect(homeB.logs.get('recent')!.header).toMatchObject({ cwd: '/work', owner: OWNER, replica: true })
    await vi.waitFor(() => { expect(count(homeB, 'seeded')).toBe(4) })
    expect(count(homeB, 'old')).toBe(0)
    expect(count(homeB, 'someone-else')).toBe(0)

    homeA.add('recent', 3)
    await vi.waitFor(() => { expect(count(homeB, 'recent')).toBe(63) })
    homeB.start('from-b', Date.now(), 5)
    await vi.waitFor(() => { expect(count(homeA, 'from-b')).toBe(5) })
    const published = network.streams.get('sessions/recent')!.length
    await new Promise(resolve => setTimeout(resolve, 80))
    expect(network.streams.get('sessions/recent')!.length).toBe(published)
  })

  it('lists a stored copy the account index lost, and publishes the tail a copy holds past its index entry', async () => {
    const network = new MemorySyncNetwork()
    const homeA = new MemoryPersistence()
    const homeB = new MemoryPersistence()
    homeA.start('orphan', Date.now(), 6, { replica: true })
    homeA.start('tail', Date.now(), 8)
    const deviceA = network.device()
    const a = mirror(deviceA, homeA).mirror
    await a.start()
    await mirror(network.device(), homeB).mirror.start()
    await vi.waitFor(() => { expect(count(homeB, 'orphan')).toBe(6) })
    await vi.waitFor(() => { expect(count(homeB, 'tail')).toBe(8) })
    expect(homeB.logs.get('orphan')!.events).toEqual(homeA.logs.get('orphan')!.events)
    // The device that published the copy holds it, so it reports no download pending.
    await vi.waitFor(() => { expect(a.progress().sessionsPending).toBe(0) })

    // A copy that holds events no device published, as one released before its publication finished does, found
    // when the device starts again.
    await a.dispose()
    await homeA.setReplica('tail', true)
    homeA.add('tail', 4)
    const restarted = mirror(deviceA, homeA).mirror
    await restarted.start()
    await vi.waitFor(() => { expect(count(homeB, 'tail')).toBe(12) })
    expect(restarted.catalog().find(entry => entry.header.id === 'tail')?.next).toBe(12)
  })

  it('keeps housekeeping a copy appended local, so the device writing the conversation keeps the head', async () => {
    const network = new MemorySyncNetwork()
    const homeA = new MemoryPersistence()
    const homeB = new MemoryPersistence()
    homeA.start('shared', Date.now(), 4)
    const deviceA = network.device()
    const deviceB = network.device()
    const a = mirror(deviceA, homeA).mirror
    await a.start()
    const b = mirror(deviceB, homeB).mirror
    await b.start()
    await vi.waitFor(() => { expect(count(homeB, 'shared')).toBe(4) })
    // The writing device runs a turn whose events have not reached the relay yet.
    expect(await a.claim('shared' as never)).toEqual({ claimed: true })
    await a.holdRunner('shared' as never, true)
    homeA.add('shared', 3)
    // Meanwhile the copy's Host closes the turn it sees open, marks the seed end, regenerates the title, and its
    // device starts again, which runs the settle pass.
    await b.dispose()
    const housekeeping = ['step/end', 'turn/end', 'session/end-seed', 'session/title']
      .map((type, i) => ({ type, seq: 4 + i, time: 0, data: {} }) as unknown as SessionEvent)
    homeB.logs.get('shared')!.events.push(...housekeeping)
    homeB.logs.get('shared')!.revision++
    const restarted = mirror(deviceB, homeB).mirror
    await restarted.start()
    await new Promise((resolve) => { setTimeout(resolve, 200) })
    // The writing device's turn lands on the head it started from, and the copy follows it.
    await a.publish()
    await a.holdRunner('shared' as never, false)
    await vi.waitFor(() => { expect(count(homeB, 'shared')).toBe(7) })
    expect(homeB.logs.get('shared')!.events).toEqual(homeA.logs.get('shared')!.events)
    expect(restarted.catalog().find(entry => entry.header.id === 'shared')?.next).toBe(7)
  })

  it('commits a fork inherited across many stream pages as one initial prefix', async () => {
    const network = new MemorySyncNetwork()
    const a = network.device()
    const b = network.device()
    const homeA = new MemoryPersistence()
    const homeB = new MemoryPersistence()
    homeA.start('large-fork', Date.now(), 0, { isSeeded: true })
    homeA.logs.get('large-fork')!.inherited = 12
    homeA.add('large-fork', 20, 900)
    await mirror(a, homeA).mirror.start()
    const append = vi.spyOn(homeB, 'append')
    await mirror(b, homeB).mirror.start()
    await vi.waitFor(() => { expect(count(homeB, 'large-fork')).toBe(20) })
    expect(network.streams.get('sessions/large-fork')!.length).toBeGreaterThan(6)
    expect(append.mock.calls[0]![1].length).toBeGreaterThanOrEqual(12)
    expect(homeB.logs.get('large-fork')!.header.replica).toBe(true)
    expect(homeB.logs.get('large-fork')!.events).toEqual(homeA.logs.get('large-fork')!.events)
  })

  it('retries a failed first append without registering the replica twice', async () => {
    const network = new MemorySyncNetwork()
    const a = network.device()
    const b = network.device()
    const homeA = new MemoryPersistence()
    const homeB = new MemoryPersistence()
    homeA.start('retry', Date.now(), 3)
    await mirror(a, homeA).mirror.start()
    const create = vi.spyOn(homeB, 'create').mockImplementation(async (header, inherited) => {
      if (homeB.logs.has(header.id)) throw new Error('session already registered')
      homeB.logs.set(header.id, { header, inherited: inherited ?? 0, events: [], revision: 0 })
    })
    const append = vi.spyOn(homeB, 'append').mockRejectedValueOnce(new Error('disk unavailable'))
    const { mirror: receiver } = mirror(b, homeB)
    await receiver.start()
    // A refused append reads the stored length again and appends once more, so the batch lands in this pass.
    await vi.waitFor(() => { expect(count(homeB, 'retry')).toBe(3) })
    expect(append).toHaveBeenCalledTimes(2)
    expect(create).toHaveBeenCalledTimes(1)
    expect(homeB.logs.get('retry')!.header.replica).toBe(true)
  })

  it('continues a session the device already holds part of, and catches up after reconnecting', async () => {
    const network = new MemorySyncNetwork()
    const a = network.device()
    const b = network.device()
    const homeA = new MemoryPersistence()
    const homeB = new MemoryPersistence()
    homeA.start('s', Date.now(), 0)
    homeA.add('s', 10, 900)
    homeA.start('huge', Date.now(), 0)
    homeA.add('huge', 1, 3_000)
    await mirror(a, homeA).mirror.start()
    await vi.waitFor(() => { expect(network.streams.get('sessions/huge')).toHaveLength(1) })
    homeB.start('s', Date.now(), 0)
    homeB.add('s', 4, 900)
    const second = mirror(b, homeB)
    b.setState('offline')
    await second.mirror.start()
    b.setState('online')
    second.mirror.reconnected()
    await vi.waitFor(() => { expect(count(homeB, 's')).toBe(10) })
  })

  it('reports a session whose published events have a gap, and offline reads, without importing them', async () => {
    const network = new MemorySyncNetwork()
    const a = network.device()
    const b = network.device()
    const homeA = new MemoryPersistence()
    homeA.start('s', Date.now(), 0)
    homeA.add('s', 6, 900)
    await mirror(a, homeA).mirror.start()
    await vi.waitFor(() => { expect(network.streams.get('sessions/s')!.length).toBeGreaterThan(1) })
    network.streams.set('sessions/s', network.streams.get('sessions/s')!.slice(1))
    const homeB = new MemoryPersistence()
    const { mirror: mirrorB, warn } = mirror(b, homeB)
    await mirrorB.start()
    await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith(expect.stringMatching(/missing events 0–/)) })
    expect(count(homeB, 's')).toBe(0)

  })

  it('reports a stream it cannot read while offline', async () => {
    const network = new MemorySyncNetwork()
    const a = network.device()
    const c = network.device()
    const sync = c.asSync()
    sync.readStream = () => Promise.reject(new Error('reading a stream needs a connection to the relay'))
    const warn = vi.fn()
    const offline = new SessionMirror(OWNER, sync, new MemoryPersistence() as never, tuning, warn)
    mirrors.push(offline)
    await offline.start()
    const homeA = new MemoryPersistence()
    homeA.start('s', Date.now(), 2)
    await mirror(a, homeA).mirror.start()
    await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith(expect.stringMatching(/needs a connection/)) })
  })

  it('reports a listing failure and does nothing for a device that is not enrolled', async () => {
    const network = new MemorySyncNetwork()
    const home = new MemoryPersistence()
    home.start('s', Date.now(), 2)
    home.failSnapshots = true
    const { mirror: failing, warn } = mirror(network.device(), home)
    await failing.start()
    await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith('session sync: publishing sessions failed: Error: disk unavailable') })
    const idle = mirror(network.device('disabled'), new MemoryPersistence())
    await idle.mirror.start()
    await idle.mirror.publish()
    expect(idle.warn).not.toHaveBeenCalled()
  })

  it('skips a session whose log did not change and publishes nothing for an empty suffix', async () => {
    const network = new MemorySyncNetwork()
    const home = new MemoryPersistence()
    home.start('s', Date.now(), 2)
    const { mirror: created } = mirror(network.device(), home)
    await created.start()
    await vi.waitFor(() => { expect(network.streams.get('sessions/s')).toHaveLength(1) })
    home.logs.get('s')!.revision++
    await created.publish()
    await created.publish()
    expect(network.streams.get('sessions/s')).toHaveLength(1)
  })

  it('stops importing and publishing when disposed mid-pass', async () => {
    const network = new MemorySyncNetwork()
    const a = network.device()
    const b = network.device()
    const homeA = new MemoryPersistence()
    const homeB = new MemoryPersistence()
    const { mirror: mirrorB } = mirror(b, homeB)
    await mirrorB.start()
    homeA.start('s', Date.now(), 2)
    const { mirror: mirrorA } = mirror(a, homeA)
    await mirrorA.start()
    await vi.waitFor(() => { expect(count(homeB, 's')).toBe(2) })
    homeA.add('s', 1)
    const publishing = mirrorA.publish()
    const disposingA = mirrorA.dispose()
    await publishing
    await disposingA
    mirrorB.reconnected()
    await mirrorB.dispose()
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(count(homeB, 's')).toBe(2)
  })

  it('stops an import and a publication that are waiting when disposed', async () => {
    const network = new MemorySyncNetwork()
    const a = network.device()
    const b = network.device()
    const homeA = new MemoryPersistence()
    homeA.start('s', Date.now(), 2)
    await mirror(a, homeA).mirror.start()
    const sync = b.asSync()
    const read = sync.readStream.bind(sync)
    const gate = Promise.withResolvers<undefined>()
    sync.readStream = async (owner, name, after) => { await gate.promise; return await read(owner, name, after) }
    const homeB = new MemoryPersistence()
    const receiver = new SessionMirror(OWNER, sync, homeB as never, tuning, vi.fn())
    await receiver.start()
    await vi.waitFor(() => { expect(network.streams.get('sessions/s')).toBeDefined() })
    receiver.reconnected()
    const stopping = receiver.dispose()
    gate.resolve(undefined)
    await stopping
    expect(count(homeB, 's')).toBe(0)

    const homeC = new MemoryPersistence()
    homeC.start('c', Date.now(), 1)
    const readFrom = homeC.readFrom.bind(homeC)
    const slow = Promise.withResolvers<undefined>()
    homeC.readFrom = async (id, from) => { await slow.promise; return await readFrom(id, from) }
    const publisher = new SessionMirror(OWNER, network.device().asSync(), homeC as never, tuning, vi.fn())
    await publisher.start()
    const closing = publisher.dispose()
    slow.resolve(undefined)
    await closing
    expect(network.streams.get('sessions/c')).toBeUndefined()

    const homeD = new MemoryPersistence()
    homeD.start('d', Date.now(), 1)
    const writer = network.device().asSync()
    const append = writer.appendStream.bind(writer)
    const sending = Promise.withResolvers<undefined>()
    const sent = Promise.withResolvers<undefined>()
    writer.appendStream = async (owner, name, payload) => {
      sent.resolve(undefined)
      await sending.promise
      await append(owner, name, payload)
    }
    const last = new SessionMirror(OWNER, writer, homeD as never, tuning, vi.fn())
    await last.start()
    await sent.promise
    const ending = last.dispose()
    sending.resolve(undefined)
    await ending
    const index = await network.device().asSync().openDocument(OWNER, 'sessions/index')
    expect(index.doc.getMap('sessions').get('d')).toMatchObject({ next: 0 })
  })

  it('stops when disposed before its index opened, and refuses to run before it started', async () => {
    const network = new MemorySyncNetwork()
    const { mirror: early } = mirror(network.device(), new MemoryPersistence())
    const starting = early.start()
    const disposing = early.dispose()
    await starting
    await disposing
    await early.publish()
    const { mirror: unstarted } = mirror(network.device(), new MemoryPersistence())
    await expect(unstarted.publish()).resolves.toBeUndefined()
  })
})

describe('attachments of synced conversations', () => {
  it('publishes an attachment whose upload failed once a device that lacks it asks the account for it', async () => {
    const network = new MemorySyncNetwork()
    const storeA = new MemoryAttachments()
    const storeB = new MemoryAttachments()
    const id = storeA.hold(new Uint8Array(3_000).map((_, index) => index % 13))
    const homeA = new MemoryPersistence()
    homeA.start('made', Date.now(), 1)
    homeA.logs.get('made')!.events[0]!.data = { attachment: { attachmentId: id } } as never
    const upload = storeA.readObjectRange.bind(storeA)
    let failing = true
    storeA.readObjectRange = (object: string, start: number, end: number) => {
      if (failing) throw new Error('relay unreachable')
      return upload(object, start, end)
    }
    const warn = vi.fn()
    const a = new SessionMirror(OWNER, network.device().asSync(), homeA as never, tuning, warn, storeA as never)
    const homeB = new MemoryPersistence()
    const b = new SessionMirror(OWNER, network.device().asSync(), homeB as never, tuning, vi.fn(), storeB as never)
    mirrors.push(a, b)
    await a.start()
    await a.publish()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('relay unreachable'))
    await b.start()
    await vi.waitFor(() => { expect(count(homeB, 'made')).toBe(1) })
    expect(storeB.objects.has(id)).toBe(false)
    failing = false
    // The events travelled without the attachment; the device that reads it asks, and the device holding it answers.
    await expect(b.fetchAttachment(id)).resolves.toBe(true)
    expect(storeB.objects.get(id)).toEqual(storeA.objects.get(id))
    const index = await network.device().asSync().openDocument(OWNER, 'sessions/index')
    await vi.waitFor(() => { expect(index.doc.getMap('attachmentRequests').size).toBe(0) })
    index.close()
  })

  it('stops waiting for an attachment no device published once the mirror closes', async () => {
    const patient = { ...tuning, attachmentWaitMs: 60_000 }
    const device = new MemorySyncNetwork().device()
    const mirror = new SessionMirror(
      OWNER, device.asSync(), new MemoryPersistence() as never, patient, vi.fn(), new MemoryAttachments() as never,
    )
    mirrors.push(mirror)
    await mirror.start()
    const missing = `sha256:${'0'.repeat(64)}`
    const fetched = mirror.fetchAttachment(missing)
    const index = await device.asSync().openDocument(OWNER, 'sessions/index')
    await vi.waitFor(() => { expect(index.doc.getMap('attachmentRequests').has(missing)).toBe(true) })
    index.close()
    await mirror.dispose()
    await expect(fetched).resolves.toBe(false)
  })

  it('answers a request the account made while the device holding the attachment was away', async () => {
    const network = new MemorySyncNetwork()
    const deviceA = network.device()
    const storeA = new MemoryAttachments()
    const storeB = new MemoryAttachments()
    const id = storeA.hold(new Uint8Array([1, 2, 3, 4]))
    const homeA = new MemoryPersistence()
    homeA.start('away', Date.now(), 1)
    homeA.logs.get('away')!.events[0]!.data = { attachment: { attachmentId: id } } as never
    const upload = storeA.readObjectRange.bind(storeA)
    storeA.readObjectRange = () => { throw new Error('relay unreachable') }
    const first = new SessionMirror(OWNER, deviceA.asSync(), homeA as never, tuning, vi.fn(), storeA as never)
    mirrors.push(first)
    await first.start()
    await first.publish()
    await first.dispose()
    storeA.readObjectRange = upload
    const homeB = new MemoryPersistence()
    const quick = { ...tuning, attachmentWaitMs: 20 }
    const b = new SessionMirror(OWNER, network.device().asSync(), homeB as never, quick, vi.fn(), storeB as never)
    mirrors.push(b)
    await b.start()
    await vi.waitFor(() => { expect(count(homeB, 'away')).toBe(1) })
    await expect(b.fetchAttachment(id)).resolves.toBe(false)
    // The holder starts again with nothing new to publish, and answers the request that waited for it.
    const idle = { ...tuning, publishMs: 60_000, scanMs: 0 }
    const again = new SessionMirror(OWNER, deviceA.asSync(), homeA as never, idle, vi.fn(), storeA as never)
    mirrors.push(again)
    await again.start()
    await vi.waitFor(() => { expect(storeB.objects.get(id)).toEqual(storeA.objects.get(id)) })
    const index = await network.device().asSync().openDocument(OWNER, 'sessions/index')
    await vi.waitFor(() => { expect(index.doc.getMap('attachmentRequests').has(id)).toBe(false) })
    index.close()
  })

  it('keeps importing the other attachments when one download fails, and fetches that one when it is read', async () => {
    const network = new MemorySyncNetwork()
    const storeA = new MemoryAttachments()
    const storeB = new MemoryAttachments()
    const broken = storeA.hold(new Uint8Array([5, 5, 5]))
    const whole = storeA.hold(new Uint8Array([6, 6, 6]))
    const homeA = new MemoryPersistence()
    homeA.start('two', Date.now(), 1)
    homeA.logs.get('two')!.events[0]!.data = { images: [{ attachmentId: broken }, { attachmentId: whole }] } as never
    const store = storeB.importObjectStream.bind(storeB)
    let failing = true
    storeB.importObjectStream = (id: string, chunks: AsyncIterable<Uint8Array>) =>
      failing && id === broken ? Promise.reject(new Error('disk full')) : store(id, chunks)
    const a = new SessionMirror(OWNER, network.device().asSync(), homeA as never, tuning, vi.fn(), storeA as never)
    const warn = vi.fn()
    const b = new SessionMirror(OWNER, network.device().asSync(), new MemoryPersistence() as never, tuning, warn, storeB as never)
    mirrors.push(a, b)
    await a.start()
    await a.publish()
    await b.start()
    await vi.waitFor(() => { expect(storeB.objects.has(whole)).toBe(true) })
    await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith(expect.stringContaining('disk full')) })
    expect(storeB.objects.has(broken)).toBe(false)
    failing = false
    await expect(b.fetchAttachment(broken)).resolves.toBe(true)
  })

  it('drops a request no device answered within its lifetime and keeps a recent one', async () => {
    const network = new MemorySyncNetwork()
    const index = await network.device().asSync().openDocument(OWNER, 'sessions/index')
    const stale = `sha256:${'a'.repeat(64)}`
    const recent = `sha256:${'b'.repeat(64)}`
    index.doc.getMap<number>('attachmentRequests').set(stale, Date.now() - 120_000)
    index.doc.getMap<number>('attachmentRequests').set(recent, Date.now())
    const store = new MemoryAttachments()
    const a = new SessionMirror(OWNER, network.device().asSync(), new MemoryPersistence() as never, tuning, vi.fn(), store as never)
    mirrors.push(a)
    await a.start()
    await vi.waitFor(() => { expect(index.doc.getMap('attachmentRequests').has(stale)).toBe(false) })
    expect(index.doc.getMap('attachmentRequests').has(recent)).toBe(true)
    index.close()
  })

  it('lets other work run while it publishes a long conversation and while it searches one for a requested attachment', async () => {
    const network = new MemorySyncNetwork()
    const store = new MemoryAttachments()
    const id = store.hold(new Uint8Array([7, 7, 7]))
    const home = new MemoryPersistence()
    home.start('long', Date.now(), 40)
    // Each event notes the turn of the event loop it is serialized in; the last one cites the attachment.
    let turn = 0
    let turns = new Set<number>()
    let counting = true
    const count = (): void => { if (counting) { turn++; setImmediate(count) } }
    setImmediate(count)
    for (const [index, event] of home.logs.get('long')!.events.entries()) {
      event.data = { toJSON: () => {
        turns.add(turn)
        return index === 39 ? { attachment: { attachmentId: id } } : { text: 'x' }
      } } as never
    }
    // Every look at the clock finds the slice used up, however fast this computer is.
    let clock = 0
    const now = vi.spyOn(performance, 'now').mockImplementation(() => clock += 1_000)
    try {
      const upload = store.readObjectRange.bind(store)
      store.readObjectRange = () => { throw new Error('relay unreachable') }
      const mirror = new SessionMirror(OWNER, network.device().asSync(), home as never, tuning, vi.fn(), store as never)
      mirrors.push(mirror)
      await mirror.start()
      await mirror.publish()
      expect(turns.size).toBeGreaterThan(20)

      store.readObjectRange = upload
      turns = new Set()
      const index = await network.device().asSync().openDocument(OWNER, 'sessions/index')
      index.doc.getMap<number>('attachmentRequests').set(id, Date.now())
      await vi.waitFor(() => { expect(index.doc.getMap('attachments').has(id)).toBe(true) })
      index.close()
      expect(turns.size).toBeGreaterThan(20)
    } finally {
      counting = false
      now.mockRestore()
    }
  })

  it('publishes no requested object that no conversation or waiting input of the account cites', async () => {
    const network = new MemorySyncNetwork()
    const storeA = new MemoryAttachments()
    const id = storeA.hold(new Uint8Array([9, 9, 9]))
    const homeA = new MemoryPersistence()
    homeA.start('unrelated', Date.now(), 1)
    homeA.start('other-account', Date.now(), 1, { owner: 'someone-else' })
    homeA.logs.get('other-account')!.events[0]!.data = { attachment: { attachmentId: id } } as never
    const a = new SessionMirror(OWNER, network.device().asSync(), homeA as never, tuning, vi.fn(), storeA as never)
    const quick = { ...tuning, attachmentWaitMs: 50 }
    const storeB = new MemoryAttachments()
    const b = new SessionMirror(OWNER, network.device().asSync(), new MemoryPersistence() as never, quick, vi.fn(), storeB as never)
    mirrors.push(a, b)
    await a.start()
    await b.start()
    await expect(b.fetchAttachment(id)).resolves.toBe(false)
    expect(network.streams.get(`attachments/${id}`)).toBeUndefined()
  })

  it('reads a conversation once per revision for a requested attachment it does not cite', async () => {
    const network = new MemorySyncNetwork()
    const storeA = new MemoryAttachments()
    const id = storeA.hold(new Uint8Array([7, 7, 7]))
    const homeA = new MemoryPersistence()
    homeA.start('unrelated', Date.now(), 1)
    // Without its own scans the device publishes the attachment only for the request, never with the changed conversation.
    const asked = { ...tuning, scanMs: 0 }
    const a = new SessionMirror(OWNER, network.device().asSync(), homeA as never, asked, vi.fn(), storeA as never)
    const quick = { ...tuning, attachmentWaitMs: 50 }
    const storeB = new MemoryAttachments()
    const b = new SessionMirror(OWNER, network.device().asSync(), new MemoryPersistence() as never, quick, vi.fn(), storeB as never)
    mirrors.push(a, b)
    await a.start()
    await b.start()
    const reads = vi.spyOn(homeA, 'readFrom')
    const searches = (): number => reads.mock.calls.filter(([session, from]) => session === 'unrelated' && from === 0).length
    await expect(b.fetchAttachment(id)).resolves.toBe(false)
    await vi.waitFor(() => { expect(searches()).toBeGreaterThan(0) }, { timeout: 4_000 })
    const first = searches()
    // The device repeats its request for as long as the attachment is missing.
    await expect(b.fetchAttachment(id)).resolves.toBe(false)
    await expect(b.fetchAttachment(id)).resolves.toBe(false)
    expect(searches()).toBe(first)
    // A conversation that changed may cite it now, so it is read again.
    await homeA.append('unrelated', [{ seq: homeA.logs.get('unrelated')!.events.length, type: 'note', data: { attachmentId: id } }] as never)
    await vi.waitFor(async () => { expect(await b.fetchAttachment(id)).toBe(true) }, { timeout: 4_000 })
    expect(searches()).toBeGreaterThan(first)
  })

  it('searches the stored text of a conversation for a requested attachment where the backend keeps one', async () => {
    const network = new MemorySyncNetwork()
    const storeA = new MemoryAttachments()
    const id = storeA.hold(new Uint8Array([5, 5, 5]))
    const homeA = new MemoryPersistence()
    homeA.start('cites', Date.now(), 1)
    const stored = Object.assign(homeA, {
      supportsRawArtifacts: true,
      readRaw: vi.fn(async () => ({ content: `{"attachmentId":"${id}"}\n` })),
    })
    const a = new SessionMirror(OWNER, network.device().asSync(), stored as never, tuning, vi.fn(), storeA as never)
    const storeB = new MemoryAttachments()
    const b = new SessionMirror(OWNER, network.device().asSync(), new MemoryPersistence() as never, tuning, vi.fn(), storeB as never)
    mirrors.push(a, b)
    await a.start()
    await b.start()
    // The parsed events cite nothing, so only the stored text can have answered the request.
    await expect(b.fetchAttachment(id)).resolves.toBe(true)
    expect(stored.readRaw).toHaveBeenCalledWith('cites')
  })

  it.each(['repeated', 'interleaved'])('recovers a hash-verified attachment from %s publication chunks', async (order) => {
    const network = new MemorySyncNetwork()
    const source = new MemoryAttachments()
    const target = new MemoryAttachments()
    const id = source.hold(new Uint8Array(5_000).map((_, index) => index % 251))
    const home = new MemoryPersistence()
    home.start('video', Date.now(), 1)
    home.logs.get('video')!.events[0]!.data = { attachmentId: id } as never
    const a = new SessionMirror(OWNER, network.device().asSync(), home as never, tuning, vi.fn(), source as never)
    mirrors.push(a)
    await a.start()
    await a.publish()
    await a.dispose()
    const stream = `attachments/${id}`
    const chunks = network.streams.get(stream)!
    const duplicated = order === 'repeated' ? [...chunks, ...chunks] : chunks.flatMap(chunk => [chunk, chunk])
    network.streams.set(stream, duplicated.map(chunk => ({ ...chunk, seq: network.nextSeq() })))
    const b = new SessionMirror(OWNER, network.device().asSync(), new MemoryPersistence() as never, tuning, vi.fn(), target as never)
    mirrors.push(b)
    await b.start()
    await expect(b.fetchAttachment(id)).resolves.toBe(true)
    expect(target.objects.get(id)).toEqual(source.objects.get(id))
  })

  it('sends the attachments a conversation references along with it, once, in chunks', async () => {
    const network = new MemorySyncNetwork()
    const a = network.device()
    const b = network.device()
    const homeA = new MemoryPersistence()
    const homeB = new MemoryPersistence()
    const storeA = new MemoryAttachments()
    const storeB = new MemoryAttachments()
    const image = storeA.hold(new Uint8Array(5_000).map((_, index) => index % 251))
    const empty = storeA.hold(new Uint8Array(0))
    const absent = `sha256:${'0'.repeat(64)}`
    const mirrorB = new SessionMirror(OWNER, b.asSync(), homeB as never, tuning, vi.fn(), storeB as never)
    const mirrorA = new SessionMirror(OWNER, a.asSync(), homeA as never, tuning, vi.fn(), storeA as never)
    mirrors.push(mirrorA, mirrorB)
    await mirrorB.start()
    homeA.start('s', Date.now(), 1)
    homeA.logs.get('s')!.events.push({ type: 'user/message', seq: 1, time: 0, data: { images: [{ attachmentId: image }, { attachmentId: empty }, { attachmentId: absent }] } } as never)
    homeA.logs.get('s')!.revision++
    homeA.start('also-references-image', Date.now(), 1)
    homeA.logs.get('also-references-image')!.events[0]!.data = { images: [{ attachmentId: image }] } as never
    await mirrorA.start()
    await mirrorA.publish()
    // The two attachments arrive independently, so each is awaited.
    await vi.waitFor(() => {
      expect(storeB.objects.get(image)).toEqual(storeA.objects.get(image))
      expect(storeB.objects.get(empty)).toEqual(new Uint8Array(0))
    })
    expect(storeB.objects.has(absent)).toBe(false)
    expect(network.streams.get(`attachments/${image}`)!.length).toBe(3)
    homeA.add('s', 1)
    homeA.logs.get('s')!.events.at(-1)!.data = { images: [{ attachmentId: image }] } as never
    await vi.waitFor(() => { expect(count(homeB, 's')).toBe(3) })
    expect(network.streams.get(`attachments/${image}`)!.length).toBe(3)
  })

  it('rebuilds an attachment with repeated chunks from the upload that completed after one that stopped', async () => {
    const network = new MemorySyncNetwork()
    const a = network.device()
    const homeA = new MemoryPersistence()
    const homeB = new MemoryPersistence()
    const storeA = new MemoryAttachments()
    const storeB = new MemoryAttachments()
    // Chunks A, A, B: the first two are byte-identical.
    const chunk = tuning.batchBytes
    const image = storeA.hold(new Uint8Array(chunk * 2 + 500).map((_, index) => index < chunk * 2 ? 7 : 9))
    const syncA = a.asSync()
    const append = syncA.appendStream.bind(syncA)
    let appended = 0
    // The first upload stops after its first two chunks reached the relay.
    syncA.appendStream = (owner, name, payload) => {
      if (name.startsWith('attachments/') && ++appended === 3) return Promise.reject(new Error('connection lost'))
      return append(owner, name, payload)
    }
    const mirrorA = new SessionMirror(OWNER, syncA, homeA as never, tuning, vi.fn(), storeA as never)
    const mirrorB = new SessionMirror(OWNER, network.device().asSync(), homeB as never, tuning, vi.fn(), storeB as never)
    mirrors.push(mirrorA, mirrorB)
    homeA.start('s', Date.now(), 1)
    homeA.logs.get('s')!.events[0]!.data = { images: [{ attachmentId: image }] } as never
    await mirrorA.start()
    await mirrorA.publish()
    homeA.add('s', 1)
    homeA.logs.get('s')!.events.at(-1)!.data = { images: [{ attachmentId: image }] } as never
    await mirrorA.publish()
    expect(network.streams.get(`attachments/${image}`)!.length).toBe(5)
    await mirrorB.start()
    await vi.waitFor(() => { expect(count(homeB, 's')).toBe(2) })
    expect(await mirrorB.fetchAttachment(image)).toBe(true)
    expect(storeB.objects.get(image)).toEqual(storeA.objects.get(image))
  })

  it('forwards an input citing an attachment a conversation is uploading only once that upload is done', async () => {
    const network = new MemorySyncNetwork()
    const a = network.device()
    const homeA = new MemoryPersistence()
    const storeA = new MemoryAttachments()
    const image = storeA.hold(new Uint8Array(tuning.batchBytes * 2).map((_, index) => index % 251))
    const syncA = a.asSync()
    const append = syncA.appendStream.bind(syncA)
    const held: PromiseWithResolvers<void> = Promise.withResolvers()
    let appended = 0
    // The conversation's upload of the image waits at its second chunk until the check below.
    syncA.appendStream = async (owner, name, payload) => {
      if (name.startsWith('attachments/') && ++appended === 2) await held.promise
      return append(owner, name, payload)
    }
    const mirrorA = new SessionMirror(OWNER, syncA, homeA as never, tuning, vi.fn(), storeA as never)
    mirrors.push(mirrorA)
    homeA.start('s', Date.now(), 1)
    homeA.logs.get('s')!.events[0]!.data = { images: [{ attachmentId: image }] } as never
    await mirrorA.start()
    const publishing = mirrorA.publish()
    await vi.waitFor(() => { expect(appended).toBe(2) })
    const inbox = (await a.asSync().openDocument(OWNER, 'sessions/inbox')).doc.getMap('inputs')
    const forwarding = mirrorA.forward('s' as SessionId, { operation: 'prompt', request: { content: [{ type: 'image', attachmentId: image }] } })
    try {
      await new Promise(resolve => setTimeout(resolve, 50))
      // The input waits for the image, which no device could fetch yet.
      expect(inbox.size).toBe(0)
    } finally {
      held.resolve()
    }
    await publishing
    await forwarding
    expect(inbox.size).toBe(1)
  })

  it('queues inputs in the order they were sent while an earlier one still uploads its attachment', async () => {
    const network = new MemorySyncNetwork()
    const a = network.device()
    const homeA = new MemoryPersistence()
    const storeA = new MemoryAttachments()
    const image = storeA.hold(new Uint8Array(tuning.batchBytes).map((_, index) => index % 251))
    const syncA = a.asSync()
    const append = syncA.appendStream.bind(syncA)
    const held: PromiseWithResolvers<void> = Promise.withResolvers()
    syncA.appendStream = async (owner, name, payload) => {
      if (name.startsWith('attachments/')) await held.promise
      return append(owner, name, payload)
    }
    const mirrorA = new SessionMirror(OWNER, syncA, homeA as never, tuning, vi.fn(), storeA as never)
    mirrors.push(mirrorA)
    homeA.start('s', Date.now(), 1)
    await mirrorA.start()
    const withImage = { requestId: 'first', content: [{ type: 'image', attachmentId: image }] }
    const first = mirrorA.forward('s' as SessionId, { operation: 'prompt', request: withImage })
    const second = mirrorA.forward('s' as SessionId, { operation: 'prompt', request: { requestId: 'second', content: [] } })
    await new Promise(resolve => setTimeout(resolve, 20))
    held.resolve()
    await Promise.all([first, second])
    const inbox = (await a.asSync().openDocument(OWNER, 'sessions/inbox')).doc.getMap<{ input: { request: { requestId: string } } }>('inputs')
    const queued = [...inbox.entries()].sort(([left], [right]) => left.localeCompare(right))
    const order = queued.map(([, entry]) => entry.input.request.requestId)
    expect(order).toEqual(['first', 'second'])
  })
})

describe('session-sync plugin', () => {
  it('publishes a running session\'s new events right after they commit, without waiting for the next scan', async () => {
    const network = new MemorySyncNetwork()
    const slow = { ...tuning, publishMs: 60_000, scanMs: 60_000 }
    const homeA = new MemoryPersistence()
    homeA.start('live', Date.now(), 1)
    const a = new SessionMirror(OWNER, network.device().asSync(), homeA as never, slow, vi.fn())
    const homeB = new MemoryPersistence()
    const b = new SessionMirror(OWNER, network.device().asSync(), homeB as never, slow, vi.fn())
    mirrors.push(a, b)
    a.appended(homeA.logs.get('live')!.header)
    await a.start()
    await b.start()
    await vi.waitFor(() => { expect(count(homeB, 'live')).toBe(1) })
    homeA.add('live', 3)
    const header = homeA.logs.get('live')!.header
    a.appended(header)
    a.appended(header)
    await vi.waitFor(() => { expect(count(homeB, 'live')).toBe(4) })
    // A scan and a live publication of the same session run one after the other and send each event once.
    homeA.add('live', 1)
    await new Promise<void>((resolve) => {
      a.appended(header)
      setTimeout(() => { void a.publish().then(resolve) }, 5)
    })
    await vi.waitFor(() => { expect(count(homeB, 'live')).toBe(5) })
    b.appended({ ...homeB.logs.get('live')!.header, replica: undefined } as never)
    // Another account's session, a replica, and a session another device writes are not this device's to publish.
    a.appended({ ...header, owner: 'someone-else' })
    a.appended({ ...header, replica: true })
    b.appended(homeB.logs.get('live')!.header)
    homeA.add('live', 1)
    a.appended(header)
    await a.dispose()
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(count(homeB, 'live')).toBe(5)
  })

  it('reports a running session it could not publish', async () => {
    const network = new MemorySyncNetwork()
    const home = new MemoryPersistence()
    home.start('live', Date.now(), 1)
    const warn = vi.fn()
    const a = new SessionMirror(OWNER, network.device().asSync(), home as never, { ...tuning, publishMs: 60_000, scanMs: 60_000 }, warn)
    mirrors.push(a)
    await a.start()
    await vi.waitFor(() => { expect(network.streams.get('sessions/live')).toBeDefined() })
    home.add('live', 1)
    home.readFrom = () => Promise.reject(new Error('disk gone'))
    a.appended(home.logs.get('live')!.header)
    await vi.waitFor(() => { expect(warn).toHaveBeenCalledWith(expect.stringContaining('disk gone')) })
  })

  it('files an imported session into the workspace it belongs to on the device that published it', async () => {
    const network = new MemorySyncNetwork()
    const homeA = new MemoryPersistence()
    homeA.start('filed', Date.now(), 2)
    homeA.start('loose', Date.now(), 1)
    const filingA = {
      sessionHome: (id: string) => (id === 'filed' ? 'workspace-1' : undefined),
      sessionHomes: () => new Map([['filed' as SessionId, 'workspace-1']]),
      fileSessions: vi.fn(),
      onLateFiling: vi.fn(() => vi.fn()),
    }
    const a = new SessionMirror(OWNER, network.device().asSync(), homeA as never, tuning, vi.fn(), undefined, filingA)
    mirrors.push(a)
    await a.start()
    let ready = false
    const fileSessions = vi.fn((requests: readonly SessionFilingRequest[]) =>
      Promise.resolve(new Set(ready ? requests.map(({ sessionId }) => sessionId) : [])))
    const filedIds = (): SessionId[] => fileSessions.mock.calls.flatMap(([requests]) => requests.map(({ sessionId }) => sessionId))
    const homeB = new MemoryPersistence()
    const filingB = {
      sessionHome: (): undefined => undefined,
      sessionHomes: (): ReadonlyMap<SessionId, string> => new Map(),
      fileSessions,
      onLateFiling: vi.fn(() => vi.fn()),
    }
    const b = new SessionMirror(OWNER, network.device().asSync(), homeB as never, tuning, vi.fn(), undefined, filingB)
    mirrors.push(b)
    await b.start()
    await vi.waitFor(() => {
      expect(fileSessions.mock.calls.some(([requests]) => requests.some(({ sessionId, home, header }) =>
        sessionId === 'filed' && home === 'workspace-1' && header?.replica === true))).toBe(true)
    })
    // The workspace had not arrived; a later pass files the session once it has, and then stops asking.
    ready = true
    b.reconnected()
    await vi.waitFor(() => { expect(fileSessions.mock.results.some(result => result.value instanceof Promise)).toBe(true) })
    const calls = fileSessions.mock.calls.length
    b.reconnected()
    await new Promise(resolve => setTimeout(resolve, 30))
    b.reconnected()
    await new Promise(resolve => setTimeout(resolve, 30))
    expect(fileSessions.mock.calls.length).toBeLessThanOrEqual(calls + 1)
    expect(filedIds().every(id => id === 'filed')).toBe(true)
    // A conversation whose entry names no workspace downloads without waiting for one.
    await vi.waitFor(() => { expect(count(homeB, 'loose')).toBe(1) })
    expect(count(homeB, 'filed')).toBe(0)

    // A device that holds it in a workspace names that workspace in the entry, so other devices file it there too.
    await b.dispose()
    const c = new SessionMirror(OWNER, network.device().asSync(), homeB as never, tuning, vi.fn(), undefined, {
      ...filingB,
      sessionHome: (id: string) => (id === 'loose' ? 'workspace-2' : undefined),
      sessionHomes: () => new Map([['loose' as SessionId, 'workspace-2']]),
    })
    mirrors.push(c)
    await c.start()
    type Index = Map<string, { workspace?: string }>
    const indexOf = (m: SessionMirror): Index => (m as unknown as { entries(): Index }).entries()
    await vi.waitFor(() => { expect(indexOf(a).get('loose')?.workspace).toBe('workspace-2') })
    // The device that wrote it files it in no workspace and keeps the one the other device named.
    await a.publish()
    expect(indexOf(a).get('loose')?.workspace).toBe('workspace-2')
  })

  it('forwards input for a session another device writes to that device, in order, with its attachments', async () => {
    const network = new MemorySyncNetwork()
    const syncA = network.device()
    const homeA = new MemoryPersistence()
    homeA.start('shared', Date.now(), 1)
    const delivered: Array<[string, unknown]> = []
    const collect = (id: string, input: unknown): Promise<void> => { delivered.push([id, input]); return Promise.resolve() }
    const a = new SessionMirror(OWNER, syncA.asSync(), homeA as never, tuning, vi.fn(), undefined, undefined, collect)
    const attachments = new MemoryAttachments()
    const image = `sha256:${'c'.repeat(64)}`
    attachments.objects.set(image, Uint8Array.of(4, 5))
    const homeB = new MemoryPersistence()
    const b = new SessionMirror(OWNER, network.device().asSync(), homeB as never, tuning, vi.fn(), attachments as never)
    mirrors.push(a, b)
    await a.start()
    const names = await syncA.asSync().openDocument(OWNER, 'devices')
    names.doc.getMap('names').set(syncA.id, { name: 'laptop' })
    // The device writing the session says so in the live map; that is how the others know where its turn runs.
    a.publishLive('shared' as never, { running: true })
    await b.start()
    await vi.waitFor(() => { expect(b.runnerOf('shared' as never)).toEqual({ device: syncA.id, name: 'laptop' }) })
    expect(a.runnerOf('shared' as never)).toBeUndefined()
    expect(b.runnerOf('unknown' as never)).toBeUndefined()
    // The writing device runs a turn, which is what input forwarded to it belongs to.
    expect(await a.claim('shared' as never)).toEqual({ claimed: true })
    await a.holdRunner('shared' as never, true)
    await b.forward('shared' as never, { operation: 'prompt', request: { text: 'first', image } })
    await b.forward('shared' as never, { operation: 'cancel', request: {} })
    await vi.waitFor(() => { expect(delivered.map(([, input]) => (input as { operation: string }).operation)).toEqual(['prompt', 'cancel']) })
    expect(network.streams.get(`attachments/${image}`)).toBeDefined()
    // Input for a session no device here writes waits in the account's inbox for one that does.
    await b.forward('unknown' as never, { operation: 'cancel', request: {} })
    const inbox = await network.device().asSync().openDocument(OWNER, 'sessions/inbox')
    await vi.waitFor(() => { expect([...inbox.doc.getMap<{ session: string }>('inputs').values()].map(({ session }) => session)).toEqual(['unknown']) })
  })

  it('fetches the attachments a forwarded input references before applying it, and applies it when fetching fails', async () => {
    const network = new MemorySyncNetwork()
    const homeA = new MemoryPersistence()
    homeA.start('pictured', Date.now(), 1)
    const attachmentsA = new MemoryAttachments()
    const held: boolean[] = []
    const image = new MemoryAttachments().hold(Uint8Array.of(7, 8, 9))
    const deliverA = (): Promise<void> => { held.push(attachmentsA.objects.has(image)); return Promise.resolve() }
    const syncA = network.device().asSync()
    const a = new SessionMirror(OWNER, syncA, homeA as never, tuning, vi.fn(), attachmentsA as never, undefined, deliverA)
    const attachmentsB = new MemoryAttachments()
    attachmentsB.hold(Uint8Array.of(7, 8, 9))
    const b = new SessionMirror(OWNER, network.device().asSync(), new MemoryPersistence() as never, tuning, vi.fn(), attachmentsB as never)
    mirrors.push(a, b)
    await a.start()
    // The writing device says it runs the turn, which is what the other device forwards input for.
    a.publishLive('pictured' as never, { running: true })
    await b.start()
    expect(await a.claim('pictured' as never)).toEqual({ claimed: true })
    await a.holdRunner('pictured' as never, true)
    await b.forward('pictured' as never, { operation: 'prompt', request: { content: [{ image }] } })
    await vi.waitFor(() => { expect(held).toEqual([true]) })
    attachmentsA.objects.clear()
    attachmentsA.importObject = () => Promise.reject(new Error('disk full'))
    await b.forward('pictured' as never, { operation: 'prompt', request: { content: [{ image }] } })
    await vi.waitFor(() => { expect(held).toEqual([true, false]) })
  })

  it('shares the live state of a session with the account\'s other devices, from the device writing it only', async () => {
    const network = new MemorySyncNetwork()
    const homeA = new MemoryPersistence()
    homeA.start('busy', Date.now(), 1)
    const a = new SessionMirror(OWNER, network.device().asSync(), homeA as never, tuning, vi.fn())
    const changes: string[] = []
    const onLive = (id: string): void => { changes.push(id) }
    const syncB = network.device().asSync()
    const b = new SessionMirror(OWNER, syncB, new MemoryPersistence() as never, tuning, vi.fn(), undefined, undefined, undefined, onLive)
    mirrors.push(a, b)
    await a.start()
    await b.start()
    // The writing device publishes its turn's state; until it does, no device claims to run the session.
    expect(b.runnerOf('busy' as never)).toBeUndefined()
    a.publishLive('busy' as never, { running: true })
    await vi.waitFor(() => { expect(b.liveOf('busy' as never)).toEqual({ running: true }) })
    expect(b.runnerOf('busy' as never)).toBeDefined()
    expect(a.runnerOf('busy' as never)).toBeUndefined()
    expect(changes).toContain('busy')
    // A device that does not write the session cannot speak for it, nor clear what the writer shared.
    b.publishLive('busy' as never, { running: false })
    b.publishLive('busy' as never, undefined)
    expect(b.liveOf('busy' as never)).toEqual({ running: true })
    expect(a.liveOf('busy' as never)).toBeUndefined()
    a.publishLive('busy' as never, undefined)
    await vi.waitFor(() => { expect(b.liveOf('busy' as never)).toBeUndefined() })
  })

  it('takes over on the desktop a conversation Aeven Cloud ran last, and runs input a target never took', async () => {
    const network = new MemorySyncNetwork()
    const desktop = network.device()
    const home = new MemoryPersistence()
    home.start('rubriek', Date.now(), 1)
    const delivered: string[] = []
    const collect = (_id: string, input: { operation: string }): Promise<void> => {
      delivered.push(input.operation)
      return Promise.resolve()
    }
    const here = new SessionMirror(OWNER, desktop.asSync(), home as never, tuning, vi.fn(), undefined, undefined, collect)
    mirrors.push(here)
    await here.start()
    const names = (await desktop.asSync().openDocument(OWNER, 'devices')).doc.getMap('names')
    const index = (await desktop.asSync().openDocument(OWNER, 'sessions/index')).doc.getMap('sessions')
    const header = home.logs.get('rubriek')!.header
    // The conversation last ran on Aeven Cloud: typing here runs it here, whether or not the cloud is reachable.
    names.set('cloud-device', { name: 'Aeven Cloud', alwaysOn: true })
    index.set('rubriek', { header, next: 1, inherited: 0, writer: 'cloud-device' })
    expect(here.homeOf('rubriek' as never)).toBeUndefined()
    // A desktop the conversation was moved to keeps it while present; an input it never takes runs here after the
    // fallback instead of waiting forever.
    names.set('laptop', { name: 'laptop', seenAt: Date.now() })
    index.set('rubriek', { header, next: 1, inherited: 0, writer: 'laptop', pinned: true })
    expect(here.homeOf('rubriek' as never)).toEqual({ device: 'laptop', name: 'laptop' })
    const sent = Date.now()
    await here.forward('rubriek' as never, { operation: 'prompt', request: { text: 'responde amablemente' } })
    expect(delivered).toEqual([])
    await vi.waitFor(() => { expect(delivered).toEqual(['prompt']) }, { timeout: 3_000 })
    expect(Date.now() - sent).toBeGreaterThanOrEqual(tuning.remoteFallbackMs)
  })

  it('runs on the always-on device what is typed there, and forwards only a conversation moved to a desktop', async () => {
    const network = new MemorySyncNetwork()
    const cloud = network.device().asSync()
    const home = new MemoryPersistence()
    home.start('typed', Date.now(), 1)
    const here = new SessionMirror(OWNER, cloud, home as never, tuning, vi.fn())
    mirrors.push(here)
    await here.start()
    const names = (await cloud.openDocument(OWNER, 'devices')).doc.getMap('names')
    const index = (await cloud.openDocument(OWNER, 'sessions/index')).doc.getMap('sessions')
    const header = home.logs.get('typed')!.header
    names.set(cloud.status(OWNER).device!, { name: 'Aeven Cloud', alwaysOn: true })
    names.set('laptop', { name: 'laptop', seenAt: Date.now() })
    // A conversation no device has run yet stays here although a desktop is on, until the user chooses that desktop.
    expect(here.homeOf('fresh' as never)).toBeUndefined()
    expect(here.placementOf('fresh' as never)?.home).toBeUndefined()
    await here.moveTo('fresh' as never, 'laptop')
    expect(here.homeOf('fresh' as never)).toEqual({ device: 'laptop', name: 'laptop' })
    // One whose last turn a present desktop ran is run here too; only the pin of a move sends it back.
    index.set('typed', { header, next: 1, inherited: 0, writer: 'laptop' })
    expect(here.homeOf('typed' as never)).toBeUndefined()
    index.set('typed', { header, next: 1, inherited: 0, writer: 'laptop', pinned: true })
    expect(here.homeOf('typed' as never)).toEqual({ device: 'laptop', name: 'laptop' })
    // A pinned desktop whose presence stamp is stale does not keep it.
    names.set('laptop', { name: 'laptop', seenAt: Date.now() - tuning.presenceWindowMs - 1 })
    expect(here.homeOf('typed' as never)).toBeUndefined()
  })

  it('holds forwarded input until the writing device is back, and applies what waited when it starts', async () => {
    const network = new MemorySyncNetwork()
    const syncA = network.device()
    const homeA = new MemoryPersistence()
    homeA.start('later', Date.now(), 1)
    const first = new SessionMirror(OWNER, syncA.asSync(), homeA as never, tuning, vi.fn())
    mirrors.push(first)
    expect(first.runnerOf('later' as never)).toBeUndefined()
    await first.start()
    first.publishLive('later' as never, { running: true })
    const b = new SessionMirror(OWNER, network.device().asSync(), new MemoryPersistence() as never, tuning, vi.fn())
    mirrors.push(b)
    await b.start()
    await vi.waitFor(() => { expect(b.runnerOf('later' as never)).toBeDefined() })
    await first.dispose()
    await b.forward('later' as never, { operation: 'prompt', request: { text: 'while away' } })
    await new Promise(resolve => setTimeout(resolve, 2))
    await b.forward('later' as never, { operation: 'cancel', request: {} })
    const delivered: string[] = []
    const collect = (_id: string, input: { operation: string }): Promise<void> => {
      delivered.push(input.operation)
      return Promise.resolve()
    }
    const again = new SessionMirror(OWNER, syncA.asSync(), homeA as never, tuning, vi.fn(), undefined, undefined, collect)
    mirrors.push(again)
    await again.start()
    // The device the input was typed on does not run it here; the writing device does, once it holds a turn.
    expect(await again.claim('later' as never)).toEqual({ claimed: true })
    await again.holdRunner('later' as never, true)
    await vi.waitFor(() => { expect(delivered).toEqual(['prompt', 'cancel']) })
  })

  it('starts a mirror when sync serves an account, catches up when it comes back online, and reports a failed start', async () => {
    const network = new MemorySyncNetwork()
    const device = network.device('connecting')
    const home = new MemoryPersistence()
    const ctx = new Context()
    const sync = device.asSync()
    let failOpen = false
    const openDocument = sync.openDocument.bind(sync)
    sync.openDocument = (owner: string, name: string) => failOpen ? Promise.reject(new Error('locked')) : openDocument(owner, name)
    ctx.provide('sync', sync)
    ctx.provide('sessionPersistence', home as never)
    const warnings: string[] = []
    const spy = vi.spyOn(ctx.logger, 'warn').mockImplementation((message: unknown) => { warnings.push(String(message)) })
    const fiber = ctx.plugin(SessionSync, {
      publishConcurrency: 4, compressionQuality: 4,
      publishMs: 250, scanMs: 250, batchBytes: 2_000, backfillDays: 30, liveMs: 5, tailEvents: 2_000, pauseMs: 0, outboxLimit: 1000,
      publishTimeoutMs: 120_000,
      runnerLease: { ttlMs: 30_000, renewMs: 10_000 },
      inputGraceMs: 100, remoteFallbackMs: 300, presenceWindowMs: 150_000,
      inputExpiryMs: 1_000, attachmentWaitMs: 1_000, attachmentRetryMs: 10, attachmentRequestTtlMs: 60_000, importConcurrency: 4,
      withdrawErasures: [], publishedRoutes: [],
    })
    await fiber
    ctx.emit('sync/status', OWNER)
    device.setState('online')
    ctx.emit('sync/status', OWNER)
    home.start('s', Date.now(), 3)
    await vi.waitFor(() => { expect(network.streams.get('sessions/s')).toBeDefined() })
    // A commit to a session of the account publishes it at once; one without an account is not the mirror's.
    home.add('s', 1)
    ctx.emit('session-persistence/append', home.logs.get('s')!.header, [])
    ctx.emit('session-persistence/append', { ...home.logs.get('s')!.header, owner: undefined } as never, [])
    await vi.waitFor(() => { expect(network.streams.get('sessions/s')!.length).toBeGreaterThan(1) })
    // Input another device forwards for a session this Host writes reaches this Host's listeners.
    const inputs: unknown[] = []
    ctx.on('session-handoff/input', (owner, sessionId, input) => { inputs.push([owner, sessionId, input.operation]); return Promise.resolve() })
    expect(ctx.sessionHandoff.runnerOf(OWNER, 's' as never)).toBeUndefined()
    expect([...ctx.sessionHandoff.runElsewhere(OWNER)]).toEqual([])
    const lives: string[] = []
    ctx.on('session-handoff/live', (_owner, sessionId) => { lives.push(sessionId) })
    ctx.sessionHandoff.publishLive(OWNER, 's' as never, { running: true })
    ctx.sessionHandoff.publishLive('nobody', 's' as never, { running: true })
    expect(ctx.sessionHandoff.liveOf(OWNER, 's' as never)).toBeUndefined()
    expect(ctx.sessionHandoff.liveOf('nobody', 's' as never)).toBeUndefined()
    expect(ctx.sessionHandoff.runnerOf('nobody', 's' as never)).toBeUndefined()
    // This Host publishes the session's live state itself, so no other device runs it.
    expect([...ctx.sessionHandoff.runElsewhere(OWNER)]).toEqual([])
    expect([...ctx.sessionHandoff.runElsewhere('nobody')]).toEqual([])
    await expect(ctx.sessionHandoff.forward('nobody', 's' as never, { operation: 'cancel', request: {} })).rejects.toThrow(/does not serve/)
    const other = new SessionMirror(OWNER, network.device().asSync(), new MemoryPersistence() as never, tuning, vi.fn())
    mirrors.push(other)
    await other.start()
    await vi.waitFor(() => { expect(other.runnerOf('s' as never)).toBeDefined() })
    // The Host runs the turn the forwarded cancel belongs to.
    expect(await ctx.sessionHandoff.claim(OWNER, 's' as never)).toEqual({ claimed: true })
    await ctx.sessionHandoff.holdRunner(OWNER, 's' as never, true)
    await other.forward('s' as never, { operation: 'cancel', request: {} })
    await vi.waitFor(() => { expect(inputs).toEqual([[OWNER, 's', 'cancel']]) })
    const writer = await network.device().asSync().openDocument(OWNER, 'sessions/live')
    writer.doc.getMap('sessions').set('s', { device: 'elsewhere', live: { running: true } })
    await vi.waitFor(() => { expect(lives).toContain('s') })
    // Another device runs the session now, so this Host reads it as written elsewhere and sends nothing back to itself.
    expect(ctx.sessionHandoff.runnerOf(OWNER, 's' as never)).toEqual({ device: 'elsewhere', name: '' })
    expect([...ctx.sessionHandoff.runElsewhere(OWNER)]).toEqual(['s'])
    device.setState('offline')
    ctx.emit('sync/status', OWNER)
    home.failSnapshots = true
    await vi.waitFor(() => { expect(warnings.some(warning => warning.includes('disk unavailable'))).toBe(true) })
    device.setState('disabled')
    ctx.emit('sync/status', 'not-enrolled')
    failOpen = true
    device.setState('online')
    ctx.emit('sync/status', 'other-owner')
    await vi.waitFor(() => { expect(warnings.some(warning => warning.includes('locked'))).toBe(true) })
    await fiber.dispose()
    spy.mockRestore()
  })
})

describe('withdrawn erasures', () => {
  it('lists a stored copy of an erased session again instead of erasing it, once per device', async () => {
    const network = new MemorySyncNetwork()
    const homeA = new MemoryPersistence()
    homeA.start('s1', Date.now(), 3)
    const a = mirror(network.device(), homeA).mirror
    await a.start()
    await a.publish()
    const deviceB = network.device()
    const homeB = new MemoryPersistence()
    const b = mirror(deviceB, homeB).mirror
    await b.start()
    await vi.waitFor(() => { expect(count(homeB, 's1')).toBe(3) })
    await b.dispose()

    // Device A erases the session while device B is away.
    await homeA.delete('s1')
    a.erased('s1' as SessionId, 'local')
    expect(a.isErased('s1')).toBe(true)

    const erase = vi.fn(async () => {})
    const restarted = (): SessionMirror => {
      const created = new SessionMirror(OWNER, deviceB.asSync(), homeB as never, { ...tuning, withdrawErasures: ['s1'] },
        vi.fn(), undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, undefined, erase)
      mirrors.push(created)
      return created
    }
    const b2 = restarted()
    await b2.start()
    expect(erase).not.toHaveBeenCalled()
    expect(b2.isErased('s1')).toBe(false)
    expect(b2.catalog().find(entry => entry.header.id === 's1')?.next).toBe(3)
    // Device A imports the history again from the relay stream.
    await vi.waitFor(() => { expect(count(homeA, 's1')).toBe(3) })
    expect(homeA.logs.get('s1')!.events.map(event => event.seq)).toEqual([0, 1, 2])
    await b2.dispose()

    // Erasing it again stands: the withdrawal already ran on device B.
    await homeA.delete('s1')
    a.erased('s1' as SessionId, 'local')
    const b3 = restarted()
    await b3.start()
    expect(b3.isErased('s1')).toBe(true)
    await vi.waitFor(() => { expect(erase).toHaveBeenCalledWith('s1', undefined) })
  })
})
