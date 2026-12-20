/**
 * An input waiting in the shared inbox starts its work on one device: a device cut off from the others leaves what they
 * may have received to a connected one, and applies at once only what never left it. No input is lost either way.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionId } from '@aeven/session'
import type { Sync } from '@aeven/sync'
import { MemorySyncNetwork, type MemorySyncDevice } from '../../../sync/sync/tests/memory.ts'
import { SessionMirror, type SessionSyncTuning } from '../src/mirror.ts'
import { MemoryPersistence } from './persistence.ts'

const OWNER = 'owner-1'
const ID = 'chat' as SessionId
const tuning: SessionSyncTuning = {
  publishConcurrency: 4, compressionQuality: 4,
  publishMs: 20, scanMs: 20, batchBytes: 100_000, backfillDays: 30, liveMs: 5, tailEvents: 2_000, pauseMs: 0, outboxLimit: 1000,
  publishTimeoutMs: 120_000,
  runnerLease: { ttlMs: 30_000, renewMs: 10_000 },
  inputGraceMs: 20, remoteFallbackMs: 40, presenceWindowMs: 150_000, inputExpiryMs: 1_000,
  attachmentWaitMs: 1_000, attachmentRetryMs: 10, attachmentRequestTtlMs: 60_000,
  importConcurrency: 4,
  withdrawErasures: [],
}
const mirrors: SessionMirror[] = []
afterEach(async () => { await Promise.all(mirrors.splice(0).map(mirror => mirror.dispose())) })

/** One device of the account, and the inputs it applied. */
interface Device {
  link: MemorySyncDevice
  sync: Sync
  applied: string[]
  /** The times this device uses, which a test can change while it runs. */
  tuning: SessionSyncTuning
  mirror: SessionMirror
  /** While set, an input this device applies is not done before it settles. */
  working?: Promise<void>
  start(): Promise<void>
}

async function devices(count: number): Promise<Device[]> {
  const network = new MemorySyncNetwork()
  const all = Array.from({ length: count }, (_, index): Device => {
    const link = network.device()
    const home = new MemoryPersistence()
    if (index === 0) home.start(ID, Date.now(), 3)
    const sync = link.asSync()
    const device: Device = {
      link, sync, applied: [], tuning: { ...tuning }, mirror: undefined as never,
      start: async () => {
        device.mirror = new SessionMirror(OWNER, sync, home as never, device.tuning, vi.fn(), undefined, undefined, (_id, input) => {
          input.started?.()
          device.applied.push((input.request as { requestId: string }).requestId)
          return (device.working ?? Promise.resolve()).then(() => device.mirror.endChange(ID))
        })
        mirrors.push(device.mirror)
        await device.mirror.start()
      },
    }
    return device
  })
  for (const device of all) await device.start()
  await vi.waitFor(() => { for (const device of all) expect(device.mirror.shared(ID)).toBe(true) })
  return all
}

const input = (operation: string) => ({ operation, request: { requestId: operation, mode: 'queue', text: operation, line: operation, content: [] } })
/** Longer than every wait before a device takes an input another one was sent or typed. */
const pastEveryWait = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 150) })

describe.each(['prompt', 'edit', 'command', 'retry'])('a waiting %s', (operation) => {
  it('is applied once, by the connected device, when the devices that have it lose each other', async () => {
    const [typing, other, third, holder] = await devices(4) as [Device, Device, Device, Device]
    // A fourth device holds the session's lease, so the input waits in the inbox of every device.
    await holder.mirror.dispose()
    const lease = `sessions/${ID}`
    expect((await holder.sync.acquireLease(OWNER, lease, 30_000)).granted).toBe(true)
    await typing.mirror.forward(ID, input(operation))
    await pastEveryWait()
    expect([typing, other, third].map(device => device.applied)).toEqual([[], [], []])
    typing.link.setState('offline')
    third.link.setState('offline')
    await pastEveryWait()
    await holder.sync.releaseLease(OWNER, lease)
    await vi.waitFor(() => { expect(other.applied).toEqual([operation]) })
    await pastEveryWait()
    for (const device of [typing, third]) {
      device.link.setState('online')
      device.mirror.reconnected()
    }
    await pastEveryWait()
    expect([typing, other, third].map(device => device.applied)).toEqual([[], [operation], []])
  })

  it('is applied once when two devices each run a turn that started without a connection', async () => {
    const [typing, left, right] = await devices(3) as [Device, Device, Device]
    for (const device of [left, right]) {
      device.link.setState('offline')
      expect(await device.mirror.claim(ID)).toEqual({ claimed: true })
      await device.mirror.holdRunner(ID, true)
    }
    // The device the input was typed on sent it and shut down, so the other two decide.
    await typing.mirror.dispose()
    const { doc } = await typing.sync.openDocument(OWNER, 'sessions/inbox')
    doc.getMap('inputs').set('0000000000000001:sent', { session: ID, from: typing.link.id, at: Date.now(), input: input(operation) })
    for (const device of [left, right]) {
      device.link.setState('online')
      // What the other device writes takes a moment to arrive, as it does through a relay.
      const receive = device.link.receive.bind(device.link)
      vi.spyOn(device.link, 'receive').mockImplementation((name, update) => { setTimeout(() => { receive(name, update) }, 20) })
    }
    for (const device of [left, right]) device.mirror.reconnected()
    await pastEveryWait()
    // Neither turn holds the session's lease, so the input waits for the first one that ends.
    expect([left.applied, right.applied]).toEqual([[], []])
    await left.mirror.holdRunner(ID, false)
    await vi.waitFor(() => { expect(left.applied).toEqual([operation]) })
    await pastEveryWait()
    await right.mirror.holdRunner(ID, false)
    await pastEveryWait()
    expect([left.applied, right.applied]).toEqual([[operation], []])
  })

  it('is applied by its own device once it is connected again when no other device took it', async () => {
    const [typing, other] = await devices(2) as [Device, Device]
    await other.mirror.dispose()
    await typing.mirror.forward(ID, input(operation))
    typing.link.setState('offline')
    await pastEveryWait()
    typing.link.setState('online')
    typing.mirror.reconnected()
    await vi.waitFor(() => { expect(typing.applied).toEqual([operation]) })
  })

  it('is applied without a connection when it never left the device, also after a restart', async () => {
    const [typing, other] = await devices(2) as [Device, Device]
    typing.link.setState('offline')
    await typing.mirror.forward(ID, input(operation))
    await typing.mirror.dispose()
    await typing.start()
    await vi.waitFor(() => { expect(typing.applied).toEqual([operation]) })
    typing.link.setState('online')
    typing.mirror.reconnected()
    await pastEveryWait()
    expect(other.applied).toEqual([])
  })
})

