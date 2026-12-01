// A web page calls the Host's Chromium only when the Host stated one in the page; Aeven Web's Host states none.

import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { apply } from '../src/client/index.ts'

type Launcher = (sessionId: string) => void

let ctx: Context | undefined

afterEach(async () => {
  await ctx?.fiber.dispose()
  ctx = undefined
  delete (globalThis as { __AVN_HOST_CHROMIUM__?: unknown }).__AVN_HOST_CHROMIUM__
  vi.restoreAllMocks()
})

/**
 * Boot the pane plugin in a web page beside a fake Host remote, and press the sidebar's Browser launcher.
 * @returns the fake Host Chromium's calls.
 */
async function pressLauncher(): Promise<{ readonly describe: ReturnType<typeof vi.fn>; readonly open: ReturnType<typeof vi.fn> }> {
  ctx = new Context()
  const noop = (): (() => void) => () => undefined
  ctx.provide('slots', { inject: vi.fn(), register: vi.fn(noop) })
  ctx.provide('locale', { register: vi.fn(noop), bind: () => (key: string) => key })
  ctx.provide('settingsScope', {})
  const chromium = { describe: vi.fn(), open: vi.fn(() => Promise.resolve({ ok: true, value: { browserUrl: 'http://127.0.0.1:1' } })) }
  ctx.provide('remote', { browserChromium: chromium, $on: vi.fn(noop) })
  ctx.provide('remote.browserChromium', chromium)
  let launcher: Launcher | undefined
  ctx.provide('sidebarContent', { registerLauncher: (_kind: string, open: Launcher) => { launcher = open; return () => undefined } })
  await ctx.plugin({ name: 'ui-sidebar-browser', inject: ['slots', 'locale', 'settingsScope'], apply }).await()
  expect(launcher).toBeDefined()
  launcher!('session-1')
  await new Promise(resolve => setTimeout(resolve, 0))
  return chromium
}

describe('the sidebar browser and the Host Chromium', () => {
  it('sends no Chromium call to a Host whose page states no Chromium', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const chromium = await pressLauncher()
    expect(chromium.open).not.toHaveBeenCalled()
    expect(chromium.describe).not.toHaveBeenCalled()
    expect(console.error).not.toHaveBeenCalled()
  })

  it('opens the Host Chromium without naming the session when the page states one', async () => {
    // A session followed as a copy of another device's conversation refuses to load on the Host, so naming it
    // would fail the open in every such conversation.
    (globalThis as { __AVN_HOST_CHROMIUM__?: unknown }).__AVN_HOST_CHROMIUM__ = { name: 'Chrome' }
    const chromium = await pressLauncher()
    expect(chromium.open).toHaveBeenCalledWith('')
  })
})
