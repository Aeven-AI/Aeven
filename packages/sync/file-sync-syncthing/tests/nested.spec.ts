/**
 * A folder shared inside another shared folder: one of the two watches the files, since on macOS Syncthing stops
 * noticing changes in both once the inner one's watch ends, and the outer one's changes reach the inner one.
 */
import { Context } from '@deepseek-ai/cordis'
import { mkdir, mkdtemp, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { FileSyncFolderId } from '@aeven/file-sync'
import SyncthingFileSync, { type Config } from '../src/index.ts'
import { SyncthingRequestError } from '../src/rest.ts'

const OUTER = 'outer' as FileSyncFolderId
const INNER = 'inner' as FileSyncFolderId

const contexts: Context[] = []
const directories: string[] = []
afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  for (const directory of directories.splice(0)) await rm(directory, { recursive: true, force: true })
})

interface Configured { id: string; label: string; path: string; paused: boolean; fsWatcherEnabled: boolean; rescanIntervalS?: number }

/** A provider over a Syncthing that keeps the folders it is given, and reports whenever two of them watch the same files. */
async function provider(already: readonly Configured[] = [], platform: NodeJS.Platform = 'darwin') {
  const ctx = new Context()
  contexts.push(ctx)
  const root = await mkdtemp(join(tmpdir(), 'avn-nested-'))
  directories.push(root)
  const sync = new SyncthingFileSync(ctx, { restartMs: 60_000, rescanIntervalS: 3_600, unwatchedRescanIntervalS: 60, ignores: ['.cache'], discoveryServers: [], listenAddresses: [] } as unknown as Config)
  const folders = new Map(already.map(folder => [folder.id, { ...folder, path: join(root, folder.path) }]))
  const scans: string[] = []
  const requests: string[] = []
  let overlaps = 0
  const request = vi.fn((method: string, path: string, body?: unknown) => {
    requests.push(`${method} ${path}`)
    if (path.startsWith('/rest/db/scan')) scans.push(decodeURIComponent(path.slice('/rest/db/scan?folder='.length)))
    if (path.startsWith('/rest/config/folders/')) {
      const id = decodeURIComponent(path.split('/').at(-1) ?? '')
      if (method === 'DELETE') folders.delete(id)
      else folders.set(id, { ...folders.get(id), ...body as Configured })
      const watching = [...folders.values()].filter(folder => folder.fsWatcherEnabled && !folder.paused)
      if (watching.some(inner => watching.some(outer => inner.path.startsWith(`${outer.path}/`)))) overlaps += 1
    }
    return Promise.resolve({})
  })
  const rest = {
    request,
    folders: () => Promise.resolve([...folders.values()]),
    devices: () => Promise.resolve([]),
    folderStatus: () => Promise.reject(new SyncthingRequestError('no status', 404)),
  }
  const running = { rest, peer: 'SELF', startedAt: Date.now() }
  const internals = sync as unknown as {
    platform: NodeJS.Platform
    started: boolean
    ready: Promise<unknown>
    configure(of: unknown): Promise<void>
    applyEvent(of: unknown, event: unknown): Promise<void>
  }
  internals.platform = platform
  internals.started = true
  internals.ready = Promise.resolve(running)
  const share = async (id: FileSyncFolderId, path: string, owner = 'o1', exact = false) => {
    await mkdir(join(root, path, '.stfolder'), { recursive: true })
    await sync.share({ id, owner, path: join(root, path), ...exact ? { exact } : {} })
  }
  return {
    root, sync, share, scans, requests,
    watches: (id: string) => folders.get(id)?.fsWatcherEnabled,
    rescans: (id: string) => folders.get(id)?.rescanIntervalS,
    overlaps: () => overlaps,
    configure: () => internals.configure(running),
    /** Syncthing reports files of a folder that changed on this device. */
    changed: (folder: string, filenames: string[]) =>
      internals.applyEvent(running, { id: 1, type: 'LocalIndexUpdated', data: { folder, filenames } }),
  }
}

it.each([['outer', 'inner'], ['inner', 'outer']])('leaves the watch to the outer folder when the %s one is shared first', async (first) => {
  const { share, watches, overlaps } = await provider()
  const folders = [[OUTER, 'aeven'], [INNER, 'aeven/chats/app']] as const
  for (const [id, path] of first === 'outer' ? folders : [...folders].reverse()) await share(id, path)
  expect([watches(OUTER), watches(INNER)]).toEqual([true, false])
  expect(overlaps()).toBe(0)
})

it('scans in the inner folder what changed there, and nothing else', async () => {
  const { share, scans, changed } = await provider()
  await share(OUTER, 'aeven')
  await share(INNER, 'aeven/chats/app')
  await changed(OUTER, ['chats/app/src/a b.ts', 'chats/app/gone.ts', 'chats/apples/b.ts', 'notes.md'])
  await vi.waitFor(() => { expect(scans).toEqual(['inner&sub=src/a b.ts&sub=gone.ts']) })
  await changed(INNER, ['src/a b.ts'])
  expect(scans).toHaveLength(1)
})

