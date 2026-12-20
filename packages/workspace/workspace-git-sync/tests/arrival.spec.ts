/**
 * A repository workspace that arrives from another device is bound here only once its clone stands on the branch the
 * describing device published: a branch no remote has leaves the workspace unbound, waiting for a copy that has it. A
 * copy from another device brings a repository whose Git LFS objects that device's bundle does not hold.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { afterEach, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { WorkspaceRepositories, type SyncedRepository, type WorkspaceRepositoriesOptions } from '../src/repositories.ts'
import type { CheckoutDiscovery } from '../src/discovery.ts'
import type { Git, GitRun } from '../src/git.ts'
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

it.skipIf(process.platform === 'win32')('copies a repository with Git LFS files from a device whose bundle holds no LFS objects', async () => {
  const root = mkdtempSync(join(tmpdir(), 'avn-git-arrival-'))
  roots.push(root)
  const source = join(root, 'laptop')
  write(join(source, '.gitattributes'), '*.bin filter=lfs\n')
  write(join(source, 'data.bin'), 'pointer\n')
  await git(root, 'init', source)
  await git(source, 'add', '.')
  await git(source, 'commit', '-m', 'data')
  await git(source, 'switch', '-c', 'feature')
  write(join(source, 'more.bin'), 'pointer\n')
  await git(source, 'add', '.')
  await git(source, 'commit', '-m', 'more')
  await git(source, 'switch', 'main')
  // As Git LFS does, the filter fails on an object `origin` cannot give, unless it is told to leave the pointers.
  const config = join(root, 'gitconfig')
  write(config, '[filter "lfs"]\n\tclean = cat\n\tsmudge = "test \\"$GIT_LFS_SKIP_SMUDGE\\" = 1 && cat"\n\trequired = true\n')
  const real = realGit()
  const withLfs = (run: GitRun): GitRun => ({ ...run, env: { ...run.env, GIT_CONFIG_GLOBAL: config } })
  const runner = Object.assign(Object.create(real) as Git, {
    run: (args: readonly string[], run: GitRun) => real.run(args, withLfs(run)),
    output: (args: readonly string[], run: GitRun) => real.output(args, withLfs(run)),
  })
  const doc = new Y.Doc()
  doc.getMap('holders').set('w1/laptop', true)
  const requests = doc.getMap<Record<string, unknown>>('requests')
  let served: Promise<void> | undefined
  const fileSync = {
    peerId: () => Promise.resolve('cloud-peer'),
    share: () => Promise.resolve(),
    unshare: () => Promise.resolve(),
    status: () => ({ state: 'idle', needFiles: 0, failedFiles: 0 }),
  }
  const ctx = {
    workspaceRegistry: {}, get: (name: string) => name === 'fileSync' ? fileSync : undefined, on: () => () => {},
    logger: () => ({ warn: () => {}, info: () => {} }),
  } as unknown as Context
  const options = {
    transferRoot: join(root, 'transfer'), startDelayMs: 0, copyAnswerMs: 10_000, copyTimeoutMs: 10_000, envFiles: { patterns: [], exclude: [] },
  } as unknown as WorkspaceRepositoriesOptions
  const repositories = new WorkspaceRepositories(ctx, runner, {} as CheckoutDiscovery, options)
  fleet.push(repositories)
  const internals = repositories as unknown as {
    copy(account: unknown, owner: string, repoKey: string, checkout: unknown, directory: string): Promise<boolean>
    requestWaiters: Set<() => void>
  }
  requests.observe(() => {
    const request = requests.get('w1/cloud')
    if (request?.state === 'requested') {
      served ??= (async () => {
        const folder = join(options.transferRoot, String(request.folder))
        mkdirSync(folder, { recursive: true })
        const bundle = join(folder, 'repository.bundle')
        await git(source, 'bundle', 'create', bundle, '--all')
        requests.set('w1/cloud', { ...request, state: 'ready', holder: 'laptop-peer', bytes: statSync(bundle).size })
      })()
    }
    for (const wake of internals.requestWaiters) wake()
  })
  const directory = join(root, 'copy')
  mkdirSync(directory)
  const account = { device: 'cloud', document: { doc } }
  expect(await internals.copy(account, 'o1', 'w1', { remote: undefined, branch: 'feature' }, directory)).toBe(true)
  await served
  expect(readFileSync(join(directory, 'data.bin'), 'utf8')).toBe('pointer\n')
  expect(readFileSync(join(directory, 'more.bin'), 'utf8')).toBe('pointer\n')
})
