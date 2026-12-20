// @vitest-environment jsdom
/** Change reports of a surface that stays mounted while hidden. */
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useChangesWhileShown } from '@aeven/client-ui-primitives'

afterEach(cleanup)

/** A surface over a change feed the test drives. */
function mount(shown: boolean) {
  const listeners = new Set<() => void>()
  const subscribe = vi.fn((listener: () => void) => {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  })
  const onChange = vi.fn()
  function Surface(props: { shown: boolean }) {
    useChangesWhileShown(props.shown, subscribe, onChange)
    return null
  }
  const view = render(<Surface shown={shown} />)
  return {
    listeners, onChange, subscribe, unmount: view.unmount,
    report: () => { for (const listener of listeners) listener() },
    show: (next: boolean) => { view.rerender(<Surface shown={next} />) },
  }
}

describe('useChangesWhileShown', () => {
  it('answers every report while the surface shows', () => {
    const surface = mount(true)
    surface.report()
    surface.report()
    expect(surface.onChange).toHaveBeenCalledTimes(2)
  })

  it('answers the reports of a hidden surface once, when it shows', () => {
    const surface = mount(false)
    surface.report()
    surface.report()
    expect(surface.onChange).not.toHaveBeenCalled()
    surface.show(true)
    expect(surface.onChange).toHaveBeenCalledTimes(1)
    surface.show(false)
    surface.show(true)
    expect(surface.onChange).toHaveBeenCalledTimes(1)
  })

  it('listens once across shows and stops with the surface', () => {
    const surface = mount(true)
    surface.show(false)
    surface.show(true)
    expect(surface.subscribe).toHaveBeenCalledTimes(1)
    surface.unmount()
    expect(surface.listeners.size).toBe(0)
  })
})
