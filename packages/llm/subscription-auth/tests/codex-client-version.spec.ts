import { describe, expect, it, vi } from 'vitest'
import { CODEX_LATEST_RELEASE_URL, createCodexClientVersion } from '../src/codex-client-version.ts'

function registry(answer: () => Response | Promise<Response>): typeof fetch {
  return vi.fn(async (input: RequestInfo | URL) => {
    expect(input instanceof Request ? input.url : input.toString()).toBe(CODEX_LATEST_RELEASE_URL)
    return answer()
  })
}

describe('createCodexClientVersion', () => {
  it('names the newest Codex release and reads the registry at most once a day', async () => {
    let now = 0
    const fetchImpl = registry(() => Response.json({ version: '0.180.1' }))
    const version = createCodexClientVersion({ fallback: '0.172.0', fetchImpl, now: () => now })
    expect(await version()).toBe('0.180.1')
    now += 60_000
    expect(await version()).toBe('0.180.1')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    now += 24 * 60 * 60 * 1000
    await version()
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('falls back to the shipped version when the registry is unreachable or answers nonsense', async () => {
    expect(await createCodexClientVersion({ fallback: '0.172.0', fetchImpl: registry(() => { throw new Error('offline') }) })()).toBe('0.172.0')
    expect(await createCodexClientVersion({ fallback: '0.172.0', fetchImpl: registry(() => new Response('x', { status: 503 })) })()).toBe('0.172.0')
    expect(await createCodexClientVersion({ fallback: '0.172.0', fetchImpl: registry(() => Response.json({ version: 'latest' })) })()).toBe('0.172.0')
  })

  it('keeps the last known release when a later lookup fails', async () => {
    let now = 0
    let online = true
    const fetchImpl = registry(() => {
      if (!online) throw new Error('offline')
      return Response.json({ version: '0.181.0' })
    })
    const version = createCodexClientVersion({ fallback: '0.172.0', fetchImpl, now: () => now })
    expect(await version()).toBe('0.181.0')
    online = false
    now += 2 * 24 * 60 * 60 * 1000
    expect(await version()).toBe('0.181.0')
  })
})
