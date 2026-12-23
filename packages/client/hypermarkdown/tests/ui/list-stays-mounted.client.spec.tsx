// @vitest-environment jsdom
//
// A word fades in from the moment its element mounts. An item built anew while its list grows or closes fades in again,
// so every item and word keeps its element until the settled pass.
import { act, createRef } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'

import HyperMarkdown, { type HyperMarkdownHandle } from '../../src/index.ts'

const roots: ReturnType<typeof createRoot>[] = []

beforeAll(() => { (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true })

afterEach(() => {
  act(() => { roots.forEach((root) => { root.unmount() }) })
  roots.length = 0
  vi.useRealTimers()
})

it.each([
  ['bullets', ['- One', ' two\n- Th', 'ree\n', '\nThen']],
  ['numbers', ['1. One', ' two\n2. Th', 'ree\n', '\nThen']],
  ['bullets before numbers', ['- One', ' two\n- Th', 'ree\n', '\n1', '. Four']],
])('keeps the items of %s mounted while the list grows and closes', (_name, chunks) => {
  vi.useFakeTimers()
  const ref = createRef<HyperMarkdownHandle>()
  const host = document.createElement('div')
  const root = createRoot(host)
  roots.push(root)
  act(() => { root.render(<HyperMarkdown ref={ref} streaming animation />) })

  act(() => { ref.current!.write(chunks[0]!) })
  const item = host.querySelector('li')
  const word = host.querySelector('li [data-animate-word]')
  expect(word?.textContent).toBe('One')

  for (const chunk of chunks.slice(1)) {
    act(() => { ref.current!.write(chunk) })
    expect(host.querySelector('li')).toBe(item)
    expect(host.querySelector('li [data-animate-word]')).toBe(word)
  }

  act(() => { vi.advanceTimersByTime(1100) })
  expect(host.querySelector('li')?.parentElement?.children).toHaveLength(2)
  expect(host.querySelector('li')?.querySelector('[data-animate-word]')).toBeNull()
})
