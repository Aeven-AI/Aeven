import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CHANNEL, entryDocument } from '../src/pages.ts'

/** One framed load of the entry document, with the app that frames it and the frame's storage stood in for. */
function load(storage: Map<string, string>) {
  const script = /<script>([\s\S]*)<\/script>/.exec(entryDocument())?.[1]
  if (script === undefined) throw new Error('the entry document holds no script')
  const posted: unknown[] = []
  const parent = { postMessage: (message: unknown) => { posted.push(message) } }
  let heard: (event: { data: unknown; source: unknown }) => void = () => {}
  const frame = { name: '' }
  // eslint-disable-next-line @typescript-eslint/no-implied-eval, sonarjs/code-eval -- runs the document's own script, the code under test.
  new Function('window', 'parent', 'location', 'navigator', 'sessionStorage', 'document', 'addEventListener', 'fetch', script)(
    frame,
    parent,
    { pathname: '/', search: '', hash: '', href: 'https://calm-otter-sings.aeven.test/', replace: () => {} },
    { serviceWorker: {}, language: 'en' },
    { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => { storage.set(key, value) } },
    { getElementById: () => ({ textContent: '', hidden: true }) },
    (_type: string, listener: typeof heard) => { heard = listener },
    () => Promise.reject(new Error('offline')),
  )
  const asks = (kind: string): number => posted.filter(message => (message as Record<string, unknown>)[CHANNEL] === kind).length
  return { asks, answer: (grant: string) => { heard({ data: { [CHANNEL]: 'grant', grant }, source: parent }) } }
}

describe('a framed entry document', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => { vi.useRealTimers() })

  it('asks the app for a grant again until the app answers', () => {
    const frame = load(new Map())
    expect(frame.asks('grant')).toBe(1)
    vi.advanceTimersByTime(4000)
    expect(frame.asks('grant')).toBe(3)
    frame.answer('fresh')
    vi.advanceTimersByTime(4000)
    expect(frame.asks('grant')).toBe(3)
  })

  it('still asks after earlier loads waited for a grant that never came', () => {
    const storage = new Map<string, string>()
    load(storage)
    load(storage)
    const third = load(storage)
    expect(third.asks('unsupported')).toBe(0)
    expect(third.asks('grant')).toBe(1)
  })

  it('says the preview cannot run after two grants that did not reach the page', async () => {
    const storage = new Map<string, string>()
    for (const grant of ['first', 'second']) {
      const frame = load(storage)
      frame.answer(grant)
      await vi.advanceTimersByTimeAsync(0)
      expect(frame.asks('unsupported')).toBe(1)
    }
    const third = load(storage)
    expect(third.asks('unsupported')).toBe(1)
    expect(third.asks('grant')).toBe(0)
  })
})
