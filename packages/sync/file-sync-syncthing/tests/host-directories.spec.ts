/**
 * The directories a Host keeps in an account's folder for itself never sync, whatever ignore patterns the user set.
 */
import { Context } from '@deepseek-ai/cordis'
import { afterEach, expect, it, vi } from 'vitest'
import type { FileSyncFolderId } from '@aeven/file-sync'
import SyncthingFileSync, { type Config } from '../src/index.ts'
import { SyncthingRequestError } from '../src/rest.ts'

const FOLDER = 'f1' as FileSyncFolderId
const contexts: Context[] = []
afterEach(async () => { await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose())) })

it('ignores the agent CLI homes in every folder even when the ignore patterns are empty', async () => {
  const ctx = new Context()
  contexts.push(ctx)
  const sync = new SyncthingFileSync(ctx, { ignores: [] } as unknown as Config)
  const ignores: unknown[] = []
  const rest = {
    request: vi.fn((method: string, path: string, body?: { ignore?: string[] }) => {
      if (method === 'POST' && path.startsWith('/rest/db/ignores')) ignores.push(body?.ignore)
      return Promise.resolve({})
    }),
    folders: () => Promise.resolve([{ id: FOLDER, label: `aeven:${FOLDER}`, path: `/folders/${FOLDER}` }]),
    devices: () => Promise.resolve([]),
    folderStatus: () => Promise.reject(new SyncthingRequestError('no status', 404)),
  }
  const internals = sync as unknown as {
    started: boolean
    ready: Promise<unknown>
    folders: Map<FileSyncFolderId, { id: FileSyncFolderId; owner: string; path: string }>
    reapplyFolders(): Promise<void>
  }
  internals.started = true
  internals.ready = Promise.resolve({ rest, peer: 'SELF', startedAt: Date.now() })
  internals.folders.set(FOLDER, { id: FOLDER, owner: 'o1', path: `/folders/${FOLDER}` })
  await internals.reapplyFolders()
  expect(ignores).toEqual([['.aeven-cli']])
})
