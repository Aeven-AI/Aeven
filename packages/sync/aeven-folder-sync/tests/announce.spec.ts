/**
 * A Host that announces itself as the account's hosted peer tries again on the account's next status change when
 * announcing failed after the peers document opened, such as when reading the file sync peer id failed.
 */
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import * as Y from 'yjs'
import AevenFolder from '@aeven/aeven-folder-sync'

const contexts: Context[] = []
const dirs: string[] = []
afterEach(async () => {
  for (const ctx of contexts.splice(0)) ctx.registry.delete(AevenFolder)
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

it('announces this device on the next status change after reading its peer id failed', async () => {
  const folder = await mkdtemp(join(tmpdir(), 'aeven-folder-announce-'))
  dirs.push(folder)
  const ctx = new Context()
  contexts.push(ctx)
  const docs = new Map<string, Y.Doc>()
  const closed: string[] = []
  ctx.provide('sync', {
    status: () => ({ state: 'ready', device: 'cloud', protection: { locked: false } }),
    devices: async () => [{ id: 'cloud' }],
    openDocument: async (_owner: string, name: string) => {
      const doc = docs.get(name) ?? new Y.Doc()
      docs.set(name, doc)
      return { doc, close: () => { closed.push(name) } }
    },
  })
  let reads = 0
  const setPeers = vi.fn(() => Promise.resolve())
  ctx.provide('fileSync', {
    peerId: () => ++reads === 1 ? Promise.reject(new Error('syncthing is not ready')) : Promise.resolve('PEER'),
    setPeers,
    share: () => Promise.resolve(),
  })
  await ctx.plugin(AevenFolder, AevenFolder.Config({ path: folder, announcePeer: true }))
  ctx.emit('sync/status', 'account-1')
  await vi.waitFor(() => { expect(reads).toBe(1) })
  await vi.waitFor(() => { expect(closed).toContain('file-sync/peers') })
  ctx.emit('sync/status', 'account-1')
  await vi.waitFor(() => { expect(setPeers).toHaveBeenCalledWith('account-1', []) })
  expect(reads).toBe(2)
})
