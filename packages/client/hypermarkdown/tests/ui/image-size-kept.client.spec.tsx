// @vitest-environment jsdom
//
// An image loaded in an earlier visit takes its room from the first frame, so
// a conversation with pictures does not grow while it opens.
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const URL_A = 'https://files.example/a.png?id=1'
let unmount = (): void => {}

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
})
beforeEach(() => { localStorage.clear(); vi.useFakeTimers() })
afterEach(() => { unmount(); vi.useRealTimers() })

/** A page load: the modules start without what they had in memory. */
async function visit(): Promise<HTMLImageElement> {
  unmount()
  vi.resetModules()
  const { default: HyperMarkdown } = await import('../../src/index.ts')
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  unmount = () => { act(() => { root.unmount() }); host.remove() }
  act(() => { root.render(<HyperMarkdown md={`![Chart](${URL_A})`} />) })
  return host.querySelector('img') as HTMLImageElement
}

const frameOf = (image: HTMLImageElement): HTMLElement => image.closest('.markdown-image-container') as HTMLElement

function load(image: HTMLImageElement, width: number, height: number): void {
  Object.defineProperty(image, 'naturalWidth', { value: width })
  Object.defineProperty(image, 'naturalHeight', { value: height })
  act(() => { image.dispatchEvent(new Event('load')) })
  vi.runAllTimers()
}

describe('the size of an image loaded in an earlier visit', () => {
  it('is on the image from its first frame, with its loader until the bytes are there', async () => {
    const first = await visit()
    expect(frameOf(first).dataset.sized).toBeUndefined()
    load(first, 800, 600)

    const again = await visit()
    const frame = frameOf(again)
    expect(frame.dataset.sized).toBe('true')
    expect(frame.style.getPropertyValue('--markdown-image-width')).toBe('800px')
    expect(frame.style.getPropertyValue('--markdown-image-ratio')).toBe('800 / 600')
    expect(frame.hasAttribute('data-loaded')).toBe(false)
  })

  it('is stored without the address of the image', async () => {
    load(await visit(), 800, 600)
    expect(localStorage.getItem('hypermarkdown-image-sizes')).not.toContain('files.example')
  })

  it('counts as unknown when the stored value is something else', async () => {
    localStorage.setItem('hypermarkdown-image-sizes', '{"a":1}')
    expect(frameOf(await visit()).dataset.sized).toBeUndefined()
    localStorage.setItem('hypermarkdown-image-sizes', 'nonsense')
    expect(frameOf(await visit()).dataset.sized).toBeUndefined()
  })
})
