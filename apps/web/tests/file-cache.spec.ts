/**
 * The service worker's file cache: which requests it answers, that an immutable answer is served without the Host,
 * that any other answer is checked and replaced when the file changed, that a copy answers while the Host is out of
 * reach, that a newer picture replaces the older one of the same file, that parts of a clip are cut from the copy, and
 * that the least recently used copies leave when the limit is passed.
 */
import { describe, expect, it, vi } from 'vitest'
import { FileCache, INDEX_KEY, byteRange, cacheable, fileOf, type CacheLike } from '../src/file-cache.ts'

const ORIGIN = 'https://chat.example'
const KEPT = 'private, max-age=31536000, immutable'

/** A cache in memory, storing each response's bytes and headers. */
function memoryCache() {
  const stored = new Map<string, { body: Uint8Array; headers: [string, string][] }>()
  const cache: CacheLike = {
    match: async (key) => {
      const entry = stored.get(key)
      return entry === undefined ? undefined : new Response(entry.body.slice(), { headers: entry.headers })
    },
    put: async (key, response) => {
      stored.set(key, { body: new Uint8Array(await response.arrayBuffer()), headers: [...response.headers] })
    },
    delete: async key => stored.delete(key),
  }
  return { cache, keys: () => [...stored.keys()].filter(key => key !== INDEX_KEY) }
}

/** A file cache over a memory cache and a Host stand-in. */
function mount(host: (request: Request) => Promise<Response> | Response, limits: { maxBytes?: number; maxEntryBytes?: number } = {}) {
  const store = memoryCache()
  const fetch = vi.fn(async (request: Request) => await host(request))
  const pending: Promise<unknown>[] = []
  let now = 1000
  const files = new FileCache({
    cache: store.cache,
    fetch,
    now: () => (now += 1),
    maxBytes: limits.maxBytes ?? 1_000_000,
    maxEntryBytes: limits.maxEntryBytes ?? 1_000_000,
    background: (work) => { pending.push(work) },
  })
  return { files, fetch, keys: store.keys, settled: () => Promise.all(pending) }
}

const picture = (id: string, path = '/a.md'): string =>
  `${ORIGIN}/api/artifact-preview?sessionId=s1&path=${encodeURIComponent(path)}&id=${id}`
const text = async (response: Response): Promise<string> => await response.text()

describe('which requests the cache answers', () => {
  it('answers same-origin reads of the kept routes and nothing else', () => {
    expect(cacheable(new Request(picture('a')), ORIGIN)).toBe(true)
    expect(cacheable(new Request(`${ORIGIN}/api/workspace-file?sessionId=s&path=p`), ORIGIN)).toBe(true)
    expect(cacheable(new Request(`${ORIGIN}/api/attachment-file?sessionId=s&id=sha256:x`), ORIGIN)).toBe(true)
    expect(cacheable(new Request(`${ORIGIN}/api/artifacts/list`, { method: 'POST' }), ORIGIN)).toBe(false)
    expect(cacheable(new Request(`${ORIGIN}/api/artifacts/list`), ORIGIN)).toBe(false)
    expect(cacheable(new Request(`${ORIGIN}/api/workspace-file?path=p`, { method: 'POST' }), ORIGIN)).toBe(false)
    expect(cacheable(new Request(`${ORIGIN}/api/artifact-preview?revision=1`), ORIGIN)).toBe(false)
    expect(cacheable(new Request('https://elsewhere.example/api/workspace-file?path=p'), ORIGIN)).toBe(false)
    expect(cacheable(new Request(`${ORIGIN}/assets/index-abc.js`), ORIGIN)).toBe(false)
  })

  it('names the file a card picture is one version of', () => {
    expect(fileOf(picture('a'))).toBe(fileOf(picture('b')))
    expect(fileOf(picture('a'))).not.toBe(fileOf(picture('a', '/other.md')))
    expect(fileOf(`${ORIGIN}/api/workspace-file?sessionId=s1&path=%2Fa.md`)).toBeUndefined()
  })
})

