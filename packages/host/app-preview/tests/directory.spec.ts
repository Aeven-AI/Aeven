/** What the account directory's answers mean where a proxy in front of it answers with a page in place of JSON. */
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { SiteDirectory } from '../src/directory.ts'

let server: Server | undefined
afterEach(async () => {
  const closing = server
  server = undefined
  if (closing === undefined) return
  closing.closeAllConnections()
  await new Promise<void>((resolve) => { closing.close(() => { resolve() }) })
})

/** A directory behind a proxy that answers every request with the given status and body. */
async function directory(status: number, body: string): Promise<SiteDirectory> {
  const proxy = createServer((request, response) => {
    request.resume()
    request.once('end', () => { response.writeHead(status).end(body) })
  })
  server = proxy
  await new Promise<void>((resolve) => { proxy.listen(0, '127.0.0.1', resolve) })
  return new SiteDirectory({
    apiUrl: `http://127.0.0.1:${String((proxy.address() as AddressInfo).port)}`, timeoutMs: 5000, uploadTimeoutMs: 5000,
    sessionToken: () => Promise.resolve('token'),
  })
}

describe('an answer of the account directory', () => {
  const PAGE = '<html><body>nginx</body></html>'
  it.each([
    ['a proxy\'s page for a body past its limit', 413, PAGE, 'too-large'],
    ['a proxy\'s page for a session that ended', 401, PAGE, 'signed-out'],
    ['an empty refusal of the session', 401, '', 'signed-out'],
    ['a proxy\'s page for a server that is down', 502, PAGE, 'unavailable'],
    ['a page where an answer was due', 200, PAGE, 'unavailable'],
    ['the directory\'s own reason', 413, '{"error":"too-many-files"}', 'too-many-files'],
    ['success', 200, '{}', undefined],
  ])('reads %s', async (_, status, body, meaning) => {
    expect(await (await directory(status, body)).unpublish('owner', 'site')).toBe(meaning)
  })
})
