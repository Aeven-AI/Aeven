/**
 * Squarespace connector: one connected site, served by an `@aeven/squarespace-mcp` stdio process
 * over Squarespace's commerce APIs with a short-lived token the Aeven API issues.
 */

import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import type { SquarespaceConnectorSettings } from './types.ts'

/** The site a token belongs to, as `/1.0/authorization/website` returns it. */
const websiteSchema = z.object({ id: z.string().min(1), title: z.string(), url: z.url({ protocol: /^https?$/ }) })

/**
 * Locate the server entry the connector spawns for the site.
 * @param override - `squarespaceEntryPath` from configuration, when set.
 * @returns the built entry, or undefined when the package is absent on this host.
 */
export function resolveSquarespaceEntry(override: string | undefined): string | undefined {
  if (override !== undefined) return override
  try {
    const manifest = createRequire(import.meta.url).resolve('@aeven/squarespace-mcp/package.json')
    return join(dirname(manifest), 'dist', 'main.js')
  } catch {
    // An absent package means Squarespace is unsupported on this host; Settings reports it as not configured.
    return undefined
  }
}

/**
 * Prove a fresh grant reaches Squarespace, and read the site the user picked on its consent page.
 * @param token - the access token the Aeven API issued.
 * @param timeoutMs - the request budget.
 * @returns the site's id, title, and address.
 * @throws when Squarespace refuses the token or answers without a site.
 */
export async function verifySquarespace(token: string, timeoutMs: number): Promise<SquarespaceConnectorSettings> {
  const response = await fetch('https://api.squarespace.com/1.0/authorization/website', {
    // Squarespace refuses a request that names no client.
    headers: { 'Authorization': `Bearer ${token}`, 'Accept': 'application/json', 'User-Agent': 'Aeven-Connectors/1.0 (https://aeven.io)' },
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
  })
  if (!response.ok) throw new Error(`Squarespace access verification failed (HTTP ${response.status})`)
  const site = websiteSchema.safeParse(await response.json())
  if (!site.success) throw new Error('Squarespace returned no site')
  const { id, title, url } = site.data
  // A site may have no title yet; its address then names it.
  return { siteId: id, title: title.trim() === '' ? new URL(url).host : title, url }
}
