/**
 * The Squarespace descriptor: what the site behind a fresh grant is called, and which answers end the consent.
 */

import { afterEach, describe, expect, it, vi } from 'vitest'
import { verifySquarespace } from '../src/squarespace.ts'

afterEach(() => { vi.unstubAllGlobals() })

/** Answer the verification request and return the mock that saw it. */
function answer(body: unknown, status = 200): ReturnType<typeof vi.fn> {
  const fetch = vi.fn(async () => new Response(JSON.stringify(body), { status }))
  vi.stubGlobal('fetch', fetch)
  return fetch
}

describe('Squarespace site verification', () => {
  it('names the site by its title, or by its address when it has none', async () => {
    const fetch = answer({ id: 'w1', title: 'Mugs', url: 'https://mugs.example.com' })
    expect(await verifySquarespace('token', 1_000)).toEqual({ siteId: 'w1', title: 'Mugs', url: 'https://mugs.example.com' })
    expect(fetch.mock.calls[0]).toMatchObject(['https://api.squarespace.com/1.0/authorization/website', { headers: { 'Authorization': 'Bearer token', 'User-Agent': expect.stringMatching(/./) as string } }])
    answer({ id: 'w1', title: ' ', url: 'https://mugs.squarespace.com' })
    expect((await verifySquarespace('token', 1_000)).title).toBe('mugs.squarespace.com')
  })

  it('fails on a refused token and on an answer without a site', async () => {
    answer({}, 401)
    await expect(verifySquarespace('token', 1_000)).rejects.toThrow(/HTTP 401/)
    answer({ title: 'Mugs' })
    await expect(verifySquarespace('token', 1_000)).rejects.toThrow(/no site/)
  })
})
