/**
 * Ghost Admin API access for one site: the short-lived token Ghost requires and one request over it.
 *
 * Ghost authenticates an integration's Admin API key (`<id>:<secret>`) as a JSON Web Token the caller
 * signs itself, with HS256 over the hex-decoded secret, the key id as `kid`, the audience `/admin/`,
 * and a lifetime of at most five minutes. A fresh token is signed for every request, so none expires
 * in flight and the secret never leaves this process.
 */

import { createHmac } from 'node:crypto'

/** An Admin API key as Ghost issues it: a 24-hex id, a colon, and a 64-hex secret. */
export const ADMIN_KEY = /^[a-f0-9]{24}:[a-f0-9]{64}$/
/** Lifetime of one token, in seconds; Ghost refuses tokens that live longer than five minutes. */
const TOKEN_LIFETIME_S = 300

/**
 * Sign the token one Admin API request carries.
 * @param adminKey - the integration's `<id>:<secret>` Admin API key.
 * @param nowMs - the current time.
 * @returns the compact JWT for the `Authorization: Ghost <token>` header.
 */
export function adminToken(adminKey: string, nowMs: number): string {
  const [id = '', secret = ''] = adminKey.split(':')
  const iat = Math.floor(nowMs / 1000)
  const encode = (value: object): string => Buffer.from(JSON.stringify(value)).toString('base64url')
  const unsigned = `${encode({ alg: 'HS256', typ: 'JWT', kid: id })}.${encode({ iat, exp: iat + TOKEN_LIFETIME_S, aud: '/admin/' })}`
  return `${unsigned}.${createHmac('sha256', Buffer.from(secret, 'hex')).update(unsigned).digest('base64url')}`
}

/** What one Admin API call answered: its status and its parsed JSON body, absent for an empty or non-JSON answer. */
export interface AdminResponse {
  status: number
  body: unknown
}

/** One Admin API request as the transport receives it. */
export interface AdminRequest {
  method: 'GET' | 'POST' | 'PUT' | 'DELETE'
  headers: Record<string, string>
  /** JSON text, or the multipart form of an image upload, whose boundary the transport sets. */
  body?: string | FormData
  signal: AbortSignal
}

/** Sends one Admin API request. */
export type AdminFetch = (url: string, init: AdminRequest) => Promise<AdminResponse>

/** The default {@link AdminFetch}, over the runtime's fetch; a redirect fails rather than carrying the token to another host. */
export const defaultFetch: AdminFetch = async (url, init) => {
  const response = await fetch(url, { ...init, redirect: 'error' })
  const text = await response.text()
  let body: unknown
  try {
    body = text === '' ? undefined : JSON.parse(text)
  } catch {
    // A non-JSON answer (an HTML error page or a proxy's) carries no Admin API result; its status says what happened.
    body = undefined
  }
  return { status: response.status, body }
}

/**
 * The first error message of a Ghost error body, which Ghost writes as `{ errors: [{ message, context }] }`.
 * @param body - the parsed answer.
 * @returns the message with its context, or undefined when the body carries none.
 */
export function ghostError(body: unknown): string | undefined {
  const first = (body as { errors?: { message?: unknown; context?: unknown }[] } | undefined)?.errors?.[0]
  if (typeof first?.message !== 'string') return undefined
  return typeof first.context === 'string' && first.context !== '' ? `${first.message} ${first.context}` : first.message
}
