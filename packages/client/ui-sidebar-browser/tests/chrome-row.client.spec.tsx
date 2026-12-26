// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ChromeRow, type ChromeRowProps } from '../src/client/ChromeRow.tsx'
import { MoreMenu } from '../src/client/MoreMenu.tsx'

afterEach(cleanup)

const t = (key: string): string => key

function row(more: Partial<ChromeRowProps> = {}) {
  const props = {
    url: 'https://example.com/', loading: false, canGoBack: true, canGoForward: true, onBack: vi.fn(), onForward: vi.fn(),
    onRefresh: vi.fn(), onSubmit: vi.fn(), onDraftChange: vi.fn(), suggestions: [], placeholder: 'Search', onOpenInChrome: vi.fn(),
    openInLabel: 'Open in Chrome', trailingActions: null, t, ...more,
  } as ChromeRowProps
  render(<ChromeRow {...props} />)
  return props
}

describe('the browser toolbar', () => {
  it('keeps Back and Forward alone in the navigation pill', () => {
    row()
    const pill = screen.getByRole('group', { name: 'navigation' })
    expect(within(pill).getAllByRole('button').map(button => button.getAttribute('data-control'))).toEqual(['back', 'forward'])
  })

  it('holds the refresh control inside the address pill, turning its glyph once per press', () => {
    const props = row()
    const refresh = screen.getByRole('button', { name: 'refresh' })
    expect(refresh.parentElement?.contains(screen.getByRole('combobox', { name: 'address.label' }))).toBe(true)
    fireEvent.click(refresh)
    fireEvent.click(refresh)
    expect(props.onRefresh).toHaveBeenCalledTimes(2)
    expect((refresh.firstElementChild as HTMLElement).style.transform).toBe('rotate(720deg)')
  })

  it('offers no screenshot control beside the address', () => {
    row()
    expect(document.querySelector('[data-control="capture"]')).toBeNull()
  })
})

describe('the browser options menu', () => {
  it('copies a screenshot from its own entry', () => {
    const onCapture = vi.fn()
    render(<MoreMenu disabled={false} zoomFactor={1} colorScheme="system" onHardReload={vi.fn()} onCapture={onCapture} t={t} />)
    fireEvent.click(screen.getByRole('button', { name: 'menu.label' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'capture' }))
    expect(onCapture).toHaveBeenCalledTimes(1)
  })
})
