/**
 * A workspace inside the account's Aeven folder travels with that folder alone, at the same place on every device: a
 * folder of its own in there would carry each file twice, and bring back renamed and deleted files.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { FileSyncFolder, FileSyncFolderId } from '@aeven/file-sync'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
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
function device(at: string | undefined, entry: Partial<SyncedWorkspaceFiles> | undefined, managed = false, carryAfterMs = 10) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'avn-within-')))
  roots.push(root)
  const aeven = join(root, 'Aeven')
  mkdirSync(aeven)
  const known: { folder: string | undefined } = { folder: aeven }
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
    bail: () => known.folder,
    workspaceRegistry: { list: () => [workspace], get: () => workspace, filesPaused: () => false, bind, setFileStatus },
    fileSync,
    logger: () => ({ warn: () => {}, info: () => {} }),
  } as unknown as Context
  const options = { completeDirectory: join(root, 'complete'), root: join(root, 'Placed'), carryAfterMs, conflictScanMs: 0, conflictReadConcurrency: 1 }
  const files = new WorkspaceFiles(ctx, { ...options, ...managed ? { managedRoot: root } : {} } as unknown as WorkspaceFilesOptions)
  const doc = new Y.Doc()
  const folders = doc.getMap<SyncedWorkspaceFiles>('folders')
  if (entry !== undefined) folders.set('w1', { folder: 'f1', bytes: 0, files: 0, ...entry })
  const internals = files as unknown as {
    carrying: Map<string, unknown>
    accounts: Map<string, Promise<unknown>>
    reconcileNow(owner: string): Promise<void>
    reconcile(owner: string): Promise<void>
    watchFolders(owner: string, folders: Y.Map<SyncedWorkspaceFiles>): void
  }
  internals.accounts.set(OWNER, Promise.resolve({ device: 'here', peers: { doc: new Y.Doc(), close: () => {} }, folders: { doc, close: () => {} }, shared: { doc: new Y.Doc(), close: () => {} }, turns: { close: () => {} } }))
  /** The user moves the workspace's directory on this device. */
  const moveHere = (to: string): void => {
    mkdirSync(join(root, to), { recursive: true })
    workspace.path = join(root, to)
  }
  return {
    moveHere, root, aeven, known, files, folders, statuses, idle, bind, fileSync, setFileStatus,
    carrying: () => internals.carrying.size,
    /** Take what another device writes, as an opened account does, without a pass of its own. */
    watch: () => {
      internals.reconcile = () => Promise.resolve()
      internals.watchFolders(OWNER, folders)
    },
    pass: () => internals.reconcileNow(OWNER),
  }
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

