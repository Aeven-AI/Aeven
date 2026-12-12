// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { makeTranslate } from '@aeven/client-test-runtime'
import type { WorkspaceId } from '@aeven/workspace/types'
import type { SessionDesktop, SessionDevicePlacement } from '../src/client/contract/slots.ts'
import { NavigationOptions } from '../src/client/skeleton/NavigationOptions.tsx'
import type { NavigationOptionsProps } from '../src/client/skeleton/NavigationOptions.tsx'
import { en } from '../src/client/locales.ts'

afterEach(() => {
  cleanup()
})

const laptop: SessionDesktop = { device: 'laptop', name: 'Laptop', present: false, home: false, self: false }

function mount(
  devicePlacement: NavigationOptionsProps['devicePlacement'],
  history: Pick<NavigationOptionsProps, 'historySetting' | 'onShareHistory'> = {
    historySetting: () => Promise.resolve(undefined), onShareHistory: () => Promise.resolve(),
  },
  sharing: Pick<NavigationOptionsProps, 'shareable' | 'onShare'> = { shareable: () => Promise.resolve(false), onShare: vi.fn() },
  overrides: Partial<NavigationOptionsProps> = {},
) {
  const props: NavigationOptionsProps = {
    views: [{ id: 'chat', label: 'Chat' }, { id: 'trajectory', label: 'Trajectory' }],
    activeId: 'chat',
    onSelect: vi.fn(),
    onRename: undefined,
    onFork: undefined,
    onExport: () => Promise.resolve(),
    onDelete: undefined,
    deleteForever: false,
    onArchive: undefined,
    moveTargets: [{ workspaceId: 'other' as WorkspaceId, title: 'Other' }],
    moveDisabled: false,
    onMove: vi.fn(),
    devicePlacement,
    onContinueOn: () => Promise.resolve(),
    ...history,
    ...sharing,
    t: makeTranslate(en),
    ...overrides,
  }
  render(<NavigationOptions {...props} />)
}

/** Let the mount-time placement read settle. */
async function settle(): Promise<void> {
  await act(async () => { await Promise.resolve() })
}

function menuLabels(): (string | null)[] {
  return screen.getAllByRole('menuitem').map(item => item.textContent)
}

