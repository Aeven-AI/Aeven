/**
 * The service worker's early reads: that a page request sends the kept reads of its address, that the page's inline
 * script gets each answer under its own request id, once, that any other request, window, bearer or age gets none,
 * and which requests count as page requests.
 */
import { describe, expect, it, vi } from 'vitest'
import { EarlyReads, pageRequest, readKept, type KeptEarlyReads } from '../src/early-reads.ts'

const ORIGIN = 'https://chat.example'
/** A read a visit kept, as `@aeven/client-ui-auth-aeven` notes it. */
interface Note { readonly endpoint: string; readonly payload: string; readonly path?: string }

const NOTES: Note[] = [
  { endpoint: 'session/list', payload: JSON.stringify({ args: { request: { projections: ['title'] } } }) },
  { endpoint: 'session/opening', payload: JSON.stringify({ args: { request: { sessionId: 's-1' } } }), path: '/c/s-1' },
]

const HOUR_MS = 60 * 60 * 1000
/** The instant every test starts at: a bearer's end and the worker's clock count from the same one. */
const START = Date.now()

/** One read under a bearer, in the parts `@aeven/client-ui-auth-aeven`'s `earlyRequestParts` states them. */
function parts(bearer: string, note: Note) {
  return {
    url: `/api/${note.endpoint}`,
    headers: { 'content-type': 'application/json', Authorization: `Bearer ${bearer}`, 'x-aeven-early': '1' },
    before: '{"type":"client-request","rpcId":',
    after: `,"method":${JSON.stringify(note.endpoint)},"payload":${note.payload}}`,
  }
}

/** What the page hands the worker for an account's notes under a bearer, after a structured clone. */
function kept(bearer: string, usableForMs = HOUR_MS, notes: readonly Note[] = NOTES): KeptEarlyReads {
  const message = readKept(structuredClone({
    type: 'aeven-early-reads/kept',
    account: 'u-1',
    usableUntil: START + usableForMs,
    headers: parts(bearer, NOTES[0]!).headers,
    reads: notes.map((note) => {
      const { url, before, after } = parts(bearer, note)
      return { url, before, after, ...note.path === undefined ? {} : { path: note.path } }
    }),
  }))
  if (message === null) throw new Error('the page message did not read')
  return message
}

/** A Host that answers each request under the id it carries, naming the method it was asked. */
function host() {
  return vi.fn(async (_url: string, init: { body: string }) => {
    const { rpcId, method } = JSON.parse(init.body) as { rpcId: string; method: string }
    return Response.json({ type: 'server-response', rpcId, result: { ok: true, value: method } })
  })
}

function mount(fetch = host(), freshMs = 3000) {
  let now = START
  let ids = 0
  const reads = new EarlyReads({ origin: ORIGIN, fetch, now: () => now, randomId: () => `worker-${ids += 1}`, freshMs })
  return { reads, fetch, pass: (ms: number) => { now += ms } }
}

/** The inline script's requests for a page, as the worker's `fetch` event sees them. */
function inlineRequests(bearer: string, pathname: string, notes: readonly Note[] = NOTES): Request[] {
  return notes.filter(note => note.path === undefined || note.path === pathname).map((note, index) => {
    const { url, headers, before, after } = parts(bearer, note)
    return new Request(`${ORIGIN}${url}`, { method: 'POST', headers, body: `${before}${JSON.stringify(`page-${index + 1}`)}${after}` })
  })
}

