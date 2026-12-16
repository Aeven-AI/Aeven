// @vitest-environment jsdom
import { cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { AudioPlayer } from '@aeven/client-ui-primitives'

afterEach(cleanup)

const LABELS = { play: 'Play', pause: 'Pause', mute: 'Mute', unmute: 'Unmute', seek: 'Position' }

/**
 * Give the jsdom audio element a duration and a settable position, as a browser's would have.
 * @param element - the audio element.
 * @returns a setter for the duration the element reports.
 */
function media(element: HTMLAudioElement): (duration: number) => void {
  let duration = Number.NaN
  let position = 0
  Object.defineProperty(element, 'duration', { configurable: true, get: () => duration })
  Object.defineProperty(element, 'currentTime', { configurable: true, get: () => position, set: (value: number) => { position = value } })
  return (value) => { duration = value }
}

describe('AudioPlayer', () => {
  it('learns the length of a recording that reports Infinity and starts it from the beginning', () => {
    const { container, getByLabelText } = render(<AudioPlayer src="blob:recording" label="Recording" labels={LABELS} />)
    const element = container.querySelector('audio')!
    const setDuration = media(element)
    const seek = getByLabelText('Position') as HTMLInputElement

    setDuration(Infinity)
    fireEvent.loadedMetadata(element)
    expect(element.currentTime).toBeGreaterThan(1e9)
    expect(seek.disabled).toBe(true)

    setDuration(12.5)
    fireEvent.durationChange(element)
    expect(element.currentTime).toBe(0)
    expect(seek.disabled).toBe(false)
    expect(seek.max).toBe('12.5')
    expect(container.textContent).toContain('0:12')
  })

  it('takes a stated length as it is', () => {
    const { container, getByLabelText } = render(<AudioPlayer src="blob:clip" label="Clip" labels={LABELS} />)
    const element = container.querySelector('audio')!
    const setDuration = media(element)
    setDuration(65)
    fireEvent.loadedMetadata(element)
    expect(element.currentTime).toBe(0)
    expect((getByLabelText('Position') as HTMLInputElement).max).toBe('65')
    expect(container.textContent).toContain('1:05')
  })
})
