// @vitest-environment jsdom
/** The corner's full screen toggle stands beside the empty launcher until the column says it holds a pill. */
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { FullscreenButton } from '../src/client/FullscreenButton.tsx'
import { SurfaceFullscreen } from '../src/client/fullscreen.ts'
import type { FullscreenButtonComponentProps } from '../src/client/contract/slots.ts'

afterEach(cleanup)

describe('the place of the full screen toggle', () => {
  it('follows whether the current session\'s column holds a pill', () => {
    const fullscreen = new SurfaceFullscreen()
    const props = {
      fullscreen,
      useSessions: (select: (state: { current: string }) => unknown) => select({ current: 'session-1' }),
      rightbarCollapsed: false,
      t: (key: string) => key,
    } as unknown as FullscreenButtonComponentProps
    render(<FullscreenButton {...props} />)
    const toggle = screen.getByRole('button', { name: 'fullscreen.enter' })
    expect(toggle.hasAttribute('data-launcher')).toBe(true)
    act(() => { fullscreen.hold('session-1') })
    expect(toggle.hasAttribute('data-launcher')).toBe(false)
    act(() => { fullscreen.hold('session-2') })
    expect(toggle.hasAttribute('data-launcher')).toBe(true)
  })
})
