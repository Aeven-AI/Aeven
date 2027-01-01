/**
 * The service worker's file answers, run through its own fetch listener: each file is fetched from the Host once,
 * however many requests the worker has answered since it started.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

const ORIGIN = 'https://chat.test'
const listeners = new Map<string, (event: never) => void>()
const stores = new Map<string, Map<string, Response>>()
const host = vi.fn(async (_request: Request) =>
  new Response('picture', { headers: { 'Cache-Control': 'private, max-age=31536000, immutable' } }))

const keyOf = (key: string | Request): string => typeof key === 'string' ? key : key.url
const caches = {
  open: async (name: string) => {
    const store = stores.get(name) ?? new Map<string, Response>()
    stores.set(name, store)
    return {
      match: async (key: string | Request) => store.get(keyOf(key))?.clone(),
      put: async (key: string | Request, response: Response) => { store.set(keyOf(key), response) },
      delete: async (key: string | Request) => store.delete(keyOf(key)),
    }
  },
  keys: async () => [...stores.keys()],
  delete: async (name: string) => stores.delete(name),
}

/** An event as a browser runs it: `waitUntil` throws once the dispatch and everything it waited for are over. */
class WorkerEvent {
  private dispatching = true
  private open = 0
  private readonly work: Promise<unknown>[] = []
  answer: Promise<Response> | undefined

  constructor(readonly fields: object) {}

  waitUntil(promise: Promise<unknown>): void {
    if (!this.dispatching && this.open === 0) throw new DOMException('The event is over.', 'InvalidStateError')
    this.open++
    this.work.push(promise.finally(() => { this.open-- }))
  }

  async run(type: string): Promise<void> {
    listeners.get(type)?.({
      ...this.fields,
      waitUntil: (promise: Promise<unknown>) => { this.waitUntil(promise) },
      respondWith: (answer: Promise<Response>) => { this.answer = answer; this.waitUntil(answer) },
    } as never)
    this.dispatching = false
    for (let done = 0; done < this.work.length; done++) await this.work[done]
  }
}

/** Ask the worker for one address and wait for everything its event waits for. */
async function read(address: string): Promise<string> {
  const event = new WorkerEvent({ request: new Request(address), clientId: 'page', resultingClientId: '' })
  const ran = event.run('fetch')
  const body = await (await event.answer!).text()
  await ran
  return body
}

const picture = (path: string): string => `${ORIGIN}/api/artifact-preview?sessionId=s1&id=v1&path=${path}`

beforeAll(async () => {
  vi.stubGlobal('location', { origin: ORIGIN })
  vi.stubGlobal('caches', caches)
  vi.stubGlobal('fetch', host)
  vi.stubGlobal('addEventListener', (type: string, listener: (event: never) => void) => { listeners.set(type, listener) })
  await import('../src/sw.ts')
  await new WorkerEvent({ data: { type: 'aeven-file-cache/account', account: 'reader' } }).run('message')
})

afterEach(() => { host.mockClear() })

describe('files the service worker answers', () => {
  it('fetches every new file once, and a kept one not at all', async () => {
    for (const path of ['first.md', 'second.md', 'third.md']) expect(await read(picture(path))).toBe('picture')
    expect(host.mock.calls.map(([request]) => new URL(request.url).searchParams.get('path'))).toEqual(['first.md', 'second.md', 'third.md'])
    expect(await read(picture('second.md'))).toBe('picture')
    expect(host).toHaveBeenCalledTimes(3)
  })
})
