/** `ctx.recordings` without sync: per-account saves, `has`, rename, deletion, and the id guard. */
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, expect, it } from 'vitest'
import Recordings, { LOCAL_OWNER, recordingId } from '../src/index.ts'

const roots: Context[] = []
const dirs: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => root.fiber.dispose()))
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

/** Mount the store over a fresh data root. */
async function mounted() {
  const dataRoot = await mkdtemp(join(tmpdir(), 'avn-recordings-'))
  dirs.push(dataRoot)
  const ctx = new Context()
  roots.push(ctx)
  await ctx.plugin(Recordings, { dataRoot })
  return { ctx, dataRoot }
}

/** A recording with one transcribed phrase. */
function recording(title = 'Standup') {
  return { id: recordingId(randomUUID()), title, startedAt: 1, durationMs: 1000, segments: [{ speaker: 'me' as const, offsetMs: 0, text: 'Hello.' }] }
}

it('answers has per account, before a save, after it, and after the deletion', async () => {
  const { ctx } = await mounted()
  expect(await ctx.recordings.has('user-a')).toBe(false)
  const saved = await ctx.recordings.save('user-a', recording())
  expect(await ctx.recordings.has('user-a')).toBe(true)
  expect(await ctx.recordings.has('user-b')).toBe(false)
  expect(await ctx.recordings.has(LOCAL_OWNER)).toBe(false)
  await ctx.recordings.remove('user-a', saved.id)
  expect(await ctx.recordings.has('user-a')).toBe(false)
  expect(await ctx.recordings.list('user-a')).toEqual([])
})

it('keeps saved recordings across a restart of the store', async () => {
  const { ctx, dataRoot } = await mounted()
  const saved = await ctx.recordings.save('user-a', recording('Kept'))
  const again = new Context()
  roots.push(again)
  await again.plugin(Recordings, { dataRoot })
  expect(await again.recordings.has('user-a')).toBe(true)
  expect((await again.recordings.get('user-a', saved.id))?.title).toBe('Kept')
})

it('refuses a recording without transcribed speech', async () => {
  const { ctx } = await mounted()
  await expect(ctx.recordings.save('user-a', { ...recording(), segments: [{ speaker: 'me', offsetMs: 0, text: '  ' }] }))
    .rejects.toThrow('A recording is saved only with transcribed speech')
  expect(await ctx.recordings.has('user-a')).toBe(false)
})

it('renames with a trimmed title and lists the new one', async () => {
  const { ctx } = await mounted()
  const saved = await ctx.recordings.save('user-a', recording())
  await ctx.recordings.rename('user-a', saved.id, '  Q4 planning  ')
  expect((await ctx.recordings.list('user-a')).map(summary => summary.title)).toEqual(['Q4 planning'])
})

it('refuses an id that is not a UUID before it names a file', () => {
  expect(() => recordingId('../../etc/passwd')).toThrow('Invalid recording id')
})
