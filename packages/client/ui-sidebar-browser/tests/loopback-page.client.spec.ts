// Which browser a web page gives the agent. On Aeven Web the reader's own browser, reached through the Aeven
// extension, is the session's browser: the page drives it and asks for the extension when it is missing. A page served
// from this machine cannot reach the Web Store extension, which refuses local pages, so on a Host with its own Chromium
// it leaves the agent's browser to the desktop app's pane and the Host instead of asking the reader to add an extension
// that could not answer; a development install, which trusts local pages, is still driven.

import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AEVEN_EXTENSION_IDS, type ExtensionPort } from '../src/client/extension-page.ts'
import { apply } from '../src/client/index.ts'

type AutomationListener = (this: unknown, request: { [key: string]: unknown }, next: () => Promise<unknown>) => unknown
type Overlay = { readonly id: string; readonly inject?: () => { readonly hooks?: { readonly prompt?: { getSnapshot(): unknown } } } }

/** The page under test. */
interface PageSetup {
  /** The address the page was served from. */
  readonly hostname: string
  /** Whether the Host that served the page states its own Chromium, as a desktop Host does and Aeven Web's does not. */
  readonly hostChromium: boolean
  /** Whether an Aeven extension in the page's browser connects to it. */
  readonly extension: boolean
  /** The browser the page runs in; Brave can run the extension, Firefox cannot. */
  readonly browser?: 'brave' | 'firefox'
}

/** What the page did with one request. */
interface Outcome {
  /** Whether the page passed the request on to the session's other Clients and the Host. */
  readonly passedOn: boolean
  /** The extension install prompt's state while the request was pending. */
  readonly prompt: unknown
  /** The requests the page sent to the extension. */
  readonly sentToExtension: readonly string[]
  /** The page's own answer, when it answered without waiting on the reader. */
  readonly answer: unknown
}

let ctx: Context | undefined
let session = 0

