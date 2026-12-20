/**
 * A shared project on a Host serving many accounts: every member account's workspace of it is bound to one work tree,
 * which one pass brings while the others wait, and which no member's apply changes under another member's turn. While
 * the project does not sync here, nothing of it is published in a member's own account.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { brandString } from '@aeven/brand'
import { SessionId } from '@aeven/session'
import type { WorkspaceId } from '@aeven/workspace'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { WorkspaceRepositories, type SyncedRepository, type WorkspaceRepositoriesOptions } from '../src/repositories.ts'
import type { CheckoutDiscovery } from '../src/discovery.ts'
import type { Git, GitRun } from '../src/git.ts'
import { git, networkRemotes, realGit, write } from './devices.ts'

const PROJECT = 'a'.repeat(32)
const SCOPE = `project-${PROJECT}`
const HOLDERS = 'workspace-git/repository-holders'

const roots: string[] = []
const fleet: WorkspaceRepositories[] = []
afterEach(async () => {
  for (const repositories of fleet.splice(0)) await repositories.dispose()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
  vi.restoreAllMocks()
})

interface Workspace { id: string; kind: 'remote' | 'folder'; owner: string; title: string; isBuiltIn: boolean; path?: string }

/** What the Host starts with; `on` is the root of one that was killed. */
interface Setup { runner?: Git; members?: string[]; personal?: boolean; ready?: boolean; on?: string; startDelayMs?: number }

/** A managed Host where `alice` and `bob` each have a workspace, both linked to one project unless `personal`. */
function host(setup: Setup = {}) {
  const root = setup.on ?? realpathSync(mkdtempSync(join(tmpdir(), 'avn-git-project-')))
  if (setup.on === undefined) roots.push(root)
  const managedRoot = join(root, 'managed')
  mkdirSync(managedRoot, { recursive: true })
  const members = new Set(setup.members ?? ['alice', 'bob'])
  const workspaces: Workspace[] = ['alice', 'bob'].map(owner => ({ id: `w-${owner}`, kind: 'remote', owner, title: 'Site', isBuiltIn: false }))
  const docs = new Map<string, Y.Doc>()
  const doc = (scope: string, name = HOLDERS): Y.Doc => {
    const key = `${scope} ${name}`
    const held = docs.get(key) ?? new Y.Doc()
    docs.set(key, held)
    return held
  }
  const warnings: string[] = []
  const sync = { ready: setup.ready ?? true }
  const ctx = {
    workspaceRegistry: {
      list: () => workspaces,
      get: (id: string) => workspaces.find(workspace => workspace.id === id),
      filesPaused: () => false,
      fileStatus: () => undefined,
      setFileStatus: () => {},
      placeSession: (session: string) => ({ state: 'filed', workspace: workspaces.find(({ owner }) => session.startsWith(owner)) }),
      bind: (id: string, path: string) => {
        const workspace = workspaces.find(candidate => candidate.id === id)
        if (workspace !== undefined) Object.assign(workspace, { kind: 'folder', path: realpathSync(path) })
        return Promise.resolve(workspace)
      },
    },
    sync: {
      status: (scope: string) => scope === SCOPE && !sync.ready ? { state: 'disabled' } : { state: 'ready', device: 'cloud' },
      openDocument: (scope: string, name: string) => Promise.resolve({ doc: doc(scope, name), close: () => {} }),
      retireDocument: () => Promise.resolve(),
      projectMembers: () => members,
    },
    bail: () => setup.personal === true ? undefined : PROJECT,
    get: () => undefined,
    on: () => () => {},
    logger: () => ({ warn: (message: string) => { warnings.push(message) }, info: () => {} }),
  } as unknown as Context
  const options = {
    managedRoot,
    startDelayMs: setup.startDelayMs ?? 0, retryMs: 60_000, minFreeDiskRatio: 0, maxFreeDiskBytes: 0, prepareDependencies: false,
    checkpointStateFile: join(root, 'applied.json'),
    envFiles: { patterns: ['.env'], exclude: [], maxBytes: 1024, maxFiles: 5, maxTotalBytes: 1024 },
  } as unknown as WorkspaceRepositoriesOptions
  const repositories = new WorkspaceRepositories(ctx, setup.runner ?? realGit(), {} as CheckoutDiscovery, options)
  // A Host that stopped ends nothing it began.
  const stopped = (): void => { fleet.splice(fleet.indexOf(repositories), 1) }
  fleet.push(repositories)
  return { stopped, root, repositories, workspaces, doc, warnings, sync, members, copy: join(managedRoot, '.projects', PROJECT) }
}

