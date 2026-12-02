/** @vitest-environment jsdom */
/**
 * What the page tells Aeven Web's service worker: the signed-in account when the reader is restored, a sign-out when
 * the reader signs out, and nothing when a page only finds nobody signed in, so a reload during an outage or a Host
 * restart does not cost the browser its kept files.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { publishReader } from '../src/client/auth/services/reader.ts'
import { session } from '../src/client/auth/services/session.ts'
import { signOut } from '../src/client/auth/services/api.ts'

const messages: unknown[] = []
const worker = { postMessage: (message: unknown) => { messages.push(message) } }

beforeEach(() => {
  messages.length = 0
  Object.defineProperty(navigator, 'serviceWorker', {
    configurable: true,
    value: { getRegistration: async () => ({ active: worker }) },
  })
})

afterEach(() => {
  Reflect.deleteProperty(navigator, 'serviceWorker')
  session.reset()
  vi.unstubAllGlobals()
})

/** Let the registration lookup settle. */
const settled = async (): Promise<void> => { await new Promise(resolve => setTimeout(resolve, 0)) }

describe('the service worker\'s account', () => {
  it('names the signed-in account when the reader is published', async () => {
    session.adoptProfile({ userId: 'u1' })
    publishReader()
    await settled()
    expect(messages).toEqual([{ type: 'aeven-file-cache/account', account: 'u1' }])
  })

  it('tells nothing when a page only finds nobody signed in', async () => {
    session.reset()
    publishReader()
    await settled()
    expect(messages).toEqual([])
  })

  it('tells a sign-out, whatever the API answered', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 500 })))
    await signOut().catch(() => undefined)
    await settled()
    expect(messages).toEqual([{ type: 'aeven-file-cache/account', account: null }])
  })
})
