/** The shared preview browser's timer, with a stand-in for the browser itself. */
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PreviewBrowser } from '../src/browser.ts'

const state = vi.hoisted(() => ({
  launched: 0,
  options: undefined as object | undefined,
  chrome: undefined as (EventEmitter & { stdio: PassThrough[] }) | undefined,
  finish: undefined as (() => void) | undefined,
  starting: undefined as Promise<void> | undefined,
}))

vi.mock('puppeteer-core', () => ({
  launch: async (options: { signal?: AbortSignal }) => {
    state.options = options
    state.launched += 1
    // Like Puppeteer, a start whose signal is aborted ends the browser and fails.
    const ended = new Promise<never>((_resolve, reject) => {
      options.signal?.addEventListener('abort', () => { reject(new Error('the browser has ended')) }, { once: true })
    })
    ended.catch(() => {})
    if (state.starting !== undefined) await Promise.race([state.starting, ended])
    const tab = {
      on: () => {}, close: async () => {}, setRequestInterception: async () => {}, setViewport: async () => {}, setDefaultTimeout: () => {},
      setContent: async () => {}, waitForNetworkIdle: async () => {}, evaluate: async () => true,
      screenshot: () => new Promise((done) => { state.finish = () => { done(new Uint8Array([1])) } }),
    }
    return { newPage: async () => tab, close: async () => { state.chrome?.emit('exit', 0, null) }, process: () => state.chrome ?? null }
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
    state.chrome = undefined
    state.starting = undefined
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

  it('leaves the stop signals to the Host, which closes the browser itself', async () => {
    const browser = preview()
    const drawn = shoot(browser)
    await vi.waitFor(() => { expect(state.finish).toBeDefined() })
    expect(state.options).toMatchObject({ handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false })
    state.finish!()
    await drawn
    await browser.dispose()
  })

  it('lets go of the output of a browser that ended, which a program it started may still hold', async () => {
    const stdio = [new PassThrough(), new PassThrough(), new PassThrough()]
    state.chrome = Object.assign(new EventEmitter(), { stdio })
    const browser = preview()
    const drawn = shoot(browser)
    await vi.waitFor(() => { expect(state.finish).toBeDefined() })
    expect(stdio.map(pipe => pipe.destroyed)).toEqual([false, false, false])
    state.finish!()
    await drawn
    await browser.dispose()
    expect(stdio.map(pipe => pipe.destroyed)).toEqual([true, true, true])
  })

  it('ends a browser that is still starting when the Host stops', async () => {
    state.starting = new Promise(() => {})
    const browser = preview()
    const before = state.launched
    const drawn = expect(shoot(browser)).rejects.toThrow('the browser has ended')
    await vi.waitFor(() => { expect(state.launched).toBe(before + 1) })
    const stopped = browser.dispose().then(() => 'stopped')
    expect(await Promise.race([stopped, new Promise((resolve) => { setTimeout(() => { resolve('waits') }, 500) })])).toBe('stopped')
    await drawn
  })

  it('starts no browser once the Host began to stop', async () => {
    const browser = preview()
    await browser.dispose()
    const before = state.launched
    await expect(shoot(browser)).rejects.toThrow('the Host is stopping')
    expect(state.launched).toBe(before)
  })
})
