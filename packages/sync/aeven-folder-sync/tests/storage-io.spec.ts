/**
 * Managing storage reads an account's folder and trash once per operation, and sizes folders with several reads in
 * flight, never more than `storage.readConcurrency`.
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'

const io = vi.hoisted(() => ({ listed: new Map<string, number>(), active: 0, peak: 0, slow: false }))
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>()
  return {
    ...fs,
    readdir: ((path: string, options?: unknown) => {
      if ((options as { withFileTypes?: boolean } | undefined)?.withFileTypes === true) {
        io.listed.set(String(path), (io.listed.get(String(path)) ?? 0) + 1)
      }
      return fs.readdir(path, options as never)
    }) as typeof fs.readdir,
    lstat: (async (path: string) => {
      io.active += 1
      io.peak = Math.max(io.peak, io.active)
      try {
        if (io.slow) await new Promise(resolve => setTimeout(resolve, 2))
        return await fs.lstat(path)
      } finally {
        io.active -= 1
      }
    }) as typeof fs.lstat,
  }
})

const { default: AevenFolder } = await import('../src/index.ts')

const OWNER = 'account-1'
const contexts: Context[] = []
const dirs: string[] = []
afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
  io.listed.clear()
  io.peak = 0
  io.slow = false
})

/** The service managing storage for one account whose folder holds two caches of a few files each. */
async function mount(readConcurrency: number) {
  const root = await mkdtemp(join(tmpdir(), 'avn-storage-io-'))
  dirs.push(root)
  const folder = join(root, 'accounts', OWNER)
  for (const project of ['one', 'two']) {
    await mkdir(join(folder, project, '.cache'), { recursive: true })
    for (let index = 0; index < 6; index += 1) await writeFile(join(folder, project, '.cache', `f${String(index)}`), 'x')
  }
  const ctx = new Context()
  contexts.push(ctx)
  ctx.provide('sync', { status: () => ({ state: 'idle' }), openDocument: () => Promise.reject(new Error('offline')) })
  ctx.provide('sessionPersistence', { listSnapshots: () => Promise.resolve([]), inspect: () => Promise.resolve({ events: [] }) })
  await ctx.plugin(AevenFolder, AevenFolder.Config({
    path: join(root, 'accounts'),
    perAccount: true,
    legacyChats: join(root, 'legacy'),
    storage: {
      trashPath: join(root, 'trash'), versionFolders: [], packageFolders: ['.cache'], trashDays: 30, sweepMs: 21_600_000, readConcurrency,
    },
  }))
  const service = ctx.get('aevenFolder') as InstanceType<typeof AevenFolder>
  return { service, folder, trash: join(root, 'trash', OWNER) }
}

describe('storage management', () => {
  it('lists the account folder and its trash once for a move to the trash and for a deletion', async () => {
    const { service, folder, trash } = await mount(4)
    io.listed.clear()
    const moved = await service.trashFolders(OWNER, ['one/.cache'])
    expect(moved.items.map(item => item.id)).toEqual(['two/.cache'])
    expect(moved.trash.map(item => item.path)).toEqual(['one/.cache'])
    expect(io.listed.get(folder)).toBe(1)
    expect(io.listed.get(trash)).toBe(1)

    io.listed.clear()
    const emptied = await service.deleteTrashed(OWNER, undefined)
    expect(emptied.trash).toEqual([])
    expect(emptied.items.map(item => item.id)).toEqual(['two/.cache'])
    expect(io.listed.get(folder)).toBe(1)
    expect(io.listed.get(trash)).toBe(1)
  })

  it('sizes folders with several reads at once, up to the configured bound', async () => {
    const { service } = await mount(3)
    io.slow = true
    io.peak = 0
    const listed = await service.storage(OWNER)
    expect(listed.items).toHaveLength(2)
    expect(io.peak).toBeGreaterThan(1)
    expect(io.peak).toBeLessThanOrEqual(3)
  })
})
