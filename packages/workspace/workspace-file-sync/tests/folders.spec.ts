/**
 * Which workspaces sync as folders: a folder that becomes a Git work tree later keeps syncing as one, a description an
 * older device withdrew is not written again, and one folder that fails stops none of the others.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { FileSyncFolder } from '@aeven/file-sync'
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { WorkspaceFiles, type SyncedWorkspaceFiles, type WorkspaceFilesOptions } from '../src/files.ts'

const OWNER = 'o1'
const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** A desktop attached to an account holding a folder workspace per name. */
function desktop(...names: string[]) {
  const root = mkdtempSync(join(tmpdir(), 'avn-folders-'))
  roots.push(root)
  const workspaces = names.map((name) => {
    mkdirSync(join(root, name))
    return { id: name, kind: 'folder', path: join(root, name), owner: OWNER, title: name, isBuiltIn: false, updatedAt: '2026-12-06T00:00:00.000Z' }
  })
  const share = vi.fn((_folder: FileSyncFolder) => Promise.resolve())
  const unshare = vi.fn(() => Promise.resolve())
  const setFileStatus = vi.fn()
  const ctx = {
    bail: () => undefined,
    workspaceRegistry: {
      list: () => workspaces, get: (id: string) => workspaces.find(each => each.id === id), filesPaused: () => false, setFileStatus,
    },
    fileSync: { share, unshare, status: () => undefined },
    logger: () => ({ warn: () => {}, info: () => {} }),
  } as unknown as Context
  const files = new WorkspaceFiles(ctx, { completeDirectory: join(root, 'complete') } as unknown as WorkspaceFilesOptions)
  const doc = new Y.Doc()
  const folders = doc.getMap<SyncedWorkspaceFiles>('folders')
  const internals = files as unknown as { accounts: Map<string, Promise<unknown>>; reconcileNow(owner: string): Promise<void> }
  internals.accounts.set(OWNER, Promise.resolve({ device: 'mac', peers: { doc: new Y.Doc() }, folders: { doc }, shared: { doc: new Y.Doc() } }))
  return { root, files, workspaces, share, unshare, setFileStatus, folders, internals, pass: () => internals.reconcileNow(OWNER) }
}

it('keeps a folder syncing as a folder after it became a Git work tree', async () => {
  const { root, folders, unshare, share, pass } = desktop('site')
  await pass()
  const described = folders.get('site')
  expect(described).toBeDefined()
  mkdirSync(join(root, 'site', '.git'))
  await pass()
  expect(folders.get('site')).toEqual(described)
  expect(unshare).not.toHaveBeenCalled()
  expect(share).toHaveBeenCalledTimes(2)
})

it('leaves a Git work tree nobody syncs as a folder to Git sync', async () => {
  const { root, folders, share, pass } = desktop('repo')
  mkdirSync(join(root, 'repo', '.git'))
  await pass()
  expect(folders.size).toBe(0)
  expect(share).not.toHaveBeenCalled()
})

it('does not describe a folder again whose description another device withdrew', async () => {
  const { folders, pass } = desktop('site')
  await pass()
  folders.delete('site')
  await pass()
  await pass()
  expect(folders.has('site')).toBe(false)
})

it('syncs the other folders when one fails, reports it, and keeps its sharing', async () => {
  const { root, share, unshare, setFileStatus, folders, pass } = desktop('broken', 'fine')
  await pass()
  share.mockClear()
  share.mockImplementation(folder => folder.path.endsWith('broken') ? Promise.reject(new Error('volume unavailable')) : Promise.resolve())
  await pass()
  expect(share.mock.calls.map(([folder]) => folder.path)).toContain(join(root, 'fine'))
  expect(setFileStatus).toHaveBeenCalledWith('broken', { state: 'failed', reason: 'folder' })
  expect(unshare).not.toHaveBeenCalled()
  expect(folders.size).toBe(2)
  expect(existsSync(join(root, 'complete', folders.get('broken')?.folder ?? ''))).toBe(true)
})

it('runs one more pass for all the changes that come while one runs, and misses none of them', async () => {
  const { root, files, workspaces, folders, internals } = desktop('first')
  const run = vi.spyOn(internals, 'reconcileNow')
  files.reconcileAll()
  await vi.waitFor(() => { expect(run).toHaveBeenCalledTimes(1) })
  for (let change = 0; change < 20; change += 1) {
    const name = `later-${String(change)}`
    mkdirSync(join(root, name))
    workspaces.push({ ...workspaces[0]!, id: name, path: join(root, name), title: name })
    files.reconcileAll()
  }
  await vi.waitFor(() => { expect(folders.size).toBe(21) })
  expect(run).toHaveBeenCalledTimes(2)
  // A change after those passes has a pass of its own.
  workspaces.pop()
  files.reconcileAll()
  await vi.waitFor(() => { expect(run).toHaveBeenCalledTimes(3) })
})