/** A bare repository with one commit that `https://` remotes reach, and its description. */
async function described(root: string): Promise<SyncedRepository> {
  const bare = join(root, 'remotes', 'site.git')
  await git(root, 'init', '--bare', bare)
  const seed = join(root, 'seed')
  write(join(seed, 'index.html'), 'site\n')
  write(join(seed, 'src', 'app.js'), 'app\n')
  await git(root, 'init', seed)
  await git(seed, 'add', '.')
  await git(seed, 'commit', '-m', 'site')
  await git(seed, 'push', bare, 'HEAD:main')
  return { device: 'desktop', remote: `${networkRemotes(join(root, 'remotes'))}site.git`, branch: 'main', bytes: 1 }
}

/** Put a work tree where a workspace is bound. */
async function bound(workspace: Workspace | undefined, path: string): Promise<void> {
  if (workspace === undefined) throw new Error('no workspace')
  if (!existsSync(join(path, '.git'))) await git(join(path, '..'), 'init', path)
  Object.assign(workspace, { kind: 'folder', path })
}

describe('a pass over several workspaces', () => {
  it('describes the others when Git cannot read one', async () => {
    const made = host({ personal: true })
    const [broken] = made.workspaces
    const broke = join(made.root, 'broken')
    mkdirSync(join(broke, '.git'), { recursive: true })
    Object.assign(broken ?? {}, { kind: 'folder', path: broke })
    const other: Workspace = { id: 'w-other', kind: 'remote', owner: 'alice', title: 'Other', isBuiltIn: false }
    made.workspaces.push(other)
    await bound(other, join(made.root, 'other'))
    await made.repositories.attach('alice')
    expect([...made.doc('alice').getMap('repositories').keys()]).toEqual(['w-other'])
    expect(made.warnings.some(warning => warning.includes('reconciling'))).toBe(true)
  })
})

describe('a repository somebody asks for on a managed Host', () => {
  it.each([['of an account', true], ['of a shared project', false]] as const)('arrives before the first pass: one %s', async (_name, personal) => {
    const made = host({ personal, startDelayMs: 60_000 })
    const entry = await described(made.root)
    made.doc(personal ? 'alice' : SCOPE).getMap('repositories').set(personal ? 'w-alice' : PROJECT, entry)
    void made.repositories.attach('alice')
    await made.repositories.fetchWorkspace(brandString<WorkspaceId>('w-alice'), new AbortController().signal)
    expect(readFileSync(join(made.workspaces[0]?.path ?? '', 'index.html'), 'utf8')).toBe('site\n')
  })
})

