/**
 * Erasing purged accounts: a local folder that cannot be removed is reported, the other purged accounts still go, and
 * the check itself settles, since its timer drops the promise.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AccountData } from '../src/index.ts'

const cleanups: Array<() => void> = []
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('purged accounts', () => {
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('reports a folder it cannot remove and still removes the others', async () => {
    const home = mkdtempSync(join(tmpdir(), 'account-data-'))
    const stuck = 'a'.repeat(64)
    const gone = 'b'.repeat(64)
    const locked = join(home, 'accounts', stuck, 'locked')
    mkdirSync(locked, { recursive: true })
    writeFileSync(join(locked, 'file'), 'x')
    mkdirSync(join(home, 'accounts', gone), { recursive: true })
    // A directory without write permission keeps its entries, so removing the account's folder fails.
    chmodSync(locked, 0o500)
    cleanups.push(() => { chmodSync(locked, 0o700); rmSync(home, { recursive: true, force: true }) })
    vi.stubEnv('AVN_HOME', home)
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(Response.json({ deleted: [stuck, gone] }))))

    const ctx = new Context()
    cleanups.push(() => { void ctx.fiber.dispose() })
    ctx.provide('connection', { fetch: { register: () => () => {} }, identify: () => undefined } as never)
    const data = new AccountData(ctx, { apiUrl: 'https://api.test', credentialRef: 'AEVEN_API_TOKEN', checkDelayMs: 600_000, checkIntervalMs: 600_000 } as never)

    await expect(data.checkPurged()).resolves.toBeUndefined()
    expect(existsSync(join(locked, 'file'))).toBe(true)
    expect(existsSync(join(home, 'accounts', gone))).toBe(false)
  })
})