afterEach(async () => {
  await ctx?.fiber.dispose()
  ctx = undefined
  delete (globalThis as { __AVN_HOST_CHROMIUM__?: unknown }).__AVN_HOST_CHROMIUM__
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/**
 * A port to a fake extension install: it greets, then answers the requests a navigation sends and records them.
 * @param sent - receives each request method.
 * @returns the port.
 */
function extensionPort(sent: string[]): ExtensionPort {
  const listeners: Array<(message: unknown) => void> = []
  const emit = (message: unknown): void => { for (const listener of listeners) listener(message) }
  const answers: { [method: string]: unknown } = {
    'info': { instance: 'brave1', browser: 'Brave', version: '1', protocol: 3 },
    'tabs.create': { tabId: 41 },
    'tabs.list': [{ tabId: 41, url: 'https://www.booking.com/', title: 'Booking.com' }],
  }
  queueMicrotask(() => { emit({ event: 'hello', instance: 'brave1', browser: 'Brave' }) })
  return {
    postMessage(message) {
      const request = message as { id: number; method: string }
      sent.push(request.method)
      queueMicrotask(() => { emit({ id: request.id, result: answers[request.method] ?? {} }) })
    },
    disconnect() {},
    onMessage: { addListener(callback) { listeners.push(callback) } },
    onDisconnect: { addListener() {} },
  }
}

/** A port to an extension id nothing is installed under: Chrome disconnects it at once. */
function refusedPort(): ExtensionPort {
  const listeners: Array<() => void> = []
  queueMicrotask(() => { for (const listener of listeners) listener() })
  return {
    postMessage() {},
    disconnect() {},
    onMessage: { addListener() {} },
    onDisconnect: { addListener(callback) { listeners.push(callback) } },
  }
}

/**
 * Boot the pane plugin in a web page and send it one of the agent's browser requests.
 * @param setup - where the page was served from, by which Host, and in which browser.
 * @param operation - the `browser/automation` operation.
 * @returns what the page did with it.
 */
async function request(setup: PageSetup, operation: 'navigate' | 'status'): Promise<Outcome> {
  const brands = setup.browser === 'firefox' ? undefined : { brands: [{ brand: 'Chromium' }, { brand: 'Brave' }], mobile: false }
  vi.stubGlobal('location', { hostname: setup.hostname })
  vi.stubGlobal('navigator', { userAgentData: brands })
  const sentToExtension: string[] = []
  if (setup.extension) {
    const connect = (id: string): ExtensionPort => id === AEVEN_EXTENSION_IDS[0] ? extensionPort(sentToExtension) : refusedPort()
    vi.stubGlobal('chrome', { runtime: { connect } })
  }
  if (setup.hostChromium) (globalThis as { __AVN_HOST_CHROMIUM__?: unknown }).__AVN_HOST_CHROMIUM__ = { name: 'Chrome' }
  // The selected extension tab is remembered per session across plugin instances, so each request gets its own.
  const sessionId = `session-${++session}`
  ctx = new Context()
  const noop = (): (() => void) => () => undefined
  const overlays: Overlay[] = []
  ctx.provide('slots', {
    inject: (_name: string, register: () => void) => { register() },
    register: (entry: Overlay) => { overlays.push(entry); return () => undefined },
  })
  ctx.provide('locale', { register: vi.fn(noop), bind: () => (key: string) => key })
  ctx.provide('settingsScope', {})
  let automation: AutomationListener | undefined
  const $on = (name: string, listener: AutomationListener): (() => void) => {
    if (name === 'browser/automation') automation = listener
    return () => undefined
  }
  ctx.provide('remote', { $on })
  ctx.provide('sessions', { scopeOf: () => sessionId, scope: () => undefined })
  await ctx.plugin({ name: 'ui-sidebar-browser', inject: ['slots', 'locale', 'settingsScope'], apply }).await()
  expect(automation).toBeDefined()
  const next = vi.fn(() => Promise.resolve({ passed: true }))
  const controller = new AbortController()
  const input = operation === 'navigate' ? { url: 'https://www.booking.com/' } : {}
  const pending = Promise.resolve(automation!.call({}, { operation, input, signal: controller.signal, timeoutMs: 60_000 }, next))
  let answer: unknown
  // A request waiting on the install prompt stays pending; one the page answers settles at once.
  await Promise.race([pending.then((value) => { answer = value }, () => undefined), new Promise(resolve => setTimeout(resolve, 50))])
  const prompt = overlays.find(entry => entry.id === 'browser-extension-prompt')?.inject?.().hooks?.prompt?.getSnapshot()
  controller.abort()
  await pending.catch(() => undefined)
  const passedOn = next.mock.calls.length > 0
  return { passedOn, prompt, sentToExtension, answer: passedOn ? undefined : answer }
}

describe('Aeven Web drives the reader\'s browser through the extension', () => {
  it('opens the agent\'s navigation in a tab of the connected extension', async () => {
    const outcome = await request({ hostname: 'chat.aeven.io', hostChromium: false, extension: true }, 'navigate')
    expect(outcome.passedOn).toBe(false)
    expect(outcome.sentToExtension).toContain('tabs.create')
    expect(outcome.answer).toMatchObject({ ok: true, url: 'https://www.booking.com/', title: 'Booking.com' })
    expect(outcome.prompt).toEqual({ kind: 'closed' })
  })

  it('keeps driving the connected extension when the Host that served the page also runs a Chromium', async () => {
    const outcome = await request({ hostname: 'chat.aeven.io', hostChromium: true, extension: true }, 'navigate')
    expect(outcome.passedOn).toBe(false)
    expect(outcome.sentToExtension).toContain('tabs.create')
  })

  it('asks the reader to add the extension when it is missing', async () => {
    const outcome = await request({ hostname: 'chat.aeven.io', hostChromium: false, extension: false }, 'navigate')
    expect(outcome.passedOn).toBe(false)
    expect(outcome.prompt).toMatchObject({ kind: 'install', waiting: true })
  })

  it('answers that a navigation opens in the reader\'s browser', async () => {
    const outcome = await request({ hostname: 'chat.aeven.io', hostChromium: false, extension: false }, 'status')
    expect(outcome.passedOn).toBe(false)
    expect(outcome.answer).toEqual({ open: false, openable: true, opensIn: 'user-browser', surface: 'user-browser' })
  })
})

describe('a desktop Host\'s own page leaves the agent\'s browser to the desktop app', () => {
  it('passes a navigation on from localhost without asking for the extension', async () => {
    const outcome = await request({ hostname: 'localhost', hostChromium: true, extension: false }, 'navigate')
    expect(outcome.passedOn).toBe(true)
    expect(outcome.prompt).toEqual({ kind: 'closed' })
  })

  it('passes the status on from 127.0.0.1, so the desktop pane or the Host\'s Chromium reports the browser', async () => {
    const outcome = await request({ hostname: '127.0.0.1', hostChromium: true, extension: false }, 'status')
    expect(outcome.passedOn).toBe(true)
  })

  it('drives a development install of the extension, which trusts local pages', async () => {
    const outcome = await request({ hostname: 'localhost', hostChromium: true, extension: true }, 'navigate')
    expect(outcome.passedOn).toBe(false)
    expect(outcome.sentToExtension).toContain('tabs.create')
  })

  it('still answers itself on a local Host without a Chromium, where no other browser exists', async () => {
    const outcome = await request({ hostname: 'localhost', hostChromium: false, extension: false }, 'navigate')
    expect(outcome.passedOn).toBe(false)
    expect(outcome.prompt).toMatchObject({ kind: 'install', waiting: true })
  })

  it('passes a navigation on from a browser that cannot run the extension, as before', async () => {
    const outcome = await request({ hostname: 'chat.aeven.io', hostChromium: true, extension: false, browser: 'firefox' }, 'navigate')
    expect(outcome.passedOn).toBe(true)
  })
})
