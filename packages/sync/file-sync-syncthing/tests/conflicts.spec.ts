/**
 * Conflicts are Syncthing's conflict copies in a shared folder, outside the directories the ignore patterns name and
 * Syncthing's own; a folder that cannot be read is an error, never a folder without conflicts.
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, expect, it } from 'vitest'
import type { FileSyncFolderId } from '@aeven/file-sync'
import SyncthingFileSync, { type Config } from '../src/index.ts'

const FOLDER = 'f1' as FileSyncFolderId
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { await Promise.all(cleanups.splice(0).map(cleanup => cleanup())) })

/**
 * A provider sharing one folder at `path`, with the given ignore patterns.
 * @param path - the folder.
 * @param ignores - the ignore patterns.
 * @returns the provider.
 */
function provider(path: string, ignores: string[]): SyncthingFileSync {
  const ctx = new Context()
  cleanups.push(() => ctx.fiber.dispose())
  const sync = new SyncthingFileSync(ctx, { ignores } as unknown as Config)
  const internals = sync as unknown as { folders: Map<FileSyncFolderId, { id: FileSyncFolderId; owner: string; path: string }> }
  internals.folders.set(FOLDER, { id: FOLDER, owner: 'o1', path })
  return sync
}

it('lists conflict copies outside ignored directories and Syncthing\'s own', async () => {
  const root = await mkdtemp(join(tmpdir(), 'avn-conflicts-'))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  for (const directory of ['notes', 'node_modules/dep', '.stversions/notes']) await mkdir(join(root, directory), { recursive: true })
  await writeFile(join(root, 'notes', 'plan.sync-conflict-20261212-101500-ABCDEFG.md'), 'other')
  await writeFile(join(root, 'node_modules', 'dep', 'index.sync-conflict-20261212-101500-ABCDEFG.js'), 'ignored')
  await writeFile(join(root, '.stversions', 'notes', 'plan.sync-conflict-20261212-090000-ABCDEFG.md'), 'old')
  const sync = provider(root, ['node_modules', '(?d).DS_Store', '*.tmp'])
  expect(await sync.conflicts(FOLDER)).toEqual([{ path: 'notes/plan.md', copy: 'notes/plan.sync-conflict-20261212-101500-ABCDEFG.md' }])
  // A negated pattern can bring back a path in an ignored directory, so every directory is read then.
  const negated = provider(root, ['node_modules', '!node_modules/dep'])
  expect((await negated.conflicts(FOLDER)).map(conflict => conflict.path).sort()).toEqual(['node_modules/dep/index.js', 'notes/plan.md'])
})

it('fails rather than listing no conflicts when the folder cannot be read', async () => {
  const sync = provider(join(tmpdir(), 'avn-conflicts-missing', 'folder'), [])
  await expect(sync.conflicts(FOLDER)).rejects.toThrow()
})
