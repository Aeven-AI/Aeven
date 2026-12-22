/**
 * On a Host serving many accounts, every repository workspace of an attached account arrives without a turn or a
 * reader asking for it, whatever its size, so its files are on that Host while the account's other devices are off.
 */
import type { Context } from '@deepseek-ai/cordis'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { WorkspaceRepositories, type SyncedRepository, type WorkspaceRepositoriesOptions } from '../src/repositories.ts'
import type { CheckoutDiscovery } from '../src/discovery.ts'
import { realGit, write } from './devices.ts'

const OWNER = 'o1'

const fleet: WorkspaceRepositories[] = []
afterEach(async () => {
  for (const repositories of fleet.splice(0)) await repositories.dispose()
  vi.restoreAllMocks()
})

/** A managed Host attached to an account whose desktop described one repository workspace of `bytes`. */
function host(bytes: number, paused = false, managedRoot = '/managed-root-that-does-not-exist') {
  const doc = new Y.Doc()
  const workspace = {
    id: 'w1', kind: 'remote', owner: OWNER, title: 'HyperMarkdown', isBuiltIn: false, updatedAt: '2026-12-06T00:00:00.000Z',
  }
  const setFileStatus = vi.fn()
  const ctx = {
    workspaceRegistry: {
      list: () => [workspace],
      get: () => workspace,
      filesPaused: () => paused,
      fileStatus: () => undefined,
      setFileStatus,
    },
    sync: {
      status: () => ({ state: 'ready', device: 'cloud' }),
      openDocument: () => Promise.resolve({ doc, close: () => {} }),
      retireDocument: () => Promise.resolve(),
    },
    bail: () => undefined,
    get: () => undefined,
    logger: () => ({ warn: () => {}, info: () => {} }),
  } as unknown as Context
  const options = {
    managedRoot,
    startDelayMs: 0,
    envFiles: { patterns: [], exclude: [], maxBytes: 0, maxFiles: 0, maxTotalBytes: 0 },
  } as unknown as WorkspaceRepositoriesOptions
  const repositories = new WorkspaceRepositories(ctx, realGit(), {} as CheckoutDiscovery, options)
  fleet.push(repositories)
  const entry = { remote: 'https://github.com/example/hypermarkdown.git', bytes, device: 'desktop' } as SyncedRepository
  doc.getMap<SyncedRepository>('repositories').set('w1', entry)
  const internals = repositories as unknown as {
    materialize(account: unknown, owner: string, repoKey: string, workspace: unknown, entry: SyncedRepository): Promise<void>
    serve(owner: string): Promise<void>
  }
  const materialize = vi.spyOn(internals, 'materialize').mockResolvedValue(undefined)
  const serve = vi.spyOn(internals, 'serve').mockResolvedValue(undefined)
  return { repositories, workspace, materialize, serve, setFileStatus }
}

describe('a repository workspace on a managed Host', () => {
  it('arrives once the account attaches, though no session or reader asked for it', async () => {
    const { repositories, workspace, materialize } = host(21 * 1024 ** 2)
    await repositories.attach(OWNER)
    expect(materialize).toHaveBeenCalledTimes(1)
    expect(materialize).toHaveBeenCalledWith(
      expect.anything(), OWNER, workspace.id, workspace, expect.objectContaining({ bytes: 21 * 1024 ** 2 }), undefined,
    )
  })

  it('arrives whatever its size', async () => {
    const { repositories, materialize } = host(5 * 1024 ** 3)
    await repositories.attach(OWNER)
    expect(materialize).toHaveBeenCalledTimes(1)
  })

  it.skipIf(process.platform === 'win32')('arrives although a previous run left transfer folders closed to the Host', async () => {
    const root = mkdtempSync(join(tmpdir(), 'avn-managed-'))
    const transfer = join(root, OWNER, '.aeven-projects', '.transfer')
    const closed = join(transfer, 'checkpoints', 'c1', 'untracked', '.shots')
    write(join(closed, 'menu.png'), 'pixels')
    chmodSync(closed, 0o550)
    try {
      const { repositories, materialize } = host(21 * 1024 ** 2, false, root)
      await repositories.attach(OWNER)
      expect(existsSync(transfer)).toBe(false)
      expect(materialize).toHaveBeenCalledTimes(1)
    } finally {
      if (existsSync(closed)) chmodSync(closed, 0o750)
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('clears transfer folders that file sync marks again meanwhile', async () => {
    const root = mkdtempSync(join(tmpdir(), 'avn-managed-'))
    const transfer = join(root, OWNER, '.aeven-projects', '.transfer')
    const folders = Array.from({ length: 20 }, (_, index) => join(transfer, 'incoming', `c${String(index)}`))
    for (const folder of folders) write(join(folder, 'meta.json'), '{}')
    // As Syncthing does for the folders of a previous run until it is told to let go of them.
    const until = Date.now() + 150
    const mark = (): void => {
      for (const folder of folders) {
        try {
          mkdirSync(join(folder, '.stfolder'))
        } catch (_markedOrDeletedAlready) {
          // EEXIST while the mark stands, ENOENT once the folder is gone: neither leaves anything to do.
        }
      }
      if (Date.now() < until) setImmediate(mark)
    }
    mark()
    try {
      const { repositories, materialize } = host(21 * 1024 ** 2, false, root)
      await repositories.attach(OWNER)
      expect(existsSync(transfer)).toBe(false)
      expect(materialize).toHaveBeenCalledTimes(1)
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 5 })
    }
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('arrives and serves although the transfer folders of a previous run cannot be deleted', async () => {
    const root = mkdtempSync(join(tmpdir(), 'avn-managed-'))
    const projects = join(root, OWNER, '.aeven-projects')
    write(join(projects, '.transfer', 'incoming', 'c1', 'meta.json'), '{}')
    chmodSync(projects, 0o550)
    try {
      const { repositories, materialize, serve } = host(21 * 1024 ** 2, false, root)
      await repositories.attach(OWNER)
      expect(existsSync(join(projects, '.transfer'))).toBe(true)
      expect(materialize).toHaveBeenCalledTimes(1)
      expect(serve).toHaveBeenCalledWith(OWNER)
    } finally {
      chmodSync(projects, 0o750)
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('stays away while the account paused file sync, and reports it stopped', async () => {
    const { repositories, materialize, setFileStatus } = host(21 * 1024 ** 2, true)
    await repositories.attach(OWNER)
    expect(materialize).not.toHaveBeenCalled()
    expect(setFileStatus).toHaveBeenCalledWith('w1', { state: 'stopped' })
  })
})
