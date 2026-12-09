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

function mount(devicePlacement: NavigationOptionsProps['devicePlacement']) {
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
