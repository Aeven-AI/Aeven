/**
 * Two writes of one record made while the devices were apart, stored while the record's document was closed: the one
 * written later is shown once the document opens, whichever write Yjs kept and whether or not the stored updates were
 * merged meanwhile, and a device that holds only the hidden write's update writes it again for the others.
 */
import * as Y from 'yjs'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { AccountRecords } from '@aeven/sync'
import { generateVaultKey, type OpaqueId } from '@aeven/sync-vault'
import { collectable, compactUpdates } from '../src/frames.ts'
import { SyncOffload } from '../src/offload.ts'
import { SyncStore } from '../src/store.ts'
import { AccountVault, type VaultTuning } from '../src/vault.ts'

const OWNER = 'owner-1'
const DOCUMENT = 'things'
const TUNING: VaultTuning = {
  firstDocuments: [], compactAfter: 100, openCompactAfter: 100, compactBytes: 8_388_608, snapshotAfter: 100, churnUpdates: 10_000,
  churnWindowMs: 3_600_000, applyFrames: 200, applyPauseMs: 0, pageFrames: 500, statusMs: 0, publishFrames: 100, publishBytes: 2_097_152,
}
const offload = new SyncOffload()
const cleanups: Array<() => unknown> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })
afterAll(() => offload.dispose())

function device(key: Uint8Array) {
  const dir = mkdtempSync(join(tmpdir(), 'sync-later-'))
  const store = new SyncStore(join(dir, 'sync.db'), OWNER)
  store.setAccountKey(key, 'server')
  const vault = new AccountVault(store, TUNING, vi.fn(), vi.fn(), vi.fn(), offload, vi.fn())
  cleanups.push(() => { rmSync(dir, { recursive: true, force: true }) }, () => { store.close() }, () => vault.dispose())
  const id = vault.documentId(DOCUMENT)
  /** One run of the Consumer on this device, writing as the given Yjs client. */
  const run = async (client: number) => {
    const ctx = new Context()
    let doc: Y.Doc | undefined
    ctx.provide('sync', {
      status: () => vault.status(),
      openDocument: () => {
        const handle = vault.openDocument(DOCUMENT)
        handle.doc.clientID = client
        doc = handle.doc
        return Promise.resolve(handle)
      },
      localValue: (_owner: string, name: string) => store.localValue(name),
      setLocalValue: (_owner: string, name: string, value: string) => { store.setLocalValue(name, value) },
    } as never)
    const local = new Map<string, string>()
    const records = new AccountRecords<string>(ctx, {
      document: DOCUMENT, kind: 'things', local: () => local,
      apply: (_owner, name, value) => { if (value === undefined) local.delete(name); else local.set(name, value) },
    })
    await records.attach(OWNER)
    return {
      local,
      doc: doc!,
      write: async (value: string, at: number) => {
        const now = vi.spyOn(Date, 'now').mockReturnValue(at)
        local.set('one', value)
        records.changed(OWNER, 'one')
        await records.attach(OWNER)
        now.mockRestore()
      },
      stop: () => ctx.fiber.dispose(),
    }
  }
  return { store, id, run }
}

const copyOf = (store: SyncStore, id: OpaqueId): Uint8Array => Y.mergeUpdates(store.docUpdates(id))

it.each([
  ['the stored updates as they arrived', false],
  ['the stored updates merged before the document opened', true],
])('shows the later write after a restart, from %s', async (_label, merged) => {
  const key = generateVaultKey()
  const [a, b] = [device(key), device(key)]
  const [first, second] = [await a.run(1), await b.run(2)]
  await first.write('later', 2000)
  await second.write('earlier', 1000)
  await first.stop()
  await second.stop()
  const [fromA, fromB] = [copyOf(a.store, a.id), copyOf(b.store, b.id)]
  a.store.appendDocUpdate(a.id, fromB)
  b.store.appendDocUpdate(b.id, fromA)
  if (merged) {
    for (const { store, id } of [a, b]) {
      await offload.maintain({ path: store.path, doc: id, compact: true, accountKey: key })
      expect(store.docUpdateCount(id)).toBe(1)
    }
  }
  const again = [await a.run(3), await b.run(4)]
  for (const { local } of again) expect(local.get('one')).toBe('later')
  // Both wrote it again; exchanging those writes settles on the same value everywhere.
  const states = again.map(({ doc }) => Y.encodeStateAsUpdate(doc))
  again.forEach(({ doc }, index) => { Y.applyUpdate(doc, states[1 - index]!) })
  expect(again.map(({ doc }) => doc.getMap('records').get('one'))).toEqual([{ value: 'later', changedAt: 2000 }, { value: 'later', changedAt: 2000 }])
  for (const { stop } of again) await stop()
})

it('writes a later entry again that arrives hidden behind the one this device shows', async () => {
  const key = generateVaultKey()
  const [a, b] = [device(key), device(key)]
  const [first, second] = [await a.run(1), await b.run(2)]
  await first.write('later', 2000)
  await second.write('earlier', 1000)
  Y.applyUpdate(second.doc, copyOf(a.store, a.id))
  await vi.waitFor(() => { expect(second.local.get('one')).toBe('later') })
  await first.stop()
  await second.stop()
})

it('keeps a hidden entry only while a write that did not see it is shown', () => {
  const updates: Uint8Array[] = []
  const write = (client: number, base: Y.Doc | undefined, change: (map: Y.Map<string>) => void): Y.Doc => {
    const doc = new Y.Doc({ gcFilter: collectable })
    doc.clientID = client
    if (base !== undefined) Y.applyUpdate(doc, Y.encodeStateAsUpdate(base))
    doc.on('update', (update: Uint8Array) => { updates.push(update) })
    doc.transact(() => { change(doc.getMap('m')) })
    return doc
  }
  const holds = (text: string): boolean => Buffer.from(compactUpdates(updates)).includes(text)
  const low = write(1, undefined, (map) => { map.set('k', 'seen'); map.set('k', 'hidden') })
  const high = write(2, undefined, (map) => { map.set('k', 'shown') })
  expect([holds('seen'), holds('hidden'), holds('shown')]).toEqual([false, true, true])
  Y.applyUpdate(high, Y.encodeStateAsUpdate(low))
  const deleted = write(3, high, (map) => { map.delete('k') })
  expect([holds('hidden'), holds('shown')]).toEqual([false, false])
  for (const doc of [low, high, deleted]) doc.destroy()
})
