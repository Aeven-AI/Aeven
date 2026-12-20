/**
 * Work done on one device reaches another device's copy of the repository through a checkpoint, with real Git on both:
 * tracked changes, untracked files, and commits no remote has, in every copy the receiving device makes.
 */
import { createHash } from 'node:crypto'
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { brandString } from '@aeven/brand'
import type { WorkspaceId } from '@aeven/workspace'
import { OutputLimitError, type Git, type GitRun } from '../src/git.ts'
import { repositoryUnit } from '../src/nested.ts'
import { travels } from '../src/work-state.ts'
import { account, git, realGit, write } from './devices.ts'

const workspace = repositoryUnit(brandString<WorkspaceId>('11111111-1111-4111-8111-111111111111'))
const signal = new AbortController().signal

const accounts: Array<ReturnType<typeof account>> = []
afterEach(async () => {
  for (const made of accounts.splice(0)) await made.dispose()
})

/** An account with a remote holding one commit, a desktop with a clone of it, and a cloud device. */
async function setup() {
  const made = account()
  accounts.push(made)
  const remote = join(made.root, 'origin.git')
  await git(made.root, 'init', '--bare', remote)
  const seed = join(made.root, 'seed')
  write(join(seed, 'src', 'app.jsx'), 'export const app = 1\n')
  await git(made.root, 'init', seed)
  await git(seed, 'add', '.')
  await git(seed, 'commit', '-m', 'first')
  await git(seed, 'push', remote, 'HEAD:main')
  const desktop = made.device('desktop')
  const cloud = made.device('cloud')
  const clone = async (to: string): Promise<string> => {
    await git(made.root, 'clone', remote, to)
    return to
  }
  return { made, remote, desktop, cloud, clone }
}