describe('a shared project on a managed Host', () => {
  it('arrives once when two member accounts\' passes bring it at the same time', async () => {
    const clones: string[] = []
    const real = realGit()
    const runner = Object.assign(Object.create(real) as Git, {
      run: async (args: readonly string[], run: GitRun) => {
        if (args.includes('clone')) clones.push(run.cwd)
        return await real.run(args, run)
      },
    })
    const made = host({ runner })
    made.doc(SCOPE).getMap('repositories').set(PROJECT, await described(made.root))
    await Promise.all([made.repositories.attach('alice'), made.repositories.attach('bob')])
    expect(clones).toHaveLength(1)
    expect(made.workspaces.map(({ kind, path }) => [kind, path])).toEqual([['folder', made.copy], ['folder', made.copy]])
    expect(readFileSync(join(made.copy, 'index.html'), 'utf8')).toBe('site\n')
    expect(made.warnings).toEqual([])
  })

  /** A command that never ends, as one of a Host that was killed, and the moment it got there. */
  function killed(command: (name: string, args: readonly string[], run: GitRun) => Promise<void> | undefined) {
    const there: PromiseWithResolvers<void> = Promise.withResolvers()
    const real = realGit()
    const hold = async (doing: Promise<void>): Promise<never> => {
      await doing
      there.resolve()
      return await new Promise(() => {})
    }
    const runner = Object.assign(Object.create(real) as Git, {
      run: async (args: readonly string[], run: GitRun) => {
        const doing = args.includes('clone') ? command('clone', args, run) : undefined
        return doing === undefined ? await real.run(args, run) : await hold(doing)
      },
      tool: async (argv: readonly string[], run: GitRun) => {
        const doing = command(argv[0] ?? '', argv, run)
        return doing === undefined ? await real.tool(argv, run) : await hold(doing)
      },
    })
    return { runner, there: there.promise }
  }

  /** Start a Host on what a killed one left, and expect the whole repository with nothing changed in it. */
  async function startsAgain(dead: ReturnType<typeof host>, entry: SyncedRepository) {
    dead.stopped()
    const next = host({ on: dead.root })
    next.doc(SCOPE).getMap('repositories').set(PROJECT, entry)
    await next.repositories.attach('alice')
    expect(next.workspaces[0]?.path).toBe(next.copy)
    expect(readFileSync(join(next.copy, 'index.html'), 'utf8')).toBe('site\n')
    expect(readFileSync(join(next.copy, 'src', 'app.js'), 'utf8')).toBe('app\n')
    return next
  }

  it.each([['while it fetched', false], ['while it checked files out', true]] as const)(
    'arrives whole after the Host was killed %s', async (_when, files) => {
      const { runner, there } = killed((name, args, run) => name !== 'clone' ? undefined : (async () => {
        // What `git clone` has written by then; the index comes last.
        const remote = args[args.indexOf('--') + 1] ?? ''
        await realGit().output(['init'], run)
        await realGit().output(['remote', 'add', 'origin', remote], run)
        if (!files) return
        await realGit().output(['fetch', 'origin'], run)
        await realGit().output(['update-ref', 'refs/heads/main', 'origin/main'], run)
        write(join(run.cwd, 'index.html'), 'si')
      })())
      const dead = host({ runner })
      const entry = await described(dead.root)
      dead.doc(SCOPE).getMap('repositories').set(PROJECT, entry)
      void dead.repositories.attach('alice')
      await there
      const next = await startsAgain(dead, entry)
      expect(await git(next.copy, 'status', '--porcelain')).toBe('')
    },
  )

  it('arrives whole after the Host was killed while the finished clone moved in, and keeps a file made meanwhile', async () => {
    let moves = 0
    const { runner, there } = killed((name, argv, run) => name !== 'mv' || moves++ > 0 ? undefined : (async () => {
      const real = realGit()
      await real.tool(['mv', '-n', '--', argv.find(entry => entry.endsWith('index.html')) ?? '', '.'], run)
      write(join(run.cwd, 'src', 'mine.js'), 'mine\n')
    })())
    const dead = host({ runner })
    const entry = await described(dead.root)
    dead.doc(SCOPE).getMap('repositories').set(PROJECT, entry)
    void dead.repositories.attach('alice')
    await there
    expect(existsSync(join(dead.copy, '.git'))).toBe(false)
    const next = await startsAgain(dead, entry)
    expect(readFileSync(join(next.copy, 'src', 'mine.js'), 'utf8')).toBe('mine\n')
    expect(await git(next.copy, 'status', '--porcelain', '--untracked-files=all')).toBe('?? src/mine.js\n')
  })

  it('leaves files the project\'s folder already holds without a repository', async () => {
    const made = host()
    made.doc(SCOPE).getMap('repositories').set(PROJECT, await described(made.root))
    write(join(made.copy, 'notes.md'), 'ours\n')
    await made.repositories.attach('alice')
    expect(readdirSync(made.copy)).toEqual(['notes.md'])
  })

  it('is not changed under one member\'s turn by another member\'s turn or reader', async () => {
    const made = host()
    const path = join(made.root, 'copy')
    for (const workspace of made.workspaces) await bound(workspace, path)
    const { workState } = made.repositories as unknown as { workState: { apply(): Promise<undefined>; flush(): void } }
    const apply = vi.spyOn(workState, 'apply').mockResolvedValue(undefined)
    const signal = new AbortController().signal
    await made.repositories.beforeTurn(SessionId('alice-1'), signal)
    expect(apply).toHaveBeenCalledTimes(1)
    await made.repositories.beforeTurn(SessionId('bob-1'), signal)
    await made.repositories.wantedForReading(SessionId('bob-2'), signal)
    expect(apply).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['its scope is not open', { ready: false }], ['the account has not joined it', { members: [] }],
  ] as const)('publishes nothing in the member\'s own account while %s', async (_case, state) => {
    const made = host({ ...state, members: 'members' in state ? [...state.members] : ['alice', 'bob'] })
    await bound(made.workspaces[0], join(made.root, 'copy'))
    await made.repositories.attach('alice')
    expect(made.doc('alice').getMap('repositories').size).toBe(0)
    expect(made.doc('alice').getMap('holders').size).toBe(0)
    made.sync.ready = true
    made.members.add('alice')
    await (made.repositories as unknown as { reconcile(owner: string): Promise<void> }).reconcile('alice')
    expect(made.doc('alice').getMap('holders').size).toBe(0)
    expect(made.doc(SCOPE).getMap('holders').toJSON()).toEqual({ [`${PROJECT}/cloud`]: true })
  })

  it('is no longer held by this Host once no member\'s workspace here holds it', async () => {
    const made = host()
    const path = join(made.root, 'copy')
    for (const workspace of made.workspaces) await bound(workspace, path)
    await made.repositories.attach('alice')
    const holders = made.doc(SCOPE).getMap('holders')
    const internals = made.repositories as unknown as { reconcile(owner: string): Promise<void> }
    const pass = (): Promise<void> => internals.reconcile('alice')
    holders.set(`${PROJECT}/desktop`, true)
    made.workspaces.splice(0, 1)
    await pass()
    expect(holders.has(`${PROJECT}/cloud`)).toBe(true)
    made.workspaces.splice(0, 1)
    await pass()
    expect(holders.toJSON()).toEqual({ [`${PROJECT}/desktop`]: true })
  })
})

