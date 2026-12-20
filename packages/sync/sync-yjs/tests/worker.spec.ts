/**
 * The sync worker's writes when the Host drops the rows a request was computed from, or the key it was made under,
 * while the worker merges them: nothing is stored or queued.
 */
import * as Y from 'yjs'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import { generateVaultKey, opaqueIdOf } from '@aeven/sync-vault'
import { SyncStore } from '../src/store.ts'

const hooks = vi.hoisted(() => ({
  listener: undefined as ((request: unknown) => void) | undefined,
  replies: [] as Array<{ ok: boolean; value?: unknown }>,
  /** Runs once the worker read the stored updates, before it writes. */
  merging: undefined as (() => void) | undefined,
}))
vi.mock('node:worker_threads', () => ({
  parentPort: {
    on: (_event: string, listener: (request: unknown) => void) => { hooks.listener = listener },
    postMessage: (reply: { ok: boolean }) => { hooks.replies.push(reply) },
  },
}))
vi.mock('../src/frames.ts', async (original) => {
  const frames = await original<typeof import('../src/frames.ts')>()
  return {
    ...frames,
    compactWithMissing: (updates: readonly Uint8Array[]) => {
      hooks.merging?.()
      return frames.compactWithMissing(updates)
    },
    missingFrom: (local: readonly Uint8Array[], other: readonly Uint8Array[]) => {
      hooks.merging?.()
      return frames.missingFrom(local, other)
    },
  }
})

const cleanups: Array<() => void> = []
beforeAll(async () => { await import('../src/worker.ts') })
afterEach(() => {
  hooks.merging = undefined
  hooks.replies.length = 0
  for (const cleanup of cleanups.splice(0)) cleanup()
})

function storeWith(key: Uint8Array) {
  const dir = mkdtempSync(join(tmpdir(), 'sync-worker-'))
  const store = new SyncStore(join(dir, 'sync.db'), 'owner')
  cleanups.push(() => { store.close(); rmSync(dir, { recursive: true, force: true }) })
  store.setAccountKey(key, 'server')
  const id = opaqueIdOf(key, 'doc')
  const doc = new Y.Doc()
  doc.on('update', (update: Uint8Array) => { store.appendDocUpdate(id, update) })
  doc.getMap('m').set('a', 1)
  doc.getMap('m').set('b', 2)
  doc.destroy()
  return { store, id }
}

function request(method: 'maintain' | 'reconcile', store: SyncStore, id: string, accountKey: Uint8Array): unknown {
  const device = store.deviceId()
  hooks.listener?.({
    id: 1, method, path: store.path, doc: id, accountKey,
    ...method === 'maintain' ? { compact: true, snapshot: { accountKey, device, covers: 0 } } : { device, held: [] },
  })
  return hooks.replies.at(-1)
}

it.each(['maintain', 'reconcile'] as const)('%s stores and queues its result while the store is unchanged', (method) => {
  const key = generateVaultKey()
  const { store, id } = storeWith(key)
  // A write made meanwhile follows the merged ones and stays.
  hooks.merging = () => { store.appendDocUpdate(id, Uint8Array.of(0, 0)) }
  expect(request(method, store, id, key)).toMatchObject({ ok: true })
  expect(store.docUpdateCount(id)).toBe(method === 'maintain' ? 2 : 3)
  expect(store.pending()).toBe(1)
})

it.each([
  ['maintain', 'the account moved to another key', (store: SyncStore) => { store.setAccountKey(generateVaultKey(), 'passkey') }],
  ['maintain', 'the key was dropped and taken back', (store: SyncStore, _id: string, key: Uint8Array) => { store.dropAccountKey(); store.setAccountKey(key, 'server') }],
  ['maintain', 'the document was retired', (store: SyncStore, id: string) => { store.retireDocument(id as never) }],
  ['reconcile', 'the account moved to another key', (store: SyncStore) => { store.setAccountKey(generateVaultKey(), 'passkey') }],
  ['reconcile', 'the document was retired', (store: SyncStore, id: string) => { store.retireDocument(id as never) }],
] as const)('%s writes nothing once %s', (method, _when, change) => {
  const key = generateVaultKey()
  const { store, id } = storeWith(key)
  hooks.merging = () => { change(store, id, key) }
  expect(request(method, store, id, key)).toMatchObject({ ok: true })
  expect(store.docUpdateCount(id)).toBe(0)
  expect(store.pending()).toBe(0)
})
