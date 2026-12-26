/**
 * A project file swapped for a link after the folder was listed is not followed out of the folder: the copy is
 * refused instead of carrying a file the sender's project does not hold.
 */
import { randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { buildBundle } from '../src/bundle.ts'

/** Runs once, when the copy sizes the named file: after the listing, before the read. */
const swap = vi.hoisted(() => ({ at: '', run: undefined as (() => Promise<void>) | undefined }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    stat: async (path: string) => {
      const run = path === swap.at ? swap.run : undefined
      const info = await actual.stat(path)
      if (run !== undefined) {
        swap.run = undefined
        await run()
      }
      return info
    },
  }
})

const roots: string[] = []
afterEach(async () => {
  swap.run = undefined
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

it('refuses the copy when a listed file now leads out of the project folder', async () => {
  const base = await mkdtemp(join(tmpdir(), 'project-offer-swapped-'))
  roots.push(base)
  const root = join(base, 'project'), outside = join(base, 'other-account'), scratch = join(base, 'scratch')
  await mkdir(join(root, 'data'), { recursive: true })
  await mkdir(join(outside, 'data'), { recursive: true })
  await mkdir(scratch)
  await writeFile(join(root, 'data', 'notes.txt'), 'mine')
  await writeFile(join(outside, 'data', 'notes.txt'), 'theirs')
  swap.at = join(root, 'data', 'notes.txt')
  swap.run = async () => {
    await rename(join(root, 'data'), join(root, 'data.was'))
    await symlink(join(outside, 'data'), join(root, 'data'))
  }
  await expect(buildBundle(root, {
    excludes: [], chunkBytes: 1024, maxBytes: 1 << 20, contentKey: new Uint8Array(randomBytes(32)), scratch,
    replaced: new Map<string, Uint8Array>(), leftOut: new Set<string>(),
  })).rejects.toThrow('is no file inside the project folder')
})
