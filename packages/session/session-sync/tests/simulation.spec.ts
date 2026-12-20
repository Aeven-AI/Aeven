/**
 * Several devices of one account send input into one conversation while some lose their connection or restart.
 * Every message must end up in the shared history exactly once, every command must run exactly once, and every
 * edit must be applied, unless the device it was typed on is told otherwise; and every device must end with the
 * same history. The order of events is drawn from a seed, so a failure replays.
 *
 * It takes minutes, so the unit suite skips it: `pnpm run test:simulation` runs it, and `AVN_SIMULATION_SEEDS`
 * picks how many seeds, or `AVN_SIMULATION_SEED` one seed to replay.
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
  inputGraceMs: 100, remoteFallbackMs: 200, presenceWindowMs: 150_000, inputExpiryMs: 30_000,
  attachmentWaitMs: 100, attachmentRetryMs: 10, attachmentRequestTtlMs: 60_000,
  importConcurrency: 4,
  withdrawErasures: [],
}

/** What applied where: commands and edits have effects outside the history, so they are counted, not read back. */
const effects = new Map<string, number>()
const ran = (id: string): void => { effects.set(id, (effects.get(id) ?? 0) + 1) }

type Kind = 'prompt' | 'command' | 'edit' | 'rename' | 'cancel'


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
    // The relay takes a stream batch only from a connected device; until then the device keeps it, and like an
    // outbox it sends later batches after the ones it still holds.
    sync.appendStream = (owner: string, name: string, payload: Uint8Array): Promise<void> => {
      if (link.state === 'online' && this.held.length === 0) return append(owner, name, payload)
      this.held.push({ name, payload })
      return Promise.resolve()
    }
    this.sync = sync
    this.flush = async () => {
      while (this.held.length > 0 && link.state === 'online') {
        const { name, payload } = this.held[0]!
        await append(OWNER, name, payload)
        this.held.shift()
      }
    }
  }

  private readonly flush: () => Promise<void>
  readonly turns: Promise<void>[] = []

  async start(): Promise<void> {
    this.mirror = new SessionMirror(
      OWNER, this.sync, this.persistence as never, tuning, vi.fn(), undefined, undefined,
      async (_id, input) => {
        const request = input.request as { requestId: string }
        if (input.operation === 'prompt') await this.run(request)
        else if (input.operation === 'command' || input.operation === 'edit') {
          input.started?.()
          await pause(5)
          ran(request.requestId)
        }
      },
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
      // The Host reports every commit to the mirror.
      this.mirror.appended(log.header, log.events.slice(-1))
    }
    push('user/message', { id: requestId, content: [{ type: 'text', text: requestId }], source: { kind: 'user', rpcId: requestId } })
    const mirror = this.mirror
    this.turns.push(pause(150).then(async () => {
      push('assistant/message', { text: `answer to ${requestId}` })
      await mirror.holdRunner(ID, false)
    }))
  }

  /** Send one input here: apply it when this device may, else send it to the device that does. */
  async type(requestId: string, kind: Kind): Promise<void> {
    const request = kind === 'command'
      ? { requestId, line: requestId }
      : { requestId, mode: 'queue', text: requestId, content: [{ type: 'text', text: requestId }] }
    // A Stop only means something to a turn running elsewhere.
    if (kind !== 'cancel' && this.persistence.logs.has(ID) && (await this.mirror.claim(ID)).claimed) {
      if (kind === 'prompt') await this.run(request)
      else if (kind !== 'rename') ran(requestId)
      await this.mirror.endChange(ID)
    } else await this.mirror.forward(ID, { operation: kind, request })
  }

  async connect(online: boolean): Promise<void> {
    this.link.setState(online ? 'online' : 'offline')
    if (!online) return
    await this.flush()
    this.mirror.reconnected()
  }

  async restart(): Promise<void> {
    await Promise.all(this.turns.splice(0))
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
  effects.clear()
  const next = random(seed)
  const network = new MemorySyncNetwork()
  for (let index = 0; index < 3; index++) devices.push(new Device(network.device()))
  const [first] = devices
  first!.persistence.start(ID, Date.now(), 1)
  for (const device of devices) await device.start()
  await vi.waitFor(() => { expect(devices.every(device => device.events().length === 1)).toBe(true) }, { timeout: 5_000 })

  const sent: Array<{ id: string; kind: Kind }> = []
  const log: string[] = []
  for (let step = 0; step < 30; step++) {
    const device = devices[Math.floor(next() * devices.length)]!
    const name = device.link.id
    const roll = next()
    if (roll < 0.55) {
      const pick = next()
      const kind: Kind = pick < 0.55 ? 'prompt' : pick < 0.7 ? 'command' : pick < 0.82 ? 'edit' : pick < 0.92 ? 'rename' : 'cancel'
      const requestId = `${kind}-${String(step)}`
      sent.push({ id: requestId, kind })
      log.push(`${name} sends ${requestId} (${device.link.state})`)
      await device.type(requestId, kind)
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
  for (const device of devices) await Promise.all(device.turns)

  const history = (device: Device): string => JSON.stringify(device.events())
  const reported = (): string[] => devices.flatMap(device => device.mirror.inputFailures().map(failure => failure.text))
  const applied = ({ id, kind }: { id: string; kind: Kind }): number => {
    if (kind === 'prompt') return first!.asked().filter(asked => asked === id).length
    return effects.get(id) ?? 0
  }
  // A Stop with no turn to stop expires, and only the newest waiting rename applies.
  const owed = sent.filter(({ kind }) => kind === 'prompt' || kind === 'command' || kind === 'edit')
  const missing = (): string[] => owed.filter(input => applied(input) === 0 && !reported().includes(input.id)).map(input => input.id)
  const agree = (): boolean => devices.every(device => history(device) === history(first!))
  await vi.waitFor(() => { expect(missing().length === 0 && agree()).toBe(true) }, { timeout: 12_000, interval: 100 })
    .catch(() => undefined)

  return {
    lost: missing(),
    twice: owed.filter(input => applied(input) > 1).map(input => input.id),
    agree: agree(),
    log,
  }
}

/** The seeds a run was asked for; none outside an opted-in run. */
function seeds(): number[] {
  const { AVN_SIMULATION_SEED: one, AVN_SIMULATION_SEEDS: count } = process.env
  if (one !== undefined) return [Number(one)]
  return Array.from({ length: Number(count ?? 0) }, (_, index) => index + 100)
}

describe.skipIf(seeds().length === 0)('several devices sending input into one conversation', () => {
  it.each(seeds().length === 0 ? [0] : seeds())('applies every input once and keeps one history (seed %i)', async (seed) => {
    const result = await scenario(seed)
    expect(result, result.log.join('\n')).toMatchObject({ lost: [], twice: [], agree: true })
  }, 40_000)
})
