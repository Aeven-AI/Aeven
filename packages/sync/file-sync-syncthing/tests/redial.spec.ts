/**
 * Syncthing asks for a device's address again a minute after a lookup failed, so a device that was off the network would
 * stay without files for that long. Once an account's sync connection is back, its unconnected devices are dialed.
 */
import { Context } from '@deepseek-ai/cordis'
import { afterEach, expect, it, vi } from 'vitest'
import type { FileSyncPeerId } from '@aeven/file-sync'
import type { SyncState, SyncStatus } from '@aeven/sync'
import SyncthingFileSync, { type Config } from '../src/index.ts'
import { SyncthingRequestError } from '../src/rest.ts'

const OPTIONS = 'PATCH /rest/config/options'
const contexts: Context[] = []
afterEach(async () => { await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose())) })

/**
 * A started provider with the given peers per account, whose Syncthing keeps the devices and options it is given.
 * @param peers - each account's peers.
 * @param connected - the devices that hold a connection.
 * @param config - configuration that differs from the fixture's.
 * @returns what Syncthing was asked, and a way to change an account's sync status.
 */
async function provider(peers: Record<string, string[]>, connected: string[], config: Partial<Config> = {}) {
  const ctx = new Context()
  contexts.push(ctx)
  const statuses = new Map<string, SyncState>()
  ctx.provide('sync', { status: (owner: string): SyncStatus => ({ state: statuses.get(owner) ?? 'offline', pending: 0, queued: 0 }) } as never)
  ctx.provide('subprocess', { resolveExecutable: () => Promise.resolve('syncthing') } as never)
  // No folder is shared, so the provider starts no process of its own and uses the one given below.
  await ctx.plugin(SyncthingFileSync, { binary: 'syncthing', restartMs: 100, ...config } as Config)
  const sync = ctx.get('fileSync') as SyncthingFileSync
  const requests: { request: string; body: unknown }[] = []
  const refuse = new Set<string>()
  const devices = new Map<string, boolean>()
  const syncthing = { lookups: true }
  /** The devices Syncthing dialed at once: those that were paused and are not. */
  const dialed: string[] = []
  const rest = {
    request: (method: string, path: string, body?: unknown) => {
      const request = `${method} ${path}`
      requests.push({ request, body })
      const key = `${request} ${JSON.stringify(body)}`
      for (const refused of refuse) {
        if (!key.includes(refused)) continue
        refuse.delete(refused)
        return Promise.reject(new SyncthingRequestError(`${request} failed`, 500))
      }
      if (request === OPTIONS) syncthing.lookups = (body as { globalAnnounceEnabled: boolean }).globalAnnounceEnabled
      if (path.startsWith('/rest/config/devices')) {
        for (const { deviceID, paused } of [body].flat() as { deviceID: string; paused: boolean }[]) {
          if (devices.get(deviceID) === true && !paused) dialed.push(deviceID)
          devices.set(deviceID, paused)
        }
      }
      return Promise.resolve({})
    },
    folders: () => Promise.resolve([]),
    devices: () => Promise.resolve([]),
    connectedDevices: () => Promise.resolve(new Set(connected)),
  }
  const internals = sync as unknown as { started: boolean; ready: Promise<unknown>; writes: Promise<void> }
  internals.ready = Promise.resolve({ rest, peer: 'SELF', startedAt: Date.now() })
  internals.started = true
  for (const [owner, ids] of Object.entries(peers)) await sync.setPeers(owner, ids as FileSyncPeerId[])
  requests.length = 0
  const status = (owner: string, next: SyncState): void => {
    statuses.set(owner, next)
    ctx.emit('sync/status', owner)
  }
  /** Every configuration write asked for so far has ended. */
  const settled = (): Promise<void> => internals.writes
  return { status, settled, requests, refuse, devices, dialed, syncthing }
}

it('dials the unconnected devices of an account at once when it is back online, after forgetting failed lookups', async () => {
  const { status, settled, requests, devices, dialed, syncthing } = await provider({ o1: ['MAC', 'WEB'], o2: ['OTHER'] }, ['WEB'])
  status('o1', 'offline')
  status('o1', 'connecting')
  await settled()
  expect(requests).toEqual([])
  status('o1', 'online')
  await settled()
  expect(dialed).toEqual(['MAC'])
  expect(devices).toEqual(new Map([['MAC', false], ['WEB', false], ['OTHER', false]]))
  // Lookups are on again before the device is dialed, so it is looked up anew.
  expect(requests.map(({ request, body }) => [request, (body as { globalAnnounceEnabled?: boolean }).globalAnnounceEnabled])).toEqual([
    [OPTIONS, false], ['PUT /rest/config/devices/MAC', undefined], [OPTIONS, true], ['PUT /rest/config/devices/MAC', undefined],
  ])
  expect(syncthing.lookups).toBe(true)

  // An account that stayed online has nothing to dial.
  requests.length = 0
  status('o1', 'online')
  await settled()
  expect(requests).toEqual([])
})

it('changes nothing when every device is connected, and leaves lookups off where none are configured', async () => {
  const all = await provider({ o1: ['MAC'] }, ['MAC'])
  all.status('o1', 'offline')
  all.status('o1', 'online')
  await all.settled()
  expect(all.requests).toEqual([])

  const direct = await provider({ o1: ['MAC'] }, [], { discoveryServers: [] })
  direct.status('o1', 'offline')
  direct.status('o1', 'online')
  await direct.settled()
  expect(direct.requests.map(({ request }) => request)).not.toContain(OPTIONS)
  expect(direct.dialed).toEqual(['MAC'])
})

it('dials the devices of accounts that come back together in one pass', async () => {
  const { status, settled, requests, dialed } = await provider({ o1: ['MAC'], o2: ['OTHER'] }, [])
  for (const owner of ['o1', 'o2']) status(owner, 'offline')
  for (const owner of ['o1', 'o2']) status(owner, 'online')
  await settled()
  expect(dialed.sort()).toEqual(['MAC', 'OTHER'])
  expect(requests.filter(({ request }) => request === OPTIONS)).toHaveLength(2)
})

it.each([
  ['turning lookups on again', '"globalAnnounceEnabled":true'],
  ['ending the pause of the devices', '"paused":false'],
])('leaves no device paused and no lookup off when Syncthing refuses %s', async (_, refused) => {
  const { status, settled, refuse, devices, syncthing } = await provider({ o1: ['MAC'] }, [])
  refuse.add(refused)
  status('o1', 'offline')
  status('o1', 'online')
  await settled()
  await vi.waitFor(() => {
    expect(syncthing.lookups).toBe(true)
    expect(devices.get('MAC')).toBe(false)
  }, { timeout: 2_000 })
  expect(refuse.size).toBe(0)
})
