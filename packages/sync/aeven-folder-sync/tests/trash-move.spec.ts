/**
 * Moving a folder into the trash across file systems copies it, then removes it. When removing it fails part way,
 * the trash keeps the whole copy, so no file of the folder is lost.
 */
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'

const fault = vi.hoisted(() => ({ source: undefined as string | undefined }))
vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>()
  return {
    ...fs,
    // The trash lies on another file system, as account folders with a quota each do on a hosted Host.
    rename: (from: string, to: string) => from === fault.source
      ? Promise.reject(Object.assign(new Error('cross-device link'), { code: 'EXDEV' }))
      : fs.rename(from, to),
    // Removing the folder takes one file, then fails.
    rm: async (path: string, options?: Parameters<typeof fs.rm>[1]) => {
      if (path !== fault.source) return fs.rm(path, options)
      await fs.rm(join(path, 'a.txt'))
      throw Object.assign(new Error('device busy'), { code: 'EBUSY' })
    },
  }
})

const { moveToTrash } = await import('../src/storage.ts')

const dirs: string[] = []
afterEach(async () => {
  fault.source = undefined
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

it('keeps the whole copy in the trash when removing the folder fails part way', async () => {
  const root = await mkdtemp(join(tmpdir(), 'avn-trash-move-'))
  dirs.push(root)
  const folder = join(root, 'aeven')
  const trash = join(root, 'trash')
  await mkdir(join(folder, 'project', '.cache'), { recursive: true })
  await writeFile(join(folder, 'project', '.cache', 'a.txt'), 'A')
  await writeFile(join(folder, 'project', '.cache', 'b.txt'), 'B')
  fault.source = join(folder, 'project', '.cache')

  await expect(moveToTrash(folder, trash, { id: 'project/.cache', kind: 'packages', bytes: 2 }, Date.now())).rejects.toThrow('copied')
  const [entry] = await readdir(trash)
  const kept = join(trash, entry!, 'item')
  expect((await readdir(kept)).sort()).toEqual(['a.txt', 'b.txt'])
  expect(await readFile(join(kept, 'a.txt'), 'utf8')).toBe('A')
})
