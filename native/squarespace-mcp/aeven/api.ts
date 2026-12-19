/**
 * Squarespace commerce API requests: one JSON call with the site's access token, and the sentence a
 * failed call becomes for the model.
 */

/** Every Squarespace commerce API lives on this host, so the token is never sent anywhere else. */
const API_BASE = 'https://api.squarespace.com'

/** Squarespace refuses a request that names no client. */
const USER_AGENT = 'Aeven-Connectors/1.0 (https://aeven.io)'

/** What one request answered; `body` is undefined when the answer carries no JSON. */
export interface ApiResponse {
  status: number
  body: unknown
}

/** One request as the transport sends it. */
export interface ApiInit {
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  headers: Record<string, string>
  body?: string | FormData
  signal: AbortSignal
}

/** Sends one request; tests replace it. */
export type ApiFetch = (url: string, init: ApiInit) => Promise<ApiResponse>

/** The default {@link ApiFetch}, over the runtime's fetch. */
export const defaultFetch: ApiFetch = async (url, init) => {
  const response = await fetch(url, { ...init, redirect: 'error' })
  const text = await response.text()
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    // A 204 and an HTML error page carry no JSON; the status says what happened.
    body = undefined
  }
  return { status: response.status, body }
}

/** One request to make, before authentication. */
export interface ApiRequest {
  method: ApiInit['method']
  /** Path below the API host, such as `/v2/commerce/products`. */
  path: string
  /** Query parameters; undefined and empty ones are left out, and a list is joined with commas. */
  query?: Record<string, string | number | boolean | readonly string[] | undefined>
  /** JSON body, or a multipart form. */
  body?: unknown
  /** Headers beyond the standard ones. */
  headers?: Record<string, string>
}

/**
 * Send one request with the site's token.
 * @param send - the transport.
 * @param accessToken - the site's access token.
 * @param timeoutMs - the network budget.
 * @param request - the request.
 * @returns the status and JSON body.
 */
export async function callApi(send: ApiFetch, accessToken: string, timeoutMs: number, request: ApiRequest): Promise<ApiResponse> {
  const url = new URL(request.path, API_BASE)
  for (const [key, value] of Object.entries(request.query ?? {})) {
    const text = value === undefined ? '' : Array.isArray(value) ? value.join(',') : String(value)
    if (text !== '') url.searchParams.set(key, text)
  }
  const form = request.body instanceof FormData ? request.body : undefined
  return send(url.href, {
    method: request.method,
    headers: {
      'Authorization': `Bearer ${accessToken}`,
      'User-Agent': USER_AGENT,
      'Accept': 'application/json',
      // A form names its own content type, with its boundary.
      ...request.body === undefined || form !== undefined ? {} : { 'Content-Type': 'application/json' },
      ...request.headers,
    },
    ...request.body === undefined ? {} : { body: form ?? JSON.stringify(request.body) },
    signal: AbortSignal.timeout(timeoutMs),
  })
}

/** The message and details of Squarespace's error body, when it has them. */
function errorText(body: unknown): string {
  if (typeof body !== 'object' || body === null) return ''
  const { message, details } = body as { message?: unknown; details?: unknown }
  const text = typeof message === 'string' ? message : ''
  return details === undefined || details === null || (Array.isArray(details) && details.length === 0) ? text : `${text} ${JSON.stringify(details)}`.trim()
}

/**
 * What a failed answer means for the model.
 * @param response - the answer.
 * @returns the sentence to report, or undefined when the request succeeded.
 */
export function apiFailure(response: ApiResponse): string | undefined {
  if (response.status < 400) return undefined
  const detail = errorText(response.body)
  const answer = `Squarespace answered HTTP ${response.status}${detail === '' ? '.' : `: ${detail}`}`
  switch (response.status) {
    case 401: return `${answer} The site's connection has ended; ask the user to connect Squarespace again in Settings.`
    case 402: return `${answer} The site's Squarespace subscription has expired, so its commerce data is out of reach until the user renews it.`
    case 403: return `${answer} The connection or the site's Squarespace plan does not allow this; connecting the site again in Settings grants every permission Æven uses.`
    case 429: return `${answer} Squarespace limits each site's requests; wait one minute before the next call.`
    default: return answer
  }
}
