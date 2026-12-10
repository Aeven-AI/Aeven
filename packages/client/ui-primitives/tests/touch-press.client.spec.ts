// @vitest-environment jsdom
/**
 * lastPressWasTouch: the latest press's modality, tracked from module load,
 * reset by a key press, and seeded from the primary pointer before any press.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { fireEvent } from '@testing-library/react'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
})

async function load(coarse: boolean | undefined): Promise<() => boolean> {
  if (coarse !== undefined) {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(pointer: coarse)' && coarse }))
  }
  const module = await import('../src/touchPress.ts')
  return module.lastPressWasTouch
}

describe('lastPressWasTouch', () => {
  it('reports a finger or pen press, not a mouse press', async () => {
    const read = await load(undefined)
    expect(read()).toBe(false)
    fireEvent.pointerDown(document.body, { pointerType: 'touch' })
    expect(read()).toBe(true)
    fireEvent.pointerDown(document.body, { pointerType: 'mouse' })
    expect(read()).toBe(false)
    fireEvent.pointerDown(document.body, { pointerType: 'pen' })
    expect(read()).toBe(true)
  })

  it('a key press after a tap counts as not touch', async () => {
    const read = await load(undefined)
    fireEvent.pointerDown(document.body, { pointerType: 'touch' })
    fireEvent.keyDown(document.body, { key: 'Enter' })
    expect(read()).toBe(false)
  })

  it('before any press, a coarse primary pointer counts as touch and a fine one does not', async () => {
    expect((await load(true))()).toBe(true)
    vi.resetModules()
    expect((await load(false))()).toBe(false)
  })

  it('a mouse press on a phone-sized coarse device still counts as not touch', async () => {
    const read = await load(true)
    fireEvent.pointerDown(document.body, { pointerType: 'mouse' })
    expect(read()).toBe(false)
  })
})
