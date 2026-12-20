/**
 * A repository inside a repository workspace's work tree travels as a repository of its own: the describing device
 * publishes it, a device holding the workspace clones it into the same folder, and work in it reaches that copy before
 * a turn. The case is a website folder that is itself a repository, with unrelated history and the same remote, holding
 * the site's repository in `site/`; a copy cloned from the remote then holds the site one folder too high.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { FileSyncFolder, FileSyncFolderId, FileSyncFolderStatus } from '@aeven/file-sync'
import { brandString } from '@aeven/brand'
import type { SessionId } from '@aeven/session'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { WorkspaceRepositories, type SyncedRepository, type WorkspaceRepositoriesOptions } from '../src/repositories.ts'
import type { CheckoutDiscovery } from '../src/discovery.ts'
import { OutputLimitError, type Git, type GitRun } from '../src/git.ts'
import { nestedRepositories } from '../src/nested.ts'
import { git, networkRemotes, realGit, write } from './devices.ts'

const OWNER = 'owner-1'
const WORKSPACE = '236c2042-5516-4167-810b-5ac68b8ed923'
const SESSION = brandString<SessionId>('session-1')
const idle: FileSyncFolderStatus = { state: 'idle', globalBytes: 0, globalFiles: 0, needBytes: 0, needFiles: 0, failedFiles: 0 }

const roots: string[] = []
const fleet: WorkspaceRepositories[] = []
afterEach(async () => {
  for (const repositories of fleet.splice(0)) await repositories.dispose()
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** The account's documents and file transport as every device of it sees them. */
function account() {
  const root = mkdtempSync(join(tmpdir(), 'avn-git-nested-'))
  roots.push(root)
  const remotes = networkRemotes(join(root, 'remotes'))
  const copies = new Map<string, Map<string, Y.Doc>>()
  const copy = (device: string, name: string): Y.Doc => {
    const held = copies.get(name) ?? new Map<string, Y.Doc>()
    copies.set(name, held)
    let doc = held.get(device)
    if (doc === undefined) {
      doc = new Y.Doc()
      const own = doc
      for (const other of held.values()) Y.applyUpdate(own, Y.encodeStateAsUpdate(other), 'remote')
      own.on('update', (update: Uint8Array, origin: unknown) => {
        if (origin === 'remote') return
        for (const [id, other] of held) if (id !== device) Y.applyUpdate(other, update, 'remote')
      })
      held.set(device, own)
    }
    return doc
  }
  const published = new Map<FileSyncFolderId, string>()
  const warnings: string[] = []
  /** The account's devices as it lists them. */
  const listed = [{ id: 'desktop', name: 'The desktop' }]
  /** Devices whose file transport is not running. */
  const offline = new Set<string>()

  /** A device holding the workspace's work tree at `path`, running Git through `runner`. */
  function device(id: string, path: string, runner: Git = realGit(), retryMs = 60_000) {
    const home = join(root, id)
    mkdirSync(home, { recursive: true })
    const workspace = { id: WORKSPACE, kind: 'folder', path, owner: OWNER, isBuiltIn: false, updatedAt: '2026-01-01T00:00:00.000Z' }
    const fileSync = {
      connected: (peer: string) => Promise.resolve(!offline.has(peer)),
      peerId: vi.fn(() => Promise.resolve(`${id}-peer`)),
      share: async (folder: FileSyncFolder) => {
        const from = published.get(folder.id)
        if (from === undefined) published.set(folder.id, folder.path)
        else if (from !== folder.path) {
          rmSync(folder.path, { recursive: true, force: true })
          const { cpSync } = await import('node:fs')
          cpSync(from, folder.path, { recursive: true })
        }
      },
      unshare: () => Promise.resolve(),
      scan: () => Promise.resolve(),
      status: () => idle,
    }
    const ctx = {
      workspaceRegistry: {
        list: () => [workspace],
        get: () => workspace,
        placeSession: () => ({ state: 'filed', workspace }),
        filesPaused: () => false,
        fileStatus: () => undefined,
        setFileStatus: () => {},
      },
      sync: {
        status: () => ({ state: 'ready', device: id }),
        openDocument: (_owner: string, name: string) => Promise.resolve({ doc: copy(id, name), close: () => {} }),
        retireDocument: () => Promise.resolve(),
        devices: () => Promise.resolve(listed),
      },
      bail: () => undefined,
      get: (name: string) => name === 'fileSync' ? fileSync : undefined,
      on: () => () => {},
      logger: () => ({ warn: (message: string) => { warnings.push(`${id}: ${message}`) }, info: () => {} }),
    } as unknown as Context
    const options = {
      root: join(home, 'projects'),
      transferRoot: join(home, 'transfer'),
      startDelayMs: 0,
      retryMs,
      checkpointMaxBytes: 10 * 1024 * 1024,
      checkpointFileConcurrency: 4,
      checkpointSkip: [],
      checkpointDebounceMs: 0,
      handoffWaitMs: 1000,
      handoffStallMs: 1000,
      checkpointStateFile: join(home, 'applied.json'),
      envFiles: { patterns: ['.env', '.env.*'], exclude: [], maxBytes: 1024, maxFiles: 5, maxTotalBytes: 4096 },
    } as unknown as WorkspaceRepositoriesOptions
    const repositories = new WorkspaceRepositories(ctx, runner, {} as CheckoutDiscovery, options)
    fleet.push(repositories)
    const internals = repositories as unknown as {
      passes: { settled: () => Promise<void> }
      applying: Map<string, Promise<void>>
      workState: { writing: Map<string, Promise<void>> }
    }
    /** Run a pass and wait for it and the checkpoints it started. */
    const pass = async (): Promise<void> => {
      repositories.reconcileAll()
      await internals.passes.settled()
      await Promise.all(internals.workState.writing.values())
      // A pass then brings in what other devices left.
      do {
        await new Promise(resolve => setImmediate(resolve))
        await Promise.all([...internals.applying.values(), ...internals.workState.writing.values()])
      } while (internals.applying.size > 0)
    }
    const description = (): SyncedRepository | undefined =>
      copy(id, 'workspace-git/repository-holders').getMap<SyncedRepository>('repositories').get(WORKSPACE)
    const turns = (): string[] => [...copy(id, 'workspace-git/repository-holders').getMap('turns').keys()]
    const checkpoints = (): string[] => [...copy(id, 'workspace-git/repository-holders').getMap('checkpoints').keys()]
    const env = (): Y.Map<string> => copy(id, `workspace-git/env/${WORKSPACE}`).getMap<string>('files')
    return { repositories, pass, description, turns, checkpoints, env, peerId: fileSync.peerId }
  }

  return { root, remotes, device, warnings, offline, listed }
}

