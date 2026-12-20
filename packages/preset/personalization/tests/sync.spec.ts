/**
 * Preferences across two devices of one account: changes merge per field, a device that never changed
 * anything does not seed defaults over another device's choices, and a voice this build does not offer keeps
 * the current one.
 */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MemorySyncNetwork, type MemorySyncDevice } from '../../../sync/sync/tests/memory.ts'
import { PersonalizationStore } from '../src/store.ts'
import { PersonalizationSync } from '../src/sync.ts'
import type { PersonalizationVoice } from '../src/types.ts'

const OWNER = 'owner-1'
const cleanups: Array<() => Promise<void> | void> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })

function home(device: MemorySyncDevice): { store: PersonalizationStore; sync: PersonalizationSync; warn: ReturnType<typeof vi.fn> } {
  const root = mkdtempSync(join(tmpdir(), 'personalization-sync-'))
  const store = new PersonalizationStore(root, 1500, 20000)
  const warn = vi.fn()
  const sync = new PersonalizationSync({ get: () => device.asSync(), emit: () => {} } as never, store, warn)
  cleanups.push(() => { rmSync(root, { recursive: true, force: true }) }, () => sync.dispose())
  return { store, sync, warn }
}

describe('personalization sync', () => {
  it('merges each field independently between devices', async () => {
    const network = new MemorySyncNetwork()
    const a = home(network.device())
    const b = home(network.device())
    await b.sync.attach(OWNER)
    a.store.update(OWNER, { voice: 'warm', notes: 'Call me Olivier.' })
    await a.sync.publish(OWNER, ['voice', 'notes'])
    await vi.waitFor(() => { expect(b.store.read(OWNER)).toMatchObject({ voice: 'warm', notes: 'Call me Olivier.' }) })
    b.store.update(OWNER, { masterPrompt: 'Be brief.' })
    await b.sync.publish(OWNER, ['masterPrompt'])
    await vi.waitFor(() => { expect(a.store.read(OWNER)).toMatchObject({ voice: 'warm', masterPrompt: 'Be brief.' }) })
  })

  it('leaves the fields the person did not change alone on a device that has not received them yet', async () => {
    const network = new MemorySyncNetwork()
    // A second desktop signs in, and the person picks a voice before the account's data arrived.
    const joining = network.device('offline')
    const a = home(network.device())
    a.store.update(OWNER, { notes: 'Call me Olivier.', masterPrompt: 'Be brief.' })
    await a.sync.attach(OWNER)
    const b = home(joining)
    b.store.update(OWNER, { voice: 'warm' })
    await b.sync.publish(OWNER, ['voice'])
    joining.setState('online')
    for (const other of [a, b]) {
      await vi.waitFor(() => {
        expect(other.store.read(OWNER)).toMatchObject({ voice: 'warm', notes: 'Call me Olivier.', masterPrompt: 'Be brief.' })
      })
    }
  })

  it('keeps the later of two changes devices made while apart, whichever device reconnects', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      for (let round = 0; round < 8; round += 1) {
        const network = new MemorySyncNetwork()
        const devices = [network.device(), network.device()] as const
        const [a, b] = devices.map(home) as [ReturnType<typeof home>, ReturnType<typeof home>]
        await a.sync.attach(OWNER)
        await b.sync.attach(OWNER)
        a.store.update(OWNER, { notes: 'first' })
        await a.sync.publish(OWNER, ['notes'])
        for (const device of devices) device.setState('offline')
        vi.setSystemTime(Date.now() + 60_000)
        a.store.update(OWNER, { notes: 'earlier' })
        await a.sync.publish(OWNER, ['notes'])
        vi.setSystemTime(Date.now() + 60_000)
        b.store.update(OWNER, { notes: 'later' })
        await b.sync.publish(OWNER, ['notes'])
        for (const device of devices) device.setState('online')
        expect([a.store.read(OWNER).notes, b.store.read(OWNER).notes]).toEqual(['later', 'later'])
      }
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps a change made while sync was off, over a restart', async () => {
    const network = new MemorySyncNetwork()
    const other = home(network.device())
    other.store.update(OWNER, { notes: 'old' })
    await other.sync.attach(OWNER)
    const device = network.device('starting')
    const before = home(device)
    before.store.update(OWNER, { notes: 'new' })
    await before.sync.publish(OWNER, ['notes'])
    const after = home(device)
    after.store.update(OWNER, { notes: 'new' })
    device.state = 'online'
    await after.sync.attach(OWNER)
    expect(after.store.read(OWNER).notes).toBe('new')
    await vi.waitFor(() => { expect(other.store.read(OWNER).notes).toBe('new') })
  })

  it('does not let a change that waited for sync overrule a later one of another device', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const network = new MemorySyncNetwork()
      const other = home(network.device())
      const device = network.device('starting')
      const waiting = home(device)
      waiting.store.update(OWNER, { notes: 'earlier' })
      await waiting.sync.publish(OWNER, ['notes'])
      vi.setSystemTime(Date.now() + 60_000)
      other.store.update(OWNER, { notes: 'later' })
      await other.sync.publish(OWNER, ['notes'])
      vi.setSystemTime(Date.now() + 60_000)
      device.state = 'online'
      await waiting.sync.attach(OWNER)
      expect([waiting.store.read(OWNER).notes, other.store.read(OWNER).notes]).toEqual(['later', 'later'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('seeds an empty document only from a caught-up device whose person changed something', async () => {
    const network = new MemorySyncNetwork()
    const plain = home(network.device())
    await plain.sync.attach(OWNER)
    const doc = await network.devices[0]!.asSync().openDocument(OWNER, 'personalization')
    expect(doc.doc.getMap('preferences').size).toBe(0)

    const customized = home(network.device())
    customized.store.update(OWNER, { notes: 'Prefers short answers.' })
    await customized.sync.attach(OWNER)
    await vi.waitFor(() => { expect(plain.store.read(OWNER).notes).toBe('Prefers short answers.') })
  })

  it('publishes preferences set before sync once the account\'s history arrived, beside a field another device wrote', async () => {
    const network = new MemorySyncNetwork()
    const other = home(network.device())
    await other.sync.attach(OWNER)
    other.store.update(OWNER, { masterPrompt: 'Be brief.' })
    await other.sync.publish(OWNER, ['masterPrompt'])
    const device = network.device()
    device.catchingUp = true
    const set = home(device)
    set.store.update(OWNER, { notes: 'Call me Sam.' })
    await set.sync.attach(OWNER)
    expect(other.store.read(OWNER).notes).toBe('')
    device.catchingUp = false
    await set.sync.attach(OWNER)
    await vi.waitFor(() => { expect(other.store.read(OWNER).notes).toBe('Call me Sam.') })
    expect(set.store.read(OWNER)).toMatchObject({ notes: 'Call me Sam.', masterPrompt: 'Be brief.' })
  })

  it('takes a document another device wrote, keeping the current voice for one it does not offer', async () => {
    const network = new MemorySyncNetwork()
    const device = network.device()
    const target = home(device)
    const doc = await device.asSync().openDocument(OWNER, 'personalization')
    doc.doc.getMap('preferences').set('voice', 'operatic' as PersonalizationVoice)
    doc.doc.getMap('preferences').set('notes', 'n')
    doc.doc.getMap('preferences').set('masterPrompt', '')
    await target.sync.attach(OWNER)
    expect(target.store.read(OWNER)).toMatchObject({ voice: 'automatic', notes: 'n' })
    expect(target.store.apply(OWNER, target.store.read(OWNER))).toBe(false)
  })

  it('reports preferences it cannot store instead of failing the open, and opens again afterwards', async () => {
    const network = new MemorySyncNetwork()
    const device = network.device()
    const target = home(device)
    const doc = await device.asSync().openDocument(OWNER, 'personalization')
    doc.doc.getMap('preferences').set('voice', 'warm')
    doc.doc.getMap('preferences').set('notes', 'n')
    doc.doc.getMap('preferences').set('masterPrompt', '')
    const apply = vi.spyOn(target.store, 'apply').mockImplementationOnce(() => { throw new Error('ENOSPC: no space left on device') })
    // The Host drops this promise, so it must settle without rejecting.
    await expect(target.sync.attach(OWNER)).resolves.toBeUndefined()
    expect(target.warn).toHaveBeenCalledWith(expect.stringContaining('ENOSPC'))
    apply.mockRestore()
    await expect(target.sync.attach(OWNER)).resolves.toBeDefined()
    expect(target.store.read(OWNER).voice).toBe('warm')
  })

  it('does nothing while sync does not serve the account, and reports a document it cannot open', async () => {
    const network = new MemorySyncNetwork()
    const unenrolled = home(network.device('disabled'))
    expect(await unenrolled.sync.attach(OWNER)).toBeUndefined()
    const root = mkdtempSync(join(tmpdir(), 'personalization-sync-'))
    cleanups.push(() => { rmSync(root, { recursive: true, force: true }) })
    const warn = vi.fn()
    const failing = new PersonalizationSync({ get: () => ({ status: () => ({ state: 'online' }), openDocument: () => Promise.reject(new Error('locked')) }) } as never, new PersonalizationStore(root, 10, 10), warn)
    expect(await failing.attach(OWNER)).toBeUndefined()
    expect(warn).toHaveBeenCalledWith('personalization: opening the synced document failed: locked')
    const absent = new PersonalizationSync({ get: () => undefined } as never, new PersonalizationStore(root, 10, 10), warn)
    expect(await absent.attach(OWNER)).toBeUndefined()
  })
})
