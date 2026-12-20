/**
 * One device at a time holds exclusive work of an account: the holder renews it, another device waits for it
 * to be released or to expire, a device sync does not serve always may work, and a lost connection stops the
 * work once the local expiry passes.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LeaseHolder } from '../src/index.ts'
import { MemorySyncNetwork } from './memory.ts'

const holders: LeaseHolder[] = []
afterEach(async () => { await Promise.all(holders.splice(0).map(holder => holder.dispose())) })

function holder(network: MemorySyncNetwork, device = network.device(), name = 'memory/maintenance'): LeaseHolder {
  const created = new LeaseHolder(device.asSync(), 'owner', name, { ttlMs: 1_000, renewMs: 60_000 }, { now: () => network.now() })
  holders.push(created)
  return created
}

describe('LeaseHolder', () => {
  it('lets one device work, then the other once the first releases or its lease expires', async () => {
    const network = new MemorySyncNetwork()
    let clock = 0
    network.now = () => clock
    const first = holder(network)
    const second = holder(network)
    expect(first.held()).toBe(false)
    await first.renew()
    await second.renew()
    expect([first.held(), second.held()]).toEqual([true, false])
    clock = 2_000
    expect(first.held()).toBe(false)
    await second.renew()
    expect(second.held()).toBe(true)
    await second.dispose()
    expect(second.held()).toBe(false)
    await first.renew()
    expect(first.held()).toBe(true)
  })

  it('gives the lease up while paused and takes it back once started again', async () => {
    const network = new MemorySyncNetwork()
    const device = network.device()
    const lease = new LeaseHolder(device.asSync(), 'owner', 'memory/maintenance', { ttlMs: 30_000, renewMs: 5 })
    holders.push(lease)
    lease.start()
    await vi.waitFor(() => { expect(lease.held()).toBe(true) })
    await lease.pause()
    expect(lease.held()).toBe(false)
    expect(network.leases.get('memory/maintenance')?.holder).not.toBe(device.id)
    lease.start()
    await vi.waitFor(() => { expect(network.leases.get('memory/maintenance')?.holder).toBe(device.id) })
  })

  it('takes nothing more once it ended, whoever starts it late', async () => {
    vi.useFakeTimers()
    try {
      const network = new MemorySyncNetwork()
      const device = network.device()
      const [disposed, retired] = ['work/a', 'work/b'].map(name => holder(network, device, name)) as [LeaseHolder, LeaseHolder]
      disposed.start()
      retired.start()
      await Promise.all([disposed.renew(), retired.renew()])
      await disposed.dispose()
      await retired.retire()
      network.leases.clear()
      disposed.start()
      retired.start()
      await vi.advanceTimersByTimeAsync(120_000)
      expect(vi.getTimerCount()).toBe(0)
      expect(network.leases.size).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('renews on its own while started', async () => {
    const network = new MemorySyncNetwork()
    const lease = new LeaseHolder(network.device().asSync(), 'owner', 'memory/maintenance', { ttlMs: 1_000, renewMs: 5 })
    holders.push(lease)
    lease.start()
    const first = network.leases.get('memory/maintenance')!.expiresAt
    await vi.waitFor(() => { expect(network.leases.get('memory/maintenance')!.expiresAt).toBeGreaterThan(first) })
  })

  it('reports when a renewal wins or loses the lease', async () => {
    const network = new MemorySyncNetwork()
    let clock = 0
    network.now = () => clock
    const changes: boolean[] = []
    const lease = new LeaseHolder(network.device().asSync(), 'owner', 'automations/scheduler', { ttlMs: 1_000, renewMs: 60_000 }, {
      now: () => network.now(),
      changed: (held) => { changes.push(held) },
    })
    holders.push(lease)
    const other = holder(network, network.device(), 'automations/scheduler')
    await other.renew()
    await lease.renew()
    clock = 500
    await other.renew()
    clock = 2_000
    await lease.renew()
    await lease.renew()
    expect(changes).toEqual([true])
    await other.renew()
    clock = 3_100
    await other.renew()
    await lease.renew()
    expect(changes).toEqual([true, false])
  })

  it('tells a lease granted to another device from one that lapsed while the relay was unreachable', async () => {
    const network = new MemorySyncNetwork()
    let clock = 0
    network.now = () => clock
    const device = network.device()
    const lease = holder(network, device)
    await lease.renew()
    device.setState('offline')
    clock = 1_500
    await lease.renew()
    expect([lease.held(), lease.refused()]).toEqual([false, false])
    device.setState('online')
    await holder(network).renew()
    await lease.renew()
    expect([lease.held(), lease.refused()]).toEqual([false, true])
    await lease.dispose()
    expect(lease.refused()).toBe(false)
  })

  it('reports a lapsed lease again once the relay answers that another device took it', async () => {
    const network = new MemorySyncNetwork()
    let clock = 0
    network.now = () => clock
    const device = network.device()
    const changes: Array<[boolean, boolean]> = []
    const lease: LeaseHolder = new LeaseHolder(device.asSync(), 'owner', 'sessions/s', { ttlMs: 1_000, renewMs: 60_000 }, {
      now: () => network.now(),
      changed: (held) => { changes.push([held, lease.refused()]) },
    })
    holders.push(lease)
    await lease.renew()
    device.setState('offline')
    clock = 1_500
    await lease.renew()
    device.setState('online')
    await holder(network, network.device(), 'sessions/s').renew()
    await lease.renew()
    await lease.renew()
    expect(changes).toEqual([[true, false], [false, false], [false, true]])
  })

  it('leaves the relay lease to the holder that replaced a retired one', async () => {
    const network = new MemorySyncNetwork()
    let clock = 0
    network.now = () => clock
    const device = network.device()
    const first = holder(network, device, 'sessions/s')
    await first.renew()
    clock = 1_500
    const second = holder(network, device, 'sessions/s')
    await second.renew()
    await first.retire()
    // Another device finds the lease held by the replacement.
    const other = holder(network, network.device(), 'sessions/s')
    await other.renew()
    expect([second.held(), other.held(), other.refused()]).toEqual([true, false, true])
  })

  it('lets a device work while sync does not serve its account', async () => {
    const network = new MemorySyncNetwork()
    expect(holder(network, network.device('disabled')).held()).toBe(true)
    expect(holder(network, network.device('starting')).held()).toBe(true)
  })

  it('keeps the last expiry when the relay is unreachable, and starts renewing once', async () => {
    const network = new MemorySyncNetwork()
    let clock = 0
    network.now = () => clock
    const device = network.device()
    const lease = holder(network, device)
    lease.start()
    lease.start()
    await lease.renew()
    expect(lease.held()).toBe(true)
    device.setState('offline')
    await lease.renew()
    expect(lease.held()).toBe(true)
    clock = 1_500
    expect(lease.held()).toBe(false)
    clock = 1_600
    device.setState('online')
    await lease.renew()
    device.setState('offline')
    await lease.dispose()
    await lease.dispose()
  })
})
