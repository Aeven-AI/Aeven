/** The shared preview browser's timer, with a stand-in for the browser itself. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PreviewBrowser } from '../src/browser.ts'

const state = vi.hoisted(() => ({ launched: 0, finish: undefined as (() => void) | undefined }))

vi.mock('puppeteer-core', () => ({
  launch: async () => {
    state.launched += 1
    const tab = {
      on: () => {}, close: async () => {}, setRequestInterception: async () => {}, setViewport: async () => {}, setDefaultTimeout: () => {},
      setContent: async () => {}, waitForNetworkIdle: async () => {}, evaluate: async () => true,
      screenshot: () => new Promise((done) => { state.finish = () => { done(new Uint8Array([1])) } }),
    }
    return { newPage: async () => tab, close: async () => {} }
  },
}))

const IDLE_MS = 60_000
const shoot = (browser: PreviewBrowser) => browser.screenshot(
  { kind: 'html', html: '<p>hello</p>', still: true }, { width: 10, height: 10, quality: 80 }, 1_000, new AbortController().signal,
)
const preview = () => new PreviewBrowser(
  { browserPath: process.execPath, browserCacheDir: undefined }, IDLE_MS, { networkIdleMs: 1, settleMs: 0 },
)

describe('PreviewBrowser', () => {
  afterEach(() => {
    vi.useRealTimers()
    state.finish = undefined
  })

  it('leaves no timer behind when a screenshot ends after the Host began to stop', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const browser = preview()
    const drawn = shoot(browser)
    await vi.waitFor(() => { expect(state.finish).toBeDefined() })
    await browser.dispose()
    state.finish!()
    await drawn
    expect(vi.getTimerCount()).toBe(0)
  })

  it('starts no browser once the Host began to stop', async () => {
    const browser = preview()
    await browser.dispose()
    const before = state.launched
    await expect(shoot(browser)).rejects.toThrow('the Host is stopping')
    expect(state.launched).toBe(before)
  })
})
