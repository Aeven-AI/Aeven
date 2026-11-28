/** `SyncthingRest.connectedDevices` reads `/rest/system/connections` and keeps only the devices that hold a connection. */
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { SyncthingRest } from '../src/rest.ts'

const servers: Server[] = []
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise((resolve) => { server.close(resolve) })))
})

/** A loopback endpoint answering every request with one JSON body, as Syncthing's REST listener does. */
async function endpoint(body: unknown, seen: { path?: string; key?: string }): Promise<string> {
  const server = createServer((request, response) => {
    seen.path = request.url
    seen.key = String(request.headers['x-api-key'])
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify(body))
  })
  servers.push(server)
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  return `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`
}

describe('SyncthingRest.connectedDevices', () => {
  it('lists the connected devices and leaves out configured devices without a connection', async () => {
    const seen: { path?: string; key?: string } = {}
    const base = await endpoint({
      connections: {
        'ONLINE-DEVICE': { connected: true, paused: false, type: 'tcp-server' },
        'OFFLINE-DEVICE': { connected: false, paused: false, type: '' },
      },
      total: { at: '2026-11-28T12:00:00Z' },
    }, seen)
    const connected = await new SyncthingRest(base, 'test-key', 2_000).connectedDevices()
    expect([...connected]).toEqual(['ONLINE-DEVICE'])
    expect(seen).toEqual({ path: '/rest/system/connections', key: 'test-key' })
  })
})
