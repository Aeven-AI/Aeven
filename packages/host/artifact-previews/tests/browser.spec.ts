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
  opening: undefined as Promise<void> | undefined,
  sizing: undefined as Promise<void> | undefined,
  asked: 0,
}))

vi.mock('puppeteer-core', () => ({
  launch: async (options: { signal?: AbortSignal }) => {
    state.options = options
    state.launched += 1
    // Like Puppeteer, a start or a new tab whose browser is ended meanwhile may never settle.
    await state.starting
    const tab = {
      on: () => {}, close: async () => {}, setRequestInterception: async () => {},
      setViewport: async () => { await state.sizing }, setDefaultTimeout: () => {},
      setContent: async () => {}, waitForNetworkIdle: async () => {}, evaluate: async () => true,
      screenshot: () => new Promise((done) => { state.finish = () => { done(new Uint8Array([1])) } }),
    }
    const urls: string[] = []
    const open = async () => {
      state.asked += 1
      await state.opening
      return tab
    }
    return {
      newPage: open,
      target: () => ({ createCDPSession: async () => ({
        send: async (_method: string, { url }: { url: string }) => { urls.push(url) }, detach: async () => {},
      }) }),
      waitForTarget: async (wanted: (target: { url(): string }) => boolean, { signal }: { signal: AbortSignal }) => {
        if (!urls.some(url => wanted({ url: () => url }))) throw new Error('no such tab')
        const ended = new Promise<never>((_resolve, reject) => { signal.addEventListener('abort', () => { reject(signal.reason as Error) }, { once: true }) })
        await Promise.race([open(), ended])
        return { page: async () => tab }
      },
      close: async () => { state.chrome?.emit('exit', 0, null) }, process: () => state.chrome ?? null,
    }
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
    state.opening = undefined
    state.sizing = undefined
  })

  it('leaves no timer behind when a screenshot ends after the Host began to stop', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const browser = preview()
    const drawn = shoot(browser)
    await vi.waitFor(() => { expect(state.finish).toBeDefined() })
    const refused = expect(drawn).rejects.toThrow('the Host is stopping')
    await browser.dispose()
    await refused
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

  it.each(['starting', 'opening'] as const)('ends a browser that is still %s when the Host stops', async (step) => {
    state[step] = new Promise(() => {})
    const browser = preview()
    const before = state.launched, asked = state.asked
    const drawn = expect(shoot(browser)).rejects.toThrow('the Host is stopping')
    await vi.waitFor(() => { expect(state.launched).toBe(before + 1) })
    if (step === 'opening') await vi.waitFor(() => { expect(state.asked).toBe(asked + 1) })
    const stopped = browser.dispose().then(() => 'stopped')
    expect(await Promise.race([stopped, new Promise((resolve) => { setTimeout(() => { resolve('waits') }, 500) })])).toBe('stopped')
    await drawn
  })

  it('starts no folder server for a screenshot that goes on after the Host stopped', async () => {
    const servers = () => process.getActiveResourcesInfo().filter(kind => kind === 'TCPServerWrap').length
    let sized = (): void => {}
    let sizing = false
    state.sizing = { then: (done: () => void) => { sized = done; sizing = true } } as unknown as Promise<void>
    const browser = preview()
    const before = servers()
    const refused = expect(browser.screenshot(
      { kind: 'file', path: import.meta.filename }, { width: 10, height: 10, quality: 80 }, 1_000, new AbortController().signal,
    )).rejects.toThrow('the Host is stopping')
    await vi.waitFor(() => { expect(sizing).toBe(true) })
    await browser.dispose()
    await refused
    sized()
    await new Promise((resolve) => { setTimeout(resolve, 50) })
    expect(servers()).toBe(before)
  })

  it('starts no browser once the Host began to stop', async () => {
    const browser = preview()
    await browser.dispose()
    const before = state.launched
    await expect(shoot(browser)).rejects.toThrow('the Host is stopping')
    expect(state.launched).toBe(before)
  })
})
