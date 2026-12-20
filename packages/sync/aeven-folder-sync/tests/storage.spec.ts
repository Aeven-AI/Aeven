/**
 * Manage storage lists an account's removable folders even when a command in the account's jail left a folder this
 * Host's user cannot list, such as a `mkdtemp` folder with mode 0700 inside a cache: that folder counts as holding
 * nothing, and the listing goes on.
 */
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { diskBytes, listRemovable, readSlots, type StorageRegistry } from '../src/storage.ts'

const locked: string[] = []
const dirs: string[] = []
afterEach(async () => {
  for (const dir of locked.splice(0)) await chmod(dir, 0o700)
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

const registry: StorageRegistry = { list: () => [], fileStatus: () => undefined }
const names = { versions: new Set(['.stversions']), packages: new Set(['.cache']) }

/** An Aeven folder with a cache holding one readable file and one folder no one may list. */
async function folderWithPrivateRender(): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'avn-storage-'))
  dirs.push(folder)
  const cache = join(folder, 'project', '.cache')
  await mkdir(join(cache, '.render-x'), { recursive: true })
  await writeFile(join(cache, 'demo.mp4'), 'x'.repeat(4096))
  await writeFile(join(cache, '.render-x', 'frame.png'), 'x'.repeat(4096))
  await chmod(join(cache, '.render-x'), 0o000)
  locked.push(join(cache, '.render-x'))
  return folder
}

it('sizes a directory of many files with a bounded number of them waiting to be read', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'avn-storage-many-'))
  dirs.push(folder)
  await Promise.all(Array.from({ length: 600 }, (_, index) => writeFile(join(folder, String(index)), 'x'.repeat(4096))))
  const slots = readSlots(4)
  let waiting = 0
  let most = 0
  const bytes = await diskBytes(folder, async (read) => {
    waiting += 1
    most = Math.max(most, waiting)
    try {
      return await slots(read)
    } finally {
      waiting -= 1
    }
  })
  expect(bytes).toBeGreaterThanOrEqual(600 * 4096)
  expect(most).toBeLessThan(600)
})

describe.skipIf(process.getuid?.() === 0)('a folder this Host cannot list', () => {
  it('leaves the listing whole, with the cache that holds it', async () => {
    const folder = await folderWithPrivateRender()
    const items = await listRemovable(folder, registry, names, readSlots(4))
    expect(items).toEqual([expect.objectContaining({ id: 'project/.cache', kind: 'packages' })])
    expect(items[0]?.bytes).toBeGreaterThan(0)
  })

  it('counts as its own entry and nothing inside it', async () => {
    const folder = await folderWithPrivateRender()
    await expect(diskBytes(join(folder, 'project', '.cache', '.render-x'), readSlots(4))).resolves.toBeGreaterThanOrEqual(0)
  })
})
