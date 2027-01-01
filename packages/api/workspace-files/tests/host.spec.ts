/**
 * The explorer's Host-filesystem helpers: entry names every platform refuses are refused, and one shared recursive
 * watcher per root, native or folder by folder, delivers a burst of changes as one batch, leaves ignored folders out,
 * and closes with its last subscriber, or a set time after it, within which a new subscriber shares the open watcher.
 * The folder-by-folder watch opens one watch per folder, none on a file or an ignored folder, and follows folders
 * that appear later or are made again.
 */
import { chmod, mkdir, mkdtemp, realpath, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { closeIdleRoots, invalidName, nativeRecursiveWatch, watchRoot } from '../src/host.ts'
import type { WorkspaceFileChange } from '../src/types.ts'

/** Every path the platform's watch was opened on. */
const watched = vi.hoisted((): string[] => [])
vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>()
  return {
    ...fs,
    watch: (path: string, ...rest: never[]) => {
      watched.push(path)
      return (fs.watch as (path: string, ...rest: never[]) => ReturnType<typeof fs.watch>)(path, ...rest)
    },
  }
})

let root: string | undefined
const releases: Array<() => void> = []

afterEach(async () => {
  for (const release of releases.splice(0)) release()
  closeIdleRoots()
  if (root !== undefined) await chmod(join(root, 'node_modules'), 0o755).catch(() => undefined)
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

/** A fresh workspace folder. */
async function workspace(): Promise<string> {
  root = await realpath(await mkdtemp(join(tmpdir(), 'avn-workspace-host-')))
  return root
}

/**
 * Wait until a fresh watcher reports changes: the platform's file events (FSEvents on macOS) start a moment after the
 * watch opens, and a write before that is not reported.
 */
async function settled(dir: string, seen: () => readonly string[]): Promise<void> {
  let probe = 0
  await vi.waitFor(async () => {
    probe += 1
    await writeFile(join(dir, '.probe'), String(probe))
    expect(seen()).toContain('.probe')
  }, { timeout: 3_000, interval: 50 })
}

describe('invalidName', () => {
  it.each(['', ' ', '.', '..', 'a/b', 'a\\b', 'x:y', 'nul', 'COM1.txt', 'ends.', 'ends ', 'x'.repeat(256)])('refuses %j', (name) => {
    expect(invalidName(name)).toBeDefined()
  })

  it.each(['index.html', '.gitignore', 'Résumé.pdf', 'console.log'])('accepts %j', (name) => {
    expect(invalidName(name)).toBeUndefined()
  })
})

describe('nativeRecursiveWatch', () => {
  it('names the platforms whose own recursive watch serves a tree', () => {
    expect(nativeRecursiveWatch('darwin')).toBe(true)
    expect(nativeRecursiveWatch('win32')).toBe(true)
    expect(nativeRecursiveWatch('linux')).toBe(false)
  })
})

// The native watch runs where the platform provides it; the folder-by-folder watch runs everywhere.
const kinds = [...nativeRecursiveWatch(process.platform) ? [{ kind: 'native', native: true }] : [], { kind: 'folder by folder', native: false }]

describe.each(kinds)('watchRoot ($kind)', ({ native }) => {
  it('delivers a burst of changes as one batch, with paths relative to the root', async () => {
    const dir = await workspace()
    await mkdir(join(dir, 'src'))
    const batches: Array<readonly WorkspaceFileChange[]> = []
    const options = { ignore: new Set<string>(), delayMs: 50, native, keepMs: 0 }
    releases.push(watchRoot(dir, options, (changes) => { batches.push(changes) }, () => undefined))
    await settled(dir, () => batches.flat().map(change => change.path))

    await writeFile(join(dir, 'a.txt'), 'a')
    await writeFile(join(dir, 'src', 'b.txt'), 'b')

    await vi.waitFor(() => {
      const paths = batches.flat().map(change => change.path)
      expect(paths).toEqual(expect.arrayContaining(['a.txt', 'src/b.txt']))
    }, { timeout: 2_000, interval: 20 })
    expect(batches.flat().find(change => change.path === 'a.txt')?.kind).not.toBe('deleted')
  })

  it('reports a removed file as deleted', async () => {
    const dir = await workspace()
    await writeFile(join(dir, 'gone.txt'), 'x')
    const batches: Array<readonly WorkspaceFileChange[]> = []
    const options = { ignore: new Set<string>(), delayMs: 30, native, keepMs: 0 }
    releases.push(watchRoot(dir, options, (changes) => { batches.push(changes) }, () => undefined))
    await settled(dir, () => batches.flat().map(change => change.path))

    await unlink(join(dir, 'gone.txt'))

    await vi.waitFor(() => {
      expect(batches.flat()).toContainEqual({ path: 'gone.txt', kind: 'deleted' })
    }, { timeout: 2_000, interval: 20 })
  })

  it('leaves changes inside ignored folders out', async () => {
    const dir = await workspace()
    await mkdir(join(dir, 'node_modules'))
    const batches: Array<readonly WorkspaceFileChange[]> = []
    releases.push(watchRoot(dir, { ignore: new Set(['node_modules']), delayMs: 30, native, keepMs: 0 }, (changes) => { batches.push(changes) }, () => undefined))
    await settled(dir, () => batches.flat().map(change => change.path))

    await writeFile(join(dir, 'node_modules', 'dep.js'), 'x')
    await writeFile(join(dir, 'kept.txt'), 'x')

    await vi.waitFor(() => {
      expect(batches.flat().map(change => change.path)).toContain('kept.txt')
    }, { timeout: 2_000, interval: 20 })
    expect(batches.flat().some(change => change.path.startsWith('node_modules'))).toBe(false)
  })

  it('shares one watcher between subscribers and stops delivering to one that left', async () => {
    const dir = await workspace()
    const first: string[] = []
    const second: string[] = []
    const options = { ignore: new Set<string>(), delayMs: 30, native, keepMs: 0 }
    const leave = watchRoot(dir, options, (changes) => { first.push(...changes.map(change => change.path)) }, () => undefined)
    releases.push(watchRoot(dir, options, (changes) => { second.push(...changes.map(change => change.path)) }, () => undefined))
    await settled(dir, () => first)

    await writeFile(join(dir, 'one.txt'), '1')
    await vi.waitFor(() => { expect(first).toContain('one.txt') }, { timeout: 2_000, interval: 20 })
    expect(second).toContain('one.txt')

    leave()
    await writeFile(join(dir, 'two.txt'), '2')
    await vi.waitFor(() => { expect(second).toContain('two.txt') }, { timeout: 2_000, interval: 20 })
    expect(first).not.toContain('two.txt')
  })
})

describe('watchRoot (folder by folder)', () => {
  /** Subscribe with a kept time, wait for the watch to report, and give the way to leave. */
  const subscribe = async (dir: string, keepMs: number): Promise<() => void> => {
    const seen: string[] = []
    const leave = watchRoot(dir, { ignore: new Set(), delayMs: 30, native: false, keepMs },
      (changes) => { seen.push(...changes.map(change => change.path)) }, () => undefined)
    releases.push(leave)
    await settled(dir, () => seen)
    return leave
  }

  it('lets a subscriber who comes within the kept time share the open watcher', async () => {
    const dir = await workspace()
    const leave = await subscribe(dir, 60_000)
    leave()
    watched.length = 0

    await subscribe(dir, 60_000)
    expect(watched).toEqual([])
  })

  it('opens a new watch for a subscriber who comes after the kept time', async () => {
    const dir = await workspace()
    const leave = await subscribe(dir, 40)
    leave()
    await new Promise((resolve) => { setTimeout(resolve, 150) })
    watched.length = 0

    await subscribe(dir, 40)
    expect(watched).toContain(dir)
  })

  it('closes a kept watch when the idle ones are closed', async () => {
    const dir = await workspace()
    const leave = await subscribe(dir, 60_000)
    leave()
    closeIdleRoots()
    watched.length = 0

    await subscribe(dir, 60_000)
    expect(watched).toContain(dir)
  })

  /** Watch a workspace folder by folder, gathering what it reports. */
  const follow = async (dir: string, ignore: readonly string[] = []) => {
    const batches: Array<readonly WorkspaceFileChange[]> = []
    const failures: Error[] = []
    const paths = (): string[] => batches.flat().map(change => change.path)
    releases.push(watchRoot(dir, { ignore: new Set(ignore), delayMs: 30, native: false, keepMs: 0 },
      (changes) => { batches.push(changes) }, (error) => { failures.push(error) }))
    await settled(dir, paths)
    return { batches, failures, paths }
  }

  it('watches every folder but the ignored ones, no file, and reports nothing that was there before', async () => {
    const dir = await workspace()
    await mkdir(join(dir, 'node_modules', 'dep'), { recursive: true })
    await mkdir(join(dir, 'src', 'deep', 'node_modules'), { recursive: true })
    await writeFile(join(dir, 'before.txt'), 'x')
    await writeFile(join(dir, 'src', 'deep', 'before.ts'), 'x')
    // The platform may report entries made just before a watch opens.
    await new Promise((resolve) => { setTimeout(resolve, 100) })
    watched.length = 0
    const { failures, paths } = await follow(dir, ['node_modules'])

    await vi.waitFor(() => {
      expect(watched).toEqual([dir, join(dir, 'src'), join(dir, 'src', 'deep')])
    }, { timeout: 2_000, interval: 20 })
    expect(failures).toEqual([])
    expect(paths().filter(path => path.endsWith('before.txt') || path.endsWith('before.ts'))).toEqual([])
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('leaves out a folder it may not read and follows the rest', async () => {
    const dir = await workspace()
    await mkdir(join(dir, 'node_modules'))
    await mkdir(join(dir, 'src'))
    await chmod(join(dir, 'node_modules'), 0o000)
    const { failures, paths } = await follow(dir)

    await vi.waitFor(async () => {
      await writeFile(join(dir, 'src', 'a.ts'), String(Math.random()))
      expect(paths()).toContain('src/a.ts')
    }, { timeout: 2_000, interval: 50 })
    expect(failures).toEqual([])
  })

  it('follows a folder that appears later, reporting what was in it before its watch', async () => {
    const dir = await workspace()
    const aside = await realpath(await mkdtemp(join(tmpdir(), 'avn-workspace-aside-')))
    try {
      await mkdir(join(aside, 'app', 'src'), { recursive: true })
      await writeFile(join(aside, 'app', 'src', 'main.ts'), 'x')
      const { paths } = await follow(dir)

      await rename(join(aside, 'app'), join(dir, 'app'))
      await vi.waitFor(() => { expect(paths()).toContain('app/src/main.ts') }, { timeout: 2_000, interval: 20 })
      await vi.waitFor(async () => {
        await writeFile(join(dir, 'app', 'src', 'later.ts'), String(Math.random()))
        expect(paths()).toContain('app/src/later.ts')
      }, { timeout: 2_000, interval: 50 })
    } finally {
      await rm(aside, { recursive: true, force: true })
    }
  })

  it('follows the folder that takes a deleted one\'s place, as a build output does', async () => {
    const dir = await workspace()
    await mkdir(join(dir, 'dist', 'assets'), { recursive: true })
    const { batches, failures, paths } = await follow(dir)

    await rm(join(dir, 'dist'), { recursive: true })
    // The platform may leave one event out on a busy computer, so a deletion that was not reported is repeated.
    let waited = 0
    await vi.waitFor(async () => {
      waited += 1
      if (waited % 10 === 0) {
        await mkdir(join(dir, 'dist'), { recursive: true })
        await rm(join(dir, 'dist'), { recursive: true })
      }
      expect(batches.flat()).toContainEqual({ path: 'dist', kind: 'deleted' })
    }, { timeout: 4_000, interval: 50 })
    await mkdir(join(dir, 'dist', 'assets'), { recursive: true })
    await vi.waitFor(async () => {
      await writeFile(join(dir, 'dist', 'assets', 'index.js'), String(Math.random()))
      expect(paths()).toContain('dist/assets/index.js')
    }, { timeout: 2_000, interval: 50 })
    expect(failures).toEqual([])
  })

  it('never follows a symbolic link to a folder outside the root', async () => {
    const dir = await workspace()
    const outside = await realpath(await mkdtemp(join(tmpdir(), 'avn-workspace-outside-')))
    try {
      await symlink(outside, join(dir, 'linked'))
      const batches: Array<readonly WorkspaceFileChange[]> = []
      const options = { ignore: new Set<string>(), delayMs: 30, native: false, keepMs: 0 }
      releases.push(watchRoot(dir, options, (changes) => { batches.push(changes) }, () => undefined))
      await settled(dir, () => batches.flat().map(change => change.path))

      await writeFile(join(outside, 'elsewhere.txt'), 'x')
      await writeFile(join(dir, 'here.txt'), 'x')
      await vi.waitFor(() => {
        expect(batches.flat().map(change => change.path)).toContain('here.txt')
      }, { timeout: 2_000, interval: 20 })
      expect(batches.flat().some(change => change.path.startsWith('linked/'))).toBe(false)
    } finally {
      await rm(outside, { recursive: true, force: true })
    }
  })
})