/**
 * The website case: the remote holds the site; the desktop's website folder is a repository with unrelated history
 * and the same remote, with the site's own clone in `site/`.
 */
async function website(made: ReturnType<typeof account>) {
  const bare = join(made.root, 'remotes', 'website.git')
  await git(made.root, 'init', '--bare', bare)
  const seed = join(made.root, 'seed')
  write(join(seed, 'index.html'), '<!doctype html>\n')
  write(join(seed, 'src', 'app', 'navigation', 'Navigation.jsx'), 'export const Navigation = 1\n')
  await git(made.root, 'init', seed)
  await git(seed, 'add', '.')
  await git(seed, 'commit', '-m', 'site')
  await git(seed, 'push', bare, 'HEAD:main')
  const remote = `${made.remotes}website.git`

  const folder = join(made.root, 'desktop-home', 'website')
  write(join(folder, 'coming-soon', 'index.html'), 'soon\n')
  await git(made.root, 'init', folder)
  await git(folder, 'add', '.')
  await git(folder, 'commit', '-m', 'coming soon')
  await git(folder, 'remote', 'add', 'origin', remote)
  await git(folder, 'clone', remote, 'site')
  return { remote, folder }
}

// Each test runs some hundred Git processes, which take several times as long on a busy computer.
vi.setConfig({ testTimeout: 20_000 })