describe('reads the service worker sends when a page is requested', () => {
  it('sends the kept reads of the requested address and answers the inline script under its own ids, once', async () => {
    const bearer = 'bearer-1'
    const { reads, fetch } = mount()
    await reads.begin(Promise.resolve(kept(bearer)), 'window-1', '/c/s-1')
    expect(fetch.mock.calls.map(call => call[0])).toEqual([`${ORIGIN}/api/session/list`, `${ORIGIN}/api/session/opening`])
    expect(reads.pending('window-1')).toBe(true)

    const [list, opening] = inlineRequests(bearer, '/c/s-1')
    expect(await (await reads.answer(list!, 'window-1'))?.json()).toEqual({
      type: 'server-response', rpcId: 'page-1', result: { ok: true, value: 'session/list' },
    })
    expect(await reads.answer(list!.clone(), 'window-1')).toBeUndefined()
    expect(await (await reads.answer(opening!, 'window-1'))?.json()).toMatchObject({ rpcId: 'page-2', result: { value: 'session/opening' } })
    expect(reads.pending('window-1')).toBe(false)
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it('leaves the read of another address unsent', async () => {
    const { reads, fetch } = mount()
    await reads.begin(Promise.resolve(kept('bearer-1')), 'window-1', '/c/s-2')
    expect(fetch.mock.calls.map(call => call[0])).toEqual([`${ORIGIN}/api/session/list`])
  })

  it('sends nothing without kept reads, past the time its bearer is sent until, or for a window without an id', async () => {
    const { reads, fetch } = mount()
    await reads.begin(Promise.resolve(null), 'window-1', '/')
    await reads.begin(Promise.resolve(kept('bearer-1', -1)), 'window-2', '/')
    await reads.begin(Promise.resolve(kept('bearer-1')), '', '/')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('answers no other window, bearer, payload or unmarked request', async () => {
    const bearer = 'bearer-1'
    const { reads } = mount()
    await reads.begin(Promise.resolve(kept(bearer)), 'window-1', '/c/s-1')

    const [list] = inlineRequests(bearer, '/c/s-1')
    expect(await reads.answer(list!.clone(), 'window-2')).toBeUndefined()
    const [renewed] = inlineRequests('bearer-2', '/c/s-1')
    expect(await reads.answer(renewed!, 'window-1')).toBeUndefined()
    const [other] = inlineRequests(bearer, '/c/s-1', [{ endpoint: 'session/list', payload: '{"args":{}}' }])
    expect(await reads.answer(other!, 'window-1')).toBeUndefined()
    const unmarked = new Request(list!.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', Authorization: `Bearer ${bearer}` },
      body: await list!.clone().text(),
    })
    expect(await reads.answer(unmarked, 'window-1')).toBeUndefined()
    expect(await reads.answer(list!, 'window-1')).toBeDefined()
  })

  it('answers nothing older than the configured age', async () => {
    const bearer = 'bearer-1'
    const { reads, pass } = mount()
    await reads.begin(Promise.resolve(kept(bearer)), 'window-1', '/c/s-1')
    pass(3001)
    expect(await reads.answer(inlineRequests(bearer, '/c/s-1')[0]!, 'window-1')).toBeUndefined()
    expect(reads.pending('window-1')).toBe(false)
  })

  it('answers nothing from a request the Host refused or that failed', async () => {
    const bearer = 'bearer-1'
    const refused = mount(vi.fn(async () => new Response('', { status: 401 })))
    await refused.reads.begin(Promise.resolve(kept(bearer)), 'window-1', '/c/s-1')
    expect(await refused.reads.answer(inlineRequests(bearer, '/c/s-1')[0]!, 'window-1')).toBeUndefined()

    const failed = mount(vi.fn(() => Promise.reject(new Error('offline'))))
    await failed.reads.begin(Promise.resolve(kept(bearer)), 'window-1', '/c/s-1')
    expect(await failed.reads.answer(inlineRequests(bearer, '/c/s-1')[0]!, 'window-1')).toBeUndefined()
  })
})

describe('what the worker reads from the page', () => {
  it('refuses a message that is not well formed', () => {
    const good = kept('bearer-1')
    expect(readKept(null)).toBeNull()
    expect(readKept({ ...good, account: '' })).toBeNull()
    expect(readKept({ ...good, usableUntil: 'soon' })).toBeNull()
    expect(readKept({ ...good, headers: { Authorization: 1 } })).toBeNull()
    expect(readKept({ ...good, reads: [{ ...good.reads[0], url: 'https://elsewhere.example/api/x' }] })).toBeNull()
    expect(readKept({ type: 'aeven-early-reads/kept', ...good })).toEqual(good)
  })

  it('counts a same-origin navigation to a page as a page request, and nothing else', () => {
    // Node's Request refuses the `navigate` mode, so the cases state the fields the worker reads.
    const request = (url: string, mode = 'navigate', method = 'GET') => ({ url, mode, method }) as Request
    expect(pageRequest(request(`${ORIGIN}/`), ORIGIN)).toBe(true)
    expect(pageRequest(request(`${ORIGIN}/c/s-1?x=1`), ORIGIN)).toBe(true)
    expect(pageRequest(request(`${ORIGIN}/c/s-1`, 'cors'), ORIGIN)).toBe(false)
    expect(pageRequest(request(`${ORIGIN}/api/workspace-file?path=a`), ORIGIN)).toBe(false)
    expect(pageRequest(request(`${ORIGIN}/assets/index-abc.js`), ORIGIN)).toBe(false)
    expect(pageRequest(request(`${ORIGIN}/manifest.webmanifest`), ORIGIN)).toBe(false)
    expect(pageRequest(request('https://elsewhere.example/'), ORIGIN)).toBe(false)
  })
})
