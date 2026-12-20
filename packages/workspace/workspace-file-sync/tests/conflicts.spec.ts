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

it('resolves a conflict on a managed Host through a command in the jail of the account, then scans both files', async () => {
  const conflict: FileSyncConflict = { path: 'a b/notes.md', copy: 'a b/notes.sync-conflict-20261212-101500-WINDOWS.md' }
  const resolveConflict = vi.fn()
  const scan = vi.fn(() => Promise.resolve())
  let exitCode = 0
  const spawn = vi.fn((_spec: { argv: string[]; cwd: string }) => ({ done: Promise.resolve({ exitCode, signal: null }), collected: {} }))
  const confine = vi.fn((argv: string[], _policy: { mode: string; workspaceRoot: string }) => ({ argv: ['jail', ...argv] }))
  const services: Record<string, unknown> = { sandbox: { confine }, subprocess: { spawn } }
  const ctx = {
    get: (name: string) => services[name],
    fileSync: { conflicts: () => Promise.resolve([conflict]), resolveConflict, scan, status: () => undefined },
    workspaceRegistry: { filesPaused: () => false, setFileStatus: () => {} },
    logger: () => ({ warn: () => {}, info: () => {} }),
  } as unknown as Context
  const options = { managedRoot: '/managed', completeDirectory: '/complete-directory-that-does-not-exist', stopGraceMs: 100 }
  const files = new WorkspaceFiles(ctx, options as unknown as WorkspaceFilesOptions)
  const internals = files as unknown as { shared: Map<FileSyncFolderId, { bindings: Map<WorkspaceId, string>; path: string }> }
  internals.shared.set(FOLDER, { bindings: new Map([[WORKSPACE, 'o1']]), path: '/managed/o1/w1' })

  expect(await files.resolve(WORKSPACE, conflict.copy, 'other')).toBe(true)
  expect(confine.mock.calls[0]?.[1]).toMatchObject({ mode: 'workspace-write', workspaceRoot: '/managed/o1/w1', upkeep: true })
  expect(spawn.mock.calls[0]?.[0]).toMatchObject({
    argv: ['jail', '/usr/bin/env', 'mv', '-f', '--', `./${conflict.copy}`, `./${conflict.path}`], cwd: '/managed/o1/w1',
  })
  expect(scan).toHaveBeenCalledWith(FOLDER, [conflict.path, conflict.copy])
  await files.resolve(WORKSPACE, conflict.copy, 'this')
  expect(spawn.mock.calls[1]?.[0].argv).toEqual(['jail', '/usr/bin/env', 'rm', '-f', '--', `./${conflict.copy}`])
  expect(resolveConflict).not.toHaveBeenCalled()
  exitCode = 1
  await expect(files.resolve(WORKSPACE, conflict.copy, 'this')).rejects.toThrow('exited 1')
})