describe('a repository inside a repository workspace', () => {
  it('is found inside a work tree whether Git ignores its folder or not', async () => {
    const made = account()
    const { folder } = await website(made)
    write(join(folder, '.gitignore'), 'vendor/\n')
    await git(made.root, 'init', join(folder, 'vendor', 'lib'))
    // A folder outside the work tree is never searched, though a link inside the tree points to it.
    await git(made.root, 'init', join(made.root, 'elsewhere'))
    const { symlinkSync } = await import('node:fs')
    symlinkSync(join(made.root, 'elsewhere'), join(folder, 'linked'))
    expect(await nestedRepositories(realGit(), folder)).toEqual(['site'])
    expect(await nestedRepositories(realGit(), join(folder, 'vendor'))).toEqual([])
  })

  it('is published with its remote and branch in the workspace\'s description', async () => {
    const made = account()
    const { remote, folder } = await website(made)
    const desktop = made.device('desktop', folder)
    await desktop.repositories.attach(OWNER)
    await desktop.pass()
    expect(desktop.description()?.nested).toEqual([{ path: 'site', remote, branch: 'main', bytes: expect.any(Number) as number }])
  })

  it('lists an unchanged work tree\'s files and the repositories inside it once per pass, and their sizes once', async () => {
    const made = account()
    const { folder } = await website(made)
    const real = realGit()
    const calls: string[] = []
    const counting = Object.assign(Object.create(real) as Git, {
      run: (args: readonly string[], run: GitRun) => {
        calls.push(`${run.cwd} ${args.join(' ')}`)
        return real.run(args, run)
      },
    })
    const desktop = made.device('desktop', folder, counting)
    const count = (command: string): number => calls.filter(call => call === `${folder} ${command}`).length
    // Attaching the account runs the first pass.
    await desktop.repositories.attach(OWNER)
    expect(count('ls-files --format=%(objectsize)')).toBe(1)
    expect(count('ls-files -z --others --directory --no-empty-directory')).toBe(1)
    await desktop.pass()
    expect(count('ls-files --format=%(objectsize)')).toBe(1)
    expect(count('ls-files -z --others --directory --no-empty-directory')).toBe(2)
  })

  it('reaches a copy cloned from the remote, at the place it has on the desktop, with the desktop\'s work', async () => {
    const made = account()
    const { remote, folder } = await website(made)
    const navigation = join('src', 'app', 'navigation', 'Navigation.jsx')
    write(join(folder, 'site', navigation), 'export const Navigation = 2\n')
    write(join(folder, '.shots', 'menu.png'), 'pixels')
    const desktop = made.device('desktop', folder)
    await desktop.repositories.attach(OWNER)
    await desktop.pass()

    // The copy another device made from the remote holds the site where the desktop holds the website folder.
    const copy = join(made.root, 'cloud-home', 'copy')
    await git(made.root, 'clone', remote, copy)
    const cloud = made.device('cloud', copy)
    await cloud.repositories.attach(OWNER)
    await cloud.pass()
    expect(existsSync(join(copy, 'site', '.git'))).toBe(true)

    await cloud.repositories.beforeTurn(SESSION, new AbortController().signal)
    expect(readFileSync(join(copy, 'site', navigation), 'utf8')).toBe('export const Navigation = 2\n')
    expect(readFileSync(join(copy, '.shots', 'menu.png'), 'utf8')).toBe('pixels')
    expect(readFileSync(join(copy, 'coming-soon', 'index.html'), 'utf8')).toBe('soon\n')
    // The site no longer stands where the website folder's own files go.
    expect(existsSync(join(copy, navigation))).toBe(false)
  })

  it('is not cloned into a folder that already holds other files', async () => {
    const made = account()
    const { remote, folder } = await website(made)
    const desktop = made.device('desktop', folder)
    await desktop.repositories.attach(OWNER)
    await desktop.pass()

    const copy = join(made.root, 'cloud-home', 'copy')
    await git(made.root, 'clone', remote, copy)
    write(join(copy, 'site', 'notes.md'), 'mine\n')
    const cloud = made.device('cloud', copy)
    await cloud.repositories.attach(OWNER)
    await cloud.pass()
    expect(existsSync(join(copy, 'site', '.git'))).toBe(false)
    expect(readFileSync(join(copy, 'site', 'notes.md'), 'utf8')).toBe('mine\n')
    expect(made.warnings.some(message => message.includes('already holds other files'))).toBe(true)
  })
})

