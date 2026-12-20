/** Work on a browser ends with the browser, where Puppeteer itself would go on waiting. */
import { describe, expect, it } from 'vitest'
import { openTab, untilEnded, type TabBrowser } from '../src/browser.ts'

/** A browser that opens tabs under the addresses asked for, and other tabs of its own. */
function browser(tab: string | null = 'tab') {
  const targets: { url: string }[] = [{ url: 'about:blank' }]
  const detached: number[] = []
  const signals: AbortSignal[] = []
  const stand: TabBrowser<string> = {
    target: () => ({ createCDPSession: () => Promise.resolve({
      send: (_method, { url }) => Promise.resolve(void targets.push({ url })),
      detach: () => Promise.resolve(void detached.push(1)),
    }) }),
    waitForTarget: (wanted, { signal }) => {
      signals.push(signal)
      const at = targets.findIndex(({ url }) => wanted({ url: () => url }))
      return Promise.resolve({ page: () => Promise.resolve(tab === null ? null : `${tab} ${String(at)}`) })
    },
  }
  return { stand, detached, signals }
}

describe('openTab', () => {
  it('returns the tab it asked for, among others opened at the same time', async () => {
    const { stand, detached, signals } = browser()
    const { signal } = new AbortController()
    expect(await Promise.all([openTab(stand, signal), openTab(stand, signal)])).toEqual(['tab 1', 'tab 2'])
    expect(detached).toHaveLength(2)
    expect(signals).toEqual([signal, signal])
  })

  it('waits for no tab of a browser that ended while it was asked for one', async () => {
    const { stand, signals } = browser()
    const stop = new AbortController()
    const opened = expect(openTab(stand, stop.signal)).rejects.toThrow('stopped')
    stop.abort(new Error('stopped'))
    await opened
    expect(signals).toEqual([])
  })

  it('fails when the browser opened no tab', async () => {
    await expect(openTab(browser(null).stand, new AbortController().signal)).rejects.toThrow('opened no tab')
  })
})

describe('untilEnded', () => {
  it('settles as the work does while the browser runs', async () => {
    const { signal } = new AbortController()
    expect(await untilEnded(Promise.resolve('done'), signal)).toBe('done')
    await expect(untilEnded(Promise.reject(new Error('failed')), signal)).rejects.toThrow('failed')
  })

  it('gives up on work that never settles once the browser is ended, also when it already was', async () => {
    const stop = new AbortController()
    const waiting = expect(untilEnded(new Promise(() => {}), stop.signal)).rejects.toThrow('stopped')
    stop.abort(new Error('stopped'))
    await waiting
    await expect(untilEnded(new Promise(() => {}), stop.signal)).rejects.toThrow('stopped')
  })
})
