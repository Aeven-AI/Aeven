// Opening the Host's Chromium names no session: a session this device only follows as a copy of another device's
// conversation refuses to load, and the shared browser must open for it all the same.

import { once } from 'node:events'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import BrowserChromium from '../src/index.ts'

let ctx: Context | undefined
let server: Server | undefined

afterEach(async () => {
  await ctx?.fiber.dispose()
  ctx = undefined
  if (server !== undefined) {
    server.closeAllConnections()
    server.close()
    await once(server, 'close')
    server = undefined
  }
})

/**
 * Serve the DevTools HTTP endpoints of a running browser that shows one page, recording each request.
 * @returns the port and the requests received, as `METHOD path`.
 */
async function runningBrowser(): Promise<{ readonly port: number; readonly requests: string[] }> {
  const requests: string[] = []
  server = createServer((request, response) => {
    requests.push(`${request.method ?? ''} ${request.url ?? ''}`)
    const path = request.url ?? ''
    const body = path === '/json/list'
      ? [{ id: 'page-1', type: 'page' }]
      : path.startsWith('/json/new')
        ? { id: 'page-2', type: 'page' }
        : {}
    response.setHeader('content-type', 'application/json')
    response.end(JSON.stringify(body))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return { port: (server.address() as AddressInfo).port, requests }
}

/**
 * Mount the plugin against a debugging port; launching stays off and no executable exists.
 * @param port - the debugging port.
 * @returns the mounted service.
 */
async function mount(port: number): Promise<BrowserChromium> {
  ctx = new Context()
  await ctx.plugin(BrowserChromium, { port, executablePath: '/nonexistent/aeven-chrome', mcpServerName: '', launchOnStart: false }).await()
  return ctx.get('browserChromium')!
}

describe('browser-chromium open', () => {
  it('opens an address in the running browser from the address and signal alone', async () => {
    const { port, requests } = await runningBrowser()
    const chromium = await mount(port)
    await expect(chromium.remoteExportOpen('https://example.com/a b', AbortSignal.timeout(5_000)))
      .resolves.toEqual({ browserUrl: `http://127.0.0.1:${String(port)}` })
    expect(requests).toEqual([
      'GET /json/list',
      'PUT /json/new?https://example.com/a%20b',
      'GET /json/activate/page-2',
    ])
  })

  it('brings the running page to the front when no address is given', async () => {
    const { port, requests } = await runningBrowser()
    const chromium = await mount(port)
    await chromium.remoteExportOpen('', AbortSignal.timeout(5_000))
    expect(requests).toEqual(['GET /json/list', 'GET /json/activate/page-1'])
  })

  it('refuses an address that is not http(s) before reaching the browser', async () => {
    const { port, requests } = await runningBrowser()
    const chromium = await mount(port)
    await expect(chromium.remoteExportOpen('file:///etc/hosts', AbortSignal.timeout(5_000)))
      .rejects.toThrow('only an http(s) address opens')
    expect(requests).toEqual([])
  })
})