describe('a pass over a work tree nothing changed in', () => {
  /** Real Git that notes each command's folder and subcommand and, as this device's Git does, never refreshes an index. */
  function noting() {
    const real = realGit()
    const calls: string[] = []
    const noted = (args: readonly string[], run: GitRun): GitRun => {
      calls.push(`${run.cwd} ${args[0] ?? ''}`)
      return { ...run, env: { ...run.env, GIT_OPTIONAL_LOCKS: '0' } }
    }
    const runner = Object.assign(Object.create(real) as Git, {
      run: (args: readonly string[], run: GitRun) => real.run(args, noted(args, run)),
      output: (args: readonly string[], run: GitRun) => real.output(args, noted(args, run)),
    })
    return { runner, calls }
  }

  it('lists its nested repositories, its environment files, and its state, and asks Git nothing else', async () => {
    const made = account()
    const { folder } = await website(made)
    const { runner, calls } = noting()
    const desktop = made.device('desktop', folder, runner)
    await desktop.repositories.attach(OWNER)
    await desktop.pass()
    calls.length = 0
    await desktop.pass()
    const of = (path: string): string[] => calls.filter(call => call.startsWith(`${path} `)).map(call => call.slice(path.length + 1)).sort()
    expect(of(folder)).toEqual(['ls-files', 'ls-files', 'status'])
    // The folder inside is asked whether its arrival here is complete.
    expect(of(join(folder, 'site'))).toEqual(['config', 'ls-files', 'status'])
  })

  it('still publishes a remote, a branch, and a commit entry that changed since', async () => {
    const made = account()
    const { folder } = await website(made)
    const desktop = made.device('desktop', folder)
    await desktop.repositories.attach(OWNER)
    await desktop.pass()
    await git(folder, 'remote', 'set-url', 'origin', 'https://git.example.invalid/moved.git')
    await git(join(folder, 'site'), 'switch', '-c', 'menu')
    // A commit entry in a folder Git tracks is listed by the index alone.
    await git(folder, 'clone', join(folder, 'site'), 'coming-soon/inner')
    await git(folder, 'add', 'coming-soon/inner')
    await desktop.pass()
    expect(desktop.description()?.remote).toBe('https://git.example.invalid/moved.git')
    expect(desktop.description()?.nested?.map(({ path, branch }) => [path, branch])).toEqual([['coming-soon/inner', 'menu'], ['site', 'menu']])
  })

  it('finds committed and staged commit entries where the index is too long for one listing', async () => {
    const made = account()
    const { folder } = await website(made)
    await git(folder, 'add', 'site')
    await git(folder, 'commit', '-m', 'site')
    await git(folder, 'clone', join(folder, 'site'), 'coming-soon/inner')
    await git(folder, 'add', 'coming-soon/inner')
    const real = realGit()
    const runner = Object.assign(Object.create(real) as Git, {
      run: (args: readonly string[], run: GitRun) => args.includes('--stage')
        ? Promise.reject(new OutputLimitError('git ls-files printed more than 1 bytes of output'))
        : real.run(args, run),
    })
    expect(await nestedRepositories(runner, folder)).toEqual(['coming-soon/inner', 'site'])
  })
})

describe('environment files that arrived before the first pass', () => {
  it('are restored on a desktop, and one deleted there stays deleted after a restart', async () => {
    const made = account()
    const folder = join(made.root, 'site')
    write(join(folder, '.gitignore'), '.env*\n')
    await git(made.root, 'init', folder)
    await git(folder, 'add', '.')
    await git(folder, 'commit', '-m', 'site')
    const read = (name: string): string | undefined =>
      existsSync(join(folder, name)) ? readFileSync(join(folder, name), 'utf8') : undefined
    /** Start the desktop's Host on what is there, run its first pass, and stop it. */
    const run = async (arrived: Record<string, string>): Promise<void> => {
      const desktop = made.device('desktop', folder)
      for (const [name, text] of Object.entries(arrived)) desktop.env().set(name, Buffer.from(text).toString('base64'))
      await desktop.repositories.attach(OWNER)
      fleet.splice(fleet.indexOf(desktop.repositories), 1)
      await desktop.repositories.dispose()
    }
    await run({ '.env': 'A=1\n' })
    expect(read('.env')).toBe('A=1\n')
    rmSync(join(folder, '.env'))
    await run({ '.env.local': 'B=1\n' })
    expect([read('.env'), read('.env.local')]).toEqual([undefined, 'B=1\n'])
    write(join(folder, '.env.local'), 'B=2\n')
    await run({})
    expect([read('.env'), read('.env.local')]).toEqual([undefined, 'B=2\n'])
  })
})

