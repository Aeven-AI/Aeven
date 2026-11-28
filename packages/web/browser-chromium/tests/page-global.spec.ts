// The Host states its Chromium in the served page, which is how the sidebar browser learns whether to call it.

import { Context } from '@deepseek-ai/cordis'
import type { IndexInjection } from '@aeven/host-webserver'
import { afterEach, describe, expect, it } from 'vitest'
import BrowserChromium, { HOST_CHROMIUM_PAGE_GLOBAL } from '../src/index.ts'

/** A port nothing answers on, so no test reaches a real browser. */
const CLOSED_PORT = 1

let ctx: Context | undefined

afterEach(async () => {
  await ctx?.fiber.dispose()
  ctx = undefined
})

/**
 * Mount the plugin with an executable path that names no file; launching stays off.
 * @param executablePath - the configured executable, whose file name decides the reported browser.
 * @returns the mounted plugin's fiber.
 */
async function mount(executablePath: string): Promise<ReturnType<Context['plugin']>> {
  ctx = new Context()
  const fiber = ctx.plugin(BrowserChromium, { port: CLOSED_PORT, executablePath, mcpServerName: '', launchOnStart: false })
  await fiber.await()
  return fiber
}

/**
 * The rows the Host's index renderer would write into the page.
 * @param context - the Host context.
 * @returns the injected rows.
 */
function indexRows(context: Context): IndexInjection[] {
  const rows: IndexInjection[] = []
  context.emit('webserver/index-inject', rows)
  return rows
}

describe('browser-chromium page global', () => {
  it('names the resolved browser in the served page', async () => {
    await mount('/nonexistent/Google Chrome.app/Contents/MacOS/Google Chrome')
    expect(indexRows(ctx!)).toContainEqual({ kind: 'global', name: HOST_CHROMIUM_PAGE_GLOBAL, value: { name: 'Chrome' } })
  })

  it('states a Chromium without a name when the executable is no known browser', async () => {
    await mount('/nonexistent/aeven-chrome')
    expect(indexRows(ctx!)).toContainEqual({ kind: 'global', name: HOST_CHROMIUM_PAGE_GLOBAL, value: {} })
  })

  it('stops writing the global once the plugin is disposed', async () => {
    const fiber = await mount('/nonexistent/aeven-chrome')
    await fiber.dispose()
    expect(indexRows(ctx!).some(row => row.kind === 'global' && row.name === HOST_CHROMIUM_PAGE_GLOBAL)).toBe(false)
  })
})