it('gives a repository already here the environment files published while a managed Host was off, and later ones', async () => {
  const made = host({ personal: true })
  const path = join(made.root, 'copy')
  await bound(made.workspaces[0], path)
  const files = made.doc('alice', 'workspace-git/env/w-alice').getMap<string>('files')
  files.set('.env', Buffer.from('KEY=1\n').toString('base64'))
  const { git: runner } = made.repositories as unknown as { git: Git }
  // GNU `cp` alone knows `--update=none`; the copy itself is what counts here.
  vi.spyOn(runner, 'tool').mockImplementation(async (argv, run) => {
    const { cpSync } = await import('node:fs')
    cpSync(argv.at(-2) ?? '', run.cwd, { recursive: true, force: false })
    return { exitCode: 0, stdout: '', stderr: '' }
  })
  await made.repositories.attach('alice')
  expect(readFileSync(join(path, '.env'), 'utf8')).toBe('KEY=1\n')
  const later = new Y.Doc()
  Y.applyUpdate(later, Y.encodeStateAsUpdate(made.doc('alice', 'workspace-git/env/w-alice')))
  later.getMap<string>('files').set('web/.env', Buffer.from('KEY=2\n').toString('base64'))
  Y.applyUpdate(made.doc('alice', 'workspace-git/env/w-alice'), Y.encodeStateAsUpdate(later))
  await vi.waitFor(() => { expect(readFileSync(join(path, 'web', '.env'), 'utf8')).toBe('KEY=2\n') })
})