describe('a repository inside a workspace whose arrival was cut short', () => {
  /** A cloud copy of the website folder, whose description names the site on `branch`. */
  async function arriving(branch: string) {
    const made = account()
    const { remote, folder } = await website(made)
    const path = join(made.root, 'cloud-home', 'copy')
    await git(made.root, 'init', path)
    const cloud = made.device('cloud', path, realGit(), 0)
    const entry = { device: 'desktop', bytes: 1, nested: [{ path: 'site', remote, branch, bytes: 1 }] } as SyncedRepository
    await cloud.repositories.attach(OWNER)
    return { made, folder, path, cloud, entry, site: join(path, 'site') }
  }
  type Arrival = Awaited<ReturnType<typeof arriving>>
  /** One try of the description's nested repositories. */
  const arrive = (of: Arrival): Promise<void> =>
    (of.cloud.repositories as unknown as { arriveNested(workspace: unknown, path: string, nested: unknown): Promise<void> })
      .arriveNested({ id: WORKSPACE }, of.path, of.entry.nested)
  const branch = async (path: string): Promise<string> => (await git(path, 'branch', '--show-current')).trim()
  const push = (of: Arrival): Promise<string> => git(join(of.folder, 'site'), 'push', 'origin', 'HEAD:refs/heads/menu')

  it('takes its published branch once the remote has it', async () => {
    const of = await arriving('menu')
    await arrive(of)
    expect(await branch(of.site)).toBe('main')
    await push(of)
    await arrive(of)
    expect(await branch(of.site)).toBe('menu')
    // Arrived: the branch somebody checks out next is theirs.
    await git(of.site, 'switch', 'main')
    await arrive(of)
    expect(await branch(of.site)).toBe('main')
  })

  it('stays on its branch while somebody changes or committed files in it', async () => {
    const of = await arriving('menu')
    await arrive(of)
    await push(of)
    write(join(of.site, 'index.html'), 'changed\n')
    await arrive(of)
    expect(await branch(of.site)).toBe('main')
    expect(readFileSync(join(of.site, 'index.html'), 'utf8')).toBe('changed\n')
    await git(of.site, 'commit', '-am', 'changed')
    await arrive(of)
    expect(await branch(of.site)).toBe('main')
  })

  /** Leave what a clone killed while it checked files out leaves, with the given files. */
  async function killedClone(of: Arrival, files: readonly string[]): Promise<void> {
    await git(of.path, 'clone', '--no-checkout', '-c', 'aeven.arriving=..', of.entry.nested?.[0]?.remote ?? '', of.site)
    for (const file of files) write(join(of.site, file), 'mine\n')
  }

  it('is cloned again after this device was killed while it cloned', async () => {
    const of = await arriving('main')
    await killedClone(of, [])
    await arrive(of)
    expect(readFileSync(join(of.site, 'index.html'), 'utf8')).toBe('<!doctype html>\n')
    expect((await git(of.site, 'status', '--porcelain')).trim()).toBe('')
  })

  it('takes its published branch after this device was killed between its clone and that branch', async () => {
    const of = await arriving('menu')
    await push(of)
    await git(of.path, 'clone', '-c', 'aeven.arriving=..', of.entry.nested?.[0]?.remote ?? '', of.site)
    await arrive(of)
    expect(await branch(of.site)).toBe('menu')
  })

  it('keeps the files that lie in a clone this device was killed in, and publishes none of it as deleted', async () => {
    const of = await arriving('main')
    await killedClone(of, ['notes.md'])
    await arrive(of)
    expect(readFileSync(join(of.site, 'notes.md'), 'utf8')).toBe('mine\n')
    await of.cloud.pass()
    expect(of.cloud.checkpoints().some(key => key.includes('site'))).toBe(false)
  })

  it('gets the submodules that could not be cloned with it', async () => {
    const of = await arriving('main')
    const lib = join(of.made.root, 'remotes', 'lib.git')
    await git(of.made.root, 'init', '--bare', lib)
    await git(join(of.folder, 'site'), 'push', lib, 'HEAD:main')
    await git(join(of.folder, 'site'), 'submodule', 'add', `${of.made.remotes}lib.git`, 'lib')
    await git(join(of.folder, 'site'), 'commit', '-m', 'lib')
    await git(join(of.folder, 'site'), 'push', 'origin', 'HEAD:main')
    renameSync(lib, `${lib}.away`)
    await arrive(of)
    expect(existsSync(join(of.site, 'index.html'))).toBe(true)
    expect(existsSync(join(of.site, 'lib', 'index.html'))).toBe(false)
    renameSync(`${lib}.away`, lib)
    await arrive(of)
    expect(existsSync(join(of.site, 'lib', 'index.html'))).toBe(true)
  })
})

