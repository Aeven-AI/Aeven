// @vitest-environment jsdom
/** The column draws a pane again only when a value the pane is given changes. */
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ContentSelect } from '../src/client/ContentSelect.tsx'
import { SurfaceFullscreen } from '../src/client/fullscreen.ts'
import type { ContentSelectComponentProps } from '../src/client/contract/slots.ts'
import { EMPTY_SURFACES, openSurface, writeSurfaces } from '../src/client/surfaces.ts'

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  Element.prototype.scrollIntoView = () => {}
})

afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.unstubAllGlobals()
})

describe('the panes of the column', () => {
  it('are not drawn again when only the column is', () => {
    writeSurfaces('session-1', openSurface(EMPTY_SURFACES, 'files').state)
    let drawn = 0
    const Pane = () => {
      drawn++
      return null
    }
    const registry = {
      version: 0,
      subscribe: () => () => {},
      resolve: () => Pane,
      launcher: () => undefined,
      available: () => new Set(['files']),
      takeOpenRequest: () => undefined,
      closed: () => {},
    }
    const props = {
      sessionId: 'session-1',
      t: (key: string) => key,
      registry,
      fullscreen: new SurfaceFullscreen(),
      openRightbar: () => {},
      collapsed: false,
    } as unknown as ContentSelectComponentProps
    const { rerender } = render(<ContentSelect {...props} />)
    const first = drawn
    expect(first).toBeGreaterThan(0)
    rerender(<ContentSelect {...props} />)
    expect(drawn).toBe(first)
    rerender(<ContentSelect {...props} collapsed />)
    expect(drawn).toBe(first + 1)
  })
})
