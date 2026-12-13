/**
 * A repository workspace that arrives from another device is bound here only once its clone stands on the branch the
 * describing device published: a branch no remote has leaves the workspace unbound, waiting for a copy that has it.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { afterEach, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { WorkspaceRepositories, type SyncedRepository, type WorkspaceRepositoriesOptions } from '../src/repositories.ts'
import type { CheckoutDiscovery } from '../src/discovery.ts'
import { git, networkRemotes, realGit, write } from './devices.ts'

const roots: string[] = []
const fleet: WorkspaceRepositories[] = []
afterEach(async () => {
  for (const repositories of fleet.splice(0)) await repositories.dispose()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

it('leaves a clone that cannot take the published branch unbound', async () => {
  const root = mkdtempSync(join(tmpdir(), 'avn-git-arrival-'))
  roots.push(root)
  const remotes = networkRemotes(join(root, 'remotes'))
  const bare = join(root, 'remotes', 'site.git')
  await git(root, 'init', '--bare', bare)
  const seed = join(root, 'seed')
  write(join(seed, 'index.html'), 'main\n')
  await git(root, 'init', seed)
  await git(seed, 'add', '.')
  await git(seed, 'commit', '-m', 'main')
  await git(seed, 'push', bare, 'HEAD:main')
  const workspace = { id: 'w1', kind: 'remote', owner: 'o1', title: 'Site', isBuiltIn: false }
  const bind = vi.fn(() => Promise.resolve())
  const statuses: unknown[] = []
  const ctx = {
    workspaceRegistry: {
      list: () => [workspace], bind, filesPaused: () => false, fileStatus: () => undefined,
      setFileStatus: (_id: string, status: unknown) => { statuses.push(status) },
    },
    sync: { openDocument: () => Promise.resolve({ doc: new Y.Doc(), close: () => {} }) },
    bail: () => undefined,
    get: () => undefined,
    logger: () => ({ warn: () => {}, info: () => {} }),
  } as unknown as Context
  const options = {
    root: join(root, 'projects'), transferRoot: join(root, 'transfer'), startDelayMs: 0, retryMs: 60_000, minFreeDiskRatio: 0, maxFreeDiskBytes: 0,
    batteryDeferBytes: Number.MAX_SAFE_INTEGER, envFiles: { patterns: [], exclude: [] },
  } as unknown as WorkspaceRepositoriesOptions
  mkdirSync(options.root, { recursive: true })
  const discovery = { find: () => Promise.resolve(undefined) } as unknown as CheckoutDiscovery
  const repositories = new WorkspaceRepositories(ctx, realGit(), discovery, options)
  fleet.push(repositories)
  const internals = repositories as unknown as {
    materialize(account: unknown, owner: string, repoKey: string, workspace: unknown, entry: SyncedRepository): Promise<void>
  }
  const entry: SyncedRepository = { device: 'laptop', remote: `${remotes}site.git`, branch: 'feature', bytes: 1 }
  await internals.materialize({ device: 'cloud', document: { doc: new Y.Doc() } }, 'o1', workspace.id, workspace, entry)
  expect(bind).not.toHaveBeenCalled()
  expect(statuses.at(-1)).toEqual({ state: 'waiting' })
})
