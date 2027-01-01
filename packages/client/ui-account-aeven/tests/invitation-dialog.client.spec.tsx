// @vitest-environment jsdom
/** What the invitation dialog says and offers in each state, in every language the app ships. */
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { publishSafetyActions, type SafetyActions } from '@aeven/client-ui-primitives'
import { InvitationDialog, type InvitationDialogProps } from '../src/client/InvitationDialog.tsx'
import type { InvitationState } from '../src/client/invitation.ts'
import { en, es, zh, type AccountAevenKey } from '../src/client/locales.ts'

const invitation = {
  offerId: 'a'.repeat(32), status: 'pending', projectId: 'p1', projectKind: 'workspace', title: 'Plan',
  from: { name: 'Sam', imageUrl: 'https://media.test/sam.webp' }, email: 'mia@example.test', registered: true,
} as const

/** Render the dialog in a state, with the real copy of a language. */
function show(state: InvitationState | null, dictionary: Readonly<Record<AccountAevenKey, string>> = en) {
  const calls = { accept: vi.fn(), decline: vi.fn(), retry: vi.fn(), switchAccount: vi.fn(), close: vi.fn() }
  const t = (key: AccountAevenKey, params: Readonly<Record<string, string>> = {}): string =>
    dictionary[key].replace(/\{(\w+)\}/g, (slot, name: string) => params[name] ?? slot)
  const useInvitation = <T,>(select: (value: InvitationState | null) => T): T => select(state)
  render(<InvitationDialog {...{ useInvitation, t, ...calls } as unknown as InvitationDialogProps} />)
  return calls
}
const press = (name: string): void => { fireEvent.click(screen.getByRole('button', { name })) }
const picture = (): string | undefined => document.querySelector<HTMLImageElement>('[role="dialog"] img')?.src

afterEach(() => {
  cleanup()
  publishSafetyActions(undefined)
})

describe('the invitation dialog', () => {
  it('shows nothing while no invitation is followed', () => {
    show(null)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('names what the reader joins, once it is known', () => {
    show({ kind: 'joining' })
    expect(screen.getByRole('dialog', { name: 'Opening your invitation' })).toBeTruthy()
    cleanup()
    show({ kind: 'joining', title: 'Plan' })
    expect(screen.getByRole('dialog', { name: 'Joining “Plan”' })).toBeTruthy()
  })

  it('offers Report and Block on the sender in the iPhone and iPad app only, and closes once they are blocked', () => {
    show({ kind: 'review', invitation })
    expect(screen.queryByRole('button', { name: 'More for Sam' })).toBeNull()
    cleanup()
    const actions: SafetyActions = {
      labels: { report: 'Report', block: 'Block', blocked: 'Blocked', more: name => `More for ${name}` },
      blocked: new Set(), report: vi.fn(), block: vi.fn(),
    }
    publishSafetyActions(actions)
    const calls = show({ kind: 'review', invitation })
    press('More for Sam')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Report' }))
    expect(actions.report).toHaveBeenCalledWith({ kind: 'person', subject: { offerId: invitation.offerId } })
    press('More for Sam')
    fireEvent.click(screen.getByRole('menuitem', { name: 'Block' }))
    expect(actions.block).toHaveBeenCalledWith({ offerId: invitation.offerId, name: 'Sam' }, calls.close)
    cleanup()
    // An invitation for another address is not this account's to block by.
    show({ kind: 'other-account', invitation })
    expect(screen.queryByRole('button', { name: 'More for Sam' })).toBeNull()
  })

  it('shows who invites the reader to what, and accepts or declines', () => {
    const calls = show({ kind: 'review', invitation })
    expect(screen.getByRole('dialog', { name: 'Join “Plan”?' }).textContent).toContain('Sam')
    expect(picture()).toBe('https://media.test/sam.webp')
    press('Accept')
    expect(calls.accept).toHaveBeenCalledOnce()
    press('Decline')
    expect(calls.decline).toHaveBeenCalledOnce()
  })

  it.each([['workspace', 'Its files and chats show up here'], ['chat', 'The chat shows up here']] as const)(
    'says whose device a joined %s waits for, with their initial when they have no picture', (projectKind, text) => {
      const calls = show({ kind: 'waiting', projectKind, title: 'Plan', from: { name: 'Sam' } })
      const dialog = screen.getByRole('dialog', { name: 'Waiting for Sam to open Æven' })
      expect(dialog.textContent).toContain(text)
      expect(picture()).toBeUndefined()
      expect(dialog.querySelector('.initial')?.textContent).toBe('S')
      fireEvent.click(screen.getAllByRole('button', { name: 'Close' }).at(-1)!)
      expect(calls.close).toHaveBeenCalledOnce()
    })

  it('names both addresses when the invitation is for another account, and offers to switch', () => {
    const calls = show({ kind: 'other-account', invitation, email: 'mia.work@example.test' })
    const dialog = screen.getByRole('dialog', { name: 'This invitation is for another address' })
    expect(dialog.textContent).toContain('Sam invited mia@example.test to “Plan”. You’re signed in as mia.work@example.test.')
    press('Switch account')
    expect(calls.switchAccount).toHaveBeenCalledOnce()
    press('Not now')
    expect(calls.close).toHaveBeenCalledOnce()
    cleanup()
    show({ kind: 'other-account', invitation })
    expect(screen.getByRole('dialog').textContent).toContain('Sign in with that address to join.')
  })

  it('says an answered or withdrawn invitation is closed', () => {
    show({ kind: 'gone' })
    expect(screen.getByRole('dialog', { name: 'This invitation is no longer open' }).textContent).toContain('send a new one')
  })

  it('offers another try after a failure, and points to Sync when that is what is missing', () => {
    const calls = show({ kind: 'failed', failure: 'failed' })
    expect(screen.getByRole('dialog').textContent).toContain(en['invitation.failed.body'])
    press('Try again')
    expect(calls.retry).toHaveBeenCalledOnce()
    cleanup()
    show({ kind: 'failed', failure: 'locked' })
    expect(screen.getByRole('dialog').textContent).toContain(en['notifications.locked'])
  })

  it.each([['en', en], ['es', es], ['zh', zh]] as const)('fills every value in, in %s', (_locale, dictionary) => {
    const states: InvitationState[] = [
      { kind: 'joining', title: 'Plan' },
      { kind: 'review', invitation },
      { kind: 'review', invitation: { ...invitation, projectKind: 'chat' } },
      { kind: 'waiting', projectKind: 'workspace', title: 'Plan', from: invitation.from },
      { kind: 'waiting', projectKind: 'chat', title: 'Plan', from: invitation.from },
      { kind: 'other-account', invitation, email: 'mia.work@example.test' },
      { kind: 'other-account', invitation },
    ]
    for (const state of states) {
      show(state, dictionary)
      const text = screen.getByRole('dialog').textContent
      expect(text).toContain('Plan')
      expect(text).not.toMatch(/[{}]/)
      cleanup()
    }
  })
})
