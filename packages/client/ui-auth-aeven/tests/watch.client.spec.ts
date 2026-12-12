/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** A token as the Aeven API signs it; only the payload is read here. */
function token(userId: string, expiresInSeconds: number, nonce = ''): string {
  const claims = { userId, exp: Math.floor(Date.now() / 1000) + expiresInSeconds, nonce }
  return `header.${btoa(JSON.stringify(claims))}.signature`
}

/** Fresh module instances, so the in-flight renewal and the leaving flag start clear. */
async function load() {
  vi.resetModules()
  const tokens = await import('../src/client/auth/services/tokens.ts')
  const watch = await import('../src/client/auth/services/watch.ts')
  const gate = await import('../src/client/index.ts')
  const { session } = await import('../src/client/auth/services/session.ts')
  return { ...tokens, ...watch, ...gate, session }
}

/** Replace page navigation, which jsdom does not implement. */
function stubNavigation(pathname: string) {
  const assign = vi.fn()
  vi.spyOn(window, 'location', 'get').mockReturnValue({ pathname, assign } as unknown as Location)
  return assign
}

const held = (): Record<string, string> =>
  JSON.parse(window.localStorage.getItem('appBearers') ?? '{}') as Record<string, string>

/** Watches started by a test, stopped after it so no listener reaches the next. */
const stops: (() => void)[] = []

