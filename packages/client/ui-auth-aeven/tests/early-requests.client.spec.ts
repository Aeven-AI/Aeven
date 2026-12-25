/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { adoptEarlyRequests, forgetEarlyReads, renewEarlyReads } from '../src/client/early-answers.ts'
import { APP_SIGN_IN_KEY, EARLY_NOTES_KEY, bearerUsableUntil, startEarlyRequests, type EarlyPage, type EarlyRead, type SentEarly } from '../src/client/early-requests.ts'
import { setBearerToken, usableToken } from '../src/client/auth/services/tokens.ts'
import { appSignInRunning } from '../src/client/auth/services/app-session.ts'
import { storage } from '../src/client/auth/services/session.ts'

const READS: readonly EarlyRead[] = [{ endpoint: 'session/list' }, { endpoint: 'session/opening', perAddress: true }]
const LIST = JSON.stringify({ args: { request: { projections: ['title'] } } })
const OPENING = JSON.stringify({ args: { request: { sessionId: 's-1' } } })

/** A token as the Aeven API signs it; only the payload is read here. */
function token(userId: string, expiresInSeconds: number): string {
  const claims = { userId, exp: Math.floor(Date.now() / 1000) + expiresInSeconds }
  return `header.${btoa(JSON.stringify(claims))}.signature`
}

/** The window as the inline script sees it, with a counted `fetch`. */
function page(pathname: string) {
  const fetch = vi.fn((_input: string, _init: RequestInit) => Promise.resolve(Response.json({})))
  const view: EarlyPage = {
    localStorage: window.localStorage,
    sessionStorage: window.sessionStorage,
    location: { origin: 'https://chat.test', pathname },
    crypto: { randomUUID: () => 'id-1' },
    atob: data => window.atob(data),
    fetch,
  }
  return { view, fetch }
}

/** Sign the browser in the way the client does, and keep the reads of a visit to `/c/s-1`. */
function signedIn(bearer = token('u-1', 7200)): string {
  storage.setItem('userId', 'u-1')
  setBearerToken('u-1', bearer)
  window.localStorage.setItem(EARLY_NOTES_KEY, JSON.stringify({
    'u-1': [{ endpoint: 'session/list', payload: LIST }, { endpoint: 'session/opening', payload: OPENING, path: '/c/s-1' }],
  }))
  return bearer
}

