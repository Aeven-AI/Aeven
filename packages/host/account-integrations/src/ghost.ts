/**
 * Ghost connector: one row per connected Ghost site, each served by its own `@aeven/ghost-mcp`
 * stdio process over the site's Admin API with the Admin API key of a custom integration the
 * site's owner created. Ghost has no OAuth for outside applications, so the key is the grant and
 * stays in this Host's credential provider.
 */

import { createHmac } from 'node:crypto'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { z } from 'zod'

/** An Admin API key as Ghost issues it: a 24-hex id, a colon, and a 64-hex secret; the server applies the same rule. */
const ADMIN_KEY = /^[a-f0-9]{24}:[a-f0-9]{64}$/
/** Hosts plain HTTP is accepted for, as for custom MCP servers: a Ghost running on this computer. */
const LOOPBACK = new Set(['localhost', '127.0.0.1', '[::1]'])

/**
 * Normalize the address Settings submits to the site's root: a bare host gains `https://`, and the
 * admin path (`/ghost/…`), query, fragment, and trailing slash are dropped, so the site's address,
 * its admin URL, and the integration's API URL all name the same site.
 * @param value - what the reader typed.
 * @returns the site's address without a trailing slash, or undefined when it is not an HTTPS address (HTTP on loopback).
 */
export function ghostSiteUrl(value: string): string | undefined {
  const trimmed = value.trim()
  let url: URL
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`)
  } catch {
    // Not an address at all; Settings asks for the site's address.
    return undefined
  }
  if (url.username !== '' || url.password !== '') return undefined
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK.has(url.hostname))) return undefined
  const path = url.pathname.replace(/\/ghost(?:\/.*)?$/, '').replace(/\/+$/, '')
  return `${url.origin}${path}`
}

/** The site and Admin API key Settings submits; the key is write-only. */
export const ghostRequestSchema = z.object({
  url: z.string().transform((value, context) => {
    const site = ghostSiteUrl(value)
    if (site === undefined) context.addIssue({ code: 'custom', message: 'enter the site\'s HTTPS address' })
    return site ?? ''
  }),
  adminApiKey: z.string().trim().toLowerCase().regex(ADMIN_KEY),
})

/**
 * Locate the server entry the connector spawns per site.
 * @param override - `ghostEntryPath` from configuration, when set.
 * @returns the built entry, or undefined when the package is absent on this host.
 */
export function resolveGhostEntry(override: string | undefined): string | undefined {
  if (override !== undefined) return override
  try {
    const manifest = createRequire(import.meta.url).resolve('@aeven/ghost-mcp/package.json')
    return join(dirname(manifest), 'dist', 'main.js')
  } catch {
    // An absent package means Ghost is unsupported on this host; Settings reports it as not configured.
    return undefined
  }
}

/**
 * Prove an Admin API key reaches the site's Admin API, and read the site's title for its row. Ghost
 * answers `/site/` without authentication, so the key is proven on the posts listing.
 * @param site - the site's address, from {@link ghostSiteUrl}.
 * @param adminKey - the integration's `<id>:<secret>` Admin API key.
 * @param apiVersion - the `Accept-Version` the server sends.
 * @param timeoutMs - the budget of each request.
 * @returns the site's title.
 * @throws when the site is not a Ghost site, refuses the key, or answers without a title.
 */
export async function verifyGhost(site: string, adminKey: string, apiVersion: string, timeoutMs: number): Promise<string> {
  const [id = '', secret = ''] = adminKey.split(':')
  const iat = Math.floor(Date.now() / 1000)
  const encode = (value: object): string => Buffer.from(JSON.stringify(value)).toString('base64url')
  const unsigned = `${encode({ alg: 'HS256', typ: 'JWT', kid: id })}.${encode({ iat, exp: iat + 300, aud: '/admin/' })}`
  const token = `${unsigned}.${createHmac('sha256', Buffer.from(secret, 'hex')).update(unsigned).digest('base64url')}`
  const read = (path: string): Promise<Response> => fetch(`${site}/ghost/api/admin/${path}`, {
    headers: { 'Authorization': `Ghost ${token}`, 'Accept-Version': apiVersion, 'Accept': 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
  })
  const posts = await read('posts/?limit=1&fields=id')
  if (!posts.ok) throw new Error(`Ghost Admin API access verification failed (HTTP ${posts.status})`)
  const answer = await read('site/')
  if (!answer.ok) throw new Error(`Ghost site read failed (HTTP ${answer.status})`)
  const body = await answer.json() as { site?: { title?: unknown } }
  const title = body.site?.title
  if (typeof title !== 'string' || title === '') throw new Error('Ghost Admin API returned no site')
  return title
}
