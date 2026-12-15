/**
 * The explorer's Host-filesystem helpers: entry names every platform refuses are refused, and one shared recursive
 * watcher per root, native or folder by folder, delivers a burst of changes as one batch, leaves ignored folders out,
 * and closes with its last subscriber. The folder-by-folder watch never opens an ignored folder.
 */
import { chmod, mkdir, mkdtemp, realpath, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { invalidName, nativeRecursiveWatch, watchRoot } from '../src/host.ts'
import type { WorkspaceFileChange } from '../src/types.ts'

let root: string | undefined
const releases: Array<() => void> = []

afterEach(async () => {
  for (const release of releases.splice(0)) release()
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
    releases.push(watchRoot(dir, { ignore: new Set(), delayMs: 50, native }, (changes) => { batches.push(changes) }, () => undefined))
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
    releases.push(watchRoot(dir, { ignore: new Set(), delayMs: 30, native }, (changes) => { batches.push(changes) }, () => undefined))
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
    releases.push(watchRoot(dir, { ignore: new Set(['node_modules']), delayMs: 30, native }, (changes) => { batches.push(changes) }, () => undefined))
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
    const options = { ignore: new Set<string>(), delayMs: 30, native }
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
  it('never opens an ignored folder and reports nothing about files that were there before it started', async () => {
    const dir = await workspace()
    await mkdir(join(dir, 'node_modules'))
    await writeFile(join(dir, 'node_modules', 'dep.js'), 'x')
    await writeFile(join(dir, 'before.txt'), 'x')
    // A folder the watcher may not read fails a watch that opens it.
    await chmod(join(dir, 'node_modules'), 0o000)
    const batches: Array<readonly WorkspaceFileChange[]> = []
    const failures: Error[] = []
    releases.push(watchRoot(dir, { ignore: new Set(['node_modules']), delayMs: 30, native: false },
      (changes) => { batches.push(changes) }, (error) => { failures.push(error) }))
    await settled(dir, () => batches.flat().map(change => change.path))

    expect(failures).toEqual([])
    expect(batches.flat().map(change => change.path)).not.toContain('before.txt')
  })

  it('never follows a symbolic link to a folder outside the root', async () => {
    const dir = await workspace()
    const outside = await realpath(await mkdtemp(join(tmpdir(), 'avn-workspace-outside-')))
    try {
      await symlink(outside, join(dir, 'linked'))
      const batches: Array<readonly WorkspaceFileChange[]> = []
      const options = { ignore: new Set<string>(), delayMs: 30, native: false }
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