describe('NavigationOptions device placement', () => {
  it('reads placement when the Session loads, so the first open lists the desktop row above the move row', async () => {
    const devicePlacement = vi.fn(() => Promise.resolve<SessionDevicePlacement>({ desktops: [laptop] }))
    mount(devicePlacement)
    await settle()
    expect(devicePlacement).toHaveBeenCalledTimes(1)

    fireEvent.click(screen.getByRole('button', { name: 'Options' }))
    expect(menuLabels()).toEqual(['Export session', 'Choose desktop', 'Move to workspace', 'View Trajectory'])
    expect(devicePlacement).toHaveBeenCalledTimes(1)
  })

  it('omits the desktop row when the Host offers no desktops', async () => {
    mount(() => Promise.resolve({}))
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Options' }))
    expect(menuLabels()).toEqual(['Export session', 'Move to workspace', 'View Trajectory'])
  })

  it('omits the desktop row when the placement read fails', async () => {
    mount(() => Promise.reject(new Error('host unavailable')))
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Options' }))
    expect(menuLabels()).toEqual(['Export session', 'Move to workspace', 'View Trajectory'])
  })

  it('reads placement again when the chooser opens and shows the fresher presence', async () => {
    const devicePlacement = vi.fn<NavigationOptionsProps['devicePlacement']>()
      .mockResolvedValueOnce({ desktops: [laptop] })
      .mockResolvedValueOnce({ desktops: [{ ...laptop, present: true }] })
    mount(devicePlacement)
    await settle()

    fireEvent.click(screen.getByRole('button', { name: 'Options' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Choose desktop' }))
    expect(devicePlacement).toHaveBeenCalledTimes(2)
    await settle()
    expect(screen.getByText('Continue on a desktop')).toBeDefined()
    expect(screen.getByText('Online')).toBeDefined()
  })
})

describe('NavigationOptions groups', () => {
  it('orders the Session actions in three groups set apart by blank separators', async () => {
    mount(
      () => Promise.resolve({ desktops: [laptop] }),
      { historySetting: () => Promise.resolve(false), onShareHistory: () => Promise.resolve() },
      { shareable: () => Promise.resolve(true), onShare: vi.fn() },
      { onRename: vi.fn(), onFork: vi.fn(), onDelete: vi.fn(), onArchive: vi.fn() },
    )
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Options' }))
    await settle()
    expect(menuLabels()).toEqual([
      'Rename', 'Options', 'Members',
      'Export session', 'Delete session', 'Archive session',
      'Choose desktop', 'Move to workspace', 'View Trajectory',
    ])
    const separators = screen.getAllByRole('separator')
    expect(separators).toHaveLength(2)
    expect(separators.every(separator => separator.className.includes('blank'))).toBe(true)
  })
})

describe('NavigationOptions Options dialog', () => {
  it('switches whether new members see earlier messages, on while they do', async () => {
    const historySetting = vi.fn<NavigationOptionsProps['historySetting']>()
      .mockResolvedValueOnce(true)
      .mockResolvedValue(true)
    const onShareHistory = vi.fn(() => Promise.resolve())
    mount(() => Promise.resolve({}), { historySetting, onShareHistory })
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Options' }))
    await settle()
    expect(menuLabels()).toEqual(['Options', 'Export session', 'Move to workspace', 'View Trajectory'])
    fireEvent.click(screen.getByRole('menuitem', { name: 'Options' }))
    const toggle = screen.getByRole('switch', { name: 'New members see earlier messages' })
    expect(toggle.getAttribute('aria-checked')).toBe('true')

    fireEvent.click(toggle)
    await settle()
    expect(onShareHistory).toHaveBeenCalledWith(false)
    expect(screen.getByRole('switch', { name: 'New members see earlier messages' }).getAttribute('aria-checked')).toBe('false')
    // The options read the setting again each time they open, so another admin's change shows.
    expect(historySetting).toHaveBeenCalledTimes(2)
  })

  it('switches it on while new members do not see earlier messages', async () => {
    const onShareHistory = vi.fn(() => Promise.resolve())
    mount(() => Promise.resolve({}), { historySetting: () => Promise.resolve(false), onShareHistory })
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Options' }))
    await settle()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Options' }))
    const toggle = screen.getByRole('switch', { name: 'New members see earlier messages' })
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(toggle)
    await settle()
    expect(onShareHistory).toHaveBeenCalledWith(true)
  })

  it('forks the Session from its Fork session row and closes', async () => {
    const onFork = vi.fn()
    mount(() => Promise.resolve({}), undefined, undefined, { onFork })
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Options' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Options' }))
    expect(screen.queryByRole('switch')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Fork session' }))
    expect(onFork).toHaveBeenCalledOnce()
    expect(screen.queryByRole('button', { name: 'Fork session' })).toBeNull()
  })

  it('has no Options row for a reader who may not change the setting and a Session that cannot fork', async () => {
    mount(() => Promise.resolve({}))
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Options' }))
    expect(menuLabels()).toEqual(['Export session', 'Move to workspace', 'View Trajectory'])
  })
})

describe('NavigationOptions sharing a chat on its own', () => {
  it('offers Members when the reader may share the chat, reads it again on open, and opens the dialog', async () => {
    const shareable = vi.fn(() => Promise.resolve(true))
    const onShare = vi.fn()
    mount(() => Promise.resolve({}), undefined, { shareable, onShare })
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Options' }))
    await settle()
    expect(menuLabels()).toEqual(['Members', 'Export session', 'Move to workspace', 'View Trajectory'])
    expect(shareable).toHaveBeenCalledTimes(2)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Members' }))
    expect(onShare).toHaveBeenCalledOnce()
  })

  it('has no Members row for a chat the reader may not share, such as one of a shared workspace', async () => {
    mount(() => Promise.resolve({}), undefined, { shareable: () => Promise.resolve(false), onShare: vi.fn() })
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Options' }))
    await settle()
    expect(menuLabels()).not.toContain('Members')
  })
})