describe('renewing the Aeven session', () => {
  beforeEach(() => {
    ;(globalThis as { __AVN_AEVEN__?: unknown }).__AVN_AEVEN__ = { apiUrl: 'http://api.test' }
    window.localStorage.clear()
  })
  afterEach(() => {
    for (const stop of stops.splice(0)) stop()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    delete (globalThis as { __AVN_AEVEN__?: unknown }).__AVN_AEVEN__
  })

  it('exchanges the refresh cookie once for concurrent callers, because the API rotates it', async () => {
    const { currentBearer } = await load()
    const fresh = token('u-1', 7200)
    let release!: () => void
    const answered = new Promise<void>((resolve) => { release = resolve })
    const fetchMock = vi.fn(async () => {
      await answered
      return Response.json({ userId: 'u-1', accessToken: fresh })
    })
    vi.stubGlobal('fetch', fetchMock)

    const callers = [currentBearer(), currentBearer(), currentBearer()]
    release()
    // A second exchange would present the cookie the first one replaced, and
    // the API answers that with 401 and a cleared cookie.
    expect(await Promise.all(callers)).toEqual([fresh, fresh, fresh])
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('adopts a token another tab stored while this one waited for the lock', async () => {
    const { currentBearer } = await load()
    const fromOtherTab = token('u-1', 7200)
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('navigator', {
      locks: {
        request: async (_name: string, step: () => Promise<string>) => {
          window.localStorage.setItem('userId', 'u-1')
          window.localStorage.setItem('appBearers', JSON.stringify({ 'u-1': fromOtherTab }))
          return step()
        },
      },
    })

    expect(await currentBearer()).toBe(fromOtherTab)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('renews instead of returning a token the Host refused', async () => {
    const { currentBearer } = await load()
    const refused = token('u-1', 7200, 'old')
    const fresh = token('u-1', 7200, 'new')
    window.localStorage.setItem('userId', 'u-1')
    window.localStorage.setItem('appBearers', JSON.stringify({ 'u-1': refused }))
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ userId: 'u-1', accessToken: fresh })))

    expect(await currentBearer()).toBe(refused)
    expect(await currentBearer(refused)).toBe(fresh)
  })

  it('discards the held bearer and reports the end of the session when the API refuses the cookie', async () => {
    const { sessionBearer, session, onSessionEnded } = await load()
    const assign = stubNavigation('/sessions/abc')
    const ended = vi.fn()
    const stop = onSessionEnded(ended)
    window.localStorage.setItem('userId', 'u-1')
    const refused = token('u-1', 7200)
    window.localStorage.setItem('appBearers', JSON.stringify({ 'u-1': refused }))
    session.userId = 'u-1'
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'invalid-refresh-token' }, { status: 401 })))

    expect(await sessionBearer(refused)).toBeUndefined()
    // The bearer would still verify locally; a gate that found it would boot
    // straight back into the refusal.
    expect(held()).toEqual({})
    expect(ended).toHaveBeenCalledOnce()
    // The address belongs to whoever owns the page: the kernel presents the
    // sign-in screen in the document the reader is in, and records where they
    // were as the referrer when it does.
    expect(assign).not.toHaveBeenCalled()
    expect(window.localStorage.getItem('authReferrer')).toBeNull()

    await sessionBearer(refused)
    expect(ended).toHaveBeenCalledOnce()
    stop()
  })

  it('keeps the session when the renewal fails for a reason that says nothing about it', async () => {
    const { sessionBearer } = await load()
    const assign = stubNavigation('/')
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'db-error' }, { status: 500 })))
    expect(await sessionBearer()).toBeUndefined()
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
    expect(await sessionBearer()).toBeUndefined()
    expect(assign).not.toHaveBeenCalled()
  })

  it('retries a Host 401 once with a renewed bearer', async () => {
    const { installAuthenticatedTransport } = await load()
    vi.useFakeTimers()
    const refused = token('u-1', 7200, 'old')
    const fresh = token('u-1', 7200, 'new')
    window.localStorage.setItem('userId', 'u-1')
    window.localStorage.setItem('appBearers', JSON.stringify({ 'u-1': refused }))
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ userId: 'u-1', accessToken: fresh })))
    const presented: (string | null)[] = []
    const host = vi.fn(async (input: URL, init: RequestInit) => {
      const authorization = new Headers(init.headers).get('authorization')
      // Only the call under test: installing the transport also starts the
      // watcher, which hands its token over on `api/credential`.
      if (input.pathname.endsWith('/api/x')) presented.push(authorization)
      return new Response(null, { status: authorization === `Bearer ${fresh}` ? 200 : 401 })
    })
    const scope = globalThis as { __AVN_TRANSPORT__?: { fetch?: typeof host } }
    scope.__AVN_TRANSPORT__ = { fetch: host }
    try {
      stops.push(installAuthenticatedTransport())
      const response = await scope.__AVN_TRANSPORT__.fetch?.(new URL('http://host.test/api/x'), { method: 'POST', body: '{}' })
      expect(response?.status).toBe(200)
      expect(presented).toEqual([`Bearer ${refused}`, `Bearer ${fresh}`])
    } finally {
      delete scope.__AVN_TRANSPORT__
      vi.useRealTimers()
    }
  })

  it('reports the end of the session when another tab signs out', async () => {
    const { watchSession, session, onSessionEnded } = await load()
    const assign = stubNavigation('/')
    const ended = vi.fn()
    const stop = onSessionEnded(ended)
    window.localStorage.setItem('userId', 'u-1')
    window.localStorage.setItem('appBearers', JSON.stringify({ 'u-1': token('u-1', 7200) }))
    vi.stubGlobal('fetch', vi.fn())
    vi.useFakeTimers()
    try {
      stops.push(watchSession(() => {}))
      await vi.waitFor(() => { expect(session.userId).toBe('u-1') })
      window.localStorage.setItem('appBearers', '{}')
      window.dispatchEvent(new StorageEvent('storage', { key: 'appBearers' }))
      expect(ended).toHaveBeenCalledOnce()
      expect(assign).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
      stop()
    }
  })

  it('leaves at once when the account socket reports the session ended on another page, and follows the account language', async () => {
    const opened: (EventTarget & { protocols: string[]; closed: number[] })[] = []
    vi.stubGlobal('WebSocket', class extends EventTarget {
      readonly closed: number[] = []
      constructor(readonly url: string, readonly protocols: string[]) {
        super()
        opened.push(this)
      }

      close(code: number): void { this.closed.push(code) }
    })
    ;(globalThis as { __AVN_AEVEN__?: unknown }).__AVN_AEVEN__ = { apiUrl: 'http://api.test', socketUrl: 'ws://api.test:9010' }
    const { watchSession, session, onSessionEnded, onAccountLocale, onAccountNotifications } = await load()
    stubNavigation('/')
    const ended = vi.fn()
    const languages = vi.fn()
    const notices = vi.fn()
    const stopEnded = onSessionEnded(ended)
    const stopLanguages = onAccountLocale(languages)
    const stopNotices = onAccountNotifications(notices)
    const bearer = token('u-1', 7200)
    window.localStorage.setItem('userId', 'u-1')
    window.localStorage.setItem('appBearers', JSON.stringify({ 'u-1': bearer }))
    vi.stubGlobal('fetch', vi.fn())
    try {
      const stop = watchSession(() => {})
      await vi.waitFor(() => { expect(opened).toHaveLength(1) })
      const socket = opened[0]!
      expect(socket.protocols).toEqual(['aeven.account', `aeven.bearer.${bearer}`])

      socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'account.locale', locale: 'zh' }) }))
      expect(languages).toHaveBeenCalledWith('zh')
      expect(session.locale).toBe('zh')

      socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'account.notifications' }) }))
      expect(notices).toHaveBeenCalledOnce()

      socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'session.ended' }) }))
      expect(ended).toHaveBeenCalledOnce()
      // The bearer goes too, so the other tabs of this page follow through their storage listener.
      expect(held()).toEqual({})

      stop()
      expect(socket.closed).toEqual([1000])
    } finally {
      stopEnded()
      stopLanguages()
      stopNotices()
    }
  })

  it('ignores storage changes that leave this reader signed in', async () => {
    const { watchSession, session } = await load()
    const assign = stubNavigation('/')
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({}, { status: 500 })))
    vi.useFakeTimers()
    try {
      stops.push(watchSession(() => {}))
      window.dispatchEvent(new StorageEvent('storage', { key: 'appBearers' }))
      session.userId = 'u-1'
      window.localStorage.setItem('appBearers', JSON.stringify({ 'u-1': token('u-1', 7200) }))
      window.dispatchEvent(new StorageEvent('storage', { key: 'userId' }))
      window.dispatchEvent(new StorageEvent('storage', { key: 'appBearers' }))
      expect(assign).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('ends this document’s session when another tab signs in as a different account', async () => {
    const { watchSession, session, onSessionEnded } = await load()
    stubNavigation('/')
    const ended = vi.fn()
    const stop = onSessionEnded(ended)
    window.localStorage.setItem('userId', 'u-1')
    window.localStorage.setItem('appBearers', JSON.stringify({ 'u-1': token('u-1', 7200) }))
    vi.stubGlobal('fetch', vi.fn())
    vi.useFakeTimers()
    try {
      stops.push(watchSession(() => {}))
      await vi.waitFor(() => { expect(session.userId).toBe('u-1') })
      // Every document of one origin shares both keys, so the sign-in stores its
      // account beside the token this one holds.
      window.localStorage.setItem('userId', 'u-2')
      window.localStorage.setItem('appBearers', JSON.stringify({
        'u-1': token('u-1', 7200), 'u-2': token('u-2', 7200),
      }))
      window.dispatchEvent(new StorageEvent('storage', { key: 'userId' }))
      expect(ended).toHaveBeenCalledOnce()
      expect(session.userId).toBeNull()
      // Neither account's credential is this document's to discard: the tab that
      // signed in stays signed in.
      expect(held()).toHaveProperty('u-1')
      expect(held()).toHaveProperty('u-2')
    } finally {
      vi.useRealTimers()
      stop()
    }
  })

  it('refuses a renewal answered as another account, and stores nothing for it', async () => {
    const { currentBearer, session } = await load()
    session.userId = 'u-1'
    session.userSignedIn = true
    window.localStorage.setItem('userId', 'u-1')
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ userId: 'u-2', accessToken: token('u-2', 7200) })))

    await expect(currentBearer()).rejects.toMatchObject({ message: 'identity-changed' })
    expect(held()).toEqual({})
    expect(window.localStorage.getItem('userId')).toBe('u-1')
  })

  it('presents nothing to the Host once the browser holds another account', async () => {
    const { installAuthenticatedTransport, session } = await load()
    stubNavigation('/')
    session.userId = 'u-1'
    session.userSignedIn = true
    window.localStorage.setItem('userId', 'u-2')
    window.localStorage.setItem('appBearers', JSON.stringify({ 'u-2': token('u-2', 7200) }))
    vi.stubGlobal('fetch', vi.fn())
    vi.useFakeTimers()
    const host = vi.fn(async () => new Response(null, { status: 200 }))
    const scope = globalThis as { __AVN_TRANSPORT__?: { fetch?: typeof fetch } }
    scope.__AVN_TRANSPORT__ = { fetch: host }
    try {
      stops.push(installAuthenticatedTransport())
      const response = await scope.__AVN_TRANSPORT__.fetch?.(
        new URL('http://host.test/api/x'),
        { method: 'POST', body: '{}' },
      )
      // A request sent now would be authenticated by the account that replaced
      // this page's, which is how one reader's page reads another's Sessions.
      expect(host).not.toHaveBeenCalled()
      expect(response?.status).toBe(401)
    } finally {
      vi.useRealTimers()
      delete scope.__AVN_TRANSPORT__
    }
  })

  it('ends the session when the Host refuses a request that presented nothing', async () => {
    const { installAuthenticatedTransport, session, onSessionEnded, hostRefusedSession } = await load()
    const assign = stubNavigation('/')
    const ended = vi.fn()
    const stop = onSessionEnded(ended)
    // The access token is gone and Aeven cannot be reached, so the request goes
    // out with no bearer; the cookie was to identify it.
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch') }))
    vi.useFakeTimers()
    const host = vi.fn(async () => new Response(null, { status: 401 }))
    const scope = globalThis as { __AVN_TRANSPORT__?: { fetch?: typeof fetch } }
    scope.__AVN_TRANSPORT__ = { fetch: host }
    try {
      session.userId = 'u-1'
      session.userSignedIn = true
      window.localStorage.setItem('userId', 'u-1')
      stops.push(installAuthenticatedTransport())
      const response = await scope.__AVN_TRANSPORT__.fetch?.(new URL('http://host.test/api/x'), {})
      expect(response?.status).toBe(401)
      expect(host).toHaveBeenCalledOnce()
      expect(ended).toHaveBeenCalledOnce()
      expect(hostRefusedSession()).toBe(true)
      expect(assign).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
      stop()
      delete scope.__AVN_TRANSPORT__
    }
  })

  it('renews nothing and runs no gate in a page signing out, so the document it loads next reaches the sign-in screen', async () => {
    const { installAuthenticatedTransport, signOut, leaveForSignIn, sessionBearer, session, onSessionEnded } = await load()
    stubNavigation('/c/abc')
    const ended = vi.fn()
    const stop = onSessionEnded(ended)
    session.userId = 'u-1'
    session.userSignedIn = true
    window.localStorage.setItem('userId', 'u-1')
    window.localStorage.setItem('appBearers', JSON.stringify({ 'u-1': token('u-1', 7200) }))
    // The API ends the session at `/logout` and refuses the cleared refresh cookie afterwards.
    const api = vi.fn(async (input: string) => input.endsWith('/logout')
      ? Response.json({ ok: true })
      : Response.json({ error: 'no-token' }, { status: 400 }))
    vi.stubGlobal('fetch', api)
    vi.useFakeTimers()
    const host = vi.fn(async () => new Response(null, { status: 200 }))
    const scope = globalThis as { __AVN_TRANSPORT__?: { fetch?: typeof fetch } }
    scope.__AVN_TRANSPORT__ = { fetch: host }
    try {
      stops.push(installAuthenticatedTransport())
      await vi.advanceTimersByTimeAsync(0)
      host.mockClear()

      await signOut()
      // The calls a running application keeps making, and the account socket's report that the session ended.
      const response = await scope.__AVN_TRANSPORT__.fetch?.(new URL('http://host.test/api/x'), { method: 'POST', body: '{}' })
      expect(await sessionBearer()).toBeUndefined()
      leaveForSignIn()
      await vi.advanceTimersByTimeAsync(3_600_000)

      expect(response?.status).toBe(401)
      expect(host).not.toHaveBeenCalled()
      // A renewal here would hold the origin-wide refresh lock while the account menu loads `/`, whose gate
      // then waits on it.
      expect(api.mock.calls.map(([input]) => input)).toEqual(['http://api.test/logout'])
      // The account menu loads `/` itself; a gate run in this document would race that load.
      expect(ended).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
      stop()
      delete scope.__AVN_TRANSPORT__
    }
  })

  it('checks again after a transient failure, on becoming visible, and when the network returns', async () => {
    vi.useFakeTimers()
    try {
      const { watchSession } = await load()
      const fetchMock = vi.fn(async () => Response.json({ error: 'db-error' }, { status: 500 }))
      vi.stubGlobal('fetch', fetchMock)

      stops.push(watchSession(() => {}))
      await vi.advanceTimersByTimeAsync(0)
      expect(fetchMock).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(30_000)
      expect(fetchMock).toHaveBeenCalledTimes(2)

      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(0)
      expect(fetchMock).toHaveBeenCalledTimes(2)
      vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(0)
      expect(fetchMock).toHaveBeenCalledTimes(3)
      window.dispatchEvent(new Event('online'))
      await vi.advanceTimersByTimeAsync(0)
      expect(fetchMock).toHaveBeenCalledTimes(4)
    } finally {
      vi.useRealTimers()
    }
  })

  it('stops renewing once the page is leaving', async () => {
    vi.useFakeTimers()
    try {
      const { watchSession } = await load()
      stubNavigation('/')
      const fetchMock = vi.fn(async () => Response.json({ error: 'no-token' }, { status: 400 }))
      vi.stubGlobal('fetch', fetchMock)
      stops.push(watchSession(() => {}))
      await vi.advanceTimersByTimeAsync(3_600_000)
      expect(fetchMock).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })

  it('renews shortly before the held token expires', async () => {
    vi.useFakeTimers()
    try {
      const { watchSession } = await load()
      window.localStorage.setItem('userId', 'u-1')
      window.localStorage.setItem('appBearers', JSON.stringify({ 'u-1': token('u-1', 600, 'old') }))
      const fetchMock = vi.fn(async () => Response.json({ userId: 'u-1', accessToken: token('u-1', 7200, 'new') }))
      vi.stubGlobal('fetch', fetchMock)

      stops.push(watchSession(() => {}))
      await vi.advanceTimersByTimeAsync(0)
      expect(fetchMock).not.toHaveBeenCalled()
      // The token stops being worth sending two minutes before its expiry.
      await vi.advanceTimersByTimeAsync(480_000)
      expect(fetchMock).toHaveBeenCalledOnce()
    } finally {
      vi.useRealTimers()
    }
  })
})