describe('a turn on one device', () => {
  /** A repository both devices hold. */
  async function shared() {
    const made = account()
    const { remote } = await website(made)
    const at = async (id: string) => {
      const path = join(made.root, `${id}-home`, 'site')
      await git(made.root, 'clone', remote, path)
      const device = made.device(id, path)
      await device.repositories.attach(OWNER)
      await device.pass()
      return { ...device, page: join(path, 'index.html') }
    }
    return { made, desktop: await at('desktop'), cloud: await at('cloud') }
  }
  const signal = new AbortController().signal

  it('shows its changes on the other device without a turn there', async () => {
    const { desktop, cloud } = await shared()
    await desktop.repositories.beforeTurn(SESSION, signal)
    write(desktop.page, 'changed\n')
    desktop.repositories.turnEnded(SESSION)
    await vi.waitFor(() => { expect(readFileSync(cloud.page, 'utf8')).toBe('changed\n') }, 10_000)
    // Git still writes in the copy when the file appears: the pass ends after the apply.
    await cloud.pass()
  })

  it('is waited for by the next turn and by a publish on the other device', async () => {
    const { desktop, cloud } = await shared()
    await desktop.repositories.beforeTurn(SESSION, signal)
    const order: string[] = []
    const publish = cloud.repositories.missingFrom(SESSION, signal).then((missing) => {
      order.push(`publish ${readFileSync(cloud.page, 'utf8').trim()}`)
      return missing
    })
    const turn = cloud.repositories.beforeTurn(SESSION, signal).then(() => { order.push(`turn ${readFileSync(cloud.page, 'utf8').trim()}`) })
    write(desktop.page, 'changed\n')
    desktop.repositories.turnEnded(SESSION)
    expect(await publish).toBeUndefined()
    await turn
    expect(order.sort()).toEqual(['publish changed', 'turn changed'])
  })

  it('whose device never finishes it is named to a publish on the other device', async () => {
    const { desktop, cloud } = await shared()
    await desktop.repositories.beforeTurn(SESSION, signal)
    expect(await cloud.repositories.missingFrom(SESSION, signal)).toEqual({ device: 'The desktop', connected: true })
  })

  it('whose device left before it sent the work is named without a wait, unless the account no longer lists it', async () => {
    const { made, desktop, cloud } = await shared()
    await desktop.repositories.beforeTurn(SESSION, signal)
    made.offline.add('desktop-peer')
    expect(await cloud.repositories.missingFrom(SESSION, signal)).toEqual({ device: 'The desktop', connected: false })
    made.listed.length = 0
    expect(await cloud.repositories.missingFrom(SESSION, signal)).toBeUndefined()
  })

  it('made in the Files pane is stated before the save answers', async () => {
    const { desktop } = await shared()
    await desktop.repositories.edited(SESSION)
    expect(desktop.turns()).toEqual([SESSION])
    await desktop.repositories.released(OWNER, SESSION)
  })

  it('that ended before the device knew its peer leaves no statement behind', async () => {
    const { desktop } = await shared()
    const peer: PromiseWithResolvers<string> = Promise.withResolvers()
    desktop.peerId.mockImplementationOnce(() => peer.promise)
    await desktop.repositories.beforeTurn(SESSION, signal)
    await desktop.repositories.released(OWNER, SESSION)
    peer.resolve('desktop-peer')
    await new Promise(resolve => setImmediate(resolve))
    expect(desktop.turns()).toEqual([])
  })
})
