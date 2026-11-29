/**
 * Several devices of one account type into one conversation while some lose their connection or restart. Every
 * message must end up in the shared history exactly once, or be reported to the device it was typed on, and every
 * device must end with the same history. The order of events is drawn from a seed, so a failure replays.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionEvent, SessionId } from '@aeven/session'
import type { Sync } from '@aeven/sync'
import { MemorySyncNetwork, type MemorySyncDevice } from '../../../sync/sync/tests/memory.ts'
import { SessionMirror, type SessionSyncTuning } from '../src/mirror.ts'
import { MemoryPersistence } from './persistence.ts'

const OWNER = 'owner-1'
const ID = 'shared' as SessionId
const tuning: SessionSyncTuning = {
  publishConcurrency: 4, compressionQuality: 4,
  publishMs: 20, scanMs: 20, batchBytes: 100_000, backfillDays: 30, liveMs: 5, tailEvents: 2_000, pauseMs: 0, outboxLimit: 1000,
  publishTimeoutMs: 120_000,
  runnerLease: { ttlMs: 1_000, renewMs: 100 },
  inputGraceMs: 100, remoteFallbackMs: 200, presenceWindowMs: 150_000, inputExpiryMs: 30_000, attachmentWaitMs: 100, attachmentRetryMs: 10,
  importConcurrency: 4,
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms) })

/** Mulberry32: a small seeded generator, so a run replays from its seed. */
function random(seed: number): () => number {
  let state = seed
  return () => {
    state = (state + 0x6D2B79F5) | 0
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state)
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296
  }
}

/** One device of the account: its log, its connection, and a stand-in Host that answers each message with one turn. */
class Device {
  readonly persistence = new MemoryPersistence()
  mirror!: SessionMirror
  private readonly held: Array<{ name: string; payload: Uint8Array }> = []
  private readonly sync: Sync

  constructor(readonly link: MemorySyncDevice) {
    const sync = link.asSync()
    const append = sync.appendStream.bind(sync)
    // The relay takes a stream batch only from a connected device; until then the device keeps it.
    sync.appendStream = (owner: string, name: string, payload: Uint8Array): Promise<void> => {
      if (link.state === 'online') return append(owner, name, payload)
      this.held.push({ name, payload })
      return Promise.resolve()
    }
    this.sync = sync
    this.flush = async () => {
      for (const { name, payload } of this.held.splice(0)) await append(OWNER, name, payload)
    }
  }

  private readonly flush: () => Promise<void>

  async start(): Promise<void> {
    this.mirror = new SessionMirror(
      OWNER, this.sync, this.persistence as never, tuning, vi.fn(), undefined, undefined,
      async (_id, input) => { if (input.operation === 'prompt') await this.run(input.request as { requestId: string }) },
    )
    await this.mirror.start()
  }

  events(): readonly SessionEvent[] {
    return this.persistence.logs.get(ID)?.events ?? []
  }

  asked(): string[] {
    return this.events().flatMap((event) => {
      const rpcId = (event.data as { source?: { rpcId?: string } }).source?.rpcId
      return (event.type as string) === 'user/message' && rpcId !== undefined ? [rpcId] : []
    })
  }

  /** Answer one message: what the Session Controller and agent loop do for a prompt this device runs. */
  async run({ requestId }: { requestId: string }): Promise<void> {
    if (this.asked().includes(requestId)) return
    await this.mirror.holdRunner(ID, true)
    const log = this.persistence.logs.get(ID)!
    const push = (type: string, data: unknown): void => {
      log.events.push({ type, seq: log.events.length, time: Date.now(), data } as unknown as SessionEvent)
      log.revision++
    }
    push('user/message', { id: requestId, content: [{ type: 'text', text: requestId }], source: { kind: 'user', rpcId: requestId } })
    await pause(10)
    push('assistant/message', { text: `answer to ${requestId}` })
    await this.mirror.holdRunner(ID, false)
  }

  /** Type a message here: run it when this device may, else send it to the device that does. */
  async type(requestId: string): Promise<void> {
    const request = { requestId, mode: 'queue', content: [{ type: 'text', text: requestId }] }
    if (this.persistence.logs.has(ID) && (await this.mirror.claim(ID)).claimed) await this.run({ requestId })
    else await this.mirror.forward(ID, { operation: 'prompt', request })
  }

  async connect(online: boolean): Promise<void> {
    this.link.setState(online ? 'online' : 'offline')
    if (!online) return
    await this.flush()
    this.mirror.reconnected()
  }

  async restart(): Promise<void> {
    await this.mirror.dispose()
    await this.start()
  }
}

const devices: Device[] = []
afterEach(async () => { await Promise.all(devices.splice(0).map(device => device.mirror.dispose())) })

/**
 * Run one seeded scenario to quiescence.
 * @param seed - the scenario.
 * @returns what was lost, what was applied twice, and whether the histories agree.
 */
async function scenario(seed: number): Promise<{ lost: string[]; twice: string[]; agree: boolean; log: string[] }> {
  const next = random(seed)
  const network = new MemorySyncNetwork()
  for (let index = 0; index < 3; index++) devices.push(new Device(network.device()))
  const [first] = devices
  first!.persistence.start(ID, Date.now(), 1)
  for (const device of devices) await device.start()
  await vi.waitFor(() => { expect(devices.every(device => device.events().length === 1)).toBe(true) }, { timeout: 5_000 })

  const sent: string[] = []
  const log: string[] = []
  for (let step = 0; step < 30; step++) {
    const device = devices[Math.floor(next() * devices.length)]!
    const name = device.link.id
    const roll = next()
    if (roll < 0.55) {
      const requestId = `m${String(step)}`
      sent.push(requestId)
      log.push(`${name} types ${requestId} (${device.link.state})`)
      await device.type(requestId)
    } else if (roll < 0.75) {
      log.push(`${name} offline`)
      await device.connect(false)
    } else if (roll < 0.9) {
      log.push(`${name} online`)
      await device.connect(true)
    } else {
      log.push(`${name} restarts`)
      await device.restart()
    }
    await pause(Math.floor(next() * 60))
  }
  for (const device of devices) await device.connect(true)

  const history = (device: Device): string => JSON.stringify(device.events())
  const reported = (): string[] => devices.flatMap(device => device.mirror.inputFailures().map(failure => failure.text))
  const accounted = (): boolean => sent.every(id => first!.asked().includes(id) || reported().includes(id))
    && devices.every(device => history(device) === history(first!))
  await vi.waitFor(() => { expect(accounted()).toBe(true) }, { timeout: 12_000, interval: 100 }).catch(() => undefined)

  const asked = first!.asked()
  return {
    lost: sent.filter(id => !asked.includes(id) && !reported().includes(id)),
    twice: sent.filter(id => asked.indexOf(id) !== asked.lastIndexOf(id)),
    agree: devices.every(device => history(device) === history(first!)),
    log,
  }
}

describe('several devices typing into one conversation', () => {
  it.each([1, 2, 3, 4, 100, 103, 111, 112])('keeps every message exactly once and one history (seed %i)', async (seed) => {
    const result = await scenario(seed)
    expect(result, result.log.join('\n')).toMatchObject({ lost: [], twice: [], agree: true })
  }, 40_000)
})