it('leaves a command to the device whose mark arrives after this one took the lease', async () => {
  const [typing, other] = await devices(2) as [Device, Device]
  const { doc } = await other.sync.openDocument(OWNER, 'sessions/inbox')
  const inbox = doc.getMap<Record<string, unknown>>('inputs')
  // The device that held the lease took the command; this device receives its mark only by catching up.
  const names = (await other.sync.openDocument(OWNER, 'devices')).doc.getMap('names')
  names.set(typing.link.id, { name: 'typing' })
  const late = vi.spyOn(other.sync, 'synchronize').mockImplementation(() => {
    for (const [key, entry] of inbox.entries()) inbox.set(key, { ...entry, ran: typing.link.id })
    return Promise.resolve()
  })
  await typing.mirror.dispose()
  inbox.set('0000000000000001:late', { session: ID, from: typing.link.id, at: 1, input: input('command') })
  other.mirror.reconnected()
  await vi.waitFor(() => { expect(late).toHaveBeenCalled() })
  await pastEveryWait()
  expect(other.applied).toEqual([])
  // The lease is free again for the device that applies it.
  expect((await typing.sync.acquireLease(OWNER, `sessions/${ID}`, 1_000)).granted).toBe(true)
})

describe('a turn that answers an input the other devices have too', () => {
  /** Device `working` applies a prompt typed on `typing`, and its turn has not ended. */
  async function working() {
    const [typing, device] = await devices(2) as [Device, Device]
    let finish = (): void => {}
    device.working = new Promise((resolve) => { finish = resolve })
    // The typing device runs a turn, so its prompt waits in the inbox, and then leaves it to the other one.
    const lease = `sessions/${ID}`
    expect((await typing.sync.acquireLease(OWNER, lease, 30_000)).granted).toBe(true)
    await typing.mirror.forward(ID, input('prompt'))
    await typing.mirror.dispose()
    await typing.sync.releaseLease(OWNER, lease)
    await vi.waitFor(() => { expect(device.applied).toEqual(['prompt']) }, { timeout: 5_000 })
    const abort = new AbortController()
    /** Whether a step the turn starts now is held, after the time any step is let through in. */
    const held = async (): Promise<boolean> => {
      const step = device.mirror.mayContinue(ID, abort.signal).then(() => false)
      return await Promise.race([step, pastEveryWait().then(() => true)])
    }
    const lapse = (): void => { vi.setSystemTime(Date.now() + tuning.inputExpiryMs) }
    return { device, finish, held, lapse, abort }
  }

  beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: Date.now() }) })
  afterEach(() => { vi.useRealTimers() })

  it('goes on without a connection only while they still wait for it, and again once it is back', async () => {
    const { device, finish, held, lapse } = await working()
    expect(await held()).toBe(false)
    device.link.setState('offline')
    expect(await held()).toBe(false)
    lapse()
    const step = device.mirror.mayContinue(ID, new AbortController().signal)
    expect(await held()).toBe(true)
    device.link.setState('online')
    await step
    expect(await held()).toBe(false)
    finish()
  })

  it('goes on while they reach it on the local network, and when the person stops it', async () => {
    const { device, finish, held, lapse, abort } = await working()
    device.link.setState('offline')
    lapse()
    device.link.lan = true
    expect(await held()).toBe(false)
    device.link.lan = false
    const step = device.mirror.mayContinue(ID, abort.signal)
    abort.abort()
    await step
    finish()
  })

  it('stops waiting once this device closes its sync', async () => {
    const { device, finish, lapse } = await working()
    device.tuning.inputGraceMs = 60_000
    device.link.setState('offline')
    lapse()
    let waits = true
    const step = device.mirror.mayContinue(ID, new AbortController().signal).then(() => { waits = false })
    await pastEveryWait()
    expect(waits).toBe(true)
    const closed = device.mirror.dispose()
    await step
    finish()
    await closed
  })

  it('goes on without a connection when the prompt was typed on this device and never left it', async () => {
    const [typing] = await devices(1) as [Device]
    typing.link.setState('offline')
    let finish = (): void => {}
    typing.working = new Promise((resolve) => { finish = resolve })
    await typing.mirror.forward(ID, input('prompt'))
    await vi.waitFor(() => { expect(typing.applied).toEqual(['prompt']) }, { timeout: 5_000 })
    vi.setSystemTime(Date.now() + 2 * tuning.inputExpiryMs)
    await typing.mirror.mayContinue(ID, new AbortController().signal)
    finish()
  })
})
