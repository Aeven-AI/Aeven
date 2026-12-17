/**
 * The service worker's notifications: each names the chat or the invitation it is about, and a click hands that to an
 * open window or opens its address in a new one.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

const INVITATION = 'a'.repeat(32)
const listeners = new Map<string, (event: never) => void>()
const showNotification = vi.fn(async (_title: string, _options: { tag?: string; data?: unknown }) => {})
const openWindow = vi.fn(async (_url: string) => null)
let windows: { focus: () => Promise<void>; postMessage: (message: unknown) => void }[] = []

beforeAll(async () => {
  vi.stubGlobal('location', { origin: 'https://chat.test' })
  vi.stubGlobal('clients', { matchAll: async () => windows, openWindow, claim: async () => {} })
  vi.stubGlobal('registration', { showNotification })
  vi.stubGlobal('addEventListener', (type: string, listener: (event: never) => void) => { listeners.set(type, listener) })
  await import('../src/sw.ts')
  vi.unstubAllGlobals()
  // The worker reads its scope again on each event.
  vi.stubGlobal('clients', { matchAll: async () => windows, openWindow, claim: async () => {} })
  vi.stubGlobal('registration', { showNotification })
})

afterEach(() => {
  windows = []
  vi.clearAllMocks()
})

/** Run one event through the worker and wait for the work it keeps the worker alive for. */
async function send(type: string, fields: object): Promise<void> {
  const work: Promise<unknown>[] = []
  listeners.get(type)?.({ ...fields, waitUntil: (promise: Promise<unknown>) => { work.push(promise) } } as never)
  await Promise.all(work)
}

describe('notifications in the browser', () => {
  it.each([
    [{ invitationId: INVITATION }, `/invite/${INVITATION}?review`],
    [{ sessionId: 'session-1' }, '/c/session-1'],
    [{}, '/'],
  ])('opens what %o names', async (target, address) => {
    await send('push', { data: { json: () => ({ title: 'Æven', body: 'Hello', ...target }) } })
    const [, options] = showNotification.mock.calls[0]!
    expect(options.tag).toBe(Object.values(target)[0])

    const notification = { data: options.data, close: vi.fn() }
    await send('notificationclick', { notification })
    expect(notification.close).toHaveBeenCalledOnce()
    expect(openWindow).toHaveBeenCalledWith(address)

    const open = { focus: vi.fn(async () => {}), postMessage: vi.fn() }
    windows = [open]
    openWindow.mockClear()
    await send('notificationclick', { notification })
    expect(open.focus).toHaveBeenCalledOnce()
    expect(openWindow).not.toHaveBeenCalled()
    if (address === '/') expect(open.postMessage).not.toHaveBeenCalled()
    else expect(open.postMessage).toHaveBeenCalledWith(expect.objectContaining({ type: 'aeven-push/open', ...target }))
  })
})
