/**
 * The one download a clip's parts share: a player that jumps around in a clip, reads its index at the end, leaves
 * halfway or plays beside another player has every byte sent once and gets the right bytes; a failed request, a file
 * that changed and a Host without parts keep working; and what was played becomes the kept copy.
 */
import { describe, expect, it } from 'vitest'
import { FileCache, INDEX_KEY, byteRange, type CacheLike } from '../src/file-cache.ts'

const KEPT = 'private, max-age=31536000, immutable'
const MIB = 1024 * 1024
const CHUNK = 64 * 1024
/** What a request that was ended may have sent without anybody reading it. */
const IN_FLIGHT = 4 * CHUNK
const clip = 'https://chat.example/api/attachment-file?sessionId=s1&id=sha256:clip'

/** A film whose bytes differ from place to place, so a misplaced one shows. */
function film(size: number, seed = 1): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(size)
  let value = seed
  for (let at = 0; at < size; at += 1) {
    value = (Math.imul(value, 1103515245) + 12345) >>> 0
    bytes[at] = value >>> 16
  }
  return bytes
}

/** A Host that sends a film in small chunks, and what it sent. */
class FilmHost {
  sent = 0
  asked: string[] = []
  tag = '"v1"'
  cacheControl = KEPT
  /** Whether parts are answered as parts. */
  ranges = true
  /** Fails the request that sends this byte, once. */
  breakAt: number | undefined

  constructor(public body: Uint8Array<ArrayBuffer>) {}

  readonly answer = async (request: Request): Promise<Response> => {
    this.asked.push(request.headers.get('range') ?? 'whole')
    await new Promise((resolve) => { setImmediate(resolve) })
    request.signal.throwIfAborted()
    const { body, tag } = this
    const headers = new Headers({ 'Cache-Control': this.cacheControl, 'Content-Type': 'video/mp4', ETag: tag })
    if (request.headers.get('if-none-match') === tag) return new Response(null, { status: 304, headers })
    const span = this.ranges ? byteRange(request.headers.get('range'), body.length) : undefined
    if (span === 'unsatisfiable') return new Response(null, { status: 416 })
    const { start, end } = span ?? { start: 0, end: body.length - 1 }
    headers.set('Content-Length', String(end + 1 - start))
    if (span !== undefined) headers.set('Content-Range', `bytes ${String(start)}-${String(end)}/${String(body.length)}`)
    let at = start
    const stream = new ReadableStream<Uint8Array>({
      pull: async (controller) => {
        await new Promise((resolve) => { setImmediate(resolve) })
        const next = Math.min(at + CHUNK, end + 1)
        if (this.breakAt !== undefined && at <= this.breakAt && this.breakAt < next) {
          this.breakAt = undefined
          controller.error(new TypeError('connection lost'))
          return
        }
        controller.enqueue(body.slice(at, next))
        this.sent += next - at
        at = next
        if (at > end) controller.close()
      },
    }, { highWaterMark: 0 })
    return new Response(stream, { status: span === undefined ? 200 : 206, headers })
  }
}

/** A file cache in front of a film's Host. */
function mount(host: FilmHost, maxEntryBytes = 100 * MIB) {
  const stored = new Map<string, { body: Uint8Array<ArrayBuffer>; headers: [string, string][] }>()
  const cache: CacheLike = {
    match: async (key) => {
      const entry = stored.get(key)
      return entry === undefined ? undefined : new Response(entry.body, { headers: entry.headers })
    },
    put: async (key, response) => {
      stored.set(key, { body: new Uint8Array(await response.arrayBuffer()), headers: [...response.headers] })
    },
    delete: async key => stored.delete(key),
  }
  const pending: Promise<unknown>[] = []
  const files = new FileCache({ cache, fetch: host.answer, now: () => 1, maxBytes: 1000 * MIB, maxEntryBytes })
  return {
    ask: async (range?: string): Promise<Response> => await files.respond(
      new Request(clip, range === undefined ? {} : { headers: { Range: range } }), (work) => { pending.push(work) },
    ),
    /** Resolves once every download and copy is done. */
    settled: async (): Promise<void> => { for (let index = 0; index < pending.length; index += 1) await pending[index] },
    kept: () => { expect([...stored.keys()].filter(key => key !== INDEX_KEY).length).toBeLessThan(2); return stored.get(clip)?.body },
  }
}

