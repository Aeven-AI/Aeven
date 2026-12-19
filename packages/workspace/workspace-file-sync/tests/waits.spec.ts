/**
 * Waits for files still arriving: a tree tool and a read wait only while a device the folder travels to is connected,
 * since a folder without one receives nothing.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { FileSyncFolderId } from '@aeven/file-sync'
import { brandString } from '@aeven/brand'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { WorkspaceFiles } from '../src/files.ts'

const WAIT_MS = 300
const folder = brandString<FileSyncFolderId>('33333333-3333-4333-8333-333333333333')

const roots: string[] = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** Workspace files over a transport that holds one shared folder whose first download has not finished. */
function fixture(reachable: boolean, needed: { files: number } = { files: 0 }) {
  const root = mkdtempSync(join(tmpdir(), 'avn-waits-'))
  roots.push(root)
  const ctx = {
    workspaceRegistry: {
      registerFileStatus: () => () => {}, registerConflicts: () => () => {},
      placeSession: () => ({ state: 'filed', workspace: { id: 'w1' } }),
    },
    fileSync: {
      reachable: () => Promise.resolve(reachable),
      prioritize: (_id: string, path: string) => Promise.resolve(path === 'missing.txt' || needed.files > 0),
      folderAt: (path: string) => ({ id: folder, owner: 'o1', relative: relative(join(root, 'workspace'), path) }),
      status: () => ({ state: 'syncing', needFiles: needed.files, failedFiles: 0, needBytes: needed.files * 10 }),
    },
  } as unknown as Context
  const files = new WorkspaceFiles(ctx, {
    root, minFreeDiskRatio: 0, maxFreeDiskBytes: 0, completeDirectory: join(root, 'complete'), readWaitMs: WAIT_MS, staleWaitMs: WAIT_MS, readPollMs: 10, turnWaitMs: WAIT_MS, turnsKept: 10,
    scanDelayMs: 0, gateWaitMs: WAIT_MS, batteryDeferBytes: 0,
    stopGraceMs: 0, powerPollMs: 60_000, carryAfterMs: 30_000, conflictScanMs: 0, conflictTextMaxBytes: 1, conflictReadConcurrency: 1,
  } as ConstructorParameters<typeof WorkspaceFiles>[1])
  const workspace = join(root, 'workspace')
  const shared = { path: workspace, bindings: new Map([['w1', 'o1']]) }
  ;(files as unknown as { shared: Map<FileSyncFolderId, typeof shared> }).shared.set(folder, shared)
  const timed = async <T>(run: () => Promise<T>): Promise<{ value: T; ms: number }> => {
    const started = Date.now()
    const value = await run()
    return { value, ms: Date.now() - started }
  }
  return { files, workspace, root, timed }
}

describe('untilArrived', () => {
  it('does not wait for a folder none of whose devices is connected', async () => {
    const { files, timed } = fixture(false)
    const waited = await timed(() => files.untilArrived(folder, new AbortController().signal))
    expect(waited.value).toBe(false)
    expect(waited.ms).toBeLessThan(WAIT_MS)
  })

  it('waits up to gateWaitMs while a device is connected', async () => {
    const { files, timed } = fixture(true)
    const waited = await timed(() => files.untilArrived(folder, new AbortController().signal))
    expect(waited.value).toBe(false)
    expect(waited.ms).toBeGreaterThanOrEqual(WAIT_MS - 20)
  })

  it('answers at once for a folder whose first download finished', async () => {
    const { files, root, timed } = fixture(false)
    mkdirSync(join(root, 'complete'))
    writeFileSync(join(root, 'complete', folder), '')
    const waited = await timed(() => files.untilArrived(folder, new AbortController().signal))
    expect(waited.value).toBe(true)
    expect(waited.ms).toBeLessThan(WAIT_MS)
  })
})

describe('beforeRead', () => {
  it('does not hold a read of a missing file while no device is connected', async () => {
    const { files, workspace, timed } = fixture(false)
    expect((await timed(() => files.beforeRead(join(workspace, 'missing.txt'), undefined))).ms).toBeLessThan(WAIT_MS)
  })

  it('holds the read up to readWaitMs while a device is connected', async () => {
    const { files, workspace, timed } = fixture(true)
    expect((await timed(() => files.beforeRead(join(workspace, 'missing.txt'), undefined))).ms).toBeGreaterThanOrEqual(WAIT_MS - 20)
  })

  it('holds a read of a file that is here until its newer version arrived', async () => {
    const needed = { files: 1 }
    const { files, workspace, timed } = fixture(true, needed)
    mkdirSync(workspace)
    writeFileSync(join(workspace, 'notes.txt'), 'old')
    setTimeout(() => { needed.files = 0 }, 60)
    const waited = await timed(() => files.beforeRead(join(workspace, 'notes.txt'), undefined))
    expect(waited.ms).toBeGreaterThanOrEqual(40)
    expect(waited.ms).toBeLessThan(WAIT_MS)
  })

  it('reads a file that is here at once while nothing newer is announced or no device is connected', async () => {
    for (const [reachable, files] of [[true, 0], [false, 1]] as const) {
      const made = fixture(reachable, { files })
      mkdirSync(made.workspace)
      writeFileSync(join(made.workspace, 'notes.txt'), 'old')
      expect((await made.timed(() => made.files.beforeRead(join(made.workspace, 'notes.txt'), undefined))).ms).toBeLessThan(WAIT_MS)
    }
  })
})

describe('untilCurrent', () => {
  it('waits for announced changes, and answers true once they are here', async () => {
    const needed = { files: 1 }
    const { files, workspace, timed } = fixture(true, needed)
    setTimeout(() => { needed.files = 0 }, 60)
    const waited = await timed(() => files.untilCurrent(workspace, new AbortController().signal))
    expect(waited.value).toBe(true)
    expect(waited.ms).toBeLessThan(WAIT_MS)
  })

  it('waits once for changes that do not come, and again once something moved', async () => {
    const needed = { files: 2 }
    const { files, workspace, timed } = fixture(true, needed)
    const run = () => timed(() => files.untilCurrent(workspace, new AbortController().signal))
    const first = await run()
    expect(first.value).toBe(false)
    expect(first.ms).toBeGreaterThanOrEqual(WAIT_MS - 20)
    const second = await run()
    expect(second.value).toBe(false)
    expect(second.ms).toBeLessThan(WAIT_MS)
    needed.files = 1
    expect((await run()).ms).toBeGreaterThanOrEqual(WAIT_MS - 20)
  })
})
