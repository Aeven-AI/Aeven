// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { GeneralSectionComponentProps } from '../src/client/GeneralSection.tsx'
import { GeneralSection } from '../src/client/GeneralSection.tsx'
import { CloseLabel, HeaderContent, TriggerContent } from '../src/client/chrome.tsx'
import type { TriggerContentProps } from '../src/client/chrome.tsx'
import { MacExportRow, type MacExportRowProps } from '../src/client/MacExportRow.tsx'

import { en } from '../src/client/locales.ts'

afterEach(cleanup)

// The seat's key domain is settings ∪ common; the stub answers from the
// package dictionary and falls back to the key like the real chain.
const t: TriggerContentProps['t'] = key => (en as Record<string, string>)[key] ?? key

// Global standard kit stubs: none of these components consume the hooks.
const unusedHook = (() => { throw new Error('unused by settings-general components') }) as never
type AttentionSnapshot = Parameters<Parameters<TriggerContentProps['useSessionPendingInteraction']>[0]>[0]
const noAttention: AttentionSnapshot = new Map()
const useSessionPendingInteraction: TriggerContentProps['useSessionPendingInteraction'] = selector => selector(noAttention)
const kit = { useSessions: unusedHook, useSessionPendingInteraction, useWorkspaces: unusedHook }

describe('chrome content', () => {
  it('TriggerContent renders the icon with the label in the wide column', () => {
    const { container } = render(<TriggerContent {...kit} wide t={t} />)
    expect(container.querySelector('svg')).toBeTruthy()
    expect(screen.getByText('Settings')).toBeTruthy()
  })

  it('TriggerContent drops the label in the closed state', () => {
    const { container } = render(<TriggerContent {...kit} wide={false} t={t} />)
    expect(container.querySelector('svg')).toBeTruthy()
    expect(screen.queryByText('Settings')).toBeNull()
  })

  it('HeaderContent and CloseLabel render their translated text', () => {
    render(<HeaderContent {...kit} t={t} />)
    render(<CloseLabel {...kit} t={t} />)
    expect(screen.getByText('Settings')).toBeTruthy()
    expect(screen.getByText('Close')).toBeTruthy()
  })
})

describe('GeneralSection', () => {
  function mount() {
    const renderSlot = vi.fn(
      ((key: string) => <div data-testid={`slot-${key}`} />) as GeneralSectionComponentProps['renderSlot'],
    )
    const props: GeneralSectionComponentProps = {
      ...kit, renderSlot, close: vi.fn(), shown: true, detail: undefined, showDetail: vi.fn(), t,
    }
    const view = render(<GeneralSection {...props} />)
    return { view, renderSlot }
  }

  it('opens with the Appearance heading and intro above the item slot', () => {
    mount()
    expect(screen.getByRole('heading', { level: 2, name: 'Appearance' })).toBeTruthy()
    expect(screen.getByText(en['general.intro'])).toBeTruthy()
  })

  it('renders the item slot as the section body', () => {
    const { renderSlot } = mount()
    expect(renderSlot).toHaveBeenCalledWith('settings.general.item', {})
    expect(screen.getByTestId('slot-settings.general.item')).toBeTruthy()
  })
})

describe('MacExportRow', () => {
  function mount(allowed: boolean | undefined) {
    const setMacExport = vi.fn()
    const useMacExport = ((selector: (value: boolean | undefined) => unknown) => selector(allowed)) as MacExportRowProps['useMacExport']
    const view = render(<MacExportRow {...kit} t={t} useMacExport={useMacExport} setMacExport={setMacExport} />)
    return { view, setMacExport }
  }

  it('renders nothing where the Host offers no Mac-export section', () => {
    const { view } = mount(undefined)
    expect(view.container.innerHTML).toBe('')
  })

  it('shows this Mac\'s choice and stores the user\'s change', () => {
    const { setMacExport } = mount(true)
    expect(screen.getByText(en['macExport.title'])).toBeTruthy()
    const toggle = screen.getByRole('switch', { name: en['macExport.title'] })
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    fireEvent.click(toggle)
    expect(setMacExport).toHaveBeenCalledWith(false)
  })
})
