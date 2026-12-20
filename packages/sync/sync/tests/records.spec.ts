/**
 * Account records across devices: each device ends with every record, a removal reaches the others and is not undone
 * by a device that was away, a write made before sync serves the account is kept, and open pages are told of a change.
 */
import { describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { AccountRecords } from '../src/records.ts'
import { MemorySyncNetwork, type MemorySyncDevice } from './memory.ts'

const OWNER = 'owner-1'

function host(device: MemorySyncDevice, held: Record<string, string> = {}) {
  const ctx = new Context()
  ctx.provide('sync', device.asSync())
  const local = new Map(Object.entries(held))
  const told: string[] = []
  ctx.on('sync/changed', (owner, kind) => { told.push(`${owner}:${kind}`) })
  const records = new AccountRecords<string>(ctx, {
    document: 'things',
    kind: 'things',
    local: () => local,
    apply: (_owner, key, value) => {
      if (value === undefined) local.delete(key)
      else local.set(key, value)
    },
  })
  const write = (key: string, value: string | undefined): void => {
    if (value === undefined) local.delete(key)
    else local.set(key, value)
    records.changed(OWNER, key)
  }
  return { ctx, records, local, told, write, serve: () => { ctx.emit('sync/status', OWNER) } }
}

describe('AccountRecords', () => {
  it('gives devices that held different records all of them, and carries later writes and removals', async () => {
    const network = new MemorySyncNetwork()
    const a = host(network.device(), { one: '1' })
    a.serve()
    await a.records.attach(OWNER)
    const b = host(network.device(), { two: '2' })
    b.serve()
    await b.records.attach(OWNER)
    await vi.waitFor(() => { expect(Object.fromEntries(a.local)).toEqual({ one: '1', two: '2' }) })
    expect(Object.fromEntries(b.local)).toEqual({ one: '1', two: '2' })

    b.told.length = 0
    a.write('one', 'changed')
    a.write('two', undefined)
    await vi.waitFor(() => { expect(Object.fromEntries(b.local)).toEqual({ one: 'changed' }) })
    expect(b.told).toContain(`${OWNER}:things`)
    expect(a.told).toContain(`${OWNER}:things`)
  })

  it('does not bring back a record another device removed while this one was away', async () => {
    const network = new MemorySyncNetwork()
    const a = host(network.device(), { one: '1' })
    await a.records.attach(OWNER)
    a.write('one', undefined)
    await vi.waitFor(async () => { expect((await a.records.attach(OWNER))?.doc.getMap('records').get('one')).not.toHaveProperty('value') })
    const b = host(network.device(), { one: '1' })
    await b.records.attach(OWNER)
    expect(b.local.has('one')).toBe(false)
  })

  it('keeps a write made before sync served the account over what the document held', async () => {
    const network = new MemorySyncNetwork()
    const a = host(network.device(), { one: 'old' })
    await a.records.attach(OWNER)
    const late = network.device('starting')
    const b = host(late, { one: 'old' })
    b.write('one', 'new')
    await b.records.attach(OWNER)
    late.state = 'online'
    b.serve()
    await vi.waitFor(() => { expect(a.local.get('one')).toBe('new') })
    expect(b.local.get('one')).toBe('new')
  })

  it('keeps the later of two writes devices made while apart, whichever the document kept', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      for (let round = 0; round < 8; round += 1) {
        const network = new MemorySyncNetwork()
        const devices = [network.device(), network.device()] as const
        const [a, b] = devices.map(device => host(device)) as [ReturnType<typeof host>, ReturnType<typeof host>]
        await a.records.attach(OWNER)
        await b.records.attach(OWNER)
        a.write('one', 'first')
        await vi.waitFor(() => { expect(b.local.get('one')).toBe('first') })
        for (const device of devices) device.setState('offline')
        vi.setSystemTime(Date.now() + 60_000)
        a.write('one', 'earlier')
        await a.records.attach(OWNER)
        vi.setSystemTime(Date.now() + 60_000)
        b.write('one', 'later')
        await b.records.attach(OWNER)
        for (const device of devices) device.setState('online')
        await vi.waitFor(() => { expect([a.local.get('one'), b.local.get('one')]).toEqual(['later', 'later']) })
      }
    } finally {
      vi.useRealTimers()
    }
  })

  it('lets a write made after seeing another replace it, though it carries an earlier time', async () => {
    const network = new MemorySyncNetwork()
    const a = host(network.device(), { one: 'first' })
    await a.records.attach(OWNER)
    const other = await network.device().asSync().openDocument(OWNER, 'things')
    other.doc.getMap('records').set('one', { value: 'second', changedAt: 1 })
    await vi.waitFor(() => { expect(a.local.get('one')).toBe('second') })
    expect(other.doc.getMap('records').get('one')).toEqual({ value: 'second', changedAt: 1 })
  })

  it('counts a write made after seeing another as the later one, though the other device\'s clock is ahead', async () => {
    const network = new MemorySyncNetwork()
    const a = host(network.device())
    const b = host(network.device())
    await a.records.attach(OWNER)
    await b.records.attach(OWNER)
    const now = vi.spyOn(Date, 'now').mockReturnValue(10_000_000_000_000)
    try {
      a.write('one', 'ahead')
      await vi.waitFor(() => { expect(b.local.get('one')).toBe('ahead') })
    } finally {
      now.mockRestore()
    }
    b.write('one', 'after')
    await vi.waitFor(() => { expect(a.local.get('one')).toBe('after') })
    expect(b.local.get('one')).toBe('after')
  })

  it('publishes a write and a removal made while the document could not open, after a restart too', async () => {
    const network = new MemorySyncNetwork()
    const a = host(network.device(), { one: 'old', two: '2' })
    await a.records.attach(OWNER)
    const device = network.device('starting')
    const before = host(device, { one: 'old', two: '2' })
    before.write('one', 'new')
    before.write('two', undefined)
    const after = host(device, { one: 'new' })
    device.state = 'online'
    after.serve()
    await vi.waitFor(() => { expect(Object.fromEntries(a.local)).toEqual({ one: 'new' }) })
    expect(Object.fromEntries(after.local)).toEqual({ one: 'new' })
  })

  it('holds a write made while the user has sync off and sends it once sync is on', async () => {
    const network = new MemorySyncNetwork()
    const a = host(network.device(), { one: 'old' })
    await a.records.attach(OWNER)
    const device = network.device()
    const b = host(device)
    await b.records.attach(OWNER)
    device.keyHeld = true
    device.setState('disabled')
    b.write('one', 'while off')
    await b.records.attach(OWNER)
    expect(a.local.get('one')).toBe('old')
    device.setState('online')
    await vi.waitFor(() => { expect(a.local.get('one')).toBe('while off') })
  })

  it('leaves the account\'s newer choice alone when a device that held an older one opens the document before its history', async () => {
    const network = new MemorySyncNetwork()
    const a = host(network.device())
    const joining = network.device('offline')
    const b = host(joining, { one: 'on', two: 'only here' })
    await a.records.attach(OWNER)
    a.write('one', 'off')
    await vi.waitFor(async () => { expect((await a.records.attach(OWNER))?.doc.getMap('records').size).toBe(1) })
    b.serve()
    await b.records.attach(OWNER)
    expect(b.local.get('one')).toBe('on')
    joining.setState('online')
    b.serve()
    await vi.waitFor(() => { expect(Object.fromEntries(a.local)).toEqual({ one: 'off', two: 'only here' }) })
    await vi.waitFor(() => { expect(Object.fromEntries(b.local)).toEqual({ one: 'off', two: 'only here' }) })
  })

  it('publishes a change made here at once, and records it only held only after the account\'s history arrived', async () => {
    const network = new MemorySyncNetwork()
    const a = host(network.device())
    await a.records.attach(OWNER)
    const device = network.device()
    device.catchingUp = true
    const b = host(device, { held: 'before sync' })
    b.serve()
    b.write('one', 'now')
    await vi.waitFor(() => { expect(a.local.get('one')).toBe('now') })
    expect(a.local.has('held')).toBe(false)
    device.catchingUp = false
    b.serve()
    await vi.waitFor(() => { expect(a.local.get('held')).toBe('before sync') })
  })

  it('counts a change that waited for the document from when it was made, after a restart too', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      const network = new MemorySyncNetwork()
      const a = host(network.device(), { one: 'first' })
      await a.records.attach(OWNER)
      const start = Date.now()
      const device = network.device('starting')
      host(device, { one: 'first' }).write('one', 'earlier')
      const after = host(device, { one: 'earlier' })
      vi.setSystemTime(start + 60_000)
      a.write('one', 'later')
      await vi.waitFor(async () => {
        expect((await a.records.attach(OWNER))?.doc.getMap('records').get('one')).toMatchObject({ value: 'later' })
      })
      vi.setSystemTime(start + 120_000)
      device.state = 'online'
      after.serve()
      await vi.waitFor(() => { expect(after.local.get('one')).toBe('later') })
      expect(a.local.get('one')).toBe('later')
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps a record removed here removed when its entry arrives after the removal was published', async () => {
    const network = new MemorySyncNetwork()
    const a = host(network.device())
    await a.records.attach(OWNER)
    const device = network.device('starting')
    const b = host(device, { one: 'old' })
    a.write('one', 'old')
    await vi.waitFor(async () => { expect((await a.records.attach(OWNER))?.doc.getMap('records').size).toBe(1) })
    await new Promise(resolve => setTimeout(resolve, 2))
    b.write('one', undefined)
    device.state = 'offline'
    b.serve()
    await b.records.attach(OWNER)
    device.setState('online')
    b.serve()
    await vi.waitFor(() => { expect(a.local.has('one')).toBe(false) })
    expect(b.local.has('one')).toBe(false)
  })

  it('publishes a change an earlier build left waiting without its time', async () => {
    const network = new MemorySyncNetwork()
    const a = host(network.device(), { one: 'old' })
    await a.records.attach(OWNER)
    const device = network.device()
    device.asSync().setLocalValue(OWNER, 'things/waiting', '["one"]')
    const b = host(device, { one: 'new' })
    b.serve()
    await vi.waitFor(() => { expect(a.local.get('one')).toBe('new') })
    expect(device.asSync().localValue(OWNER, 'things/waiting')).toBe('[]')
  })
})
