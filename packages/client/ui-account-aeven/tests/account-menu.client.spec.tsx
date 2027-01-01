// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { publishSafetyActions, type SafetyActions } from '@aeven/client-ui-primitives'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import {
  AccountMenu, type AccountLocale, type AccountMenuProps, type AccountNotificationFailure, type AccountOfferNotification,
  type AccountNotificationList, type AccountNotifications,
} from '../src/client/AccountMenu.tsx'

/** The shipped catalog, as the locale service publishes it. */
const LOCALE: AccountLocale = {
  active: 'en',
  locales: [
    { id: 'zh', label: '中文' },
    { id: 'en', label: 'English' },
    { id: 'es', label: 'Español' },
  ],
}

/** Stand-in for the renderer's binding of the locale source to `useLocale`. */
function localeHook(locale: AccountLocale): AccountMenuProps['useLocale'] {
  return ((selector?: (snapshot: AccountLocale) => unknown) =>
    selector === undefined ? locale : selector(locale)) as AccountMenuProps['useLocale']
}

function props(overrides: Partial<AccountMenuProps> = {}): AccountMenuProps {
  return {
    reader: () => ({ userId: 'u-1', displayName: 'Ollie' }),
    openSettings: () => {},
    accountType: () => Promise.resolve(undefined),
    warmSettings: () => {},
    signOut: () => {},
    useLocale: localeHook(LOCALE),
    setLocale: () => {},
    // Off a phone: the Install row is absent, as on the desktop browsers these cases describe.
    installOffer: () => undefined,
    installApp: () => Promise.resolve('android'),
    // A deployment without project offers: the Notifications row is absent.
    notifications: () => undefined,
    t: (key: string) => key,
    ...overrides,
  } as AccountMenuProps
}

afterEach(() => {
  cleanup()
  publishSafetyActions(undefined)
})

