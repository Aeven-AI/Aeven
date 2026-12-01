// @vitest-environment jsdom
/**
 * The turn rail hides where the gap beside the transcript column is too narrow for it, including in a session whose
 * second turn arrives after the rail first rendered with nothing to navigate.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'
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
})
