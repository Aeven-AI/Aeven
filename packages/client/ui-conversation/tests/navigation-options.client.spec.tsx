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

describe('NavigationOptions history of a shared project\'s chat', () => {
  it('offers its owner or an admin whether new members see earlier messages, checked while they do, and switches it', async () => {
    const historySetting = vi.fn<NavigationOptionsProps['historySetting']>()
      .mockResolvedValueOnce(true)
      .mockResolvedValue(true)
    const onShareHistory = vi.fn(() => Promise.resolve())
    mount(() => Promise.resolve({}), { historySetting, onShareHistory })
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Options' }))
    await settle()
    expect(menuLabels()).toEqual(['Export session', 'New members see earlier messages', 'Move to workspace', 'View Trajectory'])
    const row = screen.getByRole('menuitem', { name: 'New members see earlier messages' })
    // The row's icon and the trailing check the Menu draws for a selected row.
    expect(row.querySelectorAll('svg')).toHaveLength(2)

    fireEvent.click(row)
    await settle()
    expect(onShareHistory).toHaveBeenCalledWith(false)
    // The options read the setting again each time they open, so another admin's change shows.
    expect(historySetting).toHaveBeenCalledTimes(2)
  })

  it('draws the row without a check while new members do not see earlier messages, and switches it on', async () => {
    const onShareHistory = vi.fn(() => Promise.resolve())
    mount(() => Promise.resolve({}), { historySetting: () => Promise.resolve(false), onShareHistory })
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Options' }))
    await settle()
    const row = screen.getByRole('menuitem', { name: 'New members see earlier messages' })
    expect(row.querySelectorAll('svg')).toHaveLength(1)
    fireEvent.click(row)
    await settle()
    expect(onShareHistory).toHaveBeenCalledWith(true)
  })

  it('has no history row for a member who may not change it or outside a shared project', async () => {
    mount(() => Promise.resolve({}))
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Options' }))
    expect(menuLabels()).toEqual(['Export session', 'Move to workspace', 'View Trajectory'])
  })
})

describe('NavigationOptions sharing a chat on its own', () => {
  it('offers Share chat when the reader may share the chat, reads it again on open, and opens the dialog', async () => {
    const shareable = vi.fn(() => Promise.resolve(true))
    const onShare = vi.fn()
    mount(() => Promise.resolve({}), undefined, { shareable, onShare })
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Options' }))
    await settle()
    expect(menuLabels()).toEqual(['Export session', 'Share chat…', 'Move to workspace', 'View Trajectory'])
    expect(shareable).toHaveBeenCalledTimes(2)
    fireEvent.click(screen.getByRole('menuitem', { name: 'Share chat…' }))
    expect(onShare).toHaveBeenCalledOnce()
  })

  it('has no Share chat row for a chat the reader may not share, such as one of a shared workspace', async () => {
    mount(() => Promise.resolve({}), undefined, { shareable: () => Promise.resolve(false), onShare: vi.fn() })
    await settle()
    fireEvent.click(screen.getByRole('button', { name: 'Options' }))
    await settle()
    expect(menuLabels()).not.toContain('Share chat…')
  })
})