describe('Aeven account menu', () => {
  it('renders nothing when nobody is signed in', () => {
    const { container } = render(<AccountMenu {...props({ reader: () => undefined })} />)
    expect(container.firstChild).toBeNull()
  })

  it('reads what Settings draws when the menu opens, not before', () => {
    const warmSettings = vi.fn()
    render(<AccountMenu {...props({ warmSettings })} />)
    expect(warmSettings).not.toHaveBeenCalled()
    fireEvent.click(screen.getByLabelText('trigger.aria'))
    expect(warmSettings).toHaveBeenCalledOnce()
  })

  it('opens and closes the menu from the avatar', () => {
    render(<AccountMenu {...props()} />)
    const trigger = screen.getByLabelText('trigger.aria')
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(trigger)
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText('Ollie')).toBeDefined()
    fireEvent.click(trigger)
    expect(screen.queryByText('Ollie')).toBeNull()
  })

  it('offers the reader above Settings, Language and Sign out, and nothing else', () => {
    render(<AccountMenu {...props()} />)
    fireEvent.click(screen.getByLabelText('trigger.aria'))
    const rows = screen.getAllByRole('menuitem').map(row => row.textContent)
    // The profile row carries the avatar's initial as well as the name.
    expect(rows).toEqual([expect.stringContaining('Ollie'), 'settings', 'language', 'logout'])
    expect(document.querySelectorAll('a')).toHaveLength(0)
  })

  it('shows every language in a card below Settings, marking the active one', () => {
    render(<AccountMenu {...props()} />)
    fireEvent.click(screen.getByLabelText('trigger.aria'))
    fireEvent.click(screen.getByText('language'))
    const card = screen.getAllByRole('menu').at(-1) as HTMLElement
    const rows = within(card).getAllByRole('menuitem').map(row => row.textContent)
    expect(rows).toEqual(['中文', 'English', 'Español'])
    // The selection is the trailing check: one row carries it, the active one.
    expect(screen.getByText('English').closest('button')?.querySelector('svg')).not.toBeNull()
    expect(screen.getByText('Español').closest('button')?.querySelector('svg')).toBeNull()
  })

  it('switches the language from the card and closes it', () => {
    const setLocale = vi.fn()
    render(<AccountMenu {...props({ setLocale })} />)
    fireEvent.click(screen.getByLabelText('trigger.aria'))
    fireEvent.click(screen.getByText('language'))
    fireEvent.click(screen.getByText('Español'))
    expect(setLocale).toHaveBeenCalledWith('es')
    expect(screen.queryByText('Español')).toBeNull()
    // The menu itself stays open: the new labels are the confirmation.
    expect(screen.getByText('Ollie')).toBeDefined()
  })

  it('forgets an open language card when the menu closes', () => {
    render(<AccountMenu {...props()} />)
    fireEvent.click(screen.getByLabelText('trigger.aria'))
    fireEvent.click(screen.getByText('language'))
    expect(screen.getByText('Español')).toBeDefined()
    fireEvent.pointerDown(document.body)
    fireEvent.click(screen.getByLabelText('trigger.aria'))
    expect(screen.getByText('language')).toBeDefined()
    expect(screen.queryByText('Español')).toBeNull()
  })

  it('names the plan the account is on, once it has read it', async () => {
    const translate = (key: string, params?: Record<string, string>): string =>
      key === 'plan.status' ? `${params?.plan ?? ''} plan` : key === 'plan.free' ? 'Free' : key
    render(<AccountMenu {...props({
      accountType: () => Promise.resolve({ plan: 'free' }),
      t: translate as AccountMenuProps['t'],
    })} />)
    fireEvent.click(screen.getByLabelText('trigger.aria'))
    expect(await screen.findByText('Free plan')).toBeDefined()
  })

  it('names a paid plan by the name the account route states', async () => {
    const translate = (key: string, params?: Record<string, string>): string =>
      key === 'plan.status' ? `${params?.plan ?? ''} plan` : key
    render(<AccountMenu {...props({
      accountType: () => Promise.resolve({ plan: 'pro', name: 'Pro' }),
      t: translate as AccountMenuProps['t'],
    })} />)
    fireEvent.click(screen.getByLabelText('trigger.aria'))
    expect(await screen.findByText('Pro plan')).toBeDefined()
  })

  it('names a reader who has only an account email, drawing the initial from it', () => {
    render(<AccountMenu {...props({ reader: () => ({ userId: 'u-6', email: 'ollie@example.test' }) })} />)
    fireEvent.click(screen.getByLabelText('trigger.aria'))
    // The trigger and the panel both draw the avatar, so both carry the initial.
    expect(screen.getAllByText('O')).toHaveLength(2)
  })

  it('names a reader who has only a display name', () => {
    render(<AccountMenu {...props({ reader: () => ({ userId: 'u-7', displayName: 'Ollie' }) })} />)
    fireEvent.click(screen.getByLabelText('trigger.aria'))
    expect(screen.getByText('Ollie')).toBeDefined()
  })

  it('names a paid plan by its id when the route stated no name', async () => {
    const translate = (key: string, params?: Record<string, string>): string =>
      key === 'plan.status' ? `${params?.plan ?? ''} plan` : key
    render(<AccountMenu {...props({
      accountType: () => Promise.resolve({ plan: 'pro' }),
      t: translate as AccountMenuProps['t'],
    })} />)
    fireEvent.click(screen.getByLabelText('trigger.aria'))
    expect(await screen.findByText('pro plan')).toBeDefined()
  })

  it('draws no plan line when the account type cannot be read', async () => {
    const translate = (key: string, params?: Record<string, string>): string =>
      key === 'plan.status' ? `${params?.plan ?? ''} plan` : key
    render(<AccountMenu {...props({
      accountType: () => Promise.resolve(undefined),
      t: translate as AccountMenuProps['t'],
    })} />)
    fireEvent.click(screen.getByLabelText('trigger.aria'))
    await screen.findByText('Ollie')
    expect(screen.queryByText(/ plan$/u)).toBeNull()
  })

  it('reads the plan with the page, so an open names it at once', async () => {
    const translate = (key: string, params?: Record<string, string>): string =>
      key === 'plan.status' ? `${params?.plan ?? ''} plan` : key === 'plan.free' ? 'Free' : key
    const accountType = vi.fn(() => Promise.resolve({ plan: 'free' }))
    render(<AccountMenu {...props({ accountType, t: translate as AccountMenuProps['t'] })} />)
    // Asked while the panel is still closed: the open below needs no request.
    await waitFor(() => { expect(accountType).toHaveBeenCalledOnce() })
    fireEvent.click(screen.getByLabelText('trigger.aria'))
    expect(screen.getByText('Free plan')).toBeDefined()
    expect(accountType).toHaveBeenCalledOnce()
  })

  it('asks again on an open that still has no plan', async () => {
    const translate = (key: string, params?: Record<string, string>): string =>
      key === 'plan.status' ? `${params?.plan ?? ''} plan` : key
    const accountType = vi.fn()
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce({ plan: 'pro', name: 'Pro' }) as AccountMenuProps['accountType']
    render(<AccountMenu {...props({ accountType, t: translate as AccountMenuProps['t'] })} />)
    await waitFor(() => { expect(accountType).toHaveBeenCalledOnce() })
    fireEvent.click(screen.getByLabelText('trigger.aria'))
    expect(await screen.findByText('Pro plan')).toBeDefined()
  })

  it('leads to the account page from the picture and the name', () => {
    const openSettings = vi.fn()
    render(<AccountMenu {...props({ openSettings })} />)
    fireEvent.click(screen.getByLabelText('trigger.aria'))
    fireEvent.click(screen.getByText('Ollie'))
    expect(openSettings).toHaveBeenCalledWith('account')
    expect(screen.queryByText('Ollie')).toBeNull()
  })

  it('leads to the account page from the picture too', () => {
    const openSettings = vi.fn()
    render(<AccountMenu {...props({
      reader: () => ({ userId: 'u-1', displayName: 'Ollie', imageUrl: 'https://media.test/u.png' }),
      openSettings,
    })} />)
    fireEvent.click(screen.getByLabelText('trigger.aria'))
    const rows = screen.getAllByRole('menuitem')
    fireEvent.click(within(rows[0] as HTMLElement).getByAltText('avatar.alt'))
    expect(openSettings).toHaveBeenCalledWith('account')
  })

  it('signs out from its own row', () => {
    const signOut = vi.fn()
    render(<AccountMenu {...props({ signOut })} />)
    fireEvent.click(screen.getByLabelText('trigger.aria'))
    fireEvent.click(screen.getByText('logout'))
    expect(signOut).toHaveBeenCalledOnce()
  })

  it('closes itself and opens the app settings from its Settings row', () => {
    const openSettings = vi.fn()
    render(<AccountMenu {...props({ openSettings })} />)
    fireEvent.click(screen.getByLabelText('trigger.aria'))
    fireEvent.click(screen.getByText('settings'))
    expect(openSettings).toHaveBeenCalledOnce()
    expect(screen.queryByText('Ollie')).toBeNull()
  })

  it('offers no theme switch', () => {
    render(<AccountMenu {...props()} />)
    fireEvent.click(screen.getByLabelText('trigger.aria'))
    expect(screen.queryByRole('menuitemcheckbox')).toBeNull()
  })

  it('closes on Escape and returns focus to the avatar', () => {
    render(<AccountMenu {...props()} />)
    const trigger = screen.getByLabelText('trigger.aria')
    fireEvent.click(trigger)
    fireEvent.keyDown(trigger, { key: 'Escape' })
    expect(screen.queryByText('Ollie')).toBeNull()
    expect(document.activeElement).toBe(trigger)
  })

  it('ignores other keys', () => {
    render(<AccountMenu {...props()} />)
    const trigger = screen.getByLabelText('trigger.aria')
    fireEvent.click(trigger)
    fireEvent.keyDown(trigger, { key: 'a' })
    expect(screen.getByText('Ollie')).toBeDefined()
  })

  it('closes when a pointer lands outside it', () => {
    render(<AccountMenu {...props()} />)
    fireEvent.click(screen.getByLabelText('trigger.aria'))
    fireEvent.pointerDown(document.body)
    expect(screen.queryByText('Ollie')).toBeNull()
  })

  it('draws the reader picture when Aeven has one', () => {
    render(<AccountMenu {...props({
      reader: () => ({ userId: 'u-1', displayName: 'Ollie', imageUrl: 'https://media.test/u.png' }),
    })} />)
    fireEvent.click(screen.getByLabelText('trigger.aria'))
    expect(screen.getAllByAltText('avatar.alt')).toHaveLength(2)
  })

  describe('Notifications', () => {
    const notice = (
      id: string, kind: AccountOfferNotification['kind'], read: boolean, offerKind: AccountOfferNotification['offerKind'] = 'copy',
      projectKind: AccountOfferNotification['projectKind'] = offerKind === 'invite' ? 'workspace' : null,
    ): AccountOfferNotification => ({
      id: `${kind === 'offer' ? 'offer' : 'answer'}:${id}`, kind, at: Date.UTC(2026, 11, 11), read, from: 'Sam', title: `Project ${id}`, offerId: id,
      offerKind, projectKind,
    })
    const translate = ((key: string, params?: Record<string, string>): string =>
      params === undefined ? key : `${key}(${Object.values(params).join('|')})`) as AccountMenuProps['t']

    function operations(first: AccountNotificationList, overrides: Partial<AccountNotifications> = {}): AccountNotifications {
      let current = first
      return {
        list: vi.fn(async () => current),
        markRead: vi.fn(async (ids: readonly string[]) => {
          current = { items: current.items.map(item => ids.includes(item.id) ? { ...item, read: true } : item), unread: 0 }
          return current
        }),
        accept: vi.fn(async (): Promise<{ failure: AccountNotificationFailure } | { sessionId?: string }> => {
          current = { items: current.items.filter(item => item.kind !== 'offer'), unread: 0 }
          return {}
        }),
        decline: vi.fn(async (): Promise<AccountNotificationFailure | undefined> => undefined),
        open: vi.fn(),
        joined: vi.fn(),
        follow: vi.fn(() => () => {}),
        ...overrides,
      }
    }

    it('is not drawn again when the notifications are read and nothing changed', async () => {
      const reader = vi.fn(() => ({ userId: 'u-1', displayName: 'Ollie' }))
      let changed = (): void => {}
      const list = vi.fn(async () => ({ items: [notice('a', 'offer', false)], unread: 1 }))
      const follow = vi.fn((listener: () => void) => { changed = listener; return () => {} })
      const ops = operations({ items: [], unread: 0 }, { list, follow })
      render(<AccountMenu {...props({ reader, notifications: () => ops })} />)
      await waitFor(() => { expect(list).toHaveBeenCalled() })
      await act(async () => { await Promise.resolve() })
      const reads = list.mock.calls.length
      const drawn = reader.mock.calls.length
      await act(async () => { changed(); await Promise.resolve() })
      expect(list.mock.calls.length).toBe(reads + 1)
      expect(reader.mock.calls.length).toBe(drawn)
    })

    it('offers a Notifications row above Sign out with the unread count, read with the page', async () => {
      const ops = operations({ items: [notice('a', 'offer', false), notice('b', 'accepted', false), notice('c', 'declined', true)], unread: 2 })
      render(<AccountMenu {...props({ notifications: () => ops })} />)
      await waitFor(() => { expect(ops.list).toHaveBeenCalled() })
      fireEvent.click(screen.getByLabelText('trigger.aria'))
      const rows = screen.getAllByRole('menuitem').map(row => row.textContent)
      expect(rows).toEqual([expect.stringContaining('Ollie'), 'settings', 'language', 'notifications2', 'logout'])
    })

    it.each(['workspace', 'chat'] as const)('follows an accepted invitation to its %s', async (projectKind) => {
      const ops = operations({ items: [notice('a', 'offer', false, 'invite', projectKind)], unread: 1 }, {
        accept: vi.fn(async () => ({ projectId: 'p1' })),
      })
      render(<AccountMenu {...props({ notifications: () => ops, t: translate })} />)
      await waitFor(() => { expect(ops.list).toHaveBeenCalled() })
      fireEvent.click(screen.getByLabelText('trigger.aria'))
      fireEvent.click(screen.getByText('notifications'))
      fireEvent.click(await screen.findByRole('button', { name: 'notifications.accept' }))
      await waitFor(() => { expect(ops.joined).toHaveBeenCalledWith('p1', 'Project a', 'Sam') })
      expect(ops.open).not.toHaveBeenCalled()
    })

    it('offers Report and Block on a received offer in the iPhone and iPad app only', async () => {
      const ops = operations({ items: [notice('a', 'offer', true, 'invite'), notice('b', 'accepted', true)], unread: 0 })
      render(<AccountMenu {...props({ notifications: () => ops })} />)
      await waitFor(() => { expect(ops.list).toHaveBeenCalled() })
      fireEvent.click(screen.getByLabelText('trigger.aria'))
      fireEvent.click(screen.getByText('notifications'))
      await screen.findByRole('button', { name: 'notifications.accept' })
      const before = screen.getByRole('dialog').innerHTML
      const actions: SafetyActions = {
        labels: { report: 'Report', block: 'Block', blocked: 'Blocked', more: name => `More for ${name}` },
        blocked: new Set(), report: vi.fn(), block: vi.fn(),
      }
      act(() => { publishSafetyActions(actions) })
      // The received offer alone: an answer to the reader's own offer has no sender to block.
      fireEvent.click(screen.getByRole('button', { name: 'More for Sam' }))
      fireEvent.click(screen.getByRole('menuitem', { name: 'Block' }))
      expect(actions.block).toHaveBeenCalledWith({ offerId: 'a', name: 'Sam' }, undefined)
      act(() => { publishSafetyActions(undefined) })
      expect(screen.getByRole('dialog').innerHTML).toBe(before)
    })

    it('reads the list again each time it changes elsewhere, and stops following when it unmounts', async () => {
      let changed: (() => void) | undefined
      const stop = vi.fn()
      let current: AccountNotificationList = { items: [], unread: 0 }
      const ops = operations(current, {
        list: vi.fn(async () => current),
        follow: vi.fn((listener: () => void) => { changed = listener; return stop }),
      })
      const view = render(<AccountMenu {...props({ notifications: () => ops })} />)
      await waitFor(() => { expect(ops.list).toHaveBeenCalledTimes(1) })

      current = { items: [notice('a', 'offer', false)], unread: 1 }
      act(() => { changed?.() })
      await waitFor(() => { expect(ops.list).toHaveBeenCalledTimes(2) })
      fireEvent.click(screen.getByLabelText('trigger.aria'))
      await waitFor(() => { expect(screen.getByText('notifications').closest('button')?.textContent).toBe('notifications1') })

      view.unmount()
      expect(stop).toHaveBeenCalledOnce()
    })

    it('keeps the latest of two overlapping reads, whichever answers last', async () => {
      let changed: (() => void) | undefined
      const answers: ((list: AccountNotificationList) => void)[] = []
      const ops = operations({ items: [], unread: 0 }, {
        list: vi.fn(() => new Promise<AccountNotificationList>((resolve) => { answers.push(resolve) })),
        follow: vi.fn((listener: () => void) => { changed = listener; return () => {} }),
      })
      render(<AccountMenu {...props({ notifications: () => ops })} />)
      await waitFor(() => { expect(answers).toHaveLength(1) })
      act(() => { changed?.() })
      await waitFor(() => { expect(answers).toHaveLength(2) })

      await act(async () => { answers[1]?.({ items: [notice('a', 'offer', false)], unread: 1 }) })
      await act(async () => { answers[0]?.({ items: [], unread: 0 }) })
      fireEvent.click(screen.getByLabelText('trigger.aria'))
      expect(screen.getByText('notifications').closest('button')?.textContent).toBe('notifications1')
    })

    it('puts the unread count on the avatar before the menu opens, and takes it off once the list is read', async () => {
      const ops = operations({ items: [notice('a', 'offer', false), notice('b', 'accepted', false)], unread: 2 })
      render(<AccountMenu {...props({ notifications: () => ops })} />)
      const avatar = screen.getByLabelText('trigger.aria')
      await waitFor(() => { expect(avatar.textContent).toContain('2') })
      fireEvent.click(avatar)
      fireEvent.click(screen.getByText('notifications'))
      await waitFor(() => { expect(ops.markRead).toHaveBeenCalled() })
      await waitFor(() => { expect(avatar.textContent).not.toContain('2') })
    })

    it('shows no count when everything is read', async () => {
      const ops = operations({ items: [notice('c', 'declined', true)], unread: 0 })
      render(<AccountMenu {...props({ notifications: () => ops })} />)
      fireEvent.click(screen.getByLabelText('trigger.aria'))
      await waitFor(() => { expect(ops.list).toHaveBeenCalled() })
      expect(screen.getByText('notifications').closest('button')?.textContent).toBe('notifications')
    })

    it('lists every notification in a dialog and marks the unread ones read', async () => {
      const ops = operations({ items: [notice('a', 'offer', false), notice('b', 'accepted', false), notice('c', 'declined', true)], unread: 2 })
      render(<AccountMenu {...props({ notifications: () => ops, t: translate })} />)
      fireEvent.click(screen.getByLabelText('trigger.aria'))
      await waitFor(() => { expect(screen.getByText('notifications').closest('button')?.textContent).toBe('notifications2') })
      fireEvent.click(screen.getByText('notifications'))
      const dialog = screen.getByRole('dialog')
      expect(within(dialog).getByText('notifications.offer(Sam|Project a)')).toBeDefined()
      expect(within(dialog).getByText('notifications.accepted(Sam|Project b)')).toBeDefined()
      expect(within(dialog).getByText('notifications.declined(Sam|Project c)')).toBeDefined()
      // Only an offer is answered from the list.
      expect(within(dialog).getAllByRole('button', { name: 'notifications.accept' })).toHaveLength(1)
      expect(ops.markRead).toHaveBeenCalledWith(['offer:a', 'answer:b'])
      // The menu closed for the dialog; the row's count is gone on the next open.
      fireEvent.click(within(dialog).getByRole('button', { name: 'notifications.close' }))
      fireEvent.click(screen.getByLabelText('trigger.aria'))
      await waitFor(() => { expect(screen.getByText('notifications').closest('button')?.textContent).toBe('notifications') })
    })

    it('lists a mention of the reader in a shared chat, and opens the chat from it', async () => {
      const mention = (id: string, title: string) => ({
        id: `mention:${id}`, kind: 'mention' as const, at: Date.UTC(2026, 11, 11), read: false, from: 'Sam', title, sessionId: `session-${id}`,
      })
      const ops = operations({ items: [mention('a', 'Picnic'), mention('b', '')], unread: 2 })
      render(<AccountMenu {...props({ notifications: () => ops, t: translate })} />)
      fireEvent.click(screen.getByLabelText('trigger.aria'))
      await waitFor(() => { expect(ops.list).toHaveBeenCalled() })
      fireEvent.click(screen.getByText('notifications'))
      const dialog = screen.getByRole('dialog')
      expect(within(dialog).getByText('notifications.mention(Sam|Picnic)')).toBeDefined()
      expect(within(dialog).getByText('notifications.mentionUntitled(Sam|)')).toBeDefined()
      expect(within(dialog).queryByRole('button', { name: 'notifications.accept' })).toBeNull()
      fireEvent.click(within(dialog).getAllByRole('button', { name: 'notifications.open' })[0]!)
      expect(ops.open).toHaveBeenCalledWith('session-a')
      await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
    })

    it('says so when there is nothing, and when the list could not be read', async () => {
      const empty = operations({ items: [], unread: 0 })
      render(<AccountMenu {...props({ notifications: () => empty })} />)
      fireEvent.click(screen.getByLabelText('trigger.aria'))
      await waitFor(() => { expect(empty.list).toHaveBeenCalled() })
      fireEvent.click(screen.getByText('notifications'))
      expect(screen.getByRole('dialog').textContent).toContain('notifications.empty')
      expect(empty.markRead).not.toHaveBeenCalled()
      cleanup()

      const failing = operations({ items: [], unread: 0 }, { list: vi.fn(async () => undefined) })
      render(<AccountMenu {...props({ notifications: () => failing })} />)
      fireEvent.click(screen.getByLabelText('trigger.aria'))
      await waitFor(() => { expect(failing.list).toHaveBeenCalled() })
      fireEvent.click(screen.getByText('notifications'))
      await waitFor(() => { expect(screen.getByRole('dialog').textContent).toContain('notifications.loadFailed') })
    })

    it('accepts an offer and reads the list again', async () => {
      const ops = operations({ items: [notice('a', 'offer', true)], unread: 0 })
      render(<AccountMenu {...props({ notifications: () => ops })} />)
      fireEvent.click(screen.getByLabelText('trigger.aria'))
      await waitFor(() => { expect(ops.list).toHaveBeenCalled() })
      fireEvent.click(screen.getByText('notifications'))
      fireEvent.click(screen.getByRole('button', { name: 'notifications.accept' }))
      expect(ops.accept).toHaveBeenCalledWith('a')
      await waitFor(() => { expect(screen.getByRole('dialog').textContent).toContain('notifications.empty') })
    })

    it('opens the chat the Host started in an accepted copy, and closes the list', async () => {
      const ops = operations({ items: [notice('a', 'offer', true)], unread: 0 }, {
        accept: vi.fn(async () => ({ sessionId: 'session-1' })),
      })
      render(<AccountMenu {...props({ notifications: () => ops })} />)
      fireEvent.click(screen.getByLabelText('trigger.aria'))
      await waitFor(() => { expect(ops.list).toHaveBeenCalled() })
      fireEvent.click(screen.getByText('notifications'))
      fireEvent.click(screen.getByRole('button', { name: 'notifications.accept' }))
      await waitFor(() => { expect(ops.open).toHaveBeenCalledWith('session-1') })
      await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull() })
    })

    it('declines an offer', async () => {
      const ops = operations({ items: [notice('a', 'offer', true)], unread: 0 })
      render(<AccountMenu {...props({ notifications: () => ops })} />)
      fireEvent.click(screen.getByLabelText('trigger.aria'))
      await waitFor(() => { expect(ops.list).toHaveBeenCalled() })
      fireEvent.click(screen.getByText('notifications'))
      fireEvent.click(screen.getByRole('button', { name: 'notifications.decline' }))
      expect(ops.decline).toHaveBeenCalledWith('a')
    })

    it.each([
      ['locked', 'notifications.locked'],
      ['waiting-for-sender', 'notifications.waiting(Sam)'],
      ['database-limit', 'notifications.databaseLimit'],
      ['failed', 'notifications.failed'],
    ] as const)('names a %s answer under the offer and blocks the other buttons while one runs', async (failure, line) => {
      let settle!: (value: { failure: AccountNotificationFailure }) => void
      const ops = operations({ items: [notice('a', 'offer', true), notice('b', 'offer', true)], unread: 0 }, {
        accept: vi.fn(() => new Promise<{ failure: AccountNotificationFailure } | { sessionId?: string }>((resolve) => {
          settle = resolve
        })),
      })
      render(<AccountMenu {...props({ notifications: () => ops, t: translate })} />)
      fireEvent.click(screen.getByLabelText('trigger.aria'))
      await waitFor(() => { expect(ops.list).toHaveBeenCalled() })
      fireEvent.click(screen.getByText('notifications'))
      const [first, second] = screen.getAllByRole<HTMLButtonElement>('button', { name: 'notifications.accept' })
      fireEvent.click(first!)
      expect(second!.disabled).toBe(true)
      for (const decline of screen.getAllByRole<HTMLButtonElement>('button', { name: 'notifications.decline' })) expect(decline.disabled).toBe(true)
      await act(async () => { settle({ failure }) })
      expect(screen.getByRole('alert').textContent).toBe(line)
      expect(second!.disabled).toBe(false)
    })

    it('words a transfer and its answers as a transfer, and names its wait for the sender as one', async () => {
      const ops = operations({
        items: [notice('a', 'offer', true, 'transfer'), notice('b', 'accepted', true, 'transfer'), notice('c', 'declined', true, 'transfer')],
        unread: 0,
      }, { accept: vi.fn(async () => ({ failure: 'waiting-for-sender' as const })) })
      render(<AccountMenu {...props({ notifications: () => ops, t: translate })} />)
      fireEvent.click(screen.getByLabelText('trigger.aria'))
      await waitFor(() => { expect(ops.list).toHaveBeenCalled() })
      fireEvent.click(screen.getByText('notifications'))
      const dialog = screen.getByRole('dialog')
      expect(within(dialog).getByText('notifications.transfer.offer(Sam|Project a)')).toBeDefined()
      expect(within(dialog).getByText('notifications.transfer.accepted(Sam|Project b)')).toBeDefined()
      expect(within(dialog).getByText('notifications.transfer.declined(Sam|Project c)')).toBeDefined()
      await act(async () => { fireEvent.click(within(dialog).getByRole('button', { name: 'notifications.accept' })) })
      expect(screen.getByRole('alert').textContent).toBe('notifications.transfer.waiting(Sam)')
    })

    it('words an invitation to work together and its answers as one', async () => {
      const ops = operations({
        items: [notice('a', 'offer', true, 'invite'), notice('b', 'accepted', true, 'invite'), notice('c', 'declined', true, 'invite')],
        unread: 0,
      })
      render(<AccountMenu {...props({ notifications: () => ops, t: translate })} />)
      fireEvent.click(screen.getByLabelText('trigger.aria'))
      await waitFor(() => { expect(ops.list).toHaveBeenCalled() })
      fireEvent.click(screen.getByText('notifications'))
      const dialog = screen.getByRole('dialog')
      expect(within(dialog).getByText('notifications.invite.offer(Sam|Project a)')).toBeDefined()
      expect(within(dialog).getByText('notifications.invite.accepted(Sam|Project b)')).toBeDefined()
      expect(within(dialog).getByText('notifications.invite.declined(Sam|Project c)')).toBeDefined()
    })

    it('words an invitation to one chat and its answers as a chat\'s', async () => {
      const ops = operations({
        items: [notice('a', 'offer', true, 'invite', 'chat'), notice('b', 'accepted', true, 'invite', 'chat')],
        unread: 0,
      })
      render(<AccountMenu {...props({ notifications: () => ops, t: translate })} />)
      fireEvent.click(screen.getByLabelText('trigger.aria'))
      await waitFor(() => { expect(ops.list).toHaveBeenCalled() })
      fireEvent.click(screen.getByText('notifications'))
      const dialog = screen.getByRole('dialog')
      expect(within(dialog).getByText('notifications.chatInvite.offer(Sam|Project a)')).toBeDefined()
      expect(within(dialog).getByText('notifications.chatInvite.accepted(Sam|Project b)')).toBeDefined()
    })
  })
})
