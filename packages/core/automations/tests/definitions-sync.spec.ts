/**
 * Automations across two devices of one account: a definition created on one device reaches the other, an
 * edit travels with a newer timestamp, a removal travels as a tombstone, an occurrence that comes due is
 * admitted by one device of the account rather than by each of them, whichever device holds the claim runs an
 * automation another device created, a device without the claim waits for it instead of retrying, and a
 * manual run stops on the Host that executes it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SessionId } from '@aeven/session'
import { MemorySyncNetwork, type MemorySyncDevice } from '../../../sync/sync/tests/memory.ts'
import type { AutomationInput, AutomationSchedule } from '../src/types.ts'
import { advanceUntil, listAutomations, mountAutomations, QUIET_SCHEDULE } from './harness.ts'
import type { AutomationHarness } from './harness.ts'

/** The account both devices are signed in to. */
const OWNER = 'owner-1'
/** Every hour at :05, so one occurrence is five minutes after the fixed clock start. */
const HOURLY: AutomationSchedule = { kind: 'hours', everyHours: 1, atMinute: 5, timeZone: 'UTC' }
const START = '2026-06-01T00:00:00.000Z'

const harnesses: AutomationHarness[] = []

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  vi.setSystemTime(new Date(START))
})

afterEach(async () => {
  await Promise.all(harnesses.splice(0).map(harness => harness.dispose()))
  vi.useRealTimers()
})

/** A device of the account, signed in, sharing the account's sync network with its siblings. */
async function device(_network: MemorySyncNetwork, sync: MemorySyncDevice, cloud = false) {
  const harness = await mountAutomations(cloud ? { placement: { kind: 'cloud', provides: [] } } : {})
  harnesses.push(harness)
  harness.ctx.provide('sync', sync.asSync())
  harness.ctx.emit('sync/status', OWNER)
  return harness
}

/** Create one automation as the account's signed-in user on this device. */
function create(harness: AutomationHarness, overrides: Partial<AutomationInput> = {}) {
  const agent = { ctx: harness.ctx, session: { id: SessionId('definitions-sync-root'), header: { owner: OWNER }, turnClientApp: () => undefined } }
  return harness.automations.create({
    name: 'Nightly report',
    prompt: 'Write the nightly report and verify its numbers.',
    triggers: [{ kind: 'schedule', schedule: QUIET_SCHEDULE }],
    permission: 'read-only',
    ...overrides,
  }, agent as never)
}

const names = async (harness: AutomationHarness) => (await listAutomations(harness)).definitions.map(definition => definition.name)