it('shows a workspace as arriving until the Aeven folder brought its files, and writes no marker before', async () => {
  const { aeven, root, files, setFileStatus, pass } = device('Aeven/chats/bite', { within: 'chats/bite' })
  const marker = join(aeven, 'chats/bite', '.aeven-workspace')
  // The descriptor came first: the Aeven folder knows nothing of the files and reports that it is up to date.
  await pass()
  expect(existsSync(marker)).toBe(false)
  expect(existsSync(join(root, 'complete', 'f1'))).toBe(false)
  expect(setFileStatus).toHaveBeenLastCalledWith('w1', expect.objectContaining({ state: 'waiting' }))
  writeFileSync(marker, '{"workspace":"w1"}\n')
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

it('waits again for the whole time once the folder received more, and stops with the account', async () => {
  const { folders, files, statuses, idle, pass } = device('Aeven/chats/bite', { counted: true, bytes: 1, files: 1 }, false, 60)
  const own = 'f1' as FileSyncFolderId
  await pass()
  await new Promise((resolve) => { setTimeout(resolve, 40) })
  statuses.set(own, { ...idle, state: 'syncing', needFiles: 2 })
  await files.folderChanged(own)
  statuses.set(own, idle)
  const again = Date.now()
  await files.folderChanged(own)
  await vi.waitFor(() => { expect(folders.get('w1')?.within).toBe('chats/bite') }, { interval: 2 })
  expect(Date.now() - again).toBeGreaterThanOrEqual(55)

  const left = device('Aeven/chats/bite', { counted: true, bytes: 1, files: 1 }, false, 60)
  await left.pass()
  expect(left.carrying()).toBe(1)
  await left.files.reset(OWNER)
  expect(left.carrying()).toBe(0)
})

it('leaves the place another device named alone while this device has no Aeven folder', async () => {
  const { folders, known, fileSync, files, setFileStatus, pass } = device('Aeven/chats/bite', { within: 'chats/bite' })
  const aeven = known.folder
  known.folder = undefined
  await pass()
  expect(folders.get('w1')).toMatchObject({ within: 'chats/bite' })
  expect(folders.get('w1')?.apart).toBeUndefined()
  expect(fileSync.share).not.toHaveBeenCalled()
  expect(setFileStatus).toHaveBeenLastCalledWith('w1', { state: 'failed', reason: 'folder' })
  known.folder = aeven
  await files.folderChanged(AEVEN)
  await vi.waitFor(() => { expect(setFileStatus).toHaveBeenLastCalledWith('w1', expect.objectContaining({ state: 'waiting' })) })
})

it('shares a workspace as a folder of its own once it was moved out of the Aeven folder', async () => {
  const { folders, fileSync, moveHere, pass } = device('Aeven/chats/bite', { within: 'chats/bite' })
  await pass()
  moveHere('code/bite')
  await pass()
  expect(folders.get('w1')).toMatchObject({ folder: 'f1', apart: true })
  expect(folders.get('w1')?.within).toBeUndefined()
  expect(fileSync.share).toHaveBeenCalledOnce()
})

it('follows a workspace that another device moved inside the Aeven folder once its files are there', async () => {
  const { aeven, bind, folders, setFileStatus, pass } = device('Aeven/chats/bite', { within: 'chats/bite' })
  await pass()
  folders.set('w1', { folder: 'f1', bytes: 0, files: 0, within: 'work/bite' })
  await pass()
  expect(folders.get('w1')?.within).toBe('work/bite')
  expect(bind).not.toHaveBeenCalled()
  expect(setFileStatus).toHaveBeenLastCalledWith('w1', { state: 'waiting' })
  mkdirSync(join(aeven, 'work/bite'), { recursive: true })
  writeFileSync(join(aeven, 'work/bite/.aeven-workspace'), '{"workspace":"w1"}\n')
  await pass()
  expect(bind).toHaveBeenCalledWith('w1', join(aeven, 'work/bite'))
})

it('names the new place of a workspace this device moved inside the Aeven folder', async () => {
  const { folders, moveHere, pass } = device('Aeven/chats/bite', { within: 'chats/bite' })
  await pass()
  moveHere('Aeven/work/bite')
  await pass()
  expect(folders.get('w1')?.within).toBe('work/bite')
})

it.each([[1, 2], [2, 1]])('keeps the later of two moves made on devices that were apart (%i, %i)', async (first, second) => {
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    const [mac, laptop] = [device('Aeven/chats/bite', { within: 'chats/bite' }), device('Aeven/chats/bite', undefined)]
    mac.folders.doc!.clientID = first
    laptop.folders.doc!.clientID = second
    const exchange = (): void => {
      Y.applyUpdate(laptop.folders.doc!, Y.encodeStateAsUpdate(mac.folders.doc!))
      Y.applyUpdate(mac.folders.doc!, Y.encodeStateAsUpdate(laptop.folders.doc!))
    }
    for (const each of [mac, laptop]) each.watch()
    exchange()
    await mac.pass()
    await laptop.pass()
    laptop.moveHere('Aeven/earlier/bite')
    await laptop.pass()
    vi.setSystemTime(Date.now() + 60_000)
    mac.moveHere('Aeven/later/bite')
    await mac.pass()
    exchange()
    exchange()
    expect([mac.folders.get('w1')?.within, laptop.folders.get('w1')?.within]).toEqual(['later/bite', 'later/bite'])
  } finally {
    vi.useRealTimers()
  }
})

it('recognizes a workspace in the Aeven folder whose path leads through a symbolic link', async () => {
  const { root, aeven, folders, fileSync, moveHere, pass } = device('Aeven/chats/bite', undefined)
  symlinkSync(aeven, join(root, 'link'), 'junction')
  moveHere('link/chats/bite')
  await pass()
  expect(fileSync.share).not.toHaveBeenCalled()
  expect(folders.get('w1')?.within).toBe('chats/bite')
})

it('follows no symbolic link out of an account\'s Aeven folder on a Host serving many accounts', async () => {
  const { root, aeven, bind, setFileStatus, pass } = device(undefined, { within: 'chats/link/bite' }, true)
  mkdirSync(join(root, 'another'))
  mkdirSync(join(aeven, 'chats'))
  symlinkSync(join(root, 'another'), join(aeven, 'chats/link'), 'junction')
  await pass()
  expect(bind).not.toHaveBeenCalled()
  expect(existsSync(join(root, 'another', 'bite'))).toBe(false)
  expect(setFileStatus).toHaveBeenCalledWith('w1', { state: 'failed', reason: 'folder' })
})
