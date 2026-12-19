/**
 * A folder workspace another device just described is not complete on a device that received nothing yet: before the
 * receiving device reaches a peer it agrees with itself on an empty folder, which only the describing device's count
 * tells apart from a folder that is empty.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { FileSyncFolderId, FileSyncFolderStatus } from '@aeven/file-sync'
import type { WorkspaceFileStatus, WorkspaceId } from '@aeven/workspace'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import * as Y from 'yjs'
import { WorkspaceFiles, type SyncedWorkspaceFiles, type WorkspaceFilesOptions } from '../src/files.ts'

const FOLDER = 'f1' as FileSyncFolderId
const WORKSPACE = 'w1' as WorkspaceId
const idle: FileSyncFolderStatus = { state: 'idle', globalBytes: 0, globalFiles: 0, needBytes: 0, needFiles: 0, failedFiles: 0 }

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** One device holding the shared folders document, reporting a folder's status as `status` reads. */
function device(doc: Y.Doc, status: () => FileSyncFolderStatus | undefined) {
  const root = mkdtempSync(join(tmpdir(), 'avn-folder-complete-'))
  roots.push(root)
  const reported = new Map<WorkspaceId, WorkspaceFileStatus | undefined>()
  const ctx = {
    fileSync: { status, conflicts: () => Promise.resolve([]) },
    workspaceRegistry: {
      filesPaused: () => false,
      setFileStatus: (id: WorkspaceId, value?: WorkspaceFileStatus) => { reported.set(id, value) },
    },
    logger: () => ({ warn: () => {}, info: () => {} }),
  } as unknown as Context
  const options = { completeDirectory: join(root, 'complete'), conflictScanMs: 0 }
  const files = new WorkspaceFiles(ctx, options as unknown as WorkspaceFilesOptions)
  const internals = files as unknown as {
    shared: Map<FileSyncFolderId, { bindings: Map<WorkspaceId, string>; path: string }>
    accounts: Map<string, Promise<unknown>>
  }
  internals.shared.set(FOLDER, { bindings: new Map([[WORKSPACE, 'o1']]), path: join(root, 'w1') })
  internals.accounts.set('o1', Promise.resolve({ folders: { doc } }))
  return { files, reported }
}

it('waits on a folder another device described until that device counted it, and completes an empty one after', async () => {
  const doc = new Y.Doc()
  const folders = doc.getMap<SyncedWorkspaceFiles>('folders')
  folders.set(WORKSPACE, { folder: FOLDER, bytes: 0, files: 0 })
  const receiver = device(doc, () => idle)

  await receiver.files.folderChanged(FOLDER)
  expect(receiver.reported.get(WORKSPACE)).toEqual({ state: 'waiting' })

  // The describing device holds the folder completely, and it is empty there too.
  const describer = device(doc, () => idle)
  await (describer.files as unknown as { markComplete(id: FileSyncFolderId): Promise<void> }).markComplete(FOLDER)
  await describer.files.folderChanged(FOLDER)
  expect(folders.get(WORKSPACE)?.counted).toBe(true)

  await receiver.files.folderChanged(FOLDER)
  expect(receiver.reported.get(WORKSPACE)).toBeUndefined()
})

it('reports a complete folder current while it is scanned, and syncing while a transfer runs', async () => {
  const doc = new Y.Doc()
  doc.getMap<SyncedWorkspaceFiles>('folders').set(WORKSPACE, { folder: FOLDER, bytes: 4, files: 1 })
  let status: FileSyncFolderStatus = { ...idle, state: 'scanning', globalBytes: 4, globalFiles: 1 }
  const describer = device(doc, () => status)
  await (describer.files as unknown as { markComplete(id: FileSyncFolderId): Promise<void> }).markComplete(FOLDER)

  await describer.files.folderChanged(FOLDER)
  expect(describer.reported.get(WORKSPACE)).toBeUndefined()

  status = { ...status, state: 'syncing' }
  await describer.files.folderChanged(FOLDER)
  expect(describer.reported.get(WORKSPACE)).toEqual({ state: 'syncing', progress: 1 })
})

it('keeps a complete folder current until the transport first reports it, and waits on one that never arrived', async () => {
  const doc = new Y.Doc()
  doc.getMap<SyncedWorkspaceFiles>('folders').set(WORKSPACE, { folder: FOLDER, bytes: 4, files: 1 })
  const describer = device(doc, () => undefined)
  await (describer.files as unknown as { markComplete(id: FileSyncFolderId): Promise<void> }).markComplete(FOLDER)
  await describer.files.folderChanged(FOLDER)
  expect(describer.reported.has(WORKSPACE)).toBe(false)

  const receiver = device(doc, () => undefined)
  await receiver.files.folderChanged(FOLDER)
  expect(receiver.reported.get(WORKSPACE)).toEqual({ state: 'waiting' })
})

it('settles two devices that count a complete folder differently, and records a count again only once it changes', async () => {
  const doc = new Y.Doc()
  const folders = doc.getMap<SyncedWorkspaceFiles>('folders')
  folders.set(WORKSPACE, { folder: FOLDER, bytes: 4, files: 1, counted: true })
  // One device has yet to receive the other's file list, so each agrees with itself on another total.
  let mine: FileSyncFolderStatus = { ...idle, globalBytes: 9, globalFiles: 2 }
  const here = device(doc, () => mine)
  const there = device(doc, () => ({ ...idle, globalBytes: 4, globalFiles: 1 }))
  for (const side of [here, there]) {
    await (side.files as unknown as { markComplete(id: FileSyncFolderId): Promise<void> }).markComplete(FOLDER)
  }
  let writes = 0
  doc.on('update', () => { writes += 1 })
  // Every write of one device reaches the other, which looks at the folder again.
  for (let round = 0; round < 10; round += 1) {
    await here.files.folderChanged(FOLDER)
    await there.files.folderChanged(FOLDER)
  }
  expect(writes).toBeLessThanOrEqual(2)

  mine = { ...idle, globalBytes: 12, globalFiles: 3 }
  await here.files.folderChanged(FOLDER)
  expect(folders.get(WORKSPACE)).toMatchObject({ bytes: 12, files: 3 })
})