describe('work from another device', () => {
  it('reaches a clone: tracked changes, untracked files, and unpushed commits', async () => {
    const { desktop, cloud, clone } = await setup()
    const here = await clone(join(desktop.home, 'site'))
    write(join(here, 'src', 'nav.jsx'), 'export const nav = 1\n')
    await git(here, 'add', '.')
    await git(here, 'commit', '-m', 'nav')
    write(join(here, 'src', 'app.jsx'), 'export const app = 2\n')
    write(join(here, '.shots', 'menu.png'), 'pixels')
    await desktop.state.checkpoint('owner', workspace, here)

    const there = await clone(join(cloud.home, 'copy'))
    await cloud.state.apply('owner', workspace, there, signal)
    expect(readFileSync(join(there, 'src', 'nav.jsx'), 'utf8')).toBe('export const nav = 1\n')
    expect(readFileSync(join(there, 'src', 'app.jsx'), 'utf8')).toBe('export const app = 2\n')
    expect(readFileSync(join(there, '.shots', 'menu.png'), 'utf8')).toBe('pixels')
  })

  it.each([['without skipped folders', []], ['with skipped folders', ['.npm']]] as const)(
    'is looked for in an unchanged work tree with one listing of it %s, and keeps the checkpoint\'s id', async (_name, skip) => {
      const { made, clone } = await setup()
      const real = realGit()
      const calls: string[] = []
      const runner = Object.assign(Object.create(real) as Git, {
        output: (args: readonly string[], run: GitRun) => {
          calls.push(args[0] ?? '')
          return real.output(args, run)
        },
        run: (args: readonly string[], run: GitRun) => {
          calls.push(args[0] ?? '')
          return real.run(args, run)
        },
      })
      const desktop = made.device('counted', false, 4096, skip, runner)
      const here = await clone(join(desktop.home, 'site'))
      await desktop.state.checkpoint('owner', workspace, here)
      const checkpoints = made.doc.getMap<{ id: string }>('checkpoints')
      const first = checkpoints.get(`${workspace}/counted`)
      // Devices of every version compare these ids.
      expect(first?.id).toBe(createHash('sha256').update(`${(await git(here, 'rev-parse', 'HEAD')).trim()}\nmain\n`).digest('hex'))
      calls.length = 0
      expect(await desktop.state.checkpoint('owner', workspace, here)).toBe(true)
      expect(calls).toEqual(skip.length === 0 ? ['status'] : ['status', 'ls-files'])
      expect(checkpoints.get(`${workspace}/counted`)).toEqual(first)
      write(join(here, '.npm', 'log'), 'log')
      write(join(here, 'src', 'app.jsx'), 'export const app = 2\n')
      await desktop.state.checkpoint('owner', workspace, here)
      expect(checkpoints.get(`${workspace}/counted`)?.id).not.toBe(first?.id)
    },
  )

  it('travels when the work tree has more changes than one listing holds', async () => {
    const { made, cloud, clone } = await setup()
    const real = realGit()
    const runner = Object.assign(Object.create(real) as Git, {
      output: (args: readonly string[], run: GitRun) => args.includes('--porcelain=v2')
        ? Promise.reject(new OutputLimitError('git status printed more than 1 bytes of output'))
        : real.output(args, run),
    })
    const desktop = made.device('full', false, 4096, [], runner)
    const here = await clone(join(desktop.home, 'site'))
    write(join(here, 'src', 'app.jsx'), 'export const app = 2\n')
    write(join(here, 'new.txt'), 'new\n')
    await desktop.state.checkpoint('owner', workspace, here)
    const there = await clone(join(cloud.home, 'copy'))
    await cloud.state.apply('owner', workspace, there, signal)
    expect(readFileSync(join(there, 'src', 'app.jsx'), 'utf8')).toBe('export const app = 2\n')
    expect(readFileSync(join(there, 'new.txt'), 'utf8')).toBe('new\n')
  })

  it('leaves out the transfer folders inside a shared project\'s work tree, also while other work is brought in', async () => {
    const { made, desktop, remote, clone } = await setup()
    const host = made.device('host', true)
    // The device's transfer and state files lie in its home, which is the work tree here.
    await git(made.root, 'clone', remote, host.home)
    write(join(host.home, '.git', 'info', 'exclude'), 'applied.json*\n')
    await host.state.checkpoint('owner', workspace, host.home)
    write(join(host.home, 'src', 'app.jsx'), 'export const app = 2\n')
    expect(await host.state.checkpoint('owner', workspace, host.home)).toBe(true)
    expect((await git(host.home, 'status', '--porcelain')).trim()).toBe('M src/app.jsx')

    const here = await clone(join(desktop.home, 'site'))
    write(join(here, 'nav.jsx'), 'export const nav = 1\n')
    await git(here, 'add', '.')
    await desktop.state.checkpoint('owner', workspace, here)
    await host.state.apply('owner', workspace, host.home, signal)
    expect(readFileSync(join(host.home, 'nav.jsx'), 'utf8')).toBe('export const nav = 1\n')
    expect(readFileSync(join(host.home, 'src', 'app.jsx'), 'utf8')).toBe('export const app = 2\n')
    expect(made.warnings).toEqual([])
  })

  it('leaves untracked files inside skipped folders on the device, wherever they lie, and carries the rest', async () => {
    const { made, cloud, clone } = await setup()
    const desktop = made.device('jailed', false, 10 * 1024 * 1024, ['.local', '.npm'])
    const here = await clone(join(desktop.home, 'site'))
    write(join(here, '.local', 'share', 'pnpm', 'store', 'index.json'), '{}')
    write(join(here, 'packages', 'ui', '.npm', '_logs', 'debug.log'), 'log')
    write(join(here, 'src', 'menu.jsx'), 'export const menu = 1\n')
    await desktop.state.checkpoint('owner', workspace, here)

    const there = await clone(join(cloud.home, 'copy'))
    await cloud.state.apply('owner', workspace, there, signal)
    expect(readFileSync(join(there, 'src', 'menu.jsx'), 'utf8')).toBe('export const menu = 1\n')
    expect(existsSync(join(there, '.local'))).toBe(false)
    expect(existsSync(join(there, 'packages', 'ui', '.npm'))).toBe(false)
  })

  it('leaves behind only an untracked file too large for the checkpoint, and carries the rest', async () => {
    const { made, cloud, clone } = await setup()
    const desktop = made.device('small-desktop', false, 4096)
    const here = await clone(join(desktop.home, 'site'))
    write(join(here, 'src', 'app.jsx'), 'export const app = 2\n')
    write(join(here, 'src', 'nav.css'), 'nav { color: red }\n')
    write(join(here, 'renders', 'film.mp4'), 'x'.repeat(8192))
    await desktop.state.checkpoint('owner', workspace, here)

    const there = await clone(join(cloud.home, 'copy'))
    await cloud.state.apply('owner', workspace, there, signal)
    expect(readFileSync(join(there, 'src', 'app.jsx'), 'utf8')).toBe('export const app = 2\n')
    expect(readFileSync(join(there, 'src', 'nav.css'), 'utf8')).toBe('nav { color: red }\n')
    expect(existsSync(join(there, 'renders', 'film.mp4'))).toBe(false)
    expect(made.warnings.some(warning => warning.includes('stay on this device: renders/film.mp4'))).toBe(true)
  })

  it.skipIf(process.platform === 'win32')('follows later changes to files a confined copy left closed to the Host', async () => {
    const { made, desktop, clone } = await setup()
    const real = realGit()
    // The jail's copy belongs to another user and keeps the work tree's modes, so the Host may neither read the file
    // nor delete what the directory holds.
    const jailed = Object.assign(Object.create(real) as Git, {
      tool: async (argv: readonly string[], run: GitRun) => {
        if (argv[0] !== 'cp' || !argv.includes('--parents')) return await real.tool(argv, run)
        const to = argv[argv.indexOf('-t') + 1] ?? ''
        for (const entry of argv.slice(argv.indexOf('--') + 1)) {
          mkdirSync(dirname(join(to, entry)), { recursive: true })
          cpSync(join(run.cwd, entry), join(to, entry))
          chmodSync(join(to, entry), 0o000)
          chmodSync(dirname(join(to, entry)), 0o550)
        }
        return { exitCode: 0, stdout: '', stderr: '' }
      },
    })
    const host = made.device('host', true, 10 * 1024 * 1024, [], jailed)
    const here = await clone(join(host.home, 'site'))
    write(join(here, '.shots', 'menu.txt'), 'first')
    await host.state.checkpoint('owner', workspace, here)
    write(join(here, '.shots', 'menu.txt'), 'second')
    await host.state.checkpoint('owner', workspace, here)

    const there = await clone(join(desktop.home, 'copy'))
    await desktop.state.apply('owner', workspace, there, signal)
    expect(readFileSync(join(there, '.shots', 'menu.txt'), 'utf8')).toBe('second')
  })

  it('carries an untracked file the user\'s ignore patterns name', async () => {
    const { desktop, cloud, clone } = await setup()
    const here = await clone(join(desktop.home, 'site'))
    write(join(here, '.tmp', 'notes.md'), 'notes\n')
    await desktop.state.checkpoint('owner', workspace, here)

    const there = await clone(join(cloud.home, 'copy'))
    await cloud.state.apply('owner', workspace, there, signal)
    expect(readFileSync(join(there, '.tmp', 'notes.md'), 'utf8')).toBe('notes\n')
  })

  it.each([false, true])('leaves out a file the transfer folder holds and the checkpoint does not name (confined: %s)', async (confined) => {
    const { made, desktop, clone } = await setup()
    const real = realGit()
    // GNU `cp`, which other platforms lack: a whole folder, or the files named.
    const jailed = Object.assign(Object.create(real) as Git, {
      tool: async (argv: readonly string[], run: GitRun) => {
        if (argv[0] !== 'cp') return await real.tool(argv, run)
        if (!argv.includes('--parents')) cpSync(argv.at(-2) ?? '', join(run.cwd, argv.at(-1) ?? ''), { recursive: true, force: false })
        else {
          const to = argv[argv.indexOf('-t') + 1] ?? ''
          let made = false
          for (const entry of argv.slice(argv.indexOf('--') + 1)) {
            // Once it made a directory, it takes no later file for one that is already there.
            if (made && existsSync(join(to, entry))) return { exitCode: 1, stdout: '', stderr: `cp: cannot create regular file '${entry}': File exists` }
            made ||= !existsSync(dirname(join(to, entry)))
            cpSync(join(run.cwd, entry), join(to, entry), { force: false })
          }
        }
        return { exitCode: 0, stdout: '', stderr: '' }
      },
    })
    const host = made.device('host', confined, 10 * 1024 * 1024, [], jailed)
    const here = await clone(join(desktop.home, 'site'))
    write(join(here, 'notes', 'new.md'), 'notes\n')
    write(join(here, 'zoom.md'), 'zoom\n')
    await desktop.state.checkpoint('owner', workspace, here)
    // The transport brought the file's old name back from a receiver.
    const folders = join(desktop.home, 'transfer', 'checkpoints')
    for (const folder of readdirSync(folders)) write(join(folders, folder, 'untracked', 'notes', 'old.md'), 'notes\n')

    const there = await clone(join(host.home, 'copy'))
    // The copy of an interrupted apply: one file came, the other's folder did not.
    write(join(there, 'zoom.md'), 'zoom\n')
    await host.state.apply('owner', workspace, there, signal)
    expect(readdirSync(join(there, 'notes'))).toEqual(['new.md'])
    expect(made.warnings.filter(warning => warning.includes('failed'))).toEqual([])
  })

  it('reaches a new copy that replaced one where it was already applied', async () => {
    const { desktop, cloud, clone } = await setup()
    const here = await clone(join(desktop.home, 'site'))
    write(join(here, 'src', 'nav.jsx'), 'export const nav = 1\n')
    await desktop.state.checkpoint('owner', workspace, here)

    const first = await clone(join(cloud.home, 'copy'))
    await cloud.state.apply('owner', workspace, first, signal)
    expect(existsSync(join(first, 'src', 'nav.jsx'))).toBe(true)

    // The copy is made again, as after a failed copy was removed or the account's folders moved.
    rmSync(first, { recursive: true, force: true })
    const second = await clone(join(cloud.home, 'copy-2'))
    await cloud.state.apply('owner', workspace, second, signal)
    expect(existsSync(join(second, 'src', 'nav.jsx'))).toBe(true)
  })

  it.each(['untracked/src/nav.jsx', 'changes.diff', 'commits.bundle'])('waits for %s when it has not arrived with the rest of the checkpoint', async (late) => {
    const { desktop, cloud, clone } = await setup()
    const here = await clone(join(desktop.home, 'site'))
    write(join(here, 'src', 'menu.jsx'), 'export const menu = 1\n')
    await git(here, 'add', '.')
    await git(here, 'commit', '-m', 'menu')
    write(join(here, 'src', 'app.jsx'), 'export const app = 2\n')
    write(join(here, 'src', 'nav.jsx'), 'export const nav = 1\n')
    await desktop.state.checkpoint('owner', workspace, here)
    const [folder = ''] = readdirSync(join(desktop.home, 'transfer', 'checkpoints'))
    const file = join(desktop.home, 'transfer', 'checkpoints', folder, late)
    const content = readFileSync(file)
    rmSync(file)

    const there = await clone(join(cloud.home, 'copy'))
    expect(await cloud.state.apply('owner', workspace, there, signal)).toBe('desktop-peer')
    expect(readFileSync(join(there, 'src', 'app.jsx'), 'utf8')).toBe('export const app = 1\n')

    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, content)
    expect(await cloud.state.apply('owner', workspace, there, signal)).toBeUndefined()
    expect(readFileSync(join(there, 'src', 'app.jsx'), 'utf8')).toBe('export const app = 2\n')
    expect(readFileSync(join(there, 'src', 'nav.jsx'), 'utf8')).toBe('export const nav = 1\n')
  })

  it('arrives as the device published it last, when it published again while this one waited', async () => {
    const { desktop, cloud, clone } = await setup()
    const here = await clone(join(desktop.home, 'site'))
    write(join(here, 'src', 'app.jsx'), 'export const app = 2\n')
    await desktop.state.checkpoint('owner', workspace, here)
    const [folder = ''] = readdirSync(join(desktop.home, 'transfer', 'checkpoints'))
    rmSync(join(desktop.home, 'transfer', 'checkpoints', folder, 'changes.diff'))

    const there = await clone(join(cloud.home, 'copy'))
    const applied = cloud.state.apply('owner', workspace, there, signal)
    write(join(here, 'src', 'app.jsx'), 'export const app = 3\n')
    await desktop.state.checkpoint('owner', workspace, here)
    expect(await applied).toBeUndefined()
    expect(readFileSync(join(there, 'src', 'app.jsx'), 'utf8')).toBe('export const app = 3\n')
  })

  it('keeps local work and tries again later when the checkpoint builds on a commit this device cannot get yet', async () => {
    const { made, remote, desktop, cloud, clone } = await setup()
    const here = await clone(join(desktop.home, 'site'))
    write(join(here, 'src', 'nav.jsx'), 'export const nav = 1\n')
    await git(here, 'add', '.')
    await git(here, 'commit', '-m', 'nav')
    // A remote only this device has holds the commit, so the checkpoint does not carry it.
    const fork = join(made.root, 'fork.git')
    await git(made.root, 'init', '--bare', fork)
    await git(here, 'remote', 'add', 'fork', fork)
    await git(here, 'push', 'fork', 'HEAD:main')
    write(join(here, 'src', 'app.jsx'), 'export const app = 2\n')
    await desktop.state.checkpoint('owner', workspace, here)

    const there = await clone(join(cloud.home, 'copy'))
    write(join(there, 'src', 'app.jsx'), 'export const app = 3\n')
    utimesSync(join(there, 'src', 'app.jsx'), 1_765_000_000, 1_765_000_000)
    await cloud.state.apply('owner', workspace, there, signal)
    expect(readFileSync(join(there, 'src', 'app.jsx'), 'utf8')).toBe('export const app = 3\n')
    expect(await git(there, 'stash', 'list')).toBe('')

    await git(here, 'push', remote, 'HEAD:main')
    await cloud.state.apply('owner', workspace, there, signal)
    expect(readFileSync(join(there, 'src', 'nav.jsx'), 'utf8')).toBe('export const nav = 1\n')
    expect(readFileSync(join(there, 'src', 'app.jsx'), 'utf8')).toBe('export const app = 2\n')
  })

  it('carries an untracked file rewritten with the same size and modification time', async () => {
    const { desktop, cloud, clone } = await setup()
    const here = await clone(join(desktop.home, 'site'))
    const notes = join(here, 'notes.txt')
    const when = 1_765_000_000
    write(notes, 'one\n')
    utimesSync(notes, when, when)
    await desktop.state.checkpoint('owner', workspace, here)
    write(notes, 'two\n')
    utimesSync(notes, when, when)
    await desktop.state.checkpoint('owner', workspace, here)

    const there = await clone(join(cloud.home, 'copy'))
    await cloud.state.apply('owner', workspace, there, signal)
    expect(readFileSync(join(there, 'notes.txt'), 'utf8')).toBe('two\n')
  })

  it('counts a record from an older build for the copy here on a desktop, and not on a Host serving many accounts', async () => {
    const { made, desktop, clone } = await setup()
    const here = await clone(join(desktop.home, 'site'))
    write(join(here, 'src', 'app.jsx'), 'export const app = 2\n')
    await desktop.state.checkpoint('owner', workspace, here)
    const published = [...made.doc.getMap<{ id: string; at: number }>('checkpoints').values()][0]
    if (published === undefined) throw new Error('the desktop published no checkpoint')

    for (const [name, confined, applied] of [['laptop', false, false], ['host', true, true]] as const) {
      const other = made.device(name, confined)
      const there = await clone(join(other.home, 'copy'))
      // An older build applied the checkpoint and recorded it without naming the copy.
      write(join(other.home, 'applied.json'), JSON.stringify({ [workspace]: { id: published.id, at: published.at } }))
      await other.state.apply('owner', workspace, there, signal)
      expect(readFileSync(join(there, 'src', 'app.jsx'), 'utf8')).toBe(applied ? 'export const app = 2\n' : 'export const app = 1\n')
    }
  })
})

describe('the files another device names', () => {
  it('reach neither a directory outside the work tree nor `.git`, under any name a file system knows it by', () => {
    const named = ['../up', '/etc/passwd', 'a//b', './a', '.git/config', '.GIT/hooks/pre-commit', 'sub/.Git/config', '.git./config', '.git /config', 'GIT~1/config', '.g\u200cit/config']
    expect(travels([...named, 'src/a.ts', '.github/x.yml', '.gitignore', 'a..b'], 'darwin')).toEqual(['src/a.ts', '.github/x.yml', '.gitignore', 'a..b'])
  })

  it('leave out what Windows cannot store or reads as another path, there alone', () => {
    const named = ['..\\outside', 'C:/x', 'a:b', 'what?.md', 'con', 'nul.txt', 'trailing.']
    expect(travels([...named, 'console.ts'], 'win32')).toEqual(['console.ts'])
    expect(travels(named, 'linux')).toEqual(named)
  })
})
