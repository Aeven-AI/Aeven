import { runInNewContext } from 'node:vm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CHANNEL, ENTER_PATH, WORKER_ADDRESS, entryDocument } from '../src/pages.ts'

const ORIGIN = 'https://calm-otter-sings.aeven.test'

/**
 * One framed load of the entry document, with the app that frames it and the frame's storage stood in for.
 * @param address - the address it is loaded at, below its origin.
 * @param workers - whether the browser has service workers; `'earlier'` for one that runs a worker of an earlier
 * version, and `'refused'` for one whose new worker fails to install.
 */
function load(storage: Map<string, string>, address = '/', workers: boolean | 'earlier' | 'refused' = true) {
  const script = /<script>([\s\S]*)<\/script>/.exec(entryDocument())?.[1]
  if (script === undefined) throw new Error('the entry document holds no script')
  const posted: unknown[] = []
  const parent = { postMessage: (message: unknown) => { posted.push(message) } }
  let heard: (event: { data: unknown; source: unknown }) => void = () => {}
  const frame = { name: '' }
  const at = new URL(address, ORIGIN)
  const loaded: string[] = []
  const sent: unknown[] = []
  const handed: unknown[] = []
  const registered: string[] = []
  const takes = (_message: unknown, [port]: MessagePort[]): void => { handed.push(_message); port?.postMessage('kept') }
  /** The worker a registration installs, which the test activates or lets fail. */
  const coming = { state: 'installing', scriptURL: `${ORIGIN}${WORKER_ADDRESS}`, postMessage: takes, changed: () => {} }
  const registration = workers === true
    ? { active: { scriptURL: `${ORIGIN}${WORKER_ADDRESS}`, postMessage: takes } }
    : {
      active: { scriptURL: `${ORIGIN}/__aeven/sw.js`, postMessage: () => { throw new Error('the earlier worker knows no grant') } },
      installing: {
        ...coming,
        get state() { return coming.state },
        addEventListener: (_type: string, listener: () => void) => { coming.changed = listener },
      },
    }
  const install = (): void => {
    coming.state = workers === 'refused' ? 'redundant' : 'activated'
    coming.changed()
  }
  runInNewContext(script, {
    window: frame,
    parent,
    location: {
      pathname: at.pathname, search: at.search, hash: at.hash, href: at.href, origin: at.origin,
      replace: (target: string) => { loaded.push(new URL(target, ORIGIN).href) },
    },
    navigator: {
      language: 'en',
      ...workers !== false ? {
        serviceWorker: { register: (address: string) => { registered.push(address); return Promise.resolve(registration) } },
      } : {},
    },
    sessionStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => { storage.set(key, value) },
    },
    document: { getElementById: () => ({ textContent: '', hidden: true }) },
    addEventListener: (_type: string, listener: typeof heard) => { heard = listener },
    fetch: (_path: string, { body }: { body: string }) => { sent.push(JSON.parse(body)); return online ? Promise.resolve({ ok: true, json: () => Promise.resolve({ credential: 'c' }) }) : Promise.reject(new Error('offline')) },
    setInterval,
    clearInterval,
    setTimeout,
    URLSearchParams,
    URL,
    MessageChannel: PageChannel,
  })
  const asks = (kind: string): number => posted.filter(message => (message as Record<string, unknown>)[CHANNEL] === kind).length
  return { asks, loaded, sent, handed, registered, install, answer: (grant: string) => { heard({ data: { [CHANNEL]: 'grant', grant }, source: parent }) } }
}

/** A message channel whose second port hands what it is given to the first at once. */
class PageChannel {
  readonly port1: { onmessage: (event: { data: unknown }) => void } = { onmessage: () => {} }
  readonly port2 = { postMessage: (data: unknown) => { this.port1.onmessage({ data }) } }
}

/** Whether the site answers the frame's requests. */
let online = false

describe('a framed entry document', () => {
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => {
    vi.useRealTimers()
    online = false
  })

  it('asks for a cookie in a browser without service workers, and gives up once two did not reach the page', async () => {
    online = true
    const storage = new Map<string, string>()
    for (let time = 0; time < 2; time += 1) {
      const frame = load(storage, '/', false)
      frame.answer('g')
      await vi.advanceTimersByTimeAsync(0)
      expect(frame.sent).toEqual([{ grant: 'g', cookie: true }])
      expect(frame.loaded).toEqual([`${ORIGIN}/`])
      expect(frame.asks('unsupported')).toBe(0)
    }
    expect(load(storage, '/', false).asks('unsupported')).toBe(1)
  })

  it.each([
    ['a page of the site', '/goals/today?week=2#top', `${ORIGIN}/goals/today?week=2#top`],
    ['an address of another site', 'https://evil.test/', `${ORIGIN}/`],
    ['another site without its protocol', '//evil.test/', `${ORIGIN}/`],
    ['another site behind a backslash, which a browser reads as a slash', '/\\evil.test/', `${ORIGIN}/`],
    ['another site behind a line break, which a browser leaves out', '/\n/evil.test/', `${ORIGIN}/`],
    ['an address that is none', 'https://', `${ORIGIN}/`],
  ])('loads, once the reader is in, the page it was sent to only where that is on its own site: %s', async (_, to, target) => {
    online = true
    const frame = load(new Map(), `${ENTER_PATH}?to=${encodeURIComponent(to)}`)
    frame.answer('fresh')
    await vi.advanceTimersByTimeAsync(0)
    expect(frame.loaded).toEqual([target])
  })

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
      expect(frame.loaded).toEqual([`${ORIGIN}/`])
      expect(frame.asks('unsupported')).toBe(0)
    }
    const third = load(storage)
    expect(third.asks('unsupported')).toBe(1)
    expect(third.asks('grant')).toBe(0)
  })

  it('registers the worker before the grant is here, hands it the grant, and asks the site for nothing', async () => {
    const frame = load(new Map())
    expect(frame.registered).toEqual([WORKER_ADDRESS])
    frame.answer('fresh')
    await vi.advanceTimersByTimeAsync(0)
    expect(frame.handed).toEqual([{ [CHANNEL]: 'grant', grant: 'fresh' }])
    expect(frame.sent).toEqual([])
    expect(frame.loaded).toEqual([`${ORIGIN}/`])
  })

  it('waits for the worker of its own version where an earlier one runs', async () => {
    const frame = load(new Map(), '/', 'earlier')
    frame.answer('fresh')
    await vi.advanceTimersByTimeAsync(0)
    expect(frame.loaded).toEqual([])
    frame.install()
    await vi.advanceTimersByTimeAsync(0)
    expect(frame.handed).toEqual([{ [CHANNEL]: 'grant', grant: 'fresh' }])
    expect(frame.loaded).toEqual([`${ORIGIN}/`])
  })

  it('says the preview cannot run where the worker fails to install', async () => {
    const frame = load(new Map(), '/', 'refused')
    frame.answer('fresh')
    frame.install()
    await vi.advanceTimersByTimeAsync(0)
    expect(frame.loaded).toEqual([])
    expect(frame.asks('unsupported')).toBe(1)
  })
})
