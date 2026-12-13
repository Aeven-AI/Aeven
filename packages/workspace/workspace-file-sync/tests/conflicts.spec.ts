/**
 * A file that three devices changed has one conflicting version per other device; keeping one of them names that
 * version, so the other stays for its own choice.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { FileSyncConflict, FileSyncFolderId } from '@aeven/file-sync'
import type { WorkspaceId } from '@aeven/workspace'
import { expect, it, vi } from 'vitest'
import { WorkspaceFiles, type WorkspaceFilesOptions } from '../src/files.ts'

const FOLDER = 'f1' as FileSyncFolderId
const WORKSPACE = 'w1' as WorkspaceId

it('keeps the version the user picked when one file has a conflicting version from each of two devices', async () => {
  const listed: FileSyncConflict[] = [
    { path: 'notes.md', copy: 'notes.sync-conflict-20261212-101500-WINDOWS.md' },
    { path: 'notes.md', copy: 'notes.sync-conflict-20261212-101700-CLOUDXX.md' },
  ]
  const resolveConflict = vi.fn(() => Promise.resolve())
  const setFileStatus = vi.fn()
  const ctx = {
    fileSync: { conflicts: () => Promise.resolve(listed), resolveConflict, status: () => undefined },
    workspaceRegistry: { filesPaused: () => false, setFileStatus },
    logger: () => ({ warn: () => {}, info: () => {} }),
  } as unknown as Context
  const options = {
    conflictScanMs: 0, conflictTextMaxBytes: 1024, conflictReadConcurrency: 2, completeDirectory: '/complete-directory-that-does-not-exist',
  }
  const files = new WorkspaceFiles(ctx, options as unknown as WorkspaceFilesOptions)
  const internals = files as unknown as { shared: Map<FileSyncFolderId, { bindings: Map<WorkspaceId, string>; path: string }> }
  internals.shared.set(FOLDER, { bindings: new Map([[WORKSPACE, 'o1']]), path: '/folder-that-does-not-exist' })

  const shown = await files.conflicts(WORKSPACE)
  expect(shown?.map(conflict => conflict.copy)).toEqual(listed.map(conflict => conflict.copy))
  expect(await files.resolve(WORKSPACE, listed[1]!.copy, 'other')).toBe(true)
  expect(resolveConflict).toHaveBeenCalledWith(FOLDER, listed[1], 'copy')
  expect(setFileStatus).toHaveBeenCalledWith(WORKSPACE, { state: 'waiting' })
})

it('keeps showing the last conflict count while listing the folder fails', async () => {
  let failing = false
  const ctx = {
    fileSync: {
      conflicts: () => failing
        ? Promise.reject(new Error('volume unavailable'))
        : Promise.resolve([{ path: 'a.md', copy: 'a.sync-conflict-20261212-101500-ABCDEFG.md' }]),
      status: () => ({ state: 'idle', needFiles: 0, failedFiles: 0, globalBytes: 1, globalFiles: 1, localBytes: 1, localFiles: 1 }),
    },
    workspaceRegistry: { filesPaused: () => false },
    logger: () => ({ warn: () => {}, info: () => {} }),
  } as unknown as Context
  const files = new WorkspaceFiles(ctx, { conflictScanMs: 0 } as unknown as WorkspaceFilesOptions)
  const internals = files as unknown as { conflictCount(id: FileSyncFolderId): Promise<number> }
  expect(await internals.conflictCount(FOLDER)).toBe(1)
  failing = true
  expect(await internals.conflictCount(FOLDER)).toBe(1)
})
