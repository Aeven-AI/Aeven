// @vitest-environment jsdom
/**
 * Signing in from an invitation link: the sign-in screens name who invited the reader to what, fill in the invited
 * address, start on the screen that fits whether it has an account, and forget the invitation once the reader is in.
 */
import { act, cleanup, fireEvent, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadSignInInvitation, readInvitation, settleInvitationReturn } from '../src/client/auth/services/invitation.ts'
import { mountAuthScreen, type MountedAuthScreen } from '../src/client/auth/mount.tsx'
import { requireSignIn } from '../src/client/index.ts'

const ID = '0123456789abcdef0123456789abcdef'
const open = {
  offerId: ID, status: 'pending', projectId: 'p'.repeat(32), projectKind: 'workspace', title: 'Launch $& plan',
  from: { name: 'Sam', image: '/profile/sam.png' }, email: 'mia@example.test', registered: false,
}

let mounted: MountedAuthScreen | undefined
let root: HTMLDivElement

/** Answer the public invitation read, or refuse it with a status. */
function answer(invitation: object | undefined, status = 200): ReturnType<typeof vi.fn> {
  const fetch = vi.fn(async () => (invitation === undefined ? Response.json({ error: 'not-found' }, { status }) : Response.json({ invitation })))
  vi.stubGlobal('fetch', fetch)
  return fetch
}

function show(): void {
  act(() => { mounted = mountAuthScreen(root, window.location.pathname) })
}

beforeEach(() => {
  ;(globalThis as { __AVN_AEVEN__?: unknown }).__AVN_AEVEN__ = { apiUrl: 'http://api.test', mediaUrl: 'http://media.test' }
  window.localStorage.clear()
  root = document.createElement('div')
  document.body.append(root)
})

afterEach(() => {
  act(() => { mounted?.unmount() })
  mounted = undefined
  root.remove()
  cleanup()
  settleInvitationReturn()
  vi.unstubAllGlobals()
  delete (globalThis as { __AVN_AEVEN__?: unknown }).__AVN_AEVEN__
  window.history.replaceState(null, '', '/')
})

describe('an invitation followed while signed out', () => {
  it('opens sign-up for an address without an account, naming the invitation and filling in the address', async () => {
    const fetch = answer(open)
    window.history.replaceState(null, '', `/invite/${ID}`)
    const invitation = await loadSignInInvitation(window.location.pathname)
    expect(fetch).toHaveBeenCalledWith(`http://api.test/api/invitations/${ID}`, expect.anything())
    requireSignIn(window.location.pathname, invitation?.registered === false)
    expect(window.location.pathname).toBe('/sign-up')
    expect(window.localStorage.getItem('authReferrer')).toBe(`/invite/${ID}`)

    show()
    expect(screen.getByText('Sam invited you to work on “Launch $& plan”')).toBeTruthy()
    expect(screen.getByText('Create your account with mia@example.test to join.')).toBeTruthy()
    expect(root.querySelector<HTMLImageElement>('.form-invitation-picture')?.src).toBe('http://media.test/profile/sam.png')

    act(() => { window.history.pushState(null, '', '/sign-up/email'); window.dispatchEvent(new PopStateEvent('popstate')) })
    expect(screen.getByRole<HTMLInputElement>('textbox').value).toBe('mia@example.test')
  })

  it('opens sign-in for an address with an account, and keeps the invitation across a reload of that screen', async () => {
    answer({ ...open, registered: true, projectKind: 'chat', from: { name: 'Sam', image: null } })
    window.history.replaceState(null, '', `/invite/${ID}`)
    const invitation = await loadSignInInvitation(window.location.pathname)
    requireSignIn(window.location.pathname, invitation?.registered === false)
    expect(window.location.pathname).toBe('/sign-in')
    expect((await loadSignInInvitation('/sign-in'))?.offerId).toBe(ID)
    show()
    expect(screen.getByText('Sam invited you to the chat “Launch $& plan”')).toBeTruthy()
    expect(screen.getByText('Sign in with mia@example.test to join.')).toBeTruthy()
    expect(root.querySelector('.form-invitation-picture')?.textContent).toBe('S')
  })

  it('shortens a long title, and draws the initial where the picture does not load', async () => {
    answer({ ...open, title: 'x'.repeat(80) })
    await loadSignInInvitation(`/invite/${ID}`)
    window.history.replaceState(null, '', '/sign-up')
    show()
    expect(screen.getByText(`Sam invited you to work on “${'x'.repeat(47)}…”`)).toBeTruthy()
    fireEvent.error(root.querySelector('img.form-invitation-picture')!)
    expect(root.querySelector('.form-invitation-picture')?.textContent).toBe('S')
  })

  it.each([
    ['was taken back', { offerId: ID, status: 'cancelled', projectId: 'p', projectKind: 'workspace' }, 200],
    ['does not exist', undefined, 404],
    ['cannot be read', undefined, 503],
  ])('shows the plain screen for one that %s', async (_case, invitation, status) => {
    answer(invitation, status)
    expect(await loadSignInInvitation(`/invite/${ID}`)).toBeUndefined()
    window.history.replaceState(null, '', '/sign-in')
    show()
    expect(screen.getByText('Sign in to your account')).toBeTruthy()
  })

  it('tells an unknown invitation from an API that fails', async () => {
    answer(undefined, 404)
    await expect(readInvitation(ID)).resolves.toBeUndefined()
    answer(undefined, 503)
    await expect(readInvitation(ID)).rejects.toThrow('request-failed')
  })

  it('forgets the invitation once the reader is in, or asks for another page, and keeps any other page to return to', async () => {
    answer(open)
    window.localStorage.setItem('authReferrer', `/invite/${ID}`)
    settleInvitationReturn()
    expect(window.localStorage.getItem('authReferrer')).toBeNull()
    window.localStorage.setItem('authReferrer', `/invite/${ID}`)
    expect(await loadSignInInvitation('/')).toBeUndefined()
    expect(window.localStorage.getItem('authReferrer')).toBeNull()
    window.localStorage.setItem('authReferrer', '/c/some-chat')
    settleInvitationReturn()
    expect(window.localStorage.getItem('authReferrer')).toBe('/c/some-chat')
  })
})
