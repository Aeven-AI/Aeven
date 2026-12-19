/**
 * A workspace inside the account's Aeven folder travels with that folder alone, at the same place on every device: a
 * folder of its own in there would carry each file twice, and bring back renamed and deleted files.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { FileSyncFolder, FileSyncFolderId } from '@aeven/file-sync'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { WorkspaceFiles, type SyncedWorkspaceFiles, type WorkspaceFilesOptions } from '../src/files.ts'

const OWNER = 'o1'
const AEVEN = 'f-aeven' as FileSyncFolderId
const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** One device of the account, whose Aeven folder is shared; `at` is the workspace's directory, none when it has not arrived. */
function device(at: string | undefined, entry: Partial<SyncedWorkspaceFiles> | undefined, managed = false) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'avn-within-')))
  roots.push(root)
  const aeven = join(root, 'Aeven')
  mkdirSync(aeven)
  const workspace: Record<string, unknown> = {
    id: 'w1', kind: at === undefined ? 'remote' : 'folder', owner: OWNER, title: 'Bite', isBuiltIn: false, updatedAt: '2026-12-19T00:00:00.000Z',
    ...at === undefined ? {} : { path: join(root, at) },
  }
  if (at !== undefined) mkdirSync(join(root, at), { recursive: true })
  const own = new Map<string, FileSyncFolder>()
  const idle = { state: 'idle', needFiles: 0, failedFiles: 0, needBytes: 0, globalBytes: 1, globalFiles: 1, localBytes: 1, localFiles: 1 }
  const statuses = new Map<string, typeof idle>([[AEVEN, idle]])
  const bind = vi.fn((_id: string, path: string) => {
    workspace.kind = 'folder'
    workspace.path = path
    return Promise.resolve()
  })
  const fileSync = {
    share: vi.fn((folder: FileSyncFolder) => {
      own.set(folder.id, folder)
      statuses.set(folder.id, idle)
      return Promise.resolve()
    }),
    unshare: vi.fn((id: string) => {
      own.delete(id)
      return Promise.resolve()
    }),
    status: (id: string) => statuses.get(id),
    reachable: () => Promise.resolve(true),
    conflicts: vi.fn((id: string, inside?: string) => Promise.resolve(id === AEVEN && inside === 'chats/bite'
      ? [{ path: 'chats/bite/a.md', copy: 'chats/bite/a.sync-conflict-20261212-101500-ABCDEFG.md' }]
      : [])),
    folderAt: (path: string) => [...own.values()].some(folder => path.startsWith(folder.path))
      ? { id: [...own.keys()][0], owner: OWNER, relative: '' }
      : path.startsWith(aeven) ? { id: AEVEN, owner: OWNER, relative: relative(aeven, path) } : undefined,
  }
  const setFileStatus = vi.fn()
  const ctx = {
    bail: () => aeven,
    workspaceRegistry: { list: () => [workspace], get: () => workspace, filesPaused: () => false, bind, setFileStatus },
    fileSync,
    logger: () => ({ warn: () => {}, info: () => {} }),
  } as unknown as Context
  const options = { completeDirectory: join(root, 'complete'), root: join(root, 'Placed'), carryAfterMs: 10, conflictScanMs: 0, conflictReadConcurrency: 1 }
  const files = new WorkspaceFiles(ctx, { ...options, ...managed ? { managedRoot: root } : {} } as unknown as WorkspaceFilesOptions)
  const doc = new Y.Doc()
  const folders = doc.getMap<SyncedWorkspaceFiles>('folders')
  if (entry !== undefined) folders.set('w1', { folder: 'f1', bytes: 0, files: 0, ...entry })
  const internals = files as unknown as { accounts: Map<string, Promise<unknown>>; reconcileNow(owner: string): Promise<void> }
  internals.accounts.set(OWNER, Promise.resolve({ device: 'here', peers: { doc: new Y.Doc() }, folders: { doc }, shared: { doc: new Y.Doc() } }))
  return { root, aeven, files, folders, statuses, idle, bind, fileSync, setFileStatus, pass: () => internals.reconcileNow(OWNER) }
}

