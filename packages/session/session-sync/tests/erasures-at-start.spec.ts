/**
 * What a mirror does at start with every erasure its account ever made: the copies still stored here go, and the work
 * does not grow with the erasures whose copies went long ago.
 */
import { afterEach, expect, it, vi } from 'vitest'
import { MemorySyncNetwork } from '../../../sync/sync/tests/memory.ts'
import { SessionMirror, type SessionSyncTuning } from '../src/mirror.ts'
import { MemoryPersistence } from './persistence.ts'

const OWNER = 'owner-1'
const ERASED = 40
const tuning: SessionSyncTuning = {
  publishConcurrency: 4, compressionQuality: 4,
  publishMs: 20, scanMs: 0, batchBytes: 100_000, backfillDays: 30, liveMs: 5, tailEvents: 2_000, pauseMs: 0, outboxLimit: 1000,
  publishTimeoutMs: 120_000,
  runnerLease: { ttlMs: 30_000, renewMs: 10_000 },
  inputGraceMs: 20, remoteFallbackMs: 40, presenceWindowMs: 150_000, inputExpiryMs: 1_000,
  attachmentWaitMs: 1_000, attachmentRetryMs: 10, attachmentRequestTtlMs: 60_000,
  importConcurrency: 4,
  withdrawErasures: [],
}
const mirrors: SessionMirror[] = []
afterEach(async () => { await Promise.all(mirrors.splice(0).map(mirror => mirror.dispose())) })

/** A mirror whose account erased {@link ERASED} chats and moved one, with two erased copies and the moved one still stored. */
async function mirrorOf(home: MemoryPersistence): Promise<{
  mirror: SessionMirror
  erased: Array<[string, string | undefined]>
  catalogs: () => number
  progress: () => number
  writes: () => number
}> {
  const sync = new MemorySyncNetwork().device().asSync()
  const { doc } = await sync.openDocument(OWNER, 'sessions/index')
  for (let index = 0; index < ERASED; index++) doc.getMap('erased').set(`gone-${String(index)}`, 1)
  doc.getMap('moved').set('moved', 'kept')
  for (const id of ['gone-3', 'gone-7', 'moved', 'kept']) home.start(id, Date.now(), 2)
  const set = sync.setLocalValue.bind(sync)
  const write = vi.spyOn(sync, 'setLocalValue').mockImplementation((owner, key, value) => { set(owner, key, value) })
  const catalogs = vi.fn()
  const progress = vi.fn()
  const erased: Array<[string, string | undefined]> = []
  const mirror = new SessionMirror(OWNER, sync, home as never, tuning, vi.fn(), undefined, undefined, undefined, undefined, undefined,
    catalogs, progress, undefined, undefined, (id, replacedBy) => {
      erased.push([id, replacedBy])
      return home.delete(id)
    })
  mirrors.push(mirror)
  return {
    mirror, erased, catalogs: () => catalogs.mock.calls.length, progress: () => progress.mock.calls.length,
    writes: () => write.mock.calls.filter(([, key]) => key.includes('gone-')).length,
  }
}

it('erases the copies still stored here without looking up every chat the account ever erased', async () => {
  const home = new MemoryPersistence()
  const lookups = vi.spyOn(home, 'snapshot')
  const { mirror, erased, catalogs, progress, writes } = await mirrorOf(home)
  await mirror.start()
  await vi.waitFor(() => {
    expect([...erased].sort()).toEqual([['gone-3', undefined], ['gone-7', undefined], ['moved', 'kept']])
  })
  expect([...home.logs.keys()]).toEqual(['kept'])
  expect(new Set(lookups.mock.calls.map(([id]) => id).filter(id => id !== 'kept'))).toEqual(new Set(['gone-3', 'gone-7', 'moved']))
  // Each notice makes every open page read the list again, and each write reaches the disk.
  expect(catalogs()).toBeLessThan(ERASED / 4)
  expect(progress()).toBeLessThan(ERASED / 4)
  expect(writes()).toBe(0)
})

it('erases them too when the stored chats cannot be listed', async () => {
  const home = new MemoryPersistence()
  home.failSnapshots = true
  const { mirror, erased } = await mirrorOf(home)
  await mirror.start()
  await vi.waitFor(() => { expect(erased.map(([id]) => id).sort()).toEqual(['gone-3', 'gone-7', 'moved']) })
  expect(mirror.isErased('gone-3')).toBe(true)
})

it('names the chat that holds a moved chat\'s log, through a second move, before and after the index opens', async () => {
  const home = new MemoryPersistence()
  const { mirror } = await mirrorOf(home)
  // A move this device made before the index document opened is known at once.
  mirror.erased('early' as never, 'local', 'early-next' as never)
  expect(mirror.movedTo('early' as never)).toBe('early-next')
  expect(mirror.movedTo('moved' as never)).toBeUndefined()
  await mirror.start()
  expect(mirror.movedTo('moved' as never)).toBe('kept')
  expect(mirror.movedTo('early' as never)).toBe('early-next')
  mirror.erased('kept' as never, 'local', 'kept-again' as never)
  expect(mirror.movedTo('moved' as never)).toBe('kept-again')
  // An erased chat and one the account never moved have no replacement.
  expect(mirror.movedTo('gone-3' as never)).toBeUndefined()
  expect(mirror.movedTo('never-moved' as never)).toBeUndefined()
  // A move back to an earlier id ends at the last replacement reached.
  mirror.erased('kept-again' as never, 'local', 'moved' as never)
  expect(mirror.movedTo('moved' as never)).toBe('kept-again')
})
