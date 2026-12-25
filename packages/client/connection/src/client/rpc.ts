/** Browser caller for generic Connection unary RPC channels. */

import {
  RpcId,
  type ClientRequest,
  type RpcId as RpcIdType,
} from '../rpc.ts'
import type { ClientConnectionRpc, ConnectionRpcResult } from '../rpc.ts'
import { randomUuid } from './random-uuid.ts'

const INTERNAL_BASE = 'http://avn.internal'
const CHANNEL_PATTERN = /^\/[A-Za-z0-9._~-]+$/
const ENDPOINT_SEGMENT_PATTERN = /^[A-Za-z0-9_$.-]+$/

/** An RPC POST answered with a non-2xx HTTP status instead of a Connection response envelope. */
export class RpcTransportError extends Error {
  /**
   * @param channel - the RPC channel.
   * @param endpoint - the endpoint posted to.
   * @param status - the HTTP status that answered.
   */
  constructor(channel: string, endpoint: string, readonly status: number) {
    super(`transport failure for ${channel}/${endpoint}: HTTP ${status}`)
    this.name = 'RpcTransportError'
  }
}

/** Transport this caller posts through; same signature as the global `fetch`. */
export type RpcFetch = (input: URL, init: RequestInit) => Promise<Response>

/** Worker-local opener for decoded Gateway Remote streams. */
export type RpcStreamOpen = (
  endpoint: string,
  payload: unknown,
  signal: AbortSignal,
) => AsyncIterable<unknown>

/** The channel whose requests a page may send before its client code has loaded. */
const EARLY_CHANNEL = '/api'

/**
 * Answers to requests a page sent before its client code had loaded. The authority that owns the page's session
 * provides them, so an answer is only ever one the page's own account was given.
 */
export interface EarlyAnswers {
  /**
   * Take the answer to a request the page already sent.
   * @param endpoint - the endpoint of the call being made.
   * @param payload - its payload.
   * @returns the id the request was sent under and its response, or undefined when the call is to be sent now.
   */
  take(endpoint: string, payload: unknown): { readonly rpcId: string; readonly response: Promise<Response> } | undefined
}

/**
 * Read an answer taken from {@link EarlyAnswers}.
 * @param early - the id the request was sent under, and its response.
 * @returns the call's result, or undefined when the request failed, was refused, or answered another id.
 */
function earlyResult(early: NonNullable<ReturnType<EarlyAnswers['take']>>): Promise<ConnectionRpcResult<unknown> | undefined> {
  return early.response
    .then(async (response) => {
      if (!response.ok) return undefined
      const full = parseConnectionResponse(await response.json())
      return full.rpcId === early.rpcId ? full.result : undefined
    })
    // Any failure of the early request leaves the call to be sent now, where the transport reports it.
    .catch(() => undefined)
}

/**
 * Create the browser-backed generic RPC caller.
 * @param doFetch - transport override; defaults to the page's global fetch.
 * @param openStream - optional worker-local Gateway stream carrier.
 * @param early - answers to requests the page sent before this caller existed.
 * @returns caller that owns request correlation and response-envelope validation.
 */
export function createWebConnectionRpc(
  doFetch?: RpcFetch,
  openStream?: RpcStreamOpen,
  early?: EarlyAnswers,
): ClientConnectionRpc {
  const send: RpcFetch = doFetch ?? ((input, init) => globalThis.fetch(input, init))
  return {
    async call(channel, endpoint, payload, signal) {
      assertTarget(channel, endpoint)
      const taken = channel === EARLY_CHANNEL ? early?.take(endpoint, payload) : undefined
      if (taken !== undefined) {
        const result = await earlyResult(taken)
        if (result !== undefined) return result
      }
      const rpcId = RpcId(randomUuid())
      const message: ClientRequest = {
        type: 'client-request',
        rpcId,
        method: endpoint,
        payload,
      }
      const response = await send(
        new URL(`${channel}/${endpoint}`, resolveBase()),
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(message),
          ...signal === undefined ? {} : { signal },
        },
      )
      if (!response.ok) throw new RpcTransportError(channel, endpoint, response.status)
      const full = parseConnectionResponse(await response.json())
      if (full.rpcId !== rpcId) {
        throw new Error(`rpcId mismatch for ${endpoint}: sent ${rpcId}, got ${full.rpcId}`)
      }
      return full.result
    },
    ...openStream === undefined ? {} : {
      open(channel, endpoint, payload, signal) {
        assertTarget(channel, endpoint)
        if (channel !== '/api') {
          throw new Error(`connection: worker-local streams require the /api channel, got ${JSON.stringify(channel)}`)
        }
        return openStream(endpoint, payload, signal)
      },
    },
  }
}

function parseConnectionResponse(value: unknown): {
  readonly rpcId: RpcIdType
  readonly result: ConnectionRpcResult<unknown>
} {
  if (!isRecord(value) || value.type !== 'server-response' || typeof value.rpcId !== 'string') {
    throw new TypeError('connection: invalid server-response envelope')
  }
  const result = value.result
  if (!isRecord(result)) throw new TypeError('connection: invalid server-response result')
  if (result.ok === true) {
    return {
      rpcId: RpcId(value.rpcId),
      result: { ok: true, value: result.value },
    }
  }
  if (result.ok !== false || !isRecord(result.error)) {
    throw new TypeError('connection: invalid server-response result')
  }
  const error = result.error
  if (typeof error.code !== 'string' || typeof error.message !== 'string' || !isRecord(error.details)) {
    throw new TypeError('connection: invalid server-response failure')
  }
  return {
    rpcId: RpcId(value.rpcId),
    result: {
      ok: false,
      error: { code: error.code, message: error.message, details: error.details },
    },
  }
}

function isRecord(value: unknown): value is Record<PropertyKey, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function resolveBase(): string {
  const location = (globalThis as { location?: { origin?: string } }).location
  return location?.origin !== undefined && location.origin !== 'null' ? location.origin : INTERNAL_BASE
}

function assertTarget(channel: string, endpoint: string): void {
  const segments = endpoint.split('/')
  if (!CHANNEL_PATTERN.test(channel)
    || segments.some(segment =>
      segment === '' || segment === '.' || segment === '..' || !ENDPOINT_SEGMENT_PATTERN.test(segment))) {
    throw new Error(`connection: invalid RPC target ${JSON.stringify(`${channel}/${endpoint}`)}`)
  }
}