describe('automation definitions across devices', () => {
  it('runs a cloud bot on the cloud Host after the requesting desktop stops', async () => {
    const network = new MemorySyncNetwork()
    const desktopSync = network.device()
    const desktop = await device(network, desktopSync)
    const cloud = await device(network, network.device(), true)
    const created = await create(desktop, { requires: [] })
    await advanceUntil(0, async () => (await names(cloud)).includes(created.name) ? true : undefined, 'the cloud definition')
    cloud.agents.holdNextRun()
    const requested = await desktop.automations.runNow(created.id)
    const running = await advanceUntil(0, async () => (await listAutomations(cloud)).runs.find(run => run.id === requested.id && run.status === 'running'), 'cloud execution')
    expect(desktop.agents.conversations).toHaveLength(0)
    expect(cloud.agents.conversations).toHaveLength(1)
    expect(requested.admittedBy).toBe(running.admittedBy)
    expect((await listAutomations(desktop)).runs.find(run => run.id === requested.id)?.status).toBe('running')
    desktopSync.setState('offline')
    await desktop.dispose()
    harnesses.splice(harnesses.indexOf(desktop), 1)
    cloud.agents.release()
    const completed = await advanceUntil(0, async () => (await listAutomations(cloud)).runs.find(run => run.id === requested.id && run.status === 'succeeded'), 'cloud completion without the desktop')
    expect(completed.sessionId).toBe(running.sessionId)
  })

  it('queues a cloud run while the cloud Host is offline without executing on the desktop', async () => {
    const network = new MemorySyncNetwork()
    const desktop = await device(network, network.device())
    const cloudSync = network.device()
    const cloud = await device(network, cloudSync, true)
    const created = await create(desktop, { requires: [] })
    await advanceUntil(0, async () => (await names(cloud)).includes(created.name) ? true : undefined, 'the cloud definition')
    cloudSync.setState('offline')
    const requested = await desktop.automations.runNow(created.id)
    expect(requested.status).toBe('queued')
    expect(desktop.agents.conversations).toHaveLength(0)
    expect(cloud.agents.conversations).toHaveLength(0)
    cloudSync.setState('online')
    await advanceUntil(0, async () => (await listAutomations(desktop)).runs.find(run => run.id === requested.id && run.status === 'succeeded'), 'the returned cloud result')
    expect(cloud.agents.conversations).toHaveLength(1)
    expect(desktop.medium.table('automations', 'runs')[requested.id]).toMatchObject({ status: 'succeeded' })
    await desktop.automations.removeRun(requested.id)
    await advanceUntil(0, async () => (await listAutomations(cloud)).runs.length === 0 ? true : undefined, 'removed cloud history')
    expect((await listAutomations(desktop)).runs).toHaveLength(0)
  })

  it('lists and runs bots beside a run request and result it cannot read', async () => {
    const network = new MemorySyncNetwork()
    const desktop = await device(network, network.device())
    const cloud = await device(network, network.device(), true)
    const created = await create(desktop, { requires: [] })
    await advanceUntil(0, async () => (await names(cloud)).includes(created.name) ? true : undefined, 'the cloud definition')
    // Another device, or another build, wrote entries this build cannot read.
    const { doc } = await network.device().asSync().openDocument(OWNER, 'automations')
    doc.transact(() => {
      doc.getMap<unknown>('run-requests').set('run-unreadable', { run: { id: 'run-unreadable', status: 42 } })
      doc.getMap<unknown>('run-results').set('run-unreadable', { id: 'run-unreadable', status: 42 })
    })
    const requested = await desktop.automations.runNow(created.id)
    await advanceUntil(0, async () => (await listAutomations(desktop)).runs.find(run => run.id === requested.id && run.status === 'succeeded'), 'the cloud result')
    expect((await listAutomations(cloud)).runs.map(run => run.id)).toEqual([requested.id])
  })

  it('retries an interrupted desktop run in the cloud using its approved task', async () => {
    const network = new MemorySyncNetwork()
    const desktop = await device(network, network.device())
    const created = await create(desktop, { requires: [] })
    desktop.agents.holdNextRun()
    const original = await desktop.automations.runNow(created.id)
    await advanceUntil(0, async () => desktop.agents.conversations[0], 'the original desktop conversation')
    vi.spyOn(desktop.agents.conversations[0]!.session, 'snapshotEvents').mockReturnValue([])
    desktop.agents.release()
    await advanceUntil(0, async () => (await listAutomations(desktop)).runs.find(run => run.id === original.id && run.status === 'failed'), 'the failed desktop run')
    const cloud = await device(network, network.device(), true)
    await advanceUntil(0, async () => (await names(cloud)).includes(created.name) ? true : undefined, 'the cloud definition')
    const retry = await desktop.automations.retry(original.id)
    const completed = await advanceUntil(0, async () => (await listAutomations(desktop)).runs.find(run => run.id === retry.id && run.status === 'succeeded'), 'the cloud retry')
    expect(completed.retryOfRunId).toBe(original.id)
    expect(completed.definition).toEqual(original.definition)
    expect(desktop.agents.conversations).toHaveLength(1)
    expect(cloud.agents.conversations).toHaveLength(1)
    await expect(desktop.automations.retry(original.id)).rejects.toThrow('unresolved failed run')
  })

  it('does not replay an admitted cloud request after account sync reattaches', async () => {
    const network = new MemorySyncNetwork()
    const desktop = await device(network, network.device())
    const cloud = await device(network, network.device(), true)
    const created = await create(desktop, { requires: [] })
    await advanceUntil(0, async () => (await names(cloud)).includes(created.name) ? true : undefined, 'the cloud definition')
    const requested = await desktop.automations.runNow(created.id)
    await advanceUntil(0, async () => (await listAutomations(desktop)).runs.find(run => run.id === requested.id && run.status === 'succeeded'), 'the cloud result')
    cloud.ctx.emit('sync/reset', OWNER)
    cloud.ctx.emit('sync/status', OWNER)
    await advanceUntil(0, async () => (await listAutomations(cloud)).runs.find(run => run.id === requested.id), 'the retained admission')
    await vi.advanceTimersByTimeAsync(0)
    expect(cloud.agents.conversations).toHaveLength(1)
    expect(desktop.agents.conversations).toHaveLength(0)
    const next = await desktop.automations.runNow(created.id)
    await advanceUntil(0, async () => (await listAutomations(desktop)).runs.find(run => run.id === next.id && run.status === 'succeeded'), 'cloud execution after reattachment')
    expect(cloud.agents.conversations).toHaveLength(2)
  })

  it('stops a manual run executing on this desktop', async () => {
    const network = new MemorySyncNetwork()
    const desktop = await device(network, network.device())
    const created = await create(desktop, { requires: ['files'] })
    desktop.agents.holdNextRun()
    const requested = await desktop.automations.runNow(created.id)
    await advanceUntil(0, async () => (await listAutomations(desktop)).runs.find(run => run.id === requested.id && run.status === 'running'), 'desktop execution')
    await desktop.automations.stopRun(requested.id)
    const stopped = await advanceUntil(0, async () => (await listAutomations(desktop)).runs.find(run => run.id === requested.id && run.status === 'cancelled'), 'the stopped run')
    expect(stopped.error).toBe('Stopped by its owner.')
    expect(desktop.agents.conversations[0]?.agent.sent).toHaveLength(0)
    await expect(desktop.automations.stopRun(requested.id)).rejects.toThrow('already finished')
  })

  it('stops a cloud run from the desktop that requested it', async () => {
    const network = new MemorySyncNetwork()
    const desktop = await device(network, network.device())
    const cloud = await device(network, network.device(), true)
    const created = await create(desktop, { requires: [] })
    await advanceUntil(0, async () => (await names(cloud)).includes(created.name) ? true : undefined, 'the cloud definition')
    cloud.agents.holdNextRun()
    const requested = await desktop.automations.runNow(created.id)
    await advanceUntil(0, async () => (await listAutomations(cloud)).runs.find(run => run.id === requested.id && run.status === 'running'), 'cloud execution')
    await desktop.automations.stopRun(requested.id)
    const stopped = await advanceUntil(0, async () => (await listAutomations(desktop)).runs.find(run => run.id === requested.id && run.status === 'cancelled'), 'the stop reported by the cloud Host')
    expect(stopped.error).toBe('Stopped by its owner.')
    expect(desktop.agents.conversations).toHaveLength(0)
    expect(cloud.agents.conversations[0]?.agent.sent).toHaveLength(0)
  })

  it('keeps a device bot on its desktop when a cloud Host is registered', async () => {
    const network = new MemorySyncNetwork()
    const desktop = await device(network, network.device())
    const cloud = await device(network, network.device(), true)
    const created = await create(desktop, { requires: ['files'] })
    await advanceUntil(0, async () => (await names(cloud)).includes(created.name) ? true : undefined, 'the shared definition')
    const requested = await desktop.automations.runNow(created.id)
    await advanceUntil(0, async () => (await listAutomations(desktop)).runs.find(run => run.id === requested.id && run.status === 'succeeded'), 'the desktop completion')
    expect(desktop.agents.conversations).toHaveLength(1)
    expect(cloud.agents.conversations).toHaveLength(0)
    await expect(cloud.automations.runNow(created.id)).rejects.toThrow('needs your computer')
  })

  it('gives the account\'s other device a definition created here', async () => {
    const network = new MemorySyncNetwork()
    const a = await device(network, network.device())
    const b = await device(network, network.device())
    await create(a, { name: 'Weekly digest' })
    await advanceUntil(0, async () => (await names(b)).includes('Weekly digest') ? true : undefined, 'the definition on the second device')
    expect(await names(b)).toEqual(['Weekly digest'])
  })

  it('opens with the later of two writes made apart, though the earlier one hid it before this device opened', async () => {
    const before = new MemorySyncNetwork()
    const writer = before.device()
    const desktop = await device(before, writer)
    const created = await create(desktop)
    const written = (await writer.asSync().openDocument(OWNER, 'automations')).doc.getMap('definitions')
    const entry = await advanceUntil(0, () => Promise.resolve(written.get(created.id) as object | undefined), 'the published definition')
    const at = Date.parse(created.updatedAt)
    const network = new MemorySyncNetwork()
    await network.writeApart(OWNER, 'automations', 'definitions', created.id, { later: { ...entry, changedAt: at }, earlier: { changedAt: at - 1 } })
    for (const kind of ['boards', 'handoffs']) {
      await network.writeApart(OWNER, 'automations', kind, 'one', { later: { changedAt: 2000 }, earlier: { changedAt: 1000 } })
    }
    const sync = network.device()
    const late = await device(network, sync)
    await advanceUntil(0, async () => (await names(late)).includes(created.name) ? true : undefined, 'the later definition')
    const { doc } = await sync.asSync().openDocument(OWNER, 'automations')
    expect(['boards', 'handoffs'].map(kind => doc.getMap(kind).get('one'))).toEqual([{ changedAt: 2000 }, { changedAt: 2000 }])
  })

  it('carries an edit, keeps the newer change, and removes the automation on every device', async () => {
    const network = new MemorySyncNetwork()
    const a = await device(network, network.device())
    const b = await device(network, network.device())
    const created = await create(a, { name: 'Weekly digest' })
    await advanceUntil(0, async () => (await names(b)).includes('Weekly digest') ? true : undefined, 'the definition on the second device')
    await a.automations.update(created.id, { name: 'Monthly digest' })
    await advanceUntil(0, async () => (await names(b)).includes('Monthly digest') ? true : undefined, 'the edit on the second device')
    await a.automations.remove(created.id)
    await advanceUntil(0, async () => (await names(b)).length === 0 ? true : undefined, 'the removal on the second device')
    expect(await names(a)).toEqual([])
  })

  it('removes a board on every device when the device removing it has a clock behind the one that changed it', async () => {
    const network = new MemorySyncNetwork()
    const ahead = await device(network, network.device())
    const behind = await device(network, network.device())
    const stored = (harness: AutomationHarness): string[] => Object.keys(harness.medium.table('automations', 'boards'))
    const asOwner = <T>(harness: AutomationHarness, work: () => Promise<T>): Promise<T> =>
      harness.ctx.identityUsers.runAs({ id: OWNER }, work)
    const bot = await create(ahead)
    vi.setSystemTime(Date.parse(START) + 300_000)
    const board = await asOwner(ahead, () => ahead.automations.saveBoard({ name: 'Research', members: [bot.id] }))
    await advanceUntil(0, () => Promise.resolve(stored(behind).includes(board.id) ? true : undefined), 'the board on the second device')
    vi.setSystemTime(Date.parse(START) + 60_000)
    await asOwner(behind, () => behind.automations.removeBoard(board.id))
    await advanceUntil(0, () => Promise.resolve(stored(ahead).length === 0 ? true : undefined), 'the removal on the first device')
  })

  it('publishes a bot edited, and a bot and a board removed, while the account\'s document could not open', async () => {
    const network = new MemorySyncNetwork()
    const a = await device(network, network.device())
    const locked = network.device()
    const b = await device(network, locked)
    const asOwner = <T>(harness: AutomationHarness, work: () => Promise<T>): Promise<T> =>
      harness.ctx.identityUsers.runAs({ id: OWNER }, work)
    const boards = (harness: AutomationHarness): string[] => Object.keys(harness.medium.table('automations', 'boards'))
    const edited = await create(a, { name: 'Edited' })
    const removed = await create(a, { name: 'Removed' })
    const board = await asOwner(a, () => a.automations.saveBoard({ name: 'Research', members: [edited.id] }))
    await advanceUntil(0, async () => (await names(b)).length === 2 && boards(b).length === 1 ? true : undefined, 'the second device')
    locked.state = 'starting'
    b.ctx.emit('sync/reset', OWNER)
    vi.setSystemTime(Date.now() + 60_000)
    await b.automations.update(edited.id, { name: 'Edited while locked' })
    await b.automations.remove(removed.id)
    await asOwner(b, () => b.automations.removeBoard(board.id))
    locked.state = 'online'
    b.ctx.emit('sync/status', OWNER)
    await advanceUntil(0, async () => boards(a).length === 0 && (await names(a)).length === 1 ? true : undefined, 'the removals')
    await advanceUntil(0, async () => (await names(a)).includes('Edited while locked') ? true : undefined, 'the edit')
    expect(await names(b)).toEqual(['Edited while locked'])
    expect(boards(b)).toEqual([])
  })

  it('gives a synced GitHub-triggered bot an inbound key of its own on each Host, and removes it with the bot', async () => {
    const network = new MemorySyncNetwork()
    const desktop = await device(network, network.device())
    const cloud = await device(network, network.device(), true)
    const created = await create(desktop, {
      name: 'Release announcer', requires: [],
      triggers: [{ kind: 'event', source: 'github', filter: { events: ['release'], repository: 'Aeven-AI/Aeven' } }],
    })
    await advanceUntil(0, async () => (await names(cloud)).includes('Release announcer') ? true : undefined, 'the definition on the cloud Host')
    const cloudKey = await advanceUntil(0, async () => cloud.automations.webhookSecret(created.id).catch(() => undefined), 'the cloud inbound key')
    const desktopKey = await desktop.automations.webhookSecret(created.id)
    expect(cloudKey.path).toBe(desktopKey.path)
    expect(cloudKey.secret).not.toBe(desktopKey.secret)
    expect((await listAutomations(cloud)).definitions.find(definition => definition.id === created.id)?.webhook).toBe(true)
    await desktop.automations.remove(created.id)
    await advanceUntil(0, async () => (await names(cloud)).length === 0 ? true : undefined, 'the removal on the cloud Host')
    await expect(cloud.automations.webhookSecret(created.id)).rejects.toThrow()
    expect(cloud.medium.table('automation_webhooks', 'webhooks')[created.id]).toBeUndefined()
  })

  it('admits one occurrence of a due automation, not one per device', async () => {
    const network = new MemorySyncNetwork()
    const a = await device(network, network.device())
    const b = await device(network, network.device())
    await create(a, { triggers: [{ kind: 'schedule', schedule: HOURLY }] })
    await advanceUntil(0, async () => (await names(b)).includes('Nightly report') ? true : undefined, 'the definition on the second device')
    const scheduled = async () => {
      const runs = [...(await listAutomations(a)).runs, ...(await listAutomations(b)).runs]
      const admitted = runs.filter(run => run.trigger === 'schedule')
      return admitted.length > 0 ? admitted : undefined
    }
    const admitted = await advanceUntil(5 * 60_000 + 1, scheduled, 'the scheduled run')
    // Both devices hold the definition and both timers fire; the account's lease lets one admit.
    expect(admitted).toHaveLength(1)
    expect(admitted[0]?.scheduledFor).toBe('2026-06-01T00:05:00.000Z')
  })

  it('runs an automation created elsewhere on the device holding its claim, and waits for the claim instead of retrying', async () => {
    const network = new MemorySyncNetwork()
    const syncA = network.device()
    const syncB = network.device()
    const a = await device(network, syncA)
    const b = await device(network, syncB)
    const created = await create(a, { triggers: [{ kind: 'schedule', schedule: HOURLY }] })
    await advanceUntil(0, async () => (await names(b)).includes('Nightly report') ? true : undefined, 'the definition on the second device')
    // The second device holds this automation's claim when the occurrence comes due.
    network.leases.set(`automations/${created.id}`, { holder: syncB.id, expiresAt: Date.parse(START) + 3_600_000 })
    const acquire = vi.fn()
    const sync = a.ctx.sync
    const original = sync.acquireLease.bind(sync)
    sync.acquireLease = (owner, name, ttl) => {
      acquire()
      return original(owner, name, ttl)
    }
    const admitted = await advanceUntil(5 * 60_000 + 1, async () => {
      const runs = (await listAutomations(b)).runs.filter(run => run.trigger === 'schedule')
      return runs.length > 0 ? runs : undefined
    }, 'the scheduled run on the claiming device')
    expect(admitted).toHaveLength(1)
    expect((await listAutomations(a)).runs).toEqual([])
    await vi.advanceTimersByTimeAsync(1_000)
    expect(acquire.mock.calls.length).toBeLessThanOrEqual(2)

    const manual = await b.automations.runNow(created.id)
    expect(manual.trigger).toBe('manual')
  })

  it('admits a waiting occurrence once this device gains the claim', async () => {
    const network = new MemorySyncNetwork()
    const syncA = network.device()
    const a = await device(network, syncA)
    const created = await create(a, { triggers: [{ kind: 'schedule', schedule: HOURLY }] })
    network.leases.set(`automations/${created.id}`, { holder: 'gone', expiresAt: Date.parse(START) + 6 * 60_000 })
    await vi.advanceTimersByTimeAsync(5 * 60_000 + 1)
    expect((await listAutomations(a)).runs).toEqual([])
    vi.setSystemTime(new Date(Date.parse(START) + 7 * 60_000))
    const leases = (a.automations as unknown as { leases: Map<string, { renew(): Promise<void> }> }).leases
    for (const holder of leases.values()) await holder.renew()
    const admitted = await advanceUntil(0, async () => {
      const runs = (await listAutomations(a)).runs.filter(run => run.trigger === 'schedule')
      return runs.length > 0 ? runs : undefined
    }, 'the scheduled run after gaining the claim')
    expect(admitted[0]?.scheduledFor).toBe('2026-06-01T00:05:00.000Z')

    // Losing the claim again leaves the next occurrence to the device that took it.
    vi.setSystemTime(new Date(Date.parse(START) + 10 * 60_000 + 180_001))
    network.leases.set(`automations/${created.id}`, { holder: 'other', expiresAt: Date.parse(START) + 3 * 3_600_000 })
    for (const holder of leases.values()) await holder.renew()
    await vi.advanceTimersByTimeAsync(3_600_000)
    expect((await listAutomations(a)).runs.filter(run => run.trigger === 'schedule')).toHaveLength(1)
  })
})
