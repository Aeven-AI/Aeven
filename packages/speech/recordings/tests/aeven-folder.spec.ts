/**
 * Recording audio in the account's Aeven folder: new audio lands in its `.recordings`, audio kept under `dataRoot`
 * moves there, an upload in progress carries the suffix file sync ignores, and an account without a folder here
 * keeps its audio under `dataRoot`; once sync serves the account the audio moves without a read.
 */
import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import Recordings, { recordingId } from '../src/index.ts'

const roots: Context[] = []
const dirs: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => root.fiber.dispose()))
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

async function scratch(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'avn-recordings-folder-'))
  dirs.push(dir)
  return dir
}

/**
 * Mount the store beside an Aeven folder service that keeps `user-a`'s folder and none for other accounts.
 * @param dataRoot - the store's data root.
 * @param folder - `user-a`'s Aeven folder.
 */
async function mounted(dataRoot: string, folder: string) {
  const ctx = new Context()
  roots.push(ctx)
  ctx.provide('aevenFolder', { folderOf: async (owner: string) => owner === 'user-a' ? folder : undefined } as never)
  await ctx.plugin(Recordings, { dataRoot })
  return ctx
}

function recording() {
  return { id: recordingId(randomUUID()), title: 'Standup', startedAt: 1, durationMs: 1000, segments: [{ speaker: 'me' as const, offsetMs: 0, text: 'Hi.' }] }
}

it('keeps new audio in the Aeven folder, with the upload in progress under the suffix file sync ignores', async () => {
  const folder = await scratch()
  const ctx = await mounted(await scratch(), folder)
  const saved = await ctx.recordings.save('user-a', recording())
  await ctx.recordings.appendAudio('user-a', saved.id, 0, new Uint8Array([1, 2]))
  expect(await readdir(join(folder, '.recordings'))).toEqual([`${saved.id}.webm.tmp`])
  await ctx.recordings.appendAudio('user-a', saved.id, 1, new Uint8Array([3]))
  expect(await ctx.recordings.finishAudio('user-a', saved.id)).toBe(3)
  expect(await readdir(join(folder, '.recordings'))).toEqual([`${saved.id}.webm`])
  expect(Array.from(await ctx.recordings.readAudio('user-a', saved.id, 1, 10) ?? [])).toEqual([2, 3])
  await ctx.recordings.remove('user-a', saved.id)
  expect(await readdir(join(folder, '.recordings'))).toEqual([])
})

it('moves audio kept under the data root into the Aeven folder on first use, dropping unfinished uploads', async () => {
  const dataRoot = await scratch()
  const folder = await scratch()
  const first = new Context()
  roots.push(first)
  await first.plugin(Recordings, { dataRoot })
  const saved = await first.recordings.save('user-a', recording())
  await first.recordings.appendAudio('user-a', saved.id, 0, new Uint8Array([7]))
  await first.recordings.finishAudio('user-a', saved.id)
  const legacy = (await readdir(dataRoot)).map(key => join(dataRoot, key, 'audio'))[0] ?? ''
  await writeFile(join(legacy, 'unfinished.webm.part'), 'x')
  await first.fiber.dispose()

  const ctx = await mounted(dataRoot, folder)
  expect(Array.from(await ctx.recordings.readAudio('user-a', saved.id, 0, 1) ?? [])).toEqual([7])
  expect(await readFile(join(folder, '.recordings', `${saved.id}.webm`))).toEqual(Buffer.from([7]))
  await expect(readdir(legacy)).rejects.toThrow('ENOENT')
})

it('keeps the audio of an account without an Aeven folder here under the data root', async () => {
  const dataRoot = await scratch()
  const folder = await scratch()
  const ctx = await mounted(dataRoot, folder)
  const saved = await ctx.recordings.save('user-b', recording())
  await ctx.recordings.appendAudio('user-b', saved.id, 0, new Uint8Array([1]))
  await ctx.recordings.finishAudio('user-b', saved.id)
  expect(await readdir(folder)).toEqual([])
  expect(Array.from(await ctx.recordings.readAudio('user-b', saved.id, 0, 1) ?? [])).toEqual([1])
})

it('keeps audio under the data root while no Aeven folder service runs, and moves it once one does', async () => {
  const dataRoot = await scratch()
  const folder = await scratch()
  const ctx = new Context()
  roots.push(ctx)
  await ctx.plugin(Recordings, { dataRoot })
  const saved = await ctx.recordings.save('user-a', recording())
  await ctx.recordings.appendAudio('user-a', saved.id, 0, new Uint8Array([5]))
  await ctx.recordings.finishAudio('user-a', saved.id)
  await mkdir(folder, { recursive: true })
  ctx.provide('aevenFolder', { folderOf: async () => folder } as never)
  expect(Array.from(await ctx.recordings.readAudio('user-a', saved.id, 0, 1) ?? [])).toEqual([5])
  expect(await readdir(join(folder, '.recordings'))).toEqual([`${saved.id}.webm`])
})

it('moves the audio and removes deleted recordings\' audio once sync serves the account, before any read', async () => {
  const dataRoot = await scratch()
  const folder = await scratch()
  const first = new Context()
  roots.push(first)
  await first.plugin(Recordings, { dataRoot })
  const kept = await first.recordings.save('user-a', recording())
  const gone = await first.recordings.save('user-a', recording())
  for (const saved of [kept, gone]) {
    await first.recordings.appendAudio('user-a', saved.id, 0, new Uint8Array([1]))
    await first.recordings.finishAudio('user-a', saved.id)
  }
  await first.fiber.dispose()
  // Another device deleted `gone` while this one was away; the synced document carries its tombstone.
  const doc = new Y.Doc()
  doc.getMap('recordings').set(gone.id, { id: gone.id, deleted: true, changedAt: Date.now() + 1000 })

  const ctx = new Context()
  roots.push(ctx)
  ctx.provide('aevenFolder', { folderOf: async () => folder } as never)
  ctx.provide('sync', { status: () => ({ state: 'ready' }), openDocument: async () => ({ doc, close: () => undefined }) } as never)
  await ctx.plugin(Recordings, { dataRoot })
  ctx.emit('sync/status', 'user-a')
  await vi.waitFor(async () => { expect(await readdir(join(folder, '.recordings')).catch(() => [])).toEqual([`${kept.id}.webm`]) })
})
