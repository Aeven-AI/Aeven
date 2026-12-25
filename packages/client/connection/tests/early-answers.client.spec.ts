/** A call takes the answer to a request the page sent before its client code had loaded. */
import { describe, expect, it, vi } from 'vitest'
import { createWebConnectionRpc, type EarlyAnswers, type RpcFetch } from '../src/client/rpc.ts'

/** A response envelope as the Host answers one request. */
const answer = (rpcId: string, value: string): Response =>
  Response.json({ type: 'server-response', rpcId, result: { ok: true, value } })

/** A transport that answers every request it is sent with `sent`, under the id it carried. */
function transport() {
  return vi.fn<RpcFetch>(async (_input, init) => {
    const { rpcId } = JSON.parse(init.body as string) as { rpcId: string }
    return answer(rpcId, 'sent')
  })
}

/** Early answers holding one response to `session/list` with the payload `{ args: {} }`. */
function early(response: Promise<Response>): EarlyAnswers {
  let held: { rpcId: string; response: Promise<Response> } | undefined = { rpcId: 'early-1', response }
  return {
    take(endpoint, payload) {
      if (endpoint !== 'session/list' || JSON.stringify(payload) !== '{"args":{}}') return undefined
      const taken = held
      held = undefined
      return taken
    },
  }
}

describe('early answers', () => {
  it('answers the call from the early request and sends nothing', async () => {
    const fetch = transport()
    const rpc = createWebConnectionRpc(fetch, undefined, early(Promise.resolve(answer('early-1', 'early'))))
    await expect(rpc.call('/api', 'session/list', { args: {} })).resolves.toEqual({ ok: true, value: 'early' })
    expect(fetch).not.toHaveBeenCalled()
  })

  it('sends a call the page did not send early, and the same call a second time', async () => {
    const fetch = transport()
    const rpc = createWebConnectionRpc(fetch, undefined, early(Promise.resolve(answer('early-1', 'early'))))
    await expect(rpc.call('/api', 'session/list', { args: { other: 1 } })).resolves.toEqual({ ok: true, value: 'sent' })
    await rpc.call('/api', 'session/list', { args: {} })
    await expect(rpc.call('/api', 'session/list', { args: {} })).resolves.toEqual({ ok: true, value: 'sent' })
    expect(fetch).toHaveBeenCalledTimes(2)
  })

  it.each([
    ['was refused', () => Promise.resolve(new Response(null, { status: 401 }))],
    ['failed', () => Promise.reject<Response>(new Error('offline'))],
    ['answered another id', () => Promise.resolve(answer('other', 'early'))],
    ['answered no envelope', () => Promise.resolve(new Response('<html>'))],
  ])('sends the call when the early request %s', async (_name, response) => {
    const fetch = transport()
    const rpc = createWebConnectionRpc(fetch, undefined, early(response()))
    await expect(rpc.call('/api', 'session/list', { args: {} })).resolves.toEqual({ ok: true, value: 'sent' })
    expect(fetch).toHaveBeenCalledTimes(1)
  })

  it('offers no early answer on another channel', async () => {
    const fetch = transport()
    const rpc = createWebConnectionRpc(fetch, undefined, early(Promise.resolve(answer('early-1', 'early'))))
    await expect(rpc.call('/other', 'session/list', { args: {} })).resolves.toEqual({ ok: true, value: 'sent' })
  })
})