describe('requests a page sends before its client code has loaded', () => {
  beforeEach(() => {
    window.localStorage.clear()
    window.sessionStorage.clear()
  })
  afterEach(() => { vi.restoreAllMocks() })

  it('repeats the reads of the last visit under the bearer the client stored', () => {
    const bearer = signedIn()
    const { view, fetch } = page('/c/s-1')
    startEarlyRequests(view, READS)

    expect(fetch.mock.calls.map(call => call[0])).toEqual(['https://chat.test/api/session/list', 'https://chat.test/api/session/opening'])
    const init = fetch.mock.calls[0]?.[1]
    expect(init?.headers).toEqual({ 'content-type': 'application/json', Authorization: `Bearer ${bearer}`, 'x-aeven-early': '1' })
    expect(JSON.parse(init?.body as string)).toEqual({
      type: 'client-request', rpcId: 'id-1', method: 'session/list', payload: JSON.parse(LIST) as unknown,
    })
    expect(view.__AVN_EARLY__).toMatchObject({ userId: 'u-1', bearer, requests: [{ payload: LIST }, { payload: OPENING }] })
  })

  it('leaves the read of another address unsent', () => {
    signedIn()
    const { view, fetch } = page('/c/s-2')
    startEarlyRequests(view, READS)
    expect(fetch.mock.calls.map(call => call[0])).toEqual(['https://chat.test/api/session/list'])
  })

  it('sends only reads on the list it was built with', () => {
    signedIn()
    const { view, fetch } = page('/c/s-1')
    startEarlyRequests(view, [{ endpoint: 'workspace/list' }])
    expect(fetch).not.toHaveBeenCalled()
    expect(view.__AVN_EARLY__).toBeUndefined()
  })

  it('sends nothing under a bearer the client would renew first', () => {
    const stale = token('u-1', 60)
    signedIn(stale)
    expect(usableToken(stale, 'u-1')).toBe(false)
    const { view, fetch } = page('/c/s-1')
    startEarlyRequests(view, READS)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('sends nothing while the tab signs a reader in to an app', () => {
    signedIn()
    window.sessionStorage.setItem(APP_SIGN_IN_KEY, 'app')
    expect(appSignInRunning()).toBe(true)
    const { view, fetch } = page('/c/s-1')
    startEarlyRequests(view, READS)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('sends nothing when a kept value does not parse', () => {
    signedIn()
    window.localStorage.setItem(EARLY_NOTES_KEY, '{')
    const { view, fetch } = page('/c/s-1')
    startEarlyRequests(view, READS)
    expect(fetch).not.toHaveBeenCalled()
    expect(view.__AVN_EARLY__).toBeUndefined()
  })
})

describe('answers the client takes from the early requests', () => {
  /** What the inline script leaves after sending the list. */
  const sent = (bearer: string): SentEarly => ({
    userId: 'u-1',
    bearer,
    requests: [{ endpoint: 'session/list', payload: LIST, rpcId: 'id-1', response: Promise.resolve(Response.json({})) }],
  })
  const view = (early?: SentEarly) => ({ location: { pathname: '/c/s-1' }, ...early === undefined ? {} : { __AVN_EARLY__: early } })

  beforeEach(() => {
    window.localStorage.clear()
    window.sessionStorage.clear()
  })

  it('hands an answer to the call with the same endpoint and payload, once', () => {
    const scope = view(sent('b-1'))
    const early = adoptEarlyRequests(scope, { userId: 'u-1', bearer: 'b-1' }, READS)
    expect(scope).not.toHaveProperty('__AVN_EARLY__')
    expect(early.take('session/list', { args: { request: { projections: ['other'] } } })).toBeUndefined()
    expect(early.take('session/list', JSON.parse(LIST))?.rpcId).toBe('id-1')
    expect(early.take('session/list', JSON.parse(LIST))).toBeUndefined()
  })

  it('drops requests sent as another account or under another bearer', () => {
    expect(adoptEarlyRequests(view(sent('b-1')), { userId: 'u-2', bearer: 'b-1' }, READS).take('session/list', JSON.parse(LIST)))
      .toBeUndefined()
    expect(adoptEarlyRequests(view(sent('b-1')), { userId: 'u-1', bearer: 'b-2' }, READS).take('session/list', JSON.parse(LIST)))
      .toBeUndefined()
  })

  it('hands nothing over once closed', () => {
    const early = adoptEarlyRequests(view(sent('b-1')), { userId: 'u-1', bearer: 'b-1' }, READS)
    early.close()
    expect(early.take('session/list', JSON.parse(LIST))).toBeUndefined()
  })

  it('keeps the first allowed reads of a visit for the next one to send, and no others', () => {
    const early = adoptEarlyRequests(view(), { userId: 'u-1', bearer: 'b-1' }, READS)
    early.take('session/list', JSON.parse(LIST))
    early.take('session/list', { args: { request: { unlessRevision: 'r' } } })
    early.take('session/opening', JSON.parse(OPENING))
    early.take('session/prompt', { args: {} })
    early.close()
    early.take('session/list', { args: {} })

    const next = page('/c/s-1')
    storage.setItem('userId', 'u-1')
    setBearerToken('u-1', token('u-1', 7200))
    startEarlyRequests(next.view, READS)
    expect(next.view.__AVN_EARLY__?.requests.map(request => [request.endpoint, request.payload]))
      .toEqual([['session/list', LIST], ['session/opening', OPENING]])
  })

  it('keeps the read of an address this visit did not make', () => {
    signedIn()
    const early = adoptEarlyRequests({ location: { pathname: '/' } }, { userId: 'u-1', bearer: 'b-1' }, READS)
    early.take('session/list', JSON.parse(LIST))
    early.close()
    const kept = JSON.parse(window.localStorage.getItem(EARLY_NOTES_KEY) ?? '{}') as Record<string, { endpoint: string }[]>
    expect(kept['u-1']?.map(note => note.endpoint).sort()).toEqual(['session/list', 'session/opening'])
  })

  it('forgets the kept reads of an account that signs out', () => {
    signedIn()
    forgetEarlyReads('u-1')
    expect(JSON.parse(window.localStorage.getItem(EARLY_NOTES_KEY) ?? '{}')).toEqual({})
  })
})

describe('what the page tells its service worker', () => {
  /** A registered worker that records what the page posts to it. */
  function worker() {
    const postMessage = vi.fn()
    vi.stubGlobal('navigator', { serviceWorker: { getRegistration: () => Promise.resolve({ active: { postMessage } }) } })
    return postMessage
  }

  beforeEach(() => {
    window.localStorage.clear()
    window.sessionStorage.clear()
  })
  afterEach(() => { vi.unstubAllGlobals() })

  it('hands over the reads a visit kept, ready to send under the bearer it ran with', async () => {
    const postMessage = worker()
    const bearer = token('u-1', 7200)
    const early = adoptEarlyRequests({ location: { pathname: '/c/s-1' } }, { userId: 'u-1', bearer }, READS)
    early.take('session/list', JSON.parse(LIST))
    early.take('session/opening', JSON.parse(OPENING))
    early.close()
    await vi.waitFor(() => { expect(postMessage).toHaveBeenCalledTimes(1) })

    expect(postMessage.mock.calls[0]?.[0]).toEqual({
      type: 'aeven-early-reads/kept',
      account: 'u-1',
      usableUntil: bearerUsableUntil(data => window.atob(data), bearer, 'u-1'),
      headers: { 'content-type': 'application/json', Authorization: `Bearer ${bearer}`, 'x-aeven-early': '1' },
      reads: [
        { url: '/api/session/list', before: '{"type":"client-request","rpcId":', after: `,"method":"session/list","payload":${LIST}}` },
        { url: '/api/session/opening', before: '{"type":"client-request","rpcId":', after: `,"method":"session/opening","payload":${OPENING}}`, path: '/c/s-1' },
      ],
    })
  })

  it('hands the kept reads over again under a renewed bearer', async () => {
    const postMessage = worker()
    signedIn()
    const renewed = token('u-1', 9000)
    renewEarlyReads('u-1', renewed)
    await vi.waitFor(() => { expect(postMessage).toHaveBeenCalledTimes(1) })
    expect(postMessage.mock.calls[0]?.[0]).toMatchObject({ headers: { Authorization: `Bearer ${renewed}` }, reads: [{ url: '/api/session/list' }, { path: '/c/s-1' }] })
  })

  it('tells the worker nothing while the tab signs a reader in to an app', async () => {
    const postMessage = worker()
    signedIn()
    window.sessionStorage.setItem(APP_SIGN_IN_KEY, 'app')
    expect(appSignInRunning()).toBe(true)
    renewEarlyReads('u-1', token('u-1', 9000))
    await Promise.resolve()
    expect(postMessage).not.toHaveBeenCalled()
  })
})

describe('the authenticated transport', () => {
  const scope = globalThis as { __AVN_TRANSPORT__?: { early?: { take(endpoint: string, payload: unknown): unknown } } }
  const browser = window as { __AVN_EARLY__?: SentEarly }

  beforeEach(() => {
    window.localStorage.clear()
    ;(globalThis as { __AVN_AEVEN__?: unknown }).__AVN_AEVEN__ = { apiUrl: 'http://api.test' }
  })
  afterEach(() => {
    delete scope.__AVN_TRANSPORT__
    delete browser.__AVN_EARLY__
    delete (globalThis as { __AVN_AEVEN__?: unknown }).__AVN_AEVEN__
    vi.unstubAllGlobals()
  })

  it('offers the early answers of the account the page runs as, and of no account that follows it', async () => {
    vi.resetModules()
    const { installAuthenticatedTransport } = await import('../src/client/index.ts')
    const { session } = await import('../src/client/auth/services/session.ts')
    vi.stubGlobal('fetch', vi.fn(async () => new Response(null)))
    const bearer = signedIn()
    const request = { endpoint: 'session/list', payload: LIST, rpcId: 'id-1', response: Promise.resolve(Response.json({})) }
    session.userId = 'u-1'
    session.userSignedIn = true

    browser.__AVN_EARLY__ = { userId: 'u-1', bearer, requests: [request] }
    const stop = installAuthenticatedTransport(READS)
    expect(scope.__AVN_TRANSPORT__?.early?.take('session/list', JSON.parse(LIST))).toMatchObject({ rpcId: 'id-1' })

    browser.__AVN_EARLY__ = { userId: 'u-1', bearer, requests: [request] }
    session.userId = 'u-2'
    installAuthenticatedTransport(READS)()
    expect(scope.__AVN_TRANSPORT__?.early?.take('session/list', JSON.parse(LIST))).toBeUndefined()
    stop()
  })
})