it('passes changes on without comparing the shared folders with each other', async () => {
  const { sync, share, scans, changed } = await provider()
  await share(OUTER, 'aeven')
  for (const name of ['a', 'b', 'c', 'd']) await share(name as FileSyncFolderId, `aeven/chats/${name}`)
  const listed = vi.spyOn((sync as unknown as { folders: Map<string, unknown> }).folders, 'values')
  for (const name of ['1', '2', '3']) await changed(OUTER, [`chats/c/${name}.ts`])
  await vi.waitFor(() => { expect(scans).toEqual(['c&sub=1.ts', 'c&sub=2.ts', 'c&sub=3.ts']) })
  expect(listed).toHaveBeenCalledTimes(3)
})

it('has the inner folder watch while the outer one is paused or no longer shared', async () => {
  const { sync, share, watches, overlaps } = await provider()
  await share(OUTER, 'aeven', 'o1')
  await share(INNER, 'aeven/chats/app', 'project-1')
  await sync.setPaused('o1', true)
  expect(watches(INNER)).toBe(true)
  await sync.setPaused('o1', false)
  expect(watches(INNER)).toBe(false)
  await sync.unshare(OUTER)
  expect(watches(INNER)).toBe(true)
  expect(overlaps()).toBe(0)
})

it.each([['darwin', false, 60], ['linux', true, 3600]] as const)('on %s has a folder the outer one ignores watch: %s', async (platform, watch, rescan) => {
  const { share, watches, rescans, overlaps } = await provider([], platform)
  await share(OUTER, 'aeven')
  await share('cached' as FileSyncFolderId, 'aeven/.cache/copies')
  await share('beside' as FileSyncFolderId, 'aeven-2')
  expect(['cached', 'beside'].map(watches)).toEqual([watch, true])
  expect(rescans('cached')).toBe(rescan)
  if (platform === 'darwin') expect(overlaps()).toBe(0)
})

it('watches no folder whose Consumer scans it after each change', async () => {
  const { share, watches } = await provider()
  await share('exact' as FileSyncFolderId, 'transfer', 'o1', true)
  expect(watches('exact')).toBe(false)
})

it('restarts Syncthing once when an earlier version left two folders watching the same files', async () => {
  const folder = (id: string, path: string): Configured => ({ id, label: `aeven:${id}`, path, paused: false, fsWatcherEnabled: true })
  const { configure, watches, requests } = await provider([folder(OUTER, 'aeven'), folder(INNER, 'aeven/chats/app')])
  await expect(configure()).rejects.toThrow('restarts')
  expect([watches(OUTER), watches(INNER)]).toEqual([true, false])
  await configure()
  expect(requests.filter(request => request === 'POST /rest/system/restart')).toHaveLength(1)
})

it('has a folder inside an exact one watch its own files', async () => {
  const { share, watches } = await provider()
  await share(OUTER, 'transfer', 'o1', true)
  await share(INNER, 'transfer/app')
  expect(watches(INNER)).toBe(true)
})

it('scans an unwatched folder less often once the folder around it reports its changes', async () => {
  const { share, watches, rescans } = await provider()
  await share(OUTER, 'aeven')
  await share(INNER, 'aeven/.cache/app')
  expect([watches(INNER), rescans(INNER)]).toEqual([false, 60])
  await share('middle' as FileSyncFolderId, 'aeven/.cache')
  expect([watches(INNER), rescans(INNER)]).toEqual([false, 3_600])
})

it('scans an unwatched folder often again once the folder that reported its changes is no longer shared', async () => {
  const { sync, share, rescans } = await provider()
  const middle = 'middle' as FileSyncFolderId
  await share(OUTER, 'aeven')
  await share(middle, 'aeven/.cache')
  await share(INNER, 'aeven/.cache/app')
  expect(rescans(INNER)).toBe(3_600)
  await sync.unshare(middle)
  expect(rescans(INNER)).toBe(60)
})

it('removes a folder an earlier run left when it is unshared before Syncthing runs', async () => {
  const { sync, configure, requests } = await provider([
    { id: 'inner', label: 'aeven:inner', path: '.', paused: false, fsWatcherEnabled: true },
  ])
  const internals = sync as unknown as { started: boolean }
  internals.started = false
  await sync.unshare(INNER)
  internals.started = true
  await configure()
  expect(requests).toContain('DELETE /rest/config/folders/inner')
  await sync.unshare(INNER)
  expect(requests.filter(request => request === 'DELETE /rest/config/folders/inner')).toHaveLength(1)
})

it('recognizes a folder inside another one whose path leads through a symbolic link', async () => {
  const { root, share, watches, scans, changed } = await provider()
  await share(OUTER, 'aeven')
  await symlink(join(root, 'aeven'), join(root, 'link'), 'junction')
  await share(INNER, 'link/app')
  expect(watches(INNER)).toBe(false)
  await changed(OUTER, ['app/a.ts'])
  await vi.waitFor(() => { expect(scans).toEqual(['inner&sub=a.ts']) })
})