it('shares no folder of its own for a workspace in the Aeven folder', async () => {
  const { folders, fileSync, files, pass } = device('Aeven/chats/bite', undefined)
  await pass()
  expect(fileSync.share).not.toHaveBeenCalled()
  expect(folders.get('w1')?.within).toBe('chats/bite')
  expect(await files.conflicts('w1' as never)).toMatchObject([{ path: 'a.md', copy: 'a.sync-conflict-20261212-101500-ABCDEFG.md' }])
})

it('still shares a workspace outside the Aeven folder, and one in a hidden directory of it', async () => {
  for (const at of ['code/bite', 'Aeven/.aeven-projects/w1']) {
    const { folders, fileSync, pass } = device(at, undefined)
    await pass()
    expect(fileSync.share).toHaveBeenCalledOnce()
    expect(folders.get('w1')?.within).toBeUndefined()
  }
})

it.each([false, true])('puts an arriving workspace at its place in the Aeven folder (managed: %s)', async (managed) => {
  const { aeven, bind, pass } = device(undefined, { within: 'chats/bite' }, managed)
  await pass()
  expect(bind).toHaveBeenCalledWith('w1', join(aeven, 'chats/bite'))
})

it('refuses a place that leaves the Aeven folder', async () => {
  const { bind, setFileStatus, pass } = device(undefined, { within: '../other' })
  await pass()
  expect(bind).not.toHaveBeenCalled()
  expect(setFileStatus).toHaveBeenCalledWith('w1', { state: 'failed', reason: 'folder' })
})

it('moves a Host\'s own copy of a workspace to its place in the Aeven folder', async () => {
  const { aeven, bind, fileSync, pass } = device('Aeven/.aeven-projects/w1', { within: 'chats/bite' }, true)
  await pass()
  expect(bind).toHaveBeenCalledWith('w1', join(aeven, 'chats/bite'))
  await pass()
  expect(fileSync.unshare).toHaveBeenCalledWith('f1')
  expect(fileSync.share).not.toHaveBeenCalled()
})

it('shows a workspace as arriving until the Aeven folder brought its files', async () => {
  const { aeven, root, files, statuses, idle, setFileStatus, pass } = device('Aeven/chats/bite', { within: 'chats/bite' })
  rmSync(join(aeven, 'chats/bite', '.aeven-workspace'), { force: true })
  statuses.set(AEVEN, { ...idle, state: 'syncing', needFiles: 3 })
  await pass()
  expect(existsSync(join(root, 'complete', 'f1'))).toBe(false)
  expect(setFileStatus).toHaveBeenLastCalledWith('w1', expect.objectContaining({ state: 'syncing' }))
  statuses.set(AEVEN, idle)
  await files.folderChanged(AEVEN)
  expect(existsSync(join(root, 'complete', 'f1'))).toBe(true)
})

it('hands over a folder an earlier version shared, once it stayed current with a connected device for a while', async () => {
  const { folders, fileSync, files, pass } = device('Aeven/chats/bite', { counted: true, bytes: 1, files: 1 })
  const reachable = vi.fn(() => Promise.resolve(false))
  fileSync.reachable = reachable
  await pass()
  expect(fileSync.share).toHaveBeenCalledOnce()
  await vi.waitFor(() => { expect(reachable).toHaveBeenCalledOnce() })
  expect(folders.get('w1')?.within).toBeUndefined()
  reachable.mockResolvedValue(true)
  await vi.waitFor(async () => {
    await files.folderChanged('f1' as FileSyncFolderId)
    expect(fileSync.unshare).toHaveBeenCalledWith('f1')
  })
  expect(folders.get('w1')?.within).toBe('chats/bite')
})

it('shares a workspace as a folder of its own once it was moved out of the Aeven folder', async () => {
  const { folders, fileSync, pass } = device('code/bite', { within: 'chats/bite' })
  await pass()
  expect(folders.get('w1')).toMatchObject({ folder: 'f1', apart: true })
  expect(folders.get('w1')?.within).toBeUndefined()
  expect(fileSync.share).toHaveBeenCalledOnce()
})

it('follows a workspace that another device moved inside the Aeven folder', async () => {
  const { aeven, bind, pass } = device('Aeven/chats/bite', { within: 'work/bite' })
  mkdirSync(join(aeven, 'work/bite'), { recursive: true })
  writeFileSync(join(aeven, 'work/bite/.aeven-workspace'), '{"workspace":"w1"}\n')
  await pass()
  expect(bind).toHaveBeenCalledWith('w1', join(aeven, 'work/bite'))
})
