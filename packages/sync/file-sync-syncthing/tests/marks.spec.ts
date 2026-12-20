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
  /** The version the folder's devices agreed on, for files where it is not the Mac's. */
  const agreed = new Map<string, string[]>()
  /** Files another device deleted before this one had them, whose deletion Syncthing does not record here. */
  const deleted = new Map<string, string[]>()
  const changed = new Set<string>()
  const requests: string[] = []
  /** Files whose entry was read, in order, and the most read at once. */
  const read: string[] = []
  const reading = { now: 0, most: 0 }
  const status = { sequence: 7, remoteSequence: {} as Record<string, number>, needFiles: 0 }
  const rest = {
    request: vi.fn((method: string, path: string) => {
      requests.push(`${method} ${path}`)
      const file = new URL(path, 'http://syncthing').searchParams.get('file')
      return Promise.resolve(method === 'GET' && file !== null ? { local: { version: index.get(file) }, global: { version: ['MAC:20'] } } : {})
    }),
    folderStatus: () => Promise.resolve(status),
    changedFiles: (): Promise<Set<string> | undefined> => Promise.resolve(new Set(changed)),
    file: async (_folder: string, path: string) => {
      read.push(path)
      reading.now += 1
      reading.most = Math.max(reading.most, reading.now)
      await Promise.resolve()
      reading.now -= 1
      if (deleted.has(path)) return { local: { deleted: false, version: [] }, global: { deleted: true, version: deleted.get(path) } }
      return index.has(path) ? { local: { version: index.get(path) }, global: { version: agreed.get(path) ?? ['MAC:20'] } } : undefined
    },
  }
  const running = { rest, peer, startedAt: Date.now() }
  const internals = sync as unknown as {
    started: boolean
    running: unknown
    followed: unknown
    ready: Promise<unknown>
    folders: Map<string, FileSyncFolder>
    noteEvent(event: unknown): void
  }
  internals.started = true
  internals.running = running
  internals.ready = Promise.resolve(running)
  for (const [id, path] of Object.entries(folders)) internals.folders.set(id, { id: id as FileSyncFolderId, owner: `owner of ${id}`, path })
  return {
    sync, index, agreed, deleted, changed, requests, status, read, reading, rest,
    /** Syncthing's events arrive from now on. */
    follow: () => { internals.followed = running },
    /** Syncthing reports that a device connected. */
    deviceEvent: () => { internals.noteEvent({ type: 'DeviceConnected', data: { id: 'MAC' } }) },
    /** Syncthing reports files whose entry on this device changed. */
    report: (...filenames: string[]) => { internals.noteEvent({ type: 'LocalIndexUpdated', data: { folder: FOLDER, filenames } }) },
  }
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

  it('are held once another device\'s change at the same time won', async () => {
    const laptop = device('LAPTOP')
    const mark: FileSyncMark = { peer: 'MAC' as FileSyncPeerId, sequence: 9, files: { 'chats/one.json': { CLOUD: 10, MAC: 20 } } }
    // Both devices changed or deleted the file; Syncthing kept the cloud's, which does not hold the Mac's change.
    laptop.index.set('chats/one.json', ['CLOUD:30'])
    laptop.agreed.set('chats/one.json', ['CLOUD:30'])
    // Until the Mac's own change was heard of, it may still win.
    laptop.status.remoteSequence = { MAC: 8 }
    expect(await laptop.sync.holds(FOLDER, mark)).toBe(false)
    laptop.status.remoteSequence = { MAC: 9 }
    expect(await laptop.sync.holds(FOLDER, mark)).toBe(true)
  })

  it('are held for a file that was deleted before it arrived here', async () => {
    const laptop = device('LAPTOP')
    const mark: FileSyncMark = { peer: 'MAC' as FileSyncPeerId, sequence: 9, files: { 'chats/perch/.perch.html.tmpdir': { MAC: 20 } } }
    // The file itself was announced first, so this device may still be about to receive it.
    laptop.agreed.set('chats/perch/.perch.html.tmpdir', ['MAC:19'])
    laptop.index.set('chats/perch/.perch.html.tmpdir', [])
    expect(await laptop.sync.holds(FOLDER, mark)).toBe(false)
    laptop.deleted.set('chats/perch/.perch.html.tmpdir', ['MAC:20'])
    expect(await laptop.sync.holds(FOLDER, mark)).toBe(true)
  })

  it('are not held by an older file, or by one this device has yet to replace', async () => {
    const laptop = device('LAPTOP')
    laptop.status.remoteSequence = { MAC: 9 }
    const mark: FileSyncMark = { peer: 'MAC' as FileSyncPeerId, sequence: 9, files: { 'chats/one.json': { CLOUD: 10, MAC: 20 } } }
    laptop.index.set('chats/one.json', ['CLOUD:10'])
    laptop.agreed.set('chats/one.json', ['CLOUD:10'])
    expect(await laptop.sync.holds(FOLDER, mark)).toBe(false)
    laptop.index.set('chats/one.json', ['LAPTOP:30'])
    laptop.agreed.set('chats/one.json', ['CLOUD:10', 'MAC:20'])
    expect(await laptop.sync.holds(FOLDER, mark)).toBe(false)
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

  it('are not read again while Syncthing reports no change, then from the missing files on', async () => {
    const laptop = device('LAPTOP')
    const names = Array.from({ length: 20 }, (_, index) => `${String(index)}.html`)
    const mark: FileSyncMark = { peer: 'MAC' as FileSyncPeerId, sequence: 9, files: Object.fromEntries(names.map(name => [name, { MAC: 20 }])) }
    for (const name of names.slice(0, -1)) laptop.index.set(name, ['MAC:20'])
    // Without events, silence says nothing, so each question reads the files.
    expect(await laptop.sync.holds(FOLDER, mark)).toBe(false)
    laptop.read.length = 0
    expect(await laptop.sync.holds(FOLDER, mark)).toBe(false)
    expect(laptop.read).not.toHaveLength(0)

    laptop.follow()
    laptop.read.length = 0
    expect(await laptop.sync.holds(FOLDER, mark)).toBe(false)
    laptop.read.length = 0
    expect(await laptop.sync.holds(FOLDER, mark)).toBe(false)
    expect(laptop.read).toEqual([])

    laptop.index.set('19.html', ['MAC:20'])
    laptop.report('19.html')
    expect(await laptop.sync.holds(FOLDER, mark)).toBe(true)
    expect(laptop.read[0]).toBe('19.html')
    // Every file is looked at before the mark counts as held.
    expect([...laptop.read].sort()).toEqual([...names].sort())
    expect(laptop.reading.most).toBeGreaterThan(1)
    expect(laptop.reading.most).toBeLessThanOrEqual(8)
  })

  it('are asked about again after a while without an event, in case one was lost', async () => {
    const laptop = device('LAPTOP')
    laptop.follow()
    const mark: FileSyncMark = { peer: 'MAC' as FileSyncPeerId, sequence: 9, files: { 'a.html': { MAC: 20 } } }
    const now = vi.spyOn(Date, 'now')
    try {
      now.mockReturnValue(1_000)
      expect(await laptop.sync.holds(FOLDER, mark)).toBe(false)
      laptop.index.set('a.html', ['MAC:20'])
      now.mockReturnValue(2_000)
      expect(await laptop.sync.holds(FOLDER, mark)).toBe(true)
    } finally {
      now.mockRestore()
    }
  })

  it('leave out what each device\'s Syncthing makes for itself in a folder shared inside this one', async () => {
    const mac = device('MAC')
    for (const name of ['app/.stignore', 'app/.stfolder/mark.txt', 'app/index.html']) {
      mac.changed.add(name)
      mac.index.set(name, ['MAC:20'])
    }
    expect((await mac.sync.mark(FOLDER, [''], 0))?.files).toEqual({ 'app/index.html': { MAC: 20 } })
  })

  it('name no files when Syncthing dropped some of the changes', async () => {
    const mac = device('MAC')
    mac.rest.changedFiles = () => Promise.resolve(undefined)
    expect(await mac.sync.mark(FOLDER, [''], 0)).toEqual({ peer: 'MAC', sequence: 7 })
  })

  it('keep nobody waiting on the device that took them or for a folder it does not share', async () => {
    const mac = device('MAC'), other = device('OTHER', {})
    const mark: FileSyncMark = { peer: 'MAC' as FileSyncPeerId, sequence: 9, files: { 'a.txt': { MAC: 9 } } }
    expect(await mac.sync.holds(FOLDER, mark)).toBe(true)
    expect(await other.sync.holds(FOLDER, mark)).toBe(true)
    expect(await other.sync.mark(FOLDER, [''], 0)).toBeUndefined()
  })
})

