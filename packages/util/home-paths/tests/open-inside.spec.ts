/** A file is opened only when the opened file itself lies inside the folder, whatever its path was swapped for. */
import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { openInside } from '@aeven/home-paths'

const roots: string[] = []
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))) })

async function folders(): Promise<{ root: string; outside: string }> {
  const base = await mkdtemp(join(tmpdir(), 'open-inside-'))
  roots.push(base)
  const root = join(base, 'mine'), outside = join(base, 'theirs')
  await mkdir(join(root, 'notes'), { recursive: true })
  await mkdir(join(outside, 'notes'), { recursive: true })
  await writeFile(join(root, 'notes', 'a.txt'), 'mine')
  await writeFile(join(outside, 'notes', 'a.txt'), 'theirs')
  return { root, outside }
}

it('opens a regular file of the folder', async () => {
  const { root } = await folders()
  const handle = await openInside(root, join(root, 'notes', 'a.txt'))
  expect(await handle?.readFile('utf8')).toBe('mine')
  await handle?.close()
})

it('refuses a file replaced by a link to a file outside', async () => {
  const { root, outside } = await folders()
  await rm(join(root, 'notes', 'a.txt'))
  await symlink(join(outside, 'notes', 'a.txt'), join(root, 'notes', 'a.txt'))
  expect(await openInside(root, join(root, 'notes', 'a.txt'))).toBeUndefined()
})

it('refuses a file whose folder was replaced by a link to a folder outside', async () => {
  const { root, outside } = await folders()
  await rename(join(root, 'notes'), join(root, 'notes.was'))
  await symlink(join(outside, 'notes'), join(root, 'notes'))
  expect(await openInside(root, join(root, 'notes', 'a.txt'))).toBeUndefined()
})

it('answers undefined for a missing file and for a folder', async () => {
  const { root } = await folders()
  expect(await openInside(root, join(root, 'notes', 'gone.txt'))).toBeUndefined()
  expect(await openInside(root, join(root, 'notes'))).toBeUndefined()
})
