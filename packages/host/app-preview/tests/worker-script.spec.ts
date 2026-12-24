import { runInNewContext } from 'node:vm'
import { describe, expect, it } from 'vitest'
import { CHANNEL, CREDENTIAL_HEADER, GRANT_HEADER, NAVIGATION_HEADER, PAGE_TAG_HEADER, workerScript } from '../src/pages.ts'

/** The service worker's kept pages, what they read from the server, and the loads a browser makes through it. */

const ORIGIN = 'https://calm-otter-sings.aeven.test'

/** One site's server behind a proxy that removes the `ETag` of every page, as Cloudflare does. */
function server(pages: Record<string, string>) {
  const answers: Array<{ status: number; bytes: number; credential: string | null; navigation: string | null }> = []
  let allowed = true
  const fetch = async (request: Request): Promise<Response> => {
    const text = pages[new URL(request.url).pathname]
    const tag = JSON.stringify(text)
    const answer = !allowed || text === undefined
      ? new Response('not found', { status: 404 })
      : request.headers.get('if-none-match') === tag
        ? new Response(null, { status: 304, headers: { [PAGE_TAG_HEADER]: tag } })
        : new Response(text, { headers: { [PAGE_TAG_HEADER]: tag, 'Content-Type': 'text/html' } })
    answers.push({
      status: answer.status, bytes: answer.status === 200 ? (text ?? '').length : 0,
      credential: request.headers.get(CREDENTIAL_HEADER), navigation: request.headers.get(NAVIGATION_HEADER),
    })
    return answer
  }
  return { answers, fetch, refuse: () => { allowed = false } }
}

/**
 * A worker over a cache in memory; `full` refuses every page it is given to keep.
 * @param credential - the credential an earlier run of the worker kept, or null for a browser that holds none.
 */
function worker(fetch: (request: Request) => Promise<Response>, full = false, credential: string | null = 'secret') {
  const stores = new Map<string, Map<string, Response>>()
  if (credential !== null) stores.set('avn-app-preview', new Map([['/__aeven/credential', new Response(credential)]]))
  const listeners = new Map<string, (event: unknown) => void>()
  const open = async (name: string) => {
    const store = stores.get(name) ?? new Map<string, Response>()
    stores.set(name, store)
    return {
      match: async (key: string) => store.get(key)?.clone(),
      put: async (key: string, response: Response) => {
        if (full && key.startsWith('https:')) throw new Error('quota exceeded')
        store.set(key, new Response(await response.arrayBuffer(), { headers: response.headers }))
      },
      delete: async (key: string) => store.delete(key),
      keys: async () => [...store.keys()],
    }
  }
  runInNewContext(workerScript(), {
    self: {
      location: { origin: ORIGIN },
      addEventListener: (type: string, listener: (event: unknown) => void) => { listeners.set(type, listener) },
    },
    caches: { open },
    fetch,
    // Node's Request knows no navigation, which `mode` then stands for on the plain object a load passes in.
    Request: class extends Request {
      constructor(from: { url: string }, init: { headers: Headers }) { super(from.url, { headers: init.headers }) }
    },
    Response, Headers, URL,
  })
  const work: Promise<unknown>[] = []
  const send = (type: string, event: Record<string, unknown>): void => {
    listeners.get(type)?.({ waitUntil: (pending: Promise<unknown>) => { work.push(pending) }, ...event })
  }
  /** Load an address, and wait until the worker has kept what it keeps. */
  const load = async (path: string, mode = 'navigate'): Promise<{ status: number; text: string }> => {
    let answer: Promise<Response> | undefined
    send('fetch', {
      request: { url: `${ORIGIN}${path}`, method: 'GET', mode, headers: new Headers() },
      respondWith: (pending: Promise<Response>) => { answer = pending },
    })
    const response = await (answer as Promise<Response>)
    const text = await response.text()
    await Promise.all(work)
    return { status: response.status, text }
  }
  /** Hand the worker a grant, as the entry document does. */
  const hand = async (grant: string): Promise<void> => {
    send('message', { data: { [CHANNEL]: 'grant', grant }, ports: [] })
    await Promise.all(work)
  }
  return { load, hand, kept: () => [...stores.get('avn-app-preview-pages')?.keys() ?? []] }
}