/** Read up to `count` bytes, then leave. */
async function take(response: Response, count: number): Promise<Uint8Array> {
  const reader = (response.body as ReadableStream<Uint8Array>).getReader()
  const read: Uint8Array[] = []
  let length = 0
  while (length < count) {
    const { done, value } = await reader.read()
    if (done) break
    read.push(value)
    length += value.length
  }
  await reader.cancel()
  return new Uint8Array(Buffer.concat(read).subarray(0, count))
}

const all = async (response: Response): Promise<Uint8Array> => new Uint8Array(await response.arrayBuffer())
const same = (one: Uint8Array | undefined, other: Uint8Array): boolean => one !== undefined && Buffer.compare(one, other) === 0

describe('the download a clip\'s parts share', () => {
  it('sends a clip with its index at the end once', async () => {
    const host = new FilmHost(film(12 * MIB))
    const { ask, settled, kept } = mount(host)
    expect(same(await take(await ask('bytes=0-'), 100_000), host.body.slice(0, 100_000))).toBe(true)
    const index = 11 * MIB + 77
    expect(same(await all(await ask(`bytes=${String(index)}-`)), host.body.slice(index))).toBe(true)
    expect(same(await all(await ask('bytes=40000-')), host.body.slice(40_000))).toBe(true)
    await settled()
    expect(host.sent).toBeLessThanOrEqual(host.body.length + IN_FLIGHT)
    expect(same(kept(), host.body)).toBe(true)
  })

  it('sends a clip once whose player hops over each fragment, and every hop gets its bytes', async () => {
    const host = new FilmHost(film(12 * MIB))
    const { ask, settled, kept } = mount(host)
    for (let at = 0; at < host.body.length; at += 1_500_000) {
      const response = await ask(`bytes=${String(at)}-`)
      expect(response.status).toBe(206)
      expect(response.headers.get('content-range')).toBe(`bytes ${String(at)}-${String(host.body.length - 1)}/${String(host.body.length)}`)
      expect(same(await take(response, 700_000), host.body.slice(at, at + 700_000))).toBe(true)
    }
    expect(same(await all(await ask('bytes=0-')), host.body)).toBe(true)
    await settled()
    expect(host.sent).toBeLessThanOrEqual(host.body.length + 8 * IN_FLIGHT)
    expect(same(kept(), host.body)).toBe(true)
  })

  it('moves the download to the place a player jumps to instead of reading up to it', async () => {
    const host = new FilmHost(film(12 * MIB))
    const { ask } = mount(host)
    await take(await ask('bytes=0-'), 1000)
    const before = host.sent
    await take(await ask(`bytes=${String(8 * MIB)}-`), 1000)
    expect(host.sent - before).toBeLessThanOrEqual(IN_FLIGHT)
  })

  it('completes the copy of a clip whose player left halfway, without sending a byte again', async () => {
    const host = new FilmHost(film(8 * MIB))
    const { ask, settled, kept } = mount(host)
    await take(await ask('bytes=0-'), 1000)
    await take(await ask(`bytes=${String(5 * MIB)}-`), 1000)
    await settled()
    expect(host.sent).toBeLessThanOrEqual(host.body.length + IN_FLIGHT)
    expect(same(kept(), host.body)).toBe(true)
    const asked = host.asked.length
    expect(same(await all(await ask(`bytes=${String(6 * MIB)}-`)), host.body.slice(6 * MIB))).toBe(true)
    expect(host.asked.length).toBe(asked)
  })

  it('serves two players at different places from one download', async () => {
    const host = new FilmHost(film(12 * MIB))
    const { ask, settled, kept } = mount(host)
    const [one, other, bounded, suffix] = await Promise.all([
      ask('bytes=0-').then(all), ask(`bytes=${String(7 * MIB)}-`).then(all), ask('bytes=3000000-3000099').then(all), ask('bytes=-50').then(all),
    ])
    expect(same(one, host.body)).toBe(true)
    expect(same(other, host.body.slice(7 * MIB))).toBe(true)
    expect(same(bounded, host.body.slice(3_000_000, 3_000_100))).toBe(true)
    expect(same(suffix, host.body.slice(-50))).toBe(true)
    await settled()
    expect(host.sent).toBeLessThanOrEqual(host.body.length + 8 * IN_FLIGHT)
    expect(host.asked.length).toBeLessThan(12)
    expect(same(kept(), host.body)).toBe(true)
  })

  it('answers the first two bytes a player probes with, and a place after the end', async () => {
    const host = new FilmHost(film(2 * MIB))
    const { ask, settled } = mount(host)
    const probe = await ask('bytes=0-1')
    expect([probe.status, probe.headers.get('content-length'), probe.headers.get('content-range')])
      .toEqual([206, '2', `bytes 0-1/${String(2 * MIB)}`])
    expect(same(await all(probe), host.body.slice(0, 2))).toBe(true)
    expect((await ask(`bytes=${String(2 * MIB)}-`)).status).toBe(416)
    await settled()
    expect(host.asked).toEqual(['whole'])
  })

  it('goes on after a lost connection with the bytes it has', async () => {
    const host = new FilmHost(film(8 * MIB))
    host.breakAt = 3 * MIB
    const { ask, settled, kept } = mount(host)
    await expect(ask('bytes=0-').then(all)).rejects.toThrow('connection lost')
    await settled()
    expect(kept()).toBeUndefined()
    expect(same(await all(await ask(`bytes=${String(2 * MIB)}-`)), host.body.slice(2 * MIB))).toBe(true)
    await settled()
    expect(host.sent).toBeLessThanOrEqual(host.body.length + IN_FLIGHT)
    expect(same(kept(), host.body)).toBe(true)
  })

  it('never mixes two versions of a file, and starts a changed one anew', async () => {
    const host = new FilmHost(film(8 * MIB))
    host.cacheControl = 'private, no-cache'
    const { ask, settled, kept } = mount(host)
    await take(await ask('bytes=0-'), 1000)
    host.body = film(8 * MIB, 2)
    host.tag = '"v2"'
    await expect(ask(`bytes=${String(6 * MIB)}-`).then(all)).rejects.toThrow('changed')
    await settled()
    expect(kept()).toBeUndefined()
    expect(same(await all(await ask('bytes=0-')), host.body)).toBe(true)
    await settled()
    expect(same(kept(), host.body)).toBe(true)
  })

  it('shows a player that starts a changed file the new version while the old one is still on its way', async () => {
    const host = new FilmHost(film(8 * MIB))
    host.cacheControl = 'private, no-cache'
    const { ask, settled, kept } = mount(host)
    const old = host.body
    const first = await ask('bytes=0-')
    await take(await ask('bytes=0-'), 1000)
    expect(host.asked).toEqual(['whole', 'whole'])
    host.body = film(8 * MIB, 2)
    host.tag = '"v2"'
    expect(same(await all(await ask('bytes=0-')), host.body)).toBe(true)
    expect(same(await all(first), old)).toBe(true)
    await settled()
    expect(same(kept(), host.body)).toBe(true)
  })

  it('reads a clip from a Host that answers no parts, and one above the entry limit', async () => {
    const whole = new FilmHost(film(MIB))
    whole.ranges = false
    const one = mount(whole)
    expect((await one.ask('bytes=1000-')).status).toBe(200)
    await one.settled()
    expect(same(one.kept(), whole.body)).toBe(true)

    const large = new FilmHost(film(2 * MIB))
    const other = mount(large, MIB)
    expect(same(await all(await other.ask('bytes=0-')), large.body)).toBe(true)
    expect(same(await all(await other.ask('bytes=0-9')), large.body.slice(0, 10))).toBe(true)
    expect(same(await all(await other.ask('bytes=500-599')), large.body.slice(500, 600))).toBe(true)
    await other.settled()
    expect(other.kept()).toBeUndefined()
  })
})
