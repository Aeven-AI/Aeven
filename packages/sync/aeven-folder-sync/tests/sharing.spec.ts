/**
 * When the Aeven folder is shared and with whom: file sync that starts late or refuses once still gets the folder, a
 * hosted peer follows the account's device list, and erasing a purged account deletes no file on another device.
 */
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import * as Y from 'yjs'
import AevenFolder, { aevenFolderId } from '@aeven/aeven-folder-sync'

const OWNER = 'account-1'
const contexts: Context[] = []
const dirs: string[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) ctx.registry.delete(AevenFolder)
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

/** A device whose sync is ready, with the account's device list and documents in the test's hands. */
async function device(config: { announcePeer?: boolean } = {}) {
  const folder = await mkdtemp(join(tmpdir(), 'aeven-folder-sharing-'))
  dirs.push(folder)
  const ctx = new Context()
  contexts.push(ctx)
  const devices = ['cloud']
  const docs = new Map<string, Y.Doc>()
  const document = (name: string): Y.Doc => {
    const doc = docs.get(name) ?? new Y.Doc()
    docs.set(name, doc)
    return doc
  }
  ctx.provide('sync', {
    status: () => ({ state: 'ready', device: 'cloud', protection: { locked: false } }),
    devices: async () => devices.map(id => ({ id })),
    openDocument: async (owner: string, name: string) => ({ doc: document(`${owner}:${name}`), close: () => {} }),
  })
  const sources: Array<{ erase(owner: string): Promise<void> }> = []
  ctx.provide('accountData', {
    register: (source: { erase(owner: string): Promise<void> }) => {
      sources.push(source)
      return () => {}
    },
  })
  await ctx.plugin(AevenFolder, AevenFolder.Config({ path: folder, ...config }))
  await vi.waitFor(() => { expect(sources).toHaveLength(1) })
  return {
    ctx, folder, devices, service: ctx.get('aevenFolder') as AevenFolder,
    erase: async (owner: string) => { await sources[0]?.erase(owner) },
    /** Another device writes its peer id. */
    joinPeer: (id: string, peer: string) => {
      const remote = new Y.Doc()
      remote.getMap('peers').set(id, { peer })
      Y.applyUpdate(document(`${OWNER}:file-sync/peers`), Y.encodeStateAsUpdate(remote), 'remote')
    },
  }
}

/** File sync that records what it is asked. */
function transport(nested: { id: string; path: string }[] = []) {
  return {
    peerId: async () => 'CLOUD',
    share: vi.fn((_folder: { owner: string }) => Promise.resolve()),
    unshare: vi.fn((_id: string) => Promise.resolve()),
    setPeers: vi.fn((_owner: string, _peers: readonly string[]) => Promise.resolve()),
    folderAt: (path: string) => {
      const found = nested.find(entry => entry.path === path)
      return found === undefined ? undefined : { id: found.id, owner: OWNER, relative: '' }
    },
  }
}

describe('sharing the Aeven folder', () => {
  it('shares it once file sync starts after the account attached', async () => {
    const { ctx, folder, service } = await device()
    ctx.emit('sync/status', OWNER)
    await service.localPath(OWNER, '/elsewhere/file')
    const fileSync = transport()
    ctx.provide('fileSync', fileSync)
    await vi.waitFor(() => { expect(fileSync.share).toHaveBeenCalledWith({ id: aevenFolderId(OWNER), owner: OWNER, path: folder }) })
  })

  it('shares it on the next status change after file sync refused it', async () => {
    const { ctx, service } = await device()
    const fileSync = transport()
    fileSync.share.mockRejectedValue(new Error('busy'))
    ctx.provide('fileSync', fileSync)
    ctx.emit('sync/status', OWNER)
    await service.localPath(OWNER, '/elsewhere/file')
    expect(fileSync.share).toHaveBeenCalled()
    const taken = vi.fn(() => Promise.resolve())
    fileSync.share.mockImplementation(taken)
    ctx.emit('sync/status', OWNER)
    await vi.waitFor(() => { expect(taken).toHaveBeenCalled() })
  })

  it('follows the account\'s device list as a hosted peer', async () => {
    const { ctx, devices, joinPeer } = await device({ announcePeer: true })
    const fileSync = transport()
    ctx.provide('fileSync', fileSync)
    ctx.emit('sync/status', OWNER)
    await vi.waitFor(() => { expect(fileSync.setPeers).toHaveBeenLastCalledWith(OWNER, []) })
    const before = fileSync.setPeers.mock.calls.length
    joinPeer('laptop', 'LAPTOP')
    await vi.waitFor(() => { expect(fileSync.setPeers.mock.calls.length).toBeGreaterThan(before) })
    expect(fileSync.setPeers).toHaveBeenLastCalledWith(OWNER, [])
    devices.push('laptop')
    ctx.emit('sync/devices', OWNER)
    await vi.waitFor(() => { expect(fileSync.setPeers).toHaveBeenLastCalledWith(OWNER, ['LAPTOP']) })
    devices.pop()
    ctx.emit('sync/devices', OWNER)
    await vi.waitFor(() => { expect(fileSync.setPeers).toHaveBeenLastCalledWith(OWNER, []) })
  })
})

describe('erasing a purged account', () => {
  it('stops file sync of the folder and of those inside it before any file goes', async () => {
    const { ctx, folder, service, erase } = await device()
    const project = join(folder, '.aeven-projects', 'workspace-1')
    await service.folderOf(OWNER)
    await mkdir(project, { recursive: true })
    await writeFile(join(project, 'code.ts'), 'code')
    await writeFile(join(folder, 'cv.pdf'), 'cv')
    const fileSync = transport([{ id: 'workspace-folder', path: project }])
    const heldAtUnshare: boolean[] = []
    fileSync.unshare.mockImplementation(async () => {
      heldAtUnshare.push(existsSync(join(folder, 'cv.pdf')) && existsSync(join(project, 'code.ts')))
    })
    ctx.provide('fileSync', fileSync)
    await erase(OWNER)
    expect(fileSync.unshare.mock.calls.map(([id]) => id)).toEqual([aevenFolderId(OWNER), 'workspace-folder'])
    expect(heldAtUnshare).toEqual([true, true])
    expect(await readdir(folder)).toEqual([])
  })

  it('keeps the files while file sync still holds the folder', async () => {
    const { ctx, folder, service, erase } = await device()
    await service.folderOf(OWNER)
    await writeFile(join(folder, 'cv.pdf'), 'cv')
    const fileSync = transport()
    fileSync.unshare.mockRejectedValue(new Error('busy'))
    ctx.provide('fileSync', fileSync)
    await expect(erase(OWNER)).rejects.toThrow('busy')
    expect(existsSync(join(folder, 'cv.pdf'))).toBe(true)
  })

  it('gives the folder to the device\'s other account and never back to the purged one', async () => {
    const { ctx, folder, service, erase } = await device()
    const fileSync = transport()
    ctx.provide('fileSync', fileSync)
    expect(await service.folderOf(OWNER)).toBe(folder)
    ctx.emit('sync/status', 'account-2')
    expect(await service.folderOf('account-2')).toBeUndefined()
    await erase(OWNER)
    await vi.waitFor(() => {
      expect(fileSync.share).toHaveBeenCalledWith({ id: aevenFolderId('account-2'), owner: 'account-2', path: folder })
    })
    expect(await service.folderOf('account-2')).toBe(folder)
    expect(await service.folderOf(OWNER)).toBeUndefined()
  })
})