describe('the pages a preview keeps', () => {
  it('opens an unchanged page again without downloading it, though its ETag never reached the browser', async () => {
    const { answers, fetch } = server({ '/game.html': 'the game' })
    const { load } = worker(fetch)
    expect(await load('/game.html')).toEqual({ status: 200, text: 'the game' })
    expect(await load('/game.html')).toEqual({ status: 200, text: 'the game' })
    expect(answers).toEqual([
      { status: 200, bytes: 8, credential: 'secret', navigation: '1' },
      { status: 304, bytes: 0, credential: 'secret', navigation: '1' },
    ])
  })

  it('shows a changed page at once, and keeps the new one', async () => {
    const pages = { '/game.html': 'first' }
    const { answers, fetch } = server(pages)
    const { load } = worker(fetch)
    await load('/game.html')
    pages['/game.html'] = 'second'
    expect((await load('/game.html')).text).toBe('second')
    expect((await load('/game.html')).text).toBe('second')
    expect(answers.map(answer => answer.status)).toEqual([200, 200, 304])
  })

  it('shows no kept page to a reader the server refuses, and forgets it', async () => {
    const { fetch, refuse } = server({ '/game.html': 'the game' })
    const { load, kept } = worker(fetch)
    await load('/game.html')
    refuse()
    expect(await load('/game.html')).toEqual({ status: 404, text: 'not found' })
    expect(kept()).toEqual([])
  })

  it('opens the page in a browser that cannot keep it', async () => {
    const { answers, fetch } = server({ '/game.html': 'the game' })
    const { load } = worker(fetch, true)
    await load('/game.html')
    expect(await load('/game.html')).toEqual({ status: 200, text: 'the game' })
    expect(answers.map(answer => answer.status)).toEqual([200, 200])
  })

  it('keeps the twenty pages loaded last, and nothing a page loads', async () => {
    const paths = Array.from({ length: 22 }, (_, index) => `/page-${String(index)}.html`)
    const { fetch } = server({ ...Object.fromEntries(paths.map(path => [path, path])), '/app.js': 'code' })
    const { load, kept } = worker(fetch)
    await load('/app.js', 'no-cors')
    for (const path of paths) await load(path)
    expect(kept()).toEqual(paths.slice(2).map(path => `${ORIGIN}${path}`))
  })
})

/** A site that lets in a page load stating the grant `ticket`, and names the credential `bought` in its answer. */
function gate(redirects = false) {
  const stated: Array<{ path: string; grant: string | null; credential: string | null }> = []
  let spent = false
  const fetch = async (request: Request): Promise<Response> => {
    const path = new URL(request.url).pathname
    const grant = request.headers.get(GRANT_HEADER)
    const credential = request.headers.get(CREDENTIAL_HEADER)
    stated.push({ path, grant, credential })
    if (redirects && path === '/folder') {
      // What a worker is given for a redirected page load: nothing of the answer can be read.
      return Object.defineProperty(new Response(null), 'type', { value: 'opaqueredirect' })
    }
    if (grant === 'ticket' && !spent) {
      spent = true
      return new Response('the page', { headers: { [CREDENTIAL_HEADER]: 'bought', [PAGE_TAG_HEADER]: '"1"' } })
    }
    return credential === 'bought' ? new Response('a file') : new Response('entry', { status: 404 })
  }
  return { stated, fetch }
}

describe('the grant a preview is let in with', () => {
  it('states the grant on the next page load only, and the credential that load brought on everything after', async () => {
    const { stated, fetch } = gate()
    const { load, hand } = worker(fetch, false, null)
    await hand('ticket')
    expect(await load('/app.js', 'no-cors')).toEqual({ status: 404, text: 'entry' })
    expect(await load('/')).toEqual({ status: 200, text: 'the page' })
    expect(await load('/app.js', 'no-cors')).toEqual({ status: 200, text: 'a file' })
    expect(await load('/other.html')).toEqual({ status: 200, text: 'a file' })
    expect(stated).toEqual([
      { path: '/app.js', grant: null, credential: null },
      { path: '/', grant: 'ticket', credential: null },
      { path: '/app.js', grant: null, credential: 'bought' },
      { path: '/other.html', grant: null, credential: 'bought' },
    ])
  })

  it('states a new grant in place of a credential the site no longer takes', async () => {
    const { stated, fetch } = gate()
    const { load, hand } = worker(fetch, false, 'lapsed')
    expect((await load('/')).status).toBe(404)
    await hand('ticket')
    expect(await load('/')).toEqual({ status: 200, text: 'the page' })
    expect(stated.map(({ grant, credential }) => ({ grant, credential }))).toEqual([
      { grant: null, credential: 'lapsed' }, { grant: 'ticket', credential: null },
    ])
  })

  it('drops a grant the site refused, and keeps the credential it had', async () => {
    const { stated, fetch } = gate()
    const { load, hand } = worker(fetch, false, 'bought')
    await hand('wrong')
    expect((await load('/')).status).toBe(404)
    expect(await load('/')).toEqual({ status: 200, text: 'a file' })
    expect(stated.map(({ grant, credential }) => ({ grant, credential }))).toEqual([
      { grant: 'wrong', credential: null }, { grant: null, credential: 'bought' },
    ])
  })

  it('states the grant again at the address a redirected load leads to', async () => {
    const { stated, fetch } = gate(true)
    const { load, hand } = worker(fetch, false, null)
    await hand('ticket')
    await load('/folder')
    expect(await load('/folder/')).toEqual({ status: 200, text: 'the page' })
    expect(stated.map(({ path, grant }) => ({ path, grant }))).toEqual([
      { path: '/folder', grant: 'ticket' }, { path: '/folder/', grant: 'ticket' },
    ])
  })
})
