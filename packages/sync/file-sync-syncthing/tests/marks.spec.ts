/** A mark names what one device left in a folder; another device holds it once each file has that version or a later one. */
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FileSyncFolder, FileSyncFolderId, FileSyncMark, FileSyncPeerId } from '@aeven/file-sync'
import SyncthingFileSync, { type Config } from '../src/index.ts'

const FOLDER = 'aeven' as FileSyncFolderId
const contexts: Context[] = []
afterEach(async () => { await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose())) })

/**
 * A device whose Syncthing runs and shares one folder.
 * @param peer - its device id.
 * @param folders - the shared folders' directories by id.
 * @returns the provider, the files its index holds, the files that changed, and the requests it made.
 */
function device(peer: string, folders: Record<string, string> = { [FOLDER]: '/home/Aeven' }) {
  const ctx = new Context()
  contexts.push(ctx)
  const sync = new SyncthingFileSync(ctx, { restartMs: 60_000, ignores: [], markFiles: 2 } as unknown as Config)
  const index = new Map<string, string[]>()
  const changed = new Set<string>()
  const requests: string[] = []
  const status = { sequence: 7, remoteSequence: {} as Record<string, number>, needFiles: 0 }
  const rest = {
    request: vi.fn((method: string, path: string) => {
      requests.push(`${method} ${path}`)
      return Promise.resolve({})
    }),
    folderStatus: () => Promise.resolve(status),
    changedFiles: () => Promise.resolve(new Set(changed)),
    file: (_folder: string, path: string) => Promise.resolve(index.has(path) ? { local: { version: index.get(path) } } : undefined),
  }
  const running = { rest, peer, startedAt: Date.now() }
  const internals = sync as unknown as { started: boolean; running: unknown; ready: Promise<unknown>; folders: Map<string, FileSyncFolder> }
  internals.started = true
  internals.running = running
  internals.ready = Promise.resolve(running)
  for (const [id, path] of Object.entries(folders)) internals.folders.set(id, { id: id as FileSyncFolderId, owner: `owner of ${id}`, path })
  return { sync, index, changed, requests, status }
}

describe('marks', () => {
  it('are held once every file has the version, or a later one', async () => {
    const mac = device('MAC'), laptop = device('LAPTOP')
    mac.changed.add('chats/app.html')
    mac.index.set('chats/app.html', ['MAC:20', 'CLOUD:10'])
    const mark = await mac.sync.mark(FOLDER, ['chats'], 0)
    expect(mark).toEqual({ peer: 'MAC', sequence: 7, files: { 'chats/app.html': { MAC: 20, CLOUD: 10 } } })
    expect(mac.requests).toContain(`POST /rest/db/scan?folder=${FOLDER}&sub=chats`)

    expect(await laptop.sync.holds(FOLDER, mark!)).toBe(false)
    laptop.index.set('chats/app.html', ['CLOUD:10'])
    expect(await laptop.sync.holds(FOLDER, mark!)).toBe(false)
    laptop.index.set('chats/app.html', ['CLOUD:10', 'MAC:20'])
    expect(await laptop.sync.holds(FOLDER, mark!)).toBe(true)
    laptop.index.set('chats/app.html', ['CLOUD:10', 'MAC:20', 'LAPTOP:30'])
    expect(await laptop.sync.holds(FOLDER, mark!)).toBe(true)
  })

  it('of more files than markFiles are held once the device\'s whole count arrived and is applied', async () => {
    const mac = device('MAC'), laptop = device('LAPTOP')
    for (const name of ['a', 'b', 'c']) mac.changed.add(name)
    const mark = await mac.sync.mark(FOLDER, [''], 0)
    expect(mark).toEqual({ peer: 'MAC', sequence: 7 })
    laptop.status.remoteSequence = { MAC: 6 }
    expect(await laptop.sync.holds(FOLDER, mark!)).toBe(false)
    laptop.status.remoteSequence = { MAC: 7 }
    laptop.status.needFiles = 1
    expect(await laptop.sync.holds(FOLDER, mark!)).toBe(false)
    laptop.status.needFiles = 0
    expect(await laptop.sync.holds(FOLDER, mark!)).toBe(true)
  })

  it('keep nobody waiting on the device that took them or for a folder it does not share', async () => {
    const mac = device('MAC'), other = device('OTHER', {})
    const mark: FileSyncMark = { peer: 'MAC' as FileSyncPeerId, sequence: 9, files: { 'a.txt': { MAC: 9 } } }
    expect(await mac.sync.holds(FOLDER, mark)).toBe(true)
    expect(await other.sync.holds(FOLDER, mark)).toBe(true)
    expect(await other.sync.mark(FOLDER, [''], 0)).toBeUndefined()
  })
})

it('finds the innermost shared folder that contains a path', () => {
  const { sync } = device('MAC', { aeven: '/home/Aeven', project: '/home/Aeven/projects/site' })
  expect(sync.folderAt('/home/Aeven')).toEqual({ id: 'aeven', owner: 'owner of aeven', relative: '' })
  expect(sync.folderAt('/home/Aeven/chats/app.html')?.relative).toBe('chats/app.html')
  expect(sync.folderAt('/home/Aeven/projects/site/a.ts')).toEqual({ id: 'project', owner: 'owner of project', relative: 'a.ts' })
  expect(sync.folderAt('/home/Aeven-old/a.ts')).toBeUndefined()
  expect(sync.folderAt('/home')).toBeUndefined()
})
