/**
 * Native unary HTTP RPC caller for Æven's `/api/<namespace>/<method>` Typert gateway.
 */

import * as Crypto from 'expo-crypto'
import { APP_ORIGIN } from '../config'
import type { AuthManager } from './auth'

/** Error returned by a Host RPC endpoint. */
export class RpcError extends Error {
  readonly code: string
  readonly status?: number

  constructor(code: string, message: string, status?: number) {
    super(message)
    this.name = 'RpcError'
    this.code = code
    this.status = status
  }
}

interface ServerResponseEnvelope {
  readonly type: 'server-response'
  readonly rpcId: string
  readonly result:
    | { readonly ok: true; readonly value: unknown }
    | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } }
}

/**
 * Call one unary Typert RPC endpoint on the Æven Host.
 * @param auth - active auth manager supplying the bearer token.
 * @param endpoint - `<namespace>/<method>`, e.g. `session/list`.
 * @param args - wire arguments map (e.g. `{ request: ... }` or `{}`).
 * @param signal - optional abort signal.
 * @returns the decoded result value.
 */
export async function callRpc<T>(
  auth: AuthManager,
  endpoint: string,
  args: Record<string, unknown> = {},
  signal?: AbortSignal,
): Promise<T> {
  const rpcId = Crypto.randomUUID()
  const bearer = await auth.getBearer()
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  if (bearer !== null) headers.Authorization = `Bearer ${bearer}`

  const response = await fetch(`${APP_ORIGIN}/api/${endpoint}`, {
    method: 'POST',
    credentials: 'include',
    headers,
    body: JSON.stringify({
      type: 'client-request',
      rpcId,
      method: endpoint,
      payload: { args },
    }),
    ...signal === undefined ? {} : { signal },
  })

  if (!response.ok) {
    throw new RpcError('transport/http', `RPC ${endpoint} failed with HTTP ${String(response.status)}`, response.status)
  }

  const envelope = await response.json() as Partial<ServerResponseEnvelope>
  if (envelope.type !== 'server-response' || envelope.rpcId !== rpcId || envelope.result === undefined) {
    throw new RpcError('transport/invalid', `Invalid server-response envelope for ${endpoint}`)
  }
  if (!envelope.result.ok) {
    throw new RpcError(envelope.result.error.code, envelope.result.error.message)
  }
  return envelope.result.value as T
}
