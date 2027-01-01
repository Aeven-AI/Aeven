/**
 * `listNames` answers as `listDir` does, in the same order, with the same types and targets, and reads metadata only
 * for a child whose type the directory itself does not tell, so a walk of a whole tree costs one read per directory.
 */

import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { LocalFileSystem } from '@aeven/fs-local'

/** The paths whose metadata was read through `node:fs/promises`. */
const inspected = vi.hoisted((): string[] => [])
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    stat: ((...args: Parameters<typeof actual.stat>) => {
      inspected.push(String(args[0]))
      return actual.stat(...args)
    }) as typeof actual.stat,
  }
})

let dir: string
let fs: LocalFileSystem
let fiber: Awaited<ReturnType<Context['plugin']>>

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'avn-fs-names-'))
  const ctx = new Context()
  fiber = await ctx.plugin(LocalFileSystem, { cwd: dir })
  fs = ctx.fs as LocalFileSystem
})
afterEach(async () => {
  await fiber.dispose()
  await rm(dir, { recursive: true, force: true })
})

describe('listNames', () => {
  it('gives the names, types and targets listDir gives, links followed', async () => {
    await mkdir(join(dir, 'tree', 'folder'), { recursive: true })
    await writeFile(join(dir, 'tree', 'zeta.md'), 'zeta')
    await writeFile(join(dir, 'tree', 'Alpha.md'), 'alpha')
    await symlink(join(dir, 'tree', 'folder'), join(dir, 'tree', 'linked-folder'), 'junction')
    await symlink(join(dir, 'tree', 'missing'), join(dir, 'tree', 'broken-link'), 'junction')
    const target = await fs.resolve('tree')
    const names = await fs.listNames(target)
    expect(names.map(entry => [entry.name, entry.type])).toEqual([
      ['Alpha.md', 'file'], ['broken-link', 'other'], ['folder', 'directory'], ['linked-folder', 'directory'], ['zeta.md', 'file'],
    ])
    expect(names).toEqual((await fs.listDir(target)).map(({ name, type, target: child }) => ({ name, type, target: child })))
  })

  it('reads no metadata of a file or folder', async () => {
    await mkdir(join(dir, 'tree', 'folder'), { recursive: true })
    for (let index = 0; index < 20; index += 1) await writeFile(join(dir, 'tree', `file-${index}.txt`), '')
    const target = await fs.resolve('tree')
    inspected.length = 0
    expect(await fs.listNames(target)).toHaveLength(21)
    expect(inspected).toEqual([])
  })

  it('refuses what listDir refuses, with the same codes', async () => {
    await writeFile(join(dir, 'a.txt'), 'text')
    await expect(fs.listNames(await fs.resolve('missing'))).rejects.toMatchObject({ code: 'FS_NOT_FOUND' })
    await expect(fs.listNames(await fs.resolve('a.txt'))).rejects.toMatchObject({ code: 'FS_NOT_DIRECTORY' })
    await expect(fs.listNames(await fs.resolve('.'), AbortSignal.abort())).rejects.toMatchObject({ code: 'FS_ABORTED' })
  })
})
