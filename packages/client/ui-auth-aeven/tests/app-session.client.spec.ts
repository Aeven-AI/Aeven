/** @vitest-environment jsdom */
/** A sign-in to an app site beside the browser's own Aeven session: it neither uses that session nor changes it. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const REQUEST = '/apps/authorize?client_id=abcdefghij012345&redirect_uri=https%3A%2F%2Fbites.aeven.app%2F&code_challenge=c&code_challenge_method=S256'

/** Fresh module instances, as each document has. */
async function load() {
  vi.resetModules()
  const gate = await import('../src/client/index.ts')
  const api = await import('../src/client/auth/services/api.ts')
  const app = await import('../src/client/auth/services/app-session.ts')
  return { ...gate, api, app }
}

/** A token as the Aeven API signs it; only the payload is read here. */
function token(userId: string): string {
  return `header.${btoa(JSON.stringify({ userId, exp: Math.floor(Date.now() / 1000) + 7200 }))}.signature`
}

const browserProfile = { userId: 'browser', email: 'browser@b.c', displayName: 'Browser', displayNameSet: true }

/** What the browser keeps for the account signed in to Aeven. */
function kept(): Record<string, string | null> {
  return Object.fromEntries(['userId', 'appBearers', 'aevenProfile'].map(key => [key, window.localStorage.getItem(key)]))
}

/** The API, signing in the account `app`, and what it was asked. */
function answerApi() {
  const asked: { path: string; credentials: RequestCredentials | undefined; authorization: string | null }[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    const path = new URL(url).pathname
    asked.push({ path, credentials: init.credentials, authorization: new Headers(init.headers).get('Authorization') })
    if (path === '/get-profile') return Response.json({ userId: 'app', email: 'app@b.c', displayName: 'App', displayNameSet: true })
    if (path === '/refresh-token') return Response.json({ userId: 'browser', accessToken: token('browser') })
    return Response.json({ userId: 'app', accessToken: token('app') })
  }))
  return asked
}

describe('a sign-in to an app', () => {
  beforeEach(() => {
    ;(globalThis as { __AVN_AEVEN__?: unknown }).__AVN_AEVEN__ = { apiUrl: 'http://api.test' }
    window.localStorage.clear()
    window.sessionStorage.clear()
    window.localStorage.setItem('userId', 'browser')
    window.localStorage.setItem('appBearers', JSON.stringify({ browser: token('browser') }))
    window.localStorage.setItem('aevenProfile', JSON.stringify(browserProfile))
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    window.history.replaceState(null, '', '/')
    delete (globalThis as { __AVN_AEVEN__?: unknown }).__AVN_AEVEN__
    delete (globalThis as { __AVN_AEVEN_READER__?: unknown }).__AVN_AEVEN_READER__
  })

  it('asks a reader who is signed in to Aeven to sign in to the app', async () => {
    const asked = answerApi()
    window.history.replaceState(null, '', `${REQUEST}&state=one&provider=google`)
    const { restoreSession } = await load()
    expect(await restoreSession()).toEqual({ state: 'unauthenticated' })
    expect(asked).toEqual([])
  })

  it('signs another account in to the app and leaves the browser\'s session as it was', async () => {
    const asked = answerApi()
    const before = kept()
    window.history.replaceState(null, '', `${REQUEST}&state=one&provider=google`)
    const first = await load()
    await first.restoreSession()

    // The provider's answer arrives in a new document of this tab.
    window.history.replaceState(null, '', '/oauth-result/s/c')
    const landing = await load()
    expect(await landing.restoreSession()).toEqual({ state: 'unauthenticated' })
    await landing.api.checkOauthToken('s', 'c')
    window.history.replaceState(null, '', `${REQUEST}&state=one&provider=google`)
    expect(await landing.restoreSession()).toEqual({ state: 'authenticated', userId: 'app' })
    expect(asked.find(({ path }) => path === '/check-oauth-token')?.credentials).toBe('omit')
    expect(kept()).toEqual(before)

    landing.api.endAppSignIn()
    expect(asked.at(-1)).toEqual({ path: '/logout', credentials: 'omit', authorization: `Bearer ${token('app')}` })
    expect(window.sessionStorage).toHaveLength(0)
    expect(kept()).toEqual(before)

    // Signed out of the app and pressing its button again asks again; Aeven itself still knows the browser's account.
    window.history.replaceState(null, '', `${REQUEST}&state=two&provider=x`)
    expect(await (await load()).restoreSession()).toEqual({ state: 'unauthenticated' })
    window.history.replaceState(null, '', '/')
    expect(await (await load()).restoreSession()).toEqual({ state: 'authenticated', userId: 'browser' })
  })

  it('continues in the tab the X app returns to, unless a sign-in to Aeven started since', async () => {
    answerApi()
    window.history.replaceState(null, '', `${REQUEST}&state=one&provider=x`)
    const { restoreSession, app } = await load()
    await restoreSession()
    app.noteProviderStart(`${REQUEST}&state=one&provider=x`)

    window.sessionStorage.clear()
    window.history.replaceState(null, '', '/oauth-result/s/c')
    const landing = await load()
    expect(await landing.restoreSession()).toEqual({ state: 'unauthenticated' })
    expect(landing.appSignInRunning()).toBe(true)
    expect(landing.storage.getItem('authReferrer')).toBe(`${REQUEST}&state=one&provider=x`)

    app.noteProviderStart(`${REQUEST}&state=one&provider=x`)
    window.sessionStorage.clear()
    app.noteProviderStart('/')
    expect(app.followAppSignIn(window.location)).toBe(false)
  })
})