it('reads who is connected again only once Syncthing reports a device', async () => {
  const laptop = device('LAPTOP')
  const connected = new Set<string>()
  const read = vi.fn(() => Promise.resolve(new Set(connected)))
  Object.assign(laptop.rest, { connectedDevices: read })
  laptop.follow()
  const mac = 'MAC' as FileSyncPeerId
  for (let poll = 0; poll < 5; poll += 1) expect(await laptop.sync.connected(mac)).toBe(false)
  expect(read).toHaveBeenCalledTimes(1)
  connected.add('MAC')
  laptop.deviceEvent()
  expect(await laptop.sync.connected(mac)).toBe(true)
})

it('moves a file to the front once until Syncthing reports a change', async () => {
  const laptop = device('LAPTOP')
  laptop.follow()
  laptop.index.set('a.html', ['MAC:10'])
  for (let poll = 0; poll < 5; poll += 1) expect(await laptop.sync.prioritize(FOLDER, 'a.html')).toBe(true)
  expect(laptop.requests.filter(request => request.startsWith('POST /rest/db/prio'))).toHaveLength(1)
  laptop.index.set('a.html', ['MAC:20'])
  laptop.report('a.html')
  expect(await laptop.sync.prioritize(FOLDER, 'a.html')).toBe(false)
})

it('finds the innermost shared folder that contains a path', () => {
  const { sync } = device('MAC', { aeven: '/home/Aeven', project: '/home/Aeven/projects/site' })
  expect(sync.folderAt('/home/Aeven')).toEqual({ id: 'aeven', owner: 'owner of aeven', relative: '' })
  expect(sync.folderAt('/home/Aeven/chats/app.html')?.relative).toBe('chats/app.html')
  expect(sync.folderAt('/home/Aeven/projects/site/a.ts')).toEqual({ id: 'project', owner: 'owner of project', relative: 'a.ts' })
  expect(sync.folderAt('/home/Aeven-old/a.ts')).toBeUndefined()
  expect(sync.folderAt('/home')).toBeUndefined()
  expect(device('MAC', { all: '/', slash: '/home/Aeven/' }).sync.folderAt('/home/Aeven')).toEqual({ id: 'slash', owner: 'owner of slash', relative: '' })
})
