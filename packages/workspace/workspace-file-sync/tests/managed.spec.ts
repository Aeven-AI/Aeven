/**
 * On a Host serving many accounts, every folder workspace of the account gets its directory in the account's
 * `.aeven-projects/<workspace id>` without a turn or a reader asking for it, whatever its size, unless it would not
 * leave the disk's free share.
 */
import type { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { WorkspaceFiles, type WorkspaceFilesOptions } from '../src/files.ts'

const disk = vi.hoisted(() => ({ fits: true }))
vi.mock('@aeven/workspace', async original => ({
  ...await original<typeof import('@aeven/workspace')>(),
  fitsDisk: () => Promise.resolve(disk.fits),
  placeManagedWorkspace: (root: string, owner: string, id: string) => Promise.resolve(`${root}/${owner}/.aeven-projects/${id}`),
}))

const OWNER = 'o1'
const ROOT = '/managed-root-that-does-not-exist'

afterEach(() => {
  disk.fits = true
  vi.restoreAllMocks()
})

/** A managed Host attached to an account whose desktop described one folder workspace of `bytes`. */
function host(bytes: number) {
  const workspace = {
    id: 'w1', kind: 'remote', owner: OWNER, title: 'Notes', isBuiltIn: false, updatedAt: '2026-12-06T00:00:00.000Z',
  }
  const bind = vi.fn(() => Promise.resolve())
  const setFileStatus = vi.fn()
  const ctx = {
    bail: () => undefined,
    workspaceRegistry: {
      list: () => [workspace],
      get: () => workspace,
      filesPaused: () => false,
      bind,
      setFileStatus,
    },
    logger: () => ({ warn: () => {}, info: () => {} }),
  } as unknown as Context
  const files = new WorkspaceFiles(ctx, { managedRoot: ROOT, minFreeDiskRatio: 0.1 } as unknown as WorkspaceFilesOptions)
  const folders = new Y.Doc()
  folders.getMap('folders').set('w1', { folder: 'f1', bytes, files: 10 })
  const internals = files as unknown as {
    accounts: Map<string, Promise<unknown>>
    reconcileNow(owner: string): Promise<void>
  }
  internals.accounts.set(OWNER, Promise.resolve({ device: 'cloud', peers: { doc: new Y.Doc() }, folders: { doc: folders }, shared: { doc: new Y.Doc() } }))
  return { pass: () => internals.reconcileNow(OWNER), bind, setFileStatus }
}

describe('a folder workspace on a managed Host', () => {
  it('gets its directory though no session or reader asked for it', async () => {
    const { pass, bind } = host(50 * 1024 ** 2)
    await pass()
    expect(bind).toHaveBeenCalledWith('w1', `${ROOT}/${OWNER}/.aeven-projects/w1`)
  })

  it('gets its directory whatever its size', async () => {
    const { pass, bind } = host(5 * 1024 ** 3)
    await pass()
    expect(bind).toHaveBeenCalledWith('w1', `${ROOT}/${OWNER}/.aeven-projects/w1`)
  })

  it('reports a disk failure instead when it would not leave the free share', async () => {
    disk.fits = false
    const { pass, bind, setFileStatus } = host(5 * 1024 ** 3)
    await pass()
    expect(bind).not.toHaveBeenCalled()
    expect(setFileStatus).toHaveBeenCalledWith('w1', { state: 'failed', reason: 'disk' })
  })
})
