// @vitest-environment jsdom
import { act, cleanup } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { mountAuthScreen, type MountedAuthScreen } from '../src/client/auth/mount.tsx'
import { session } from '../src/client/auth/services/session.ts'

let mounted: MountedAuthScreen | undefined
let container: HTMLDivElement | undefined

afterEach(() => {
  act(() => { mounted?.unmount() })
  container?.remove()
  mounted = undefined
  container = undefined
  cleanup()
  delete (globalThis as { __AVN_AEVEN__?: unknown }).__AVN_AEVEN__
  window.history.replaceState(null, '', '/')
  window.localStorage.clear()
  session.reset()
})

/** Mount the sign-in screen with the given deployment facts and return its brand mark. */
function markWith(facts: Record<string, string>): HTMLAnchorElement | null {
  Object.defineProperty(window, 'opener', { value: null, configurable: true, writable: true })
  ;(globalThis as { __AVN_AEVEN__?: unknown }).__AVN_AEVEN__ = { apiUrl: 'http://api.test', ...facts }
  window.history.replaceState(null, '', '/sign-in')
  container = document.createElement('div')
  document.body.append(container)
  const root = container
  act(() => { mounted = mountAuthScreen(root, '/sign-in') })
  return root.querySelector<HTMLAnchorElement>('a.auth-mark')
}

describe('the sign-in screens\' brand mark', () => {
  it('links to the page the deployment names', () => {
    expect(markWith({ brandUrl: 'https://brand.test/' })?.getAttribute('href')).toBe('https://brand.test/')
  })

  it('leads to the sign-in page where the deployment names none', () => {
    expect(markWith({})?.getAttribute('href')).toBe('/sign-in')
  })
})
