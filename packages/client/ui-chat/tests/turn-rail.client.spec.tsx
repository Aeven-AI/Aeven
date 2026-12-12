// @vitest-environment jsdom
/**
 * The turn rail hides where the gap beside the transcript column is too narrow for it, including in a session whose
 * second turn arrives after the rail first rendered with nothing to navigate, and lands on the reader's Turn once the
 * gap opens.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render } from '@testing-library/react'
import type { SessionSeq } from '@aeven/session/types'
import { TurnRail } from '../src/client/chat/TurnRail.tsx'
import type { TurnRailMark } from '../src/client/chat/turn-rail-marks.ts'
import type { ChatViewSlotProps } from '../src/client/contract/slots.ts'

const t = ((key: string) => key) as ChatViewSlotProps['t']
const mark = (message: number): TurnRailMark => ({
  turn: message, message, opener: true, seq: message as SessionSeq, loaded: true, prompt: `prompt ${String(message)}`, response: '',
})

beforeAll(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  // The gap beside the column is the transcript's 24px side inset alone, as in a conversation beside both sidebars.
  Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 24 })
})
afterEach(() => { cleanup() })

describe('the turn rail', () => {
  it('stays hidden in a narrow gap when the second turn arrives after a first render with one turn', () => {
    const { rerender, container } = render(<TurnRail marks={[mark(1)]} activeMark={null} onNavigate={() => {}} t={t} />)
    rerender(<TurnRail marks={[mark(1), mark(2)]} activeMark={null} onNavigate={() => {}} t={t} />)
    const rail = container.querySelector('nav')
    expect(rail).not.toBeNull()
    expect(rail?.parentElement?.hasAttribute('data-crowded')).toBe(true)
  })

  it('scrolls to the reader\'s Turn when a crowded rail gets room to show', () => {
    let resized: ((entries: { contentRect: { width: number } }[]) => void) | undefined
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: typeof resized) { resized = callback }
      observe() {}
      disconnect() {}
    })
    // The window shows 200px of a 40-mark ladder: 39 pitches of 8px plus the 8px inset at each end.
    const heights = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(200)
    const scrollHeights = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(328)
    const marks = Array.from({ length: 40 }, (_, index) => mark(index + 1))
    const { container } = render(<TurnRail marks={marks} activeMark={40 as SessionSeq} onNavigate={() => {}} t={t} />)
    const railWindow = container.querySelector('[class*="ladder"]')?.parentElement as HTMLElement
    // Hidden for want of room, the rail is not laid out, and a browser drops the scroll position of a box it does not
    // lay out; jsdom keeps it, so the spec drops it as the browser would.
    expect(railWindow.parentElement?.parentElement?.hasAttribute('data-crowded')).toBe(true)
    railWindow.scrollTop = 0
    act(() => { resized?.([{ contentRect: { width: 300 } }]) })
    // Shown, it centres the last tick (320px down the ladder) at once: 320 less half of 200.
    expect(railWindow.scrollTop).toBe(220)
    expect(railWindow.getAttribute('data-hidden')).toBe('top')
    heights.mockRestore()
    scrollHeights.mockRestore()
  })
})