describe('kept copies', () => {
  it('serves an immutable answer from the copy without asking the Host again', async () => {
    const { files, fetch } = mount(() => new Response('picture', { headers: { 'Cache-Control': KEPT, 'Content-Type': 'image/webp' } }))
    expect(await text(await files.respond(new Request(picture('a'))))).toBe('picture')
    const again = await files.respond(new Request(picture('a')))
    expect(await text(again)).toBe('picture')
    expect(again.headers.get('content-type')).toBe('image/webp')
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('checks any other copy with its entity tag, keeps it on 304 and replaces it when the file changed', async () => {
    let version = 1
    const { files, fetch } = mount((request) => {
      const tag = `"v${String(version)}"`
      if (request.headers.get('if-none-match') === tag) return new Response(null, { status: 304 })
      return new Response(`body ${String(version)}`, { headers: { 'Cache-Control': 'private, no-cache', ETag: tag } })
    })
    const url = `${ORIGIN}/api/workspace-file?sessionId=s1&path=%2Fa.md`
    expect(await text(await files.respond(new Request(url)))).toBe('body 1')
    expect(await text(await files.respond(new Request(url)))).toBe('body 1')
    expect(fetch.mock.calls[1]?.[0].headers.get('if-none-match')).toBe('"v1"')
    version = 2
    expect(await text(await files.respond(new Request(url)))).toBe('body 2')
    expect(await text(await files.respond(new Request(url)))).toBe('body 2')
  })

  it('serves the copy while the Host cannot be reached, and drops it when the Host says the file is gone', async () => {
    let mode: 'up' | 'down' | 'gone' = 'up'
    const { files, keys } = mount(() => {
      if (mode === 'down') throw new TypeError('offline')
      if (mode === 'gone') return new Response('not found', { status: 404 })
      return new Response('body', { headers: { ETag: '"v1"' } })
    })
    const url = `${ORIGIN}/api/workspace-file?sessionId=s1&path=%2Fa.md`
    await files.respond(new Request(url))
    mode = 'down'
    expect(await text(await files.respond(new Request(url)))).toBe('body')
    mode = 'gone'
    expect((await files.respond(new Request(url))).status).toBe(404)
    expect(keys()).toEqual([])
  })

  it('keeps no answer that is not a whole success', async () => {
    const { files, keys } = mount(() => new Response(null, { status: 204 }))
    expect((await files.respond(new Request(picture('a')))).status).toBe(204)
    expect(keys()).toEqual([])
  })

  it('replaces the older picture of a file when a newer one is kept', async () => {
    const { files, keys } = mount(request => new Response(new URL(request.url).searchParams.get('id'), { headers: { 'Cache-Control': KEPT } }))
    await files.respond(new Request(picture('old')))
    await files.respond(new Request(picture('other-file', '/b.md')))
    await files.respond(new Request(picture('new')))
    expect(keys().sort()).toEqual([picture('new'), picture('other-file', '/b.md')].sort())
  })

  it('lets the least recently used copies go when the limit is passed, and keeps no answer above the entry limit', async () => {
    const { files, keys } = mount(
      request => new Response('x'.repeat(request.url.includes('big') ? 500 : 40), { headers: { 'Cache-Control': KEPT } }),
      { maxBytes: 100, maxEntryBytes: 200 },
    )
    const file = (name: string): string => `${ORIGIN}/api/attachment-file?sessionId=s1&id=${name}`
    await files.respond(new Request(file('a')))
    await files.respond(new Request(file('b')))
    await files.respond(new Request(file('a')))
    await files.respond(new Request(file('c')))
    expect(keys().sort()).toEqual([file('a'), file('c')].sort())
    expect((await text(await files.respond(new Request(file('big'))))).length).toBe(500)
    expect(keys()).not.toContain(file('big'))
  })
})

describe('parts of a clip', () => {
  const clip = `${ORIGIN}/api/attachment-file?sessionId=s1&id=sha256:clip`
  const host = (request: Request): Response => {
    const body = '0123456789'
    const span = byteRange(request.headers.get('range'), body.length)
    if (span === undefined || span === 'unsatisfiable') return new Response(body, { headers: { 'Cache-Control': KEPT, 'Content-Type': 'video/mp4' } })
    return new Response(body.slice(span.start, span.end + 1), { status: 206, headers: { 'Content-Range': `bytes ${String(span.start)}-${String(span.end)}/10` } })
  }

  it('passes a first part through and fetches the whole clip behind it, then cuts later parts from the copy', async () => {
    const { files, fetch, settled } = mount(host)
    const first = await files.respond(new Request(clip, { headers: { Range: 'bytes=0-3' } }))
    expect(first.status).toBe(206)
    expect(await text(first)).toBe('0123')
    await settled()
    const calls = fetch.mock.calls.length
    const later = await files.respond(new Request(clip, { headers: { Range: 'bytes=4-' } }))
    expect(later.status).toBe(206)
    expect(later.headers.get('content-range')).toBe('bytes 4-9/10')
    expect(later.headers.get('content-length')).toBe('6')
    expect(await text(later)).toBe('456789')
    expect(fetch.mock.calls.length).toBe(calls)
    expect((await files.respond(new Request(clip, { headers: { Range: 'bytes=50-' } }))).status).toBe(416)
  })

  it('reads a byte span from its header', () => {
    expect(byteRange('bytes=2-5', 10)).toEqual({ start: 2, end: 5 })
    expect(byteRange('bytes=-3', 10)).toEqual({ start: 7, end: 9 })
    expect(byteRange('bytes=8-', 10)).toEqual({ start: 8, end: 9 })
    expect(byteRange('bytes=10-', 10)).toBe('unsatisfiable')
    expect(byteRange(null, 10)).toBeUndefined()
    expect(byteRange('items=1-2', 10)).toBeUndefined()
  })
})

describe('fetching ahead', () => {
  it('fetches the addresses it does not hold, and none it holds', async () => {
    const { files, fetch } = mount(() => new Response('picture', { headers: { 'Cache-Control': KEPT } }))
    await files.respond(new Request(picture('a')))
    await files.warm([picture('a'), picture('b', '/b.md'), picture('c', '/c.md')], 2)
    expect(fetch).toHaveBeenCalledTimes(3)
    await files.respond(new Request(picture('b', '/b.md')))
    expect(fetch).toHaveBeenCalledTimes(3)
  })
})
