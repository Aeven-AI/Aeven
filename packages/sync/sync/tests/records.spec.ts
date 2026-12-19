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
})
