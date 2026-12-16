// @vitest-environment jsdom
//
// A host that cannot turn an authored source into a URL must say so: an image
// that renders as nothing reads as an image that loaded. The engine owns no
// language, so it draws whatever copy the host hands it, and stays silent when
// the host supplies none.
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'

import HyperMarkdown from '../../src/index.ts'

let root: ReturnType<typeof createRoot> | undefined
let host: HTMLDivElement | undefined

beforeAll(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
  window.matchMedia = window.matchMedia
    ?? ((() => ({ matches: false, addListener: () => {}, removeListener: () => {} })) as any)
})

afterEach(() => {
  act(() => { root?.unmount() })
  host?.remove()
  root = undefined
  host = undefined
})

function mount(md: string, options: { label?: string; suppressed?: boolean; syncing?: boolean } = {}) {
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  act(() => {
    root!.render(
      <HyperMarkdown
        md={md}
        resolveImage={() => undefined}
        {...options.label === undefined ? {} : { imageUnavailableLabel: options.label }}
        {...options.suppressed === undefined ? {} : { imageVisible: () => options.suppressed !== true }}
        {...options.syncing === undefined ? {} : { imageSyncing: () => options.syncing === true }}
      />,
    )
  })
  return host
}

describe('an image the host cannot resolve', () => {
  it('shows the missing mark, named by the host\'s copy, with the source as its tooltip', () => {
    const view = mount('![Mobile](/Users/me/shots/mobile.png)', { label: 'Image not shown' })
    const state = view.querySelector('.markdown-image-unavailable')

    expect(state?.getAttribute('role')).toBe('img')
    expect(state?.getAttribute('aria-label')).toBe('Image not shown: Mobile')
    expect(state?.getAttribute('title')).toBe('/Users/me/shots/mobile.png')
    expect(state?.querySelector('.markdown-image-missing-mark')).not.toBeNull()
    expect(view.querySelector('img')).toBeNull()
  })

  it('names the state by the host\'s copy alone when the author wrote no alt text', () => {
    const view = mount('![](/Users/me/shots/mobile.png)', { label: 'Image not shown' })

    expect(view.querySelector('.markdown-image-unavailable')?.getAttribute('aria-label')).toBe('Image not shown')
  })

  it('shows the loading mark, not the missing mark, for an image still syncing', () => {
    const view = mount('![Mobile](/Users/me/shots/mobile.png)', { label: 'Image not shown', syncing: true })
    const frame = view.querySelector('.markdown-image-container[data-syncing]')

    expect(frame?.getAttribute('aria-busy')).toBe('true')
    expect(frame?.querySelector('.markdown-image-syncing-mark')).not.toBeNull()
    expect(view.querySelector('.markdown-image-unavailable')).toBeNull()
  })

  it('stays silent for a source the host suppressed on purpose', () => {
    const view = mount('![Mobile](/Users/me/shots/mobile.png)', { label: 'Image not shown', suppressed: true })

    expect(view.querySelector('.markdown-image-unavailable')).toBeNull()
    expect(view.querySelector('.markdown-image-alt')?.textContent).toBe('Mobile')
  })

  it('falls back to the alt text alone when the host supplies no copy', () => {
    const view = mount('![Mobile](/Users/me/shots/mobile.png)')

    expect(view.querySelector('.markdown-image-unavailable')).toBeNull()
    expect(view.querySelector('.markdown-image-alt')?.textContent).toBe('Mobile')
  })
})
