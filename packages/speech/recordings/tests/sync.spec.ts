/**
 * `ctx.recordings` opening the account's synced document: the later of two entries written apart is listed although
 * the earlier one hid it, and a change that arrives while the first entries are stored is listed too.
 */
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, expect, it, vi } from 'vitest'
import { MemorySyncNetwork, type MemorySyncDevice } from '../../../sync/sync/tests/memory.ts'
import Recordings, { recordingId } from '../src/index.ts'

const OWNER = 'user-a'
const roots: Context[] = []
const dirs: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => root.fiber.dispose()))
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

async function mounted(sync: MemorySyncDevice): Promise<Context> {
  const dataRoot = await mkdtemp(join(tmpdir(), 'avn-recordings-sync-'))
  dirs.push(dataRoot)
  const ctx = new Context()
  roots.push(ctx)
  ctx.provide('sync', sync.asSync())
  await ctx.plugin(Recordings, { dataRoot })
  return ctx
}

function entry(title: string, changedAt: number) {
  return { id: recordingId(randomUUID()), title, startedAt: 1, durationMs: 1000, segments: [{ speaker: 'me', offsetMs: 0, text: 'Hello.' }], changedAt }
}

const titles = async (ctx: Context) => (await ctx.recordings.list(OWNER)).map(summary => summary.title).sort()

it('lists the later of two entries written apart, though the earlier one hid it before this device opened', async () => {
  const network = new MemorySyncNetwork()
  const later = entry('Kept', 2000)
  await network.writeApart(OWNER, 'recordings', 'recordings', later.id, { later, earlier: { id: later.id, deleted: true, changedAt: 1000 } })
  const ctx = await mounted(network.device())
  ctx.emit('sync/status', OWNER)
  await vi.waitFor(async () => { expect(await titles(ctx)).toEqual(['Kept']) })
})

it('lists an entry that arrives while the first ones are being stored', async () => {
  const network = new MemorySyncNetwork()
  const other = (await network.device().asSync().openDocument(OWNER, 'recordings')).doc.getMap('recordings')
  const [first, second] = [entry('First', 1000), entry('Second', 2000)]
  other.set(first.id, first)
  const ctx = await mounted(network.device())
  // The change is told right after the first entries are stored.
  ctx.on('sync/changed', () => { if (!other.has(second.id)) other.set(second.id, second) })
  ctx.emit('sync/status', OWNER)
  await vi.waitFor(async () => { expect(await titles(ctx)).toEqual(['First', 'Second']) })
})
