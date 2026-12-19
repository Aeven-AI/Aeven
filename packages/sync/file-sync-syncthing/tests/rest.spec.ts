/** `SyncthingRest` reads Syncthing's answers: the devices that hold a connection, and the files that changed here since a time. */
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { SyncthingRest } from '../src/rest.ts'

const servers: Server[] = []
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise((resolve) => { server.close(resolve) })))
})

/** A loopback endpoint answering every request with one JSON body, as Syncthing's REST listener does. */
async function endpoint(body: unknown, seen: string[]): Promise<string> {
  const server = createServer((request, response) => {
    seen.push(String(request.url), String(request.headers['x-api-key']))
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify(body))
  })
  servers.push(server)
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  return `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`
}

describe('SyncthingRest.connectedDevices', () => {
  it('lists the connected devices and leaves out configured devices without a connection', async () => {
    const seen: string[] = []
    const base = await endpoint({
      connections: {
        'ONLINE-DEVICE': { connected: true, paused: false, type: 'tcp-server' },
        'OFFLINE-DEVICE': { connected: false, paused: false, type: '' },
      },
      total: { at: '2026-11-28T12:00:00Z' },
    }, seen)
    const connected = await new SyncthingRest(base, 'test-key', 2_000).connectedDevices()
    expect([...connected]).toEqual(['ONLINE-DEVICE'])
    expect(seen).toEqual(['/rest/system/connections', 'test-key'])
  })
})

describe('SyncthingRest.changedFiles', () => {
  it('lists the files of one folder that changed here since a time', async () => {
    const change = (id: number, time: string, folder: string, filenames: string[]) =>
      ({ id, type: 'LocalIndexUpdated', time, data: { folder, filenames, items: filenames.length } })
    const seen: string[] = []
    const base = await endpoint([
      change(1, '2026-12-19T10:00:00Z', 'aeven', ['chats/before.html']),
      change(2, '2026-12-19T10:00:05Z', 'aeven', ['chats/app.html', 'chats\\app.css']),
      change(3, '2026-12-19T10:00:06Z', 'other', ['elsewhere.txt']),
    ], seen)
    const changed = await new SyncthingRest(base, 'test-key', 2_000).changedFiles('aeven', Date.parse('2026-12-19T10:00:05Z'))
    expect([...changed]).toEqual(['chats/app.html', 'chats/app.css'])
    expect(seen[0]).toContain('events=LocalIndexUpdated')
  })
})
