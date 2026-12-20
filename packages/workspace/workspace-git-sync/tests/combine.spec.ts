/**
 * Work on two devices in one repository, with real Git on both: changes made on each come together, the later work
 * stays where both changed the same lines, work one device discarded or committed does not come back from the other,
 * and nothing a copy holds alone leaves its work tree unseen.
 */
import { existsSync, readFileSync, rmSync, utimesSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { brandString } from '@aeven/brand'
import type { WorkspaceId } from '@aeven/workspace'
import { repositoryUnit } from '../src/nested.ts'
import type { Checkpoint } from '../src/work-state.ts'
import type { Git, GitResult, GitRun } from '../src/git.ts'
import { account, git, realGit, write, type Device } from './devices.ts'

// Each test runs dozens of real Git commands, which take several times longer while other work fills the machine.
vi.setConfig({ testTimeout: 20_000 })

const unit = repositoryUnit(brandString<WorkspaceId>('11111111-1111-4111-8111-111111111111'))
const signal = new AbortController().signal
const BASE = 1_765_000_000

const accounts: Array<ReturnType<typeof account>> = []
afterEach(async () => {
  for (const made of accounts.splice(0)) await made.dispose()
})

/** A copy of the repository on one device, and what its user and its turns do there. */
function copyOn(device: Device, path: string) {
  return {
    device,
    path,
    read: (file: string) => readFileSync(join(path, file), 'utf8'),
    has: (file: string) => existsSync(join(path, file)),
    /** Write a file as of some seconds after the repository was made. */
    edit: (file: string, text: string, at: number) => {
      write(join(path, file), text)
      utimesSync(join(path, file), BASE + at, BASE + at)
    },
    git: (...args: string[]) => git(path, ...args),
    /** A turn ends: its work is checkpointed. */
    leave: () => device.state.checkpoint('owner', unit, path),
    /** A turn begins: the other devices' work comes in. */
    begin: () => device.state.apply('owner', unit, path, signal),
    look: () => device.state.apply('owner', unit, path, signal, true),
    stashes: async () => (await git(path, 'stash', 'list')).split('\n').filter(line => line !== '').length,
  }
}

const LINES = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine']
/** The lines of a file, with some replaced. */
const lines = (changes: Record<number, string> = {}): string => LINES.map((line, index) => `${changes[index + 1] ?? line}\n`).join('')

/** A remote holding one commit, and a clone of it on a desktop and on a laptop. */
async function setup(skip: readonly string[] = [], runner?: Git, confined = false) {
  const made = account()
  accounts.push(made)
  const remote = join(made.root, 'origin.git')
  await git(made.root, 'init', '--bare', remote)
  const seed = join(made.root, 'seed')
  write(join(seed, 'app.txt'), lines())
  write(join(seed, 'nav.txt'), lines())
  await git(made.root, 'init', seed)
  await git(seed, 'add', '.')
  await git(seed, 'commit', '-m', 'first')
  await git(seed, 'push', remote, 'HEAD:main')
  const on = async (name: string) => {
    const device = made.device(name, confined && name === 'desktop', 10 * 1024 * 1024, skip, name === 'desktop' ? runner : undefined)
    const path = join(device.home, 'site')
    await git(made.root, 'clone', remote, path)
    return copyOn(device, path)
  }
  return { made, desktop: await on('desktop'), laptop: await on('laptop'), on }
}

describe('changes on two devices', () => {
  it('does not put back a file the other device renamed when this one wrote a checkpoint while the file was coming in', async () => {
    let passing: Promise<unknown> | undefined
    const { desktop, laptop } = await setup([], hooked(async (args) => {
      // The last command of bringing work in, when the file is already here: a pass runs now, as on its timer.
      if (args[0] !== 'reset' || args[1] !== '--quiet' || passing !== undefined) return undefined
      passing = desktop.leave()
      await Promise.race([passing, new Promise((resolve) => { setTimeout(resolve, 500) })])
      return undefined
    }))
    laptop.edit('first name.md', 'draft\n', 10)
    await laptop.leave()
    await desktop.begin()
    await passing
    expect(desktop.read('first name.md')).toBe('draft\n')

    await laptop.git('clean', '-fdq')
    laptop.edit('second name.md', 'draft\n', 10)
    await laptop.begin()
    await laptop.leave()
    await desktop.begin()
    for (const copy of [laptop, desktop]) {
      expect(copy.read('second name.md')).toBe('draft\n')
      expect(copy.has('first name.md')).toBe(false)
    }
  })

  it('come together on both, leaving no stash', async () => {
    const { desktop, laptop } = await setup()
    desktop.edit('app.txt', lines({ 1: 'desktop' }), 10)
    desktop.edit('desktop.txt', 'desktop\n', 10)
    laptop.edit('app.txt', lines({ 9: 'laptop' }), 20)
    laptop.edit('laptop.txt', 'laptop\n', 20)
    await desktop.leave()
    await laptop.leave()

    await laptop.begin()
    await laptop.leave()
    await desktop.begin()
    for (const copy of [desktop, laptop]) {
      expect(copy.read('app.txt')).toBe(lines({ 1: 'desktop', 9: 'laptop' }))
      expect(copy.read('desktop.txt')).toBe('desktop\n')
      expect(copy.read('laptop.txt')).toBe('laptop\n')
    }
    expect(await laptop.stashes()).toBe(0)
  })

  it('brings older work of the other device in beside newer work here', async () => {
    const { desktop, laptop } = await setup()
    laptop.edit('nav.txt', lines({ 2: 'laptop' }), 10)
    await laptop.leave()
    desktop.edit('app.txt', lines({ 1: 'desktop' }), 500)
    await desktop.leave()
    await desktop.begin()
    expect(desktop.read('nav.txt')).toBe(lines({ 2: 'laptop' }))
    expect(desktop.read('app.txt')).toBe(lines({ 1: 'desktop' }))
  })

  it.each([['laptop', 10, 20], ['desktop', 20, 10]] as const)(
    'keep the later version, the %s\'s, of a file both changed on one line, and combine the other files',
    async (later, here, there) => {
      const { desktop, laptop } = await setup()
      desktop.edit('app.txt', lines({ 1: 'desktop' }), here)
      desktop.edit('desktop.txt', 'desktop\n', here)
      desktop.edit('notes.txt', 'desktop\n', here)
      laptop.edit('app.txt', lines({ 1: 'laptop' }), there)
      laptop.edit('nav.txt', lines({ 4: 'laptop' }), there)
      laptop.edit('notes.txt', 'laptop\n', there)
      await laptop.leave()
      await desktop.begin()
      expect(desktop.read('app.txt')).toBe(lines({ 1: later }))
      expect(desktop.read('notes.txt')).toBe(`${later}\n`)
      expect(desktop.read('nav.txt')).toBe(lines({ 4: 'laptop' }))
      expect(desktop.read('desktop.txt')).toBe('desktop\n')
      expect((await desktop.git('diff', '--name-only', '--diff-filter=U')).trim()).toBe('')
      // The version that gave way is still in this device's Git when it was this device's.
      expect(await desktop.stashes()).toBe(later === 'desktop' ? 0 : 1)

      await desktop.leave()
      await laptop.begin()
      expect(laptop.read('app.txt')).toBe(lines({ 1: later }))
      expect(laptop.read('notes.txt')).toBe(`${later}\n`)
    },
  )

  it('combine when both hold one untracked file alike', async () => {
    const { desktop, laptop } = await setup()
    for (const copy of [desktop, laptop]) copy.edit('shared.txt', 'same\n', 10)
    desktop.edit('app.txt', lines({ 1: 'desktop' }), 10)
    laptop.edit('app.txt', lines({ 9: 'laptop' }), 20)
    await laptop.leave()
    await desktop.begin()
    expect(desktop.read('app.txt')).toBe(lines({ 1: 'desktop', 9: 'laptop' }))
    expect(desktop.read('shared.txt')).toBe('same\n')
    expect(await desktop.stashes()).toBe(0)
  })

  it('stay where they are while the other device works on another branch', async () => {
    const { desktop, laptop } = await setup()
    await laptop.git('checkout', '-b', 'menu')
    laptop.edit('nav.txt', lines({ 2: 'laptop' }), 30)
    await laptop.leave()
    desktop.edit('app.txt', lines({ 1: 'desktop' }), 10)
    await desktop.begin()
    expect((await desktop.git('branch', '--show-current')).trim()).toBe('main')
    expect(desktop.read('app.txt')).toBe(lines({ 1: 'desktop' }))
    expect(await desktop.stashes()).toBe(0)
  })

  it('stay as they are when only a reader looks, which a turn then combines', async () => {
    const { desktop, laptop } = await setup()
    laptop.edit('nav.txt', lines({ 2: 'laptop' }), 30)
    await laptop.leave()
    desktop.edit('app.txt', lines({ 1: 'desktop' }), 10)
    await desktop.look()
    expect(desktop.read('nav.txt')).toBe(lines())
    expect(await desktop.stashes()).toBe(0)
    await desktop.begin()
    expect(desktop.read('nav.txt')).toBe(lines({ 2: 'laptop' }))
    expect(desktop.read('app.txt')).toBe(lines({ 1: 'desktop' }))
  })

  it('from a third device come in as well', async () => {
    const { desktop, laptop, on } = await setup()
    const cloud = await on('cloud')
    laptop.edit('laptop.txt', 'laptop\n', 10)
    cloud.edit('cloud.txt', 'cloud\n', 20)
    await laptop.leave()
    await cloud.leave()
    await desktop.begin()
    expect(desktop.has('laptop.txt')).toBe(true)
    expect(desktop.has('cloud.txt')).toBe(true)
  })
})

describe('what one device changed since both held the same', () => {
  /** Both hold the desktop's draft and its edit, and the laptop has published them as its own state. */
  async function together() {
    const devices = await setup()
    const { desktop, laptop } = devices
    desktop.edit('first name.md', 'draft\n', 10)
    desktop.edit('app.txt', lines({ 1: 'desktop' }), 10)
    await desktop.leave()
    await laptop.begin()
    await laptop.leave()
    return devices
  }

  it('is not undone by a copy of its own earlier state from the other device', async () => {
    const { desktop, laptop } = await together()
    // The laptop's copy counts as later work, though it holds what the desktop shared and nothing else.
    laptop.edit('passing.txt', 'passing\n', 20)
    await laptop.leave()
    rmSync(join(laptop.path, 'passing.txt'))
    await laptop.leave()

    rmSync(join(desktop.path, 'first name.md'))
    desktop.edit('second name.md', 'draft\n', 10)
    await desktop.begin()
    expect(desktop.has('first name.md')).toBe(false)
    await desktop.leave()
    await laptop.begin()
    for (const copy of [desktop, laptop]) {
      expect(copy.has('first name.md')).toBe(false)
      expect(copy.read('second name.md')).toBe('draft\n')
    }
  })

  it('reaches the other devices without a turn once this one knows it holds their work', async () => {
    const { desktop, laptop } = await together()
    laptop.edit('passing.txt', 'passing\n', 20)
    await laptop.leave()
    rmSync(join(laptop.path, 'passing.txt'))
    await laptop.leave()

    rmSync(join(desktop.path, 'first name.md'))
    desktop.edit('second name.md', 'draft\n', 10)
    await desktop.leave()
    // To the laptop these are two separate changes until the desktop says that it holds the laptop's state too.
    await laptop.look()
    expect(laptop.has('second name.md')).toBe(false)
    await desktop.look()
    await laptop.look()
    expect(laptop.has('first name.md')).toBe(false)
    expect(laptop.read('second name.md')).toBe('draft\n')
  })

  it.each([['a file it renamed', 'second name.md'], ['a file it deleted', undefined]] as const)(
    'stays beside new work of the other device: %s and an edit it took back', async (_what, renamed) => {
      const { desktop, laptop } = await together()
      laptop.edit('laptop.txt', 'laptop\n', 20)
      laptop.edit('nav.txt', lines({ 3: 'laptop' }), 20)
      await laptop.leave()

      rmSync(join(desktop.path, 'first name.md'))
      if (renamed !== undefined) desktop.edit(renamed, 'draft\n', 10)
      await desktop.git('checkout', '--', 'app.txt')
      await desktop.begin()
      await desktop.leave()
      await laptop.begin()
      for (const copy of [desktop, laptop]) {
        expect(copy.has('first name.md')).toBe(false)
        expect(copy.has('second name.md')).toBe(renamed !== undefined)
        expect(copy.read('app.txt')).toBe(lines())
        expect(copy.read('laptop.txt')).toBe('laptop\n')
        expect(copy.read('nav.txt')).toBe(lines({ 3: 'laptop' }))
      }
      expect(await desktop.stashes()).toBe(0)
    },
  )

  it.each(['write-tree', 'ls-tree'])('leaves the work tree as it was when Git cannot answer %s', async (command) => {
    let failing = false
    const { desktop, laptop } = await setup([], hooked(args => Promise.resolve(
      failing && args[0] === command && !args.includes('-r') ? { exitCode: 128, stdout: '', stderr: 'index.lock' } : undefined,
    )))
    desktop.edit('first name.md', 'draft\n', 10)
    desktop.edit('app.txt', lines({ 1: 'desktop' }), 10)
    await desktop.leave()
    await laptop.begin()
    laptop.edit('app.txt', lines({ 1: 'laptop' }), 20)
    laptop.edit('first name.md', 'laptop\n', 20)
    await laptop.leave()
    desktop.edit('desktop.txt', 'desktop\n', 500)
    failing = true
    await desktop.begin().catch(() => {})
    expect(desktop.read('app.txt')).toBe(lines({ 1: 'desktop' }))
    expect(desktop.read('first name.md')).toBe('draft\n')
    expect(desktop.read('desktop.txt')).toBe('desktop\n')
    expect(await desktop.stashes()).toBe(0)

    failing = false
    await desktop.begin()
    expect(desktop.read('app.txt')).toBe(lines({ 1: 'laptop' }))
    expect(desktop.read('first name.md')).toBe('laptop\n')
    expect(desktop.read('desktop.txt')).toBe('desktop\n')
  })

  it('comes in over the older state here, which new work here leaves as it was', async () => {
    const { desktop, laptop } = await together()
    rmSync(join(laptop.path, 'first name.md'))
    laptop.edit('app.txt', lines({ 1: 'laptop' }), 20)
    await laptop.leave()
    desktop.edit('desktop.txt', 'desktop\n', 500)
    await desktop.begin()
    await desktop.leave()
    await laptop.begin()
    for (const copy of [desktop, laptop]) {
      expect(copy.has('first name.md')).toBe(false)
      expect(copy.read('app.txt')).toBe(lines({ 1: 'laptop' }))
      expect(copy.read('desktop.txt')).toBe('desktop\n')
    }
    expect(await desktop.stashes()).toBe(0)
    // What this device held before stays in its Git.
    expect(await desktop.git('show', 'refs/aeven/replaced:app.txt')).toBe(lines({ 1: 'desktop' }))
  })
})

describe('commits on two devices', () => {
  it('keep the later device\'s branch, and a ref to the earlier one\'s commits', async () => {
    const { desktop, laptop } = await setup()
    laptop.edit('nav.txt', lines({ 2: 'laptop' }), 10)
    await laptop.git('commit', '-am', 'laptop')
    await laptop.leave()
    desktop.edit('app.txt', lines({ 1: 'desktop' }), 20)
    await desktop.git('commit', '-am', 'desktop')
    await desktop.leave()
    const tip = await desktop.git('rev-parse', 'HEAD')
    await desktop.begin()
    expect(await desktop.git('rev-parse', 'HEAD')).toBe(tip)

    const earlier = await laptop.git('rev-parse', 'HEAD')
    await desktop.leave()
    await laptop.begin()
    expect(await laptop.git('rev-parse', 'HEAD')).toBe(tip)
    expect(await laptop.git('for-each-ref', '--format=%(objectname)', 'refs/aeven/before')).toContain(earlier.trim())
  })
})

describe('work one device ended', () => {
  it('does not come back from the device that only received it', async () => {
    const { desktop, laptop } = await setup()
    desktop.edit('app.txt', lines({ 1: 'desktop' }), 10)
    desktop.edit('draft.txt', 'draft\n', 10)
    await desktop.leave()
    await laptop.begin()
    await laptop.leave()
    expect(laptop.has('draft.txt')).toBe(true)

    await desktop.git('checkout', '--', 'app.txt')
    rmSync(join(desktop.path, 'draft.txt'))
    await desktop.begin()
    expect(desktop.read('app.txt')).toBe(lines())
    expect(desktop.has('draft.txt')).toBe(false)

    // The other device lets go of it too, and keeps it under a ref rather than as one more stash.
    await desktop.leave()
    await laptop.begin()
    expect(laptop.read('app.txt')).toBe(lines())
    expect(laptop.has('draft.txt')).toBe(false)
    expect(await laptop.stashes()).toBe(0)
    expect(await laptop.git('show', 'refs/aeven/replaced:app.txt')).toBe(lines({ 1: 'desktop' }))
  })

  it('arrives as the commit it became on the device that still holds it uncommitted', async () => {
    const { desktop, laptop } = await setup()
    desktop.edit('app.txt', lines({ 1: 'desktop' }), 10)
    await desktop.leave()
    await laptop.begin()
    await laptop.git('commit', '-am', 'done')
    await laptop.git('push', 'origin', 'HEAD:main')
    await laptop.leave()
    await desktop.begin()
    expect(await desktop.git('rev-parse', 'HEAD')).toBe(await laptop.git('rev-parse', 'HEAD'))
    expect((await desktop.git('status', '--porcelain')).trim()).toBe('')
  })

  it('leaves changes of this device alone that the commit does not hold', async () => {
    const { desktop, laptop } = await setup()
    await laptop.git('commit', '--allow-empty', '-m', 'done')
    await laptop.git('push', 'origin', 'HEAD:main')
    await laptop.leave()
    desktop.edit('app.txt', lines({ 1: 'desktop' }), 10)
    await desktop.begin()
    expect(desktop.read('app.txt')).toBe(lines({ 1: 'desktop' }))
    expect(await desktop.stashes()).toBe(0)
  })
})

describe('a work tree', () => {
  it('travels whatever the user\'s Git shows a diff as', async () => {
    const { desktop, laptop } = await setup()
    for (const [name, value] of [
      ['diff.noprefix', 'true'], ['diff.external', 'false'], ['color.ui', 'always'], ['diff.context', '0'], ['diff.mnemonicPrefix', 'true'],
    ] as const) await desktop.git('config', name, value)
    desktop.edit('app.txt', lines({ 5: 'desktop' }), 10)
    await desktop.leave()
    await laptop.begin()
    expect(laptop.read('app.txt')).toBe(lines({ 5: 'desktop' }))
  })

  it('has no changes of its own when only a repository or a skipped folder lies inside it', async () => {
    const { desktop, laptop } = await setup(['.cache'])
    await git(desktop.path, 'init', 'tools/inner')
    write(join(desktop.path, 'tools', 'inner', 'file.txt'), 'inner\n')
    write(join(desktop.path, 'pkg', '.cache', 'index'), 'cached')
    await laptop.git('commit', '--allow-empty', '-m', 'more')
    await laptop.git('push', 'origin', 'HEAD:main')
    await laptop.leave()
    await desktop.begin()
    expect(await desktop.git('rev-parse', 'HEAD')).toBe(await laptop.git('rev-parse', 'HEAD'))

    laptop.edit('nav.txt', lines({ 2: 'laptop' }), 30)
    await laptop.leave()
    await desktop.begin()
    expect(desktop.read('nav.txt')).toBe(lines({ 2: 'laptop' }))
    expect(desktop.has('tools/inner/file.txt')).toBe(true)
    expect(desktop.has('pkg/.cache/index')).toBe(true)
    expect(await desktop.stashes()).toBe(0)
  })

  it('takes work a device with an older Æven published, and none it published before its own', async () => {
    const { made, desktop, laptop } = await setup()
    laptop.edit('nav.txt', lines({ 2: 'laptop' }), 10)
    await laptop.leave()
    const checkpoints = made.doc.getMap<Checkpoint>('checkpoints')
    const { seen: _seen, ...older } = checkpoints.get(`${unit}/laptop`) ?? (() => { throw new Error('the laptop published nothing') })()
    checkpoints.set(`${unit}/laptop`, older)
    await desktop.begin()
    expect(desktop.read('nav.txt')).toBe(lines({ 2: 'laptop' }))

    await desktop.git('checkout', '--', '.')
    await desktop.begin()
    expect(desktop.read('nav.txt')).toBe(lines())
  })
})

/** This machine's Git, where `hook` runs before each command and may answer it instead. */
function hooked(hook: (args: readonly string[], run: GitRun) => Promise<GitResult | undefined>): Git {
  const real = realGit()
  return Object.assign(Object.create(real) as Git, {
    run: async (args: readonly string[], run: GitRun) => await hook(args, run) ?? await real.run(args, run),
  })
}

describe('a person\'s own stash', () => {
  const refused: GitResult = { exitCode: 1, stdout: '', stderr: 'refused' }

  /** The desktop keeps a stash of its own, and its other change is undone right before Æven stashes it. */
  async function undone(refuse?: string) {
    const gone = { path: '', armed: false }
    const { desktop, laptop } = await setup([], hooked(async (args) => {
      if (!gone.armed) return undefined
      if (args[0] === 'stash' && args[1] === 'push') await git(gone.path, 'checkout', '--', 'nav.txt')
      return args[0] === refuse ? refused : undefined
    }))
    gone.path = desktop.path
    desktop.edit('app.txt', lines({ 3: 'mine' }), 5)
    desktop.edit('mine.txt', 'mine\n', 5)
    await desktop.git('stash', 'push', '--include-untracked', '-m', 'mine')
    const own = await desktop.git('rev-parse', 'stash@{0}')
    const untouched = async (): Promise<void> => {
      expect(await desktop.stashes()).toBe(1)
      expect(await desktop.git('rev-parse', 'stash@{0}')).toBe(own)
      expect(desktop.has('mine.txt')).toBe(false)
    }
    return { desktop, laptop, gone, untouched }
  }

  it('stays when the changes a checkpoint already holds are undone before they are stashed', async () => {
    const { desktop, laptop, gone, untouched } = await undone()
    desktop.edit('nav.txt', lines({ 2: 'desktop' }), 10)
    await desktop.leave()
    await laptop.begin()
    laptop.edit('nav.txt', lines({ 2: 'laptop' }), 20)
    await laptop.leave()
    gone.armed = true
    await desktop.begin()
    expect(desktop.read('nav.txt')).toBe(lines({ 2: 'laptop' }))
    expect(desktop.read('app.txt')).toBe(lines())
    await untouched()
  })

  it('is not put into the tree when changes to combine are undone before they are stashed', async () => {
    const { desktop, laptop, gone, untouched } = await undone()
    laptop.edit('nav.txt', lines({ 9: 'laptop' }), 20)
    await laptop.leave()
    desktop.edit('nav.txt', lines({ 2: 'desktop' }), 10)
    gone.armed = true
    await desktop.begin()
    expect(desktop.read('nav.txt')).toBe(lines({ 9: 'laptop' }))
    expect(desktop.read('app.txt')).toBe(lines())
    await untouched()
  })

  it('stays when the checkpoint then cannot be applied', async () => {
    const { desktop, laptop, gone, untouched } = await undone('apply')
    laptop.edit('nav.txt', lines({ 9: 'laptop' }), 20)
    await laptop.leave()
    desktop.edit('nav.txt', lines({ 2: 'desktop' }), 10)
    gone.armed = true
    await desktop.begin()
    expect((await desktop.git('status', '--porcelain')).trim()).toBe('')
    await untouched()
  })

  it('names no file to delete when a checkpoint cannot be applied to a tree without changes', async () => {
    const { desktop, laptop } = await setup(['.cache'], hooked(args => Promise.resolve(args[0] === 'apply' ? refused : undefined)))
    desktop.edit('.cache/index', 'first\n', 5)
    await desktop.git('stash', 'push', '--include-untracked', '-m', 'mine')
    desktop.edit('.cache/index', 'second\n', 6)
    laptop.edit('nav.txt', lines({ 9: 'laptop' }), 20)
    await laptop.leave()
    await desktop.begin()
    expect(desktop.read('.cache/index')).toBe('second\n')
    expect(await desktop.stashes()).toBe(1)
  })

  it('stays where it is when it is newer than the entry that held this device\'s changes', async () => {
    // Another program stashes while the checkpoint comes in: Æven's entry is then the second one.
    let pushed = false
    const { desktop, laptop } = await setup([], hooked(async (args, run) => {
      if (args[0] !== 'apply' || pushed) return undefined
      pushed = true
      write(join(run.cwd, 'late.txt'), 'late\n')
      await git(run.cwd, 'stash', 'push', '--include-untracked', '-m', 'late')
      return undefined
    }))
    laptop.edit('nav.txt', lines({ 9: 'laptop' }), 20)
    await laptop.leave()
    desktop.edit('app.txt', lines({ 1: 'desktop' }), 10)
    await desktop.begin()
    expect(desktop.read('app.txt')).toBe(lines({ 1: 'desktop' }))
    expect(await desktop.git('stash', 'list', '--format=%s')).toBe('On main: late\n')
  })
})

describe('a new file both devices made', () => {
  /** The laptop commits `made.txt`, or only stages it, while the desktop holds another version Git does not track. */
  async function made(committed: boolean, here: number, there: number) {
    const { desktop, laptop } = await setup()
    laptop.edit('made.txt', 'laptop\n', there)
    laptop.edit('app.txt', lines({ 1: 'laptop' }), there)
    await laptop.git('add', 'made.txt')
    if (committed) await laptop.git('commit', '-am', 'made')
    await laptop.leave()
    desktop.edit('made.txt', 'desktop\n', here)
    desktop.edit('other.txt', 'desktop\n', here)
    return { desktop, laptop }
  }

  // Committed work counts from its checkpoint, which only a change after it follows.
  const AFTER = 1_000_000_000
  it.each([[true, 10, 20], [true, AFTER, 10], [false, 10, 20], [false, 20, 10]] as const)(
    'keeps the later version where one device tracks it (committed: %s, here at %i, there at %i)',
    async (committed, here, there) => {
      const { desktop } = await made(committed, here, there)
      await desktop.begin()
      expect(desktop.read('made.txt')).toBe(here > there ? 'desktop\n' : 'laptop\n')
      expect(desktop.read('app.txt')).toBe(lines({ 1: 'laptop' }))
      expect(desktop.read('other.txt')).toBe('desktop\n')
      expect(await desktop.stashes()).toBe(here > there ? 0 : 1)
      if (here < there) expect(await desktop.git('show', 'stash@{0}^3:made.txt')).toBe('desktop\n')
    },
  )

  it('keeps the other device\'s later version where a tracked file conflicts as well', async () => {
    const { desktop } = await made(true, 10, 20)
    desktop.edit('app.txt', lines({ 1: 'desktop' }), 10)
    await desktop.begin()
    expect(desktop.read('made.txt')).toBe('laptop\n')
    expect(desktop.read('app.txt')).toBe(lines({ 1: 'laptop' }))
    expect(desktop.read('other.txt')).toBe('desktop\n')
    expect(await desktop.stashes()).toBe(1)
  })

  it.each([[10, 20], [20, 10]] as const)('keeps the later version where only this device staged it (here at %i, there at %i)', async (here, there) => {
    const { desktop, laptop } = await setup()
    laptop.edit('made.txt', 'laptop\n', there)
    laptop.edit('nav.txt', lines({ 2: 'laptop' }), there)
    await laptop.leave()
    desktop.edit('made.txt', 'desktop\n', here)
    await desktop.git('add', 'made.txt')
    await desktop.begin()
    expect(desktop.read('made.txt')).toBe(here > there ? 'desktop\n' : 'laptop\n')
    expect(desktop.read('nav.txt')).toBe(lines({ 2: 'laptop' }))
    expect(await desktop.stashes()).toBe(here > there ? 0 : 1)
  })

  it('stays in the stash where the other device has a folder of its name', async () => {
    const { desktop, laptop } = await setup()
    laptop.edit('made/inner.txt', 'laptop\n', 10)
    await laptop.git('add', '.')
    await laptop.git('commit', '-m', 'made')
    await laptop.leave()
    desktop.edit('made', 'desktop\n', 20)
    desktop.edit('other.txt', 'desktop\n', 20)
    await desktop.begin()
    expect(desktop.read('made/inner.txt')).toBe('laptop\n')
    expect(desktop.read('other.txt')).toBe('desktop\n')
    expect(await desktop.git('show', 'stash@{0}^3:made')).toBe('desktop\n')
  })
})

describe('work the two devices pass to each other', () => {
  it('leaves no stash entry behind, and keeps what was replaced last under a ref', async () => {
    const { desktop, laptop } = await setup()
    for (const [from, to, at] of [[desktop, laptop, 10], [laptop, desktop, 20]] as const) {
      from.edit('app.txt', lines({ 1: `at ${String(at)}` }), at)
      await from.leave()
      await to.begin()
      expect(to.read('app.txt')).toBe(lines({ 1: `at ${String(at)}` }))
    }
    expect([await desktop.stashes(), await laptop.stashes()]).toEqual([0, 0])
    expect(await desktop.git('show', 'refs/aeven/replaced:app.txt')).toBe(lines({ 1: 'at 10' }))
  })

  it('is announced only after the transport read the rewritten transfer folder', async () => {
    const { made, desktop } = await setup()
    for (const at of [10, 20]) {
      desktop.edit('app.txt', lines({ 1: `at ${String(at)}` }), at)
      await desktop.leave()
      expect(made.scans.length).toBe(at / 10)
    }
  })

  it('arrives whole when another program\'s lock stops the stash halfway', async () => {
    const real = realGit()
    let refused = 0
    const editor = Object.assign(Object.create(real) as Git, {
      run: async (args: readonly string[], run: GitRun) => {
        if (args[0] !== 'stash' || args[1] !== 'push') return await real.run(args, run)
        // Git stores the entry first and takes the index lock again to clear the work tree.
        refused++
        const made = await real.output(['stash', 'create', args[args.indexOf('-m') + 1] ?? ''], run)
        await real.output(['stash', 'store', made.trim()], run)
        return { exitCode: 1, stdout: '', stderr: "fatal: Unable to create '.git/index.lock': File exists." }
      },
    })
    const { desktop, laptop } = await setup([], editor)
    desktop.edit('app.txt', lines({ 1: 'desktop' }), 10)
    await desktop.leave()
    await laptop.begin()
    laptop.edit('app.txt', lines({ 1: 'laptop' }), 20)
    await laptop.leave()
    await desktop.begin()
    expect(refused).toBe(1)
    expect(desktop.read('app.txt')).toBe(lines({ 1: 'laptop' }))
    expect(await desktop.stashes()).toBe(0)
  })

  it.each([false, true])('arrives although a crashed stash left its own index locked (confined: %s)', async (confined) => {
    const real = realGit()
    // A confined command has the same process id every time, so each stash finds the lock the crashed one left.
    const jailed = Object.assign(Object.create(real) as Git, {
      run: async (args: readonly string[], run: GitRun) => {
        const lock = join(run.cwd, '.git', 'index.stash.2.lock')
        if (args[0] !== 'stash' || args[1] !== 'push' || !existsSync(lock)) return await real.run(args, run)
        return { exitCode: 1, stdout: '', stderr: `fatal: Unable to create '${lock}': File exists.\nCannot save the untracked files` }
      },
    })
    const { desktop, laptop } = await setup([], jailed, confined)
    desktop.edit('app.txt', lines({ 1: 'desktop' }), 10)
    await desktop.leave()
    await laptop.begin()
    laptop.edit('app.txt', lines({ 1: 'laptop' }), 20)
    await laptop.leave()
    write(join(desktop.path, '.git', 'index.stash.2.lock'), '')
    await desktop.begin()
    expect(desktop.read('app.txt')).toBe(lines({ 1: 'laptop' }))
    expect(desktop.has('.git/index.stash.2.lock')).toBe(false)
  })
})
