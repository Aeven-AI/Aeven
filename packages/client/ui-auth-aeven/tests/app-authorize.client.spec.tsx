// @vitest-environment jsdom
/** Signing in to an app site: the provider its own button named, and the one question that covers the use of AI. */
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppAuthorize } from '../src/client/auth/views/AppAuthorize.tsx'
import { mountAuthScreen, type MountedAuthScreen } from '../src/client/auth/mount.tsx'
import { takeAppProvider } from '../src/client/auth/services/app-provider.ts'
import * as api from '../src/client/auth/services/api.ts'
import { session } from '../src/client/auth/services/session.ts'
import { t } from '../src/client/locales.ts'

const REQUEST = 'client_id=abcdefghij012345&redirect_uri=https%3A%2F%2Fbites.aeven.app%2F&code_challenge=c&code_challenge_method=S256'

let mounted: MountedAuthScreen | undefined

afterEach(() => {
  act(() => { mounted?.unmount() })
  mounted = undefined
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  delete (globalThis as { __AVN_AEVEN__?: unknown }).__AVN_AEVEN__
  window.history.replaceState(null, '', '/')
  window.localStorage.clear()
  session.reset()
})

describe('the provider an app names', () => {
  it('is started once for each sign-in, and only for an app\'s', () => {
    const page = (state: string, provider = 'google') => `/apps/authorize?${REQUEST}&state=${state}&provider=${provider}`
    expect(takeAppProvider(page('one'))).toBe('google')
    expect(takeAppProvider(page('one'))).toBeUndefined()
    expect(takeAppProvider(page('two', 'x'))).toBe('x')
    expect(takeAppProvider(page('three', 'passkey'))).toBeUndefined()
    expect(takeAppProvider('/?provider=google')).toBeUndefined()
  })

  it('leaves the sign-in screen for that provider without another press', async () => {
    const started = vi.fn()
    ;(globalThis as { __AVN_AEVEN__?: unknown }).__AVN_AEVEN__ = { apiUrl: 'http://api.test', googleOAuthUrl: `${window.location.href}#google-started` }
    window.addEventListener('hashchange', started)
    window.localStorage.setItem('authReferrer', `/apps/authorize?${REQUEST}&state=s&provider=google`)
    window.history.replaceState(null, '', '/')
    const container = document.createElement('div')
    document.body.append(container)
    act(() => { mounted = mountAuthScreen(container, '/sign-in') })
    await waitFor(() => { expect(window.location.hash).toBe('#google-started') })
    window.removeEventListener('hashchange', started)
    container.remove()
  })
})

describe('the question an app\'s sign-in asks', () => {
  /** Answer the API, and show the page for a request. */
  function show(search: string, consented = false) {
    const asked: Array<{ path: string; body: Record<string, unknown> }> = []
    vi.spyOn(api, 'appSignIn').mockImplementation((path, init) => {
      asked.push({ path, body: JSON.parse((init?.body as string | undefined) ?? '{}') as Record<string, unknown> })
      return Promise.resolve((path === '/authorize' ? { code: 'code' } : { name: 'BiteCount', origin: 'https://bites.aeven.app', consented }) as never)
    })
    const leave = vi.fn()
    render(<AppAuthorize search={`?${search}`} onShow={() => {}} leave={leave} />)
    return { asked, leave }
  }
  const ai = t('apps.ai').replace('{name}', 'BiteCount')

  it('names the use of AI and passes it on with the consent', async () => {
    const { asked, leave } = show(`${REQUEST}&state=s&scope=ai`)
    expect(await screen.findByText(ai)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: t('action.continue') }))
    await waitFor(() => { expect(leave).toHaveBeenCalledExactlyOnceWith('https://bites.aeven.app/?code=code&state=s') })
    expect(asked[0]?.path).toContain('scope=ai')
    expect(asked[1]?.body).toMatchObject({ scope: 'ai' })
  })

  it('says nothing of AI to an app that asks for none', async () => {
    const { asked } = show(REQUEST)
    expect(await screen.findByRole('button', { name: t('action.continue') })).toBeTruthy()
    expect(screen.queryByText(ai)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: t('action.continue') }))
    await waitFor(() => { expect(asked).toHaveLength(2) })
    expect(asked[1]?.body).not.toHaveProperty('scope')
  })
})
