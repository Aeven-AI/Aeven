/**
 * Files a tool produced on disk are stored as a stream under their own limit, and stored objects are read back by
 * range and moved between stores as streams, so a large video is never held in memory whole.
 */
import { createHash } from 'node:crypto'
import { chmod, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, describe, expect, it } from 'vitest'
import { AttachmentId } from '@aeven/attachment'
import LocalAttachmentStore from '../src/index.ts'

const folders: string[] = []
afterEach(async () => { for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true }) })

async function folder(): Promise<string> {
  const created = await mkdtemp(join(tmpdir(), 'avn-attachment-produced-'))
  folders.push(created)
  return created
}

async function store(
  config: { maxFileBytes?: number; maxProducedFileBytes?: number } = {},
): Promise<{ store: LocalAttachmentStore; home: string }> {
  const home = await folder()
  return { store: new LocalAttachmentStore(new Context(), { avnHome: home, ...config }), home }
}

/** Bytes spanning several read chunks, so a stream delivers them in parts. */
const FILM = new Uint8Array(300_000).map((_, index) => (index * 7) % 251)
const TEXT = { text: 'Motion film demo.mp4', method: 'native' as const, extractor: 'spec', truncated: false }

async function collected(chunks: AsyncIterable<Uint8Array>): Promise<Uint8Array> {
  const parts: Uint8Array[] = []
  for await (const chunk of chunks) parts.push(chunk)
  return new Uint8Array(Buffer.concat(parts))
}

async function* inParts(data: Uint8Array, size: number): AsyncGenerator<Uint8Array> {
  for (let offset = 0; offset < data.byteLength; offset += size) {
    await Promise.resolve()
    yield data.subarray(offset, offset + size)
  }
}

describe('produced files', () => {
  it('stores a file from disk under its digest, past the upload limit, and leaves the file in place', async () => {
    const { store: attachments } = await store({ maxFileBytes: 1_000 })
    const path = join(await folder(), 'demo.mp4')
    await writeFile(path, FILM)

    const ref = await attachments.saveProducedFile({ path, mediaType: 'video/mp4', name: 'demo.mp4', text: TEXT })

    expect(ref).toMatchObject({
      attachmentId: `sha256:${createHash('sha256').update(FILM).digest('hex')}`,
      mediaType: 'video/mp4',
      bytes: FILM.byteLength,
      name: 'demo.mp4',
    })
    expect((await attachments.readFile(ref)).data).toEqual(FILM)
    expect(await attachments.readFileText(ref)).toBe(TEXT.text)
  })

  it('refuses a file past the produced-file limit and an empty one, storing nothing', async () => {
    const { store: attachments, home } = await store({ maxProducedFileBytes: 1_000 })
    const dir = await folder()
    await writeFile(join(dir, 'large.mp4'), FILM)
    await writeFile(join(dir, 'empty.mp4'), new Uint8Array(0))

    await expect(attachments.saveProducedFile({ path: join(dir, 'large.mp4'), mediaType: 'video/mp4', name: 'large.mp4', text: TEXT }))
      .rejects.toMatchObject({ code: 'FILE_TOO_LARGE' })
    await expect(attachments.saveProducedFile({ path: join(dir, 'empty.mp4'), mediaType: 'video/mp4', name: 'empty.mp4', text: TEXT }))
      .rejects.toMatchObject({ code: 'FILE_EMPTY' })
    expect(await attachments.hasObject(AttachmentId(`sha256:${createHash('sha256').update(FILM).digest('hex')}`))).toBe(false)
    expect(await readdir(join(home, 'attachments', 'v1', 'tmp'))).toEqual([])
  })

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'refuses a file this process may not read, without an unhandled stream error',
    async () => {
      const { store: attachments } = await store({ maxProducedFileBytes: 1_000_000 })
      const dir = await folder()
      const path = join(dir, 'secret.pem')
      await writeFile(path, FILM)
      await chmod(path, 0o000)
      const uncaught: unknown[] = []
      const note = (error: unknown): void => { uncaught.push(error) }
      process.on('uncaughtException', note)
      try {
        await expect(attachments.saveProducedFile({ path, mediaType: 'application/x-pem-file', name: 'secret.pem', text: TEXT }))
          .rejects.toMatchObject({ code: 'ATTACHMENT_WRITE_FAILED' })
        // An unhandled stream error is thrown from a later tick.
        await new Promise((resolve) => { setTimeout(resolve, 50) })
      } finally {
        process.off('uncaughtException', note)
      }
      expect(uncaught).toEqual([])
    },
  )
})

describe('stored objects as streams', () => {
  it('reads one range of an object and reports its length', async () => {
    const { store: attachments } = await store()
    const id = AttachmentId(`sha256:${createHash('sha256').update(FILM).digest('hex')}`)
    await attachments.importObject(id, FILM)

    expect(await attachments.objectBytes(id)).toBe(FILM.byteLength)
    expect(await collected(attachments.readObjectRange(id, 100_000, 199_999))).toEqual(FILM.subarray(100_000, 200_000))
    expect(await collected(attachments.readObjectRange(id, FILM.byteLength - 1, FILM.byteLength - 1))).toEqual(FILM.subarray(-1))
  })

  it('reports no length for an object it lacks and fails a read of it as missing', async () => {
    const { store: attachments } = await store()
    const id = AttachmentId(`sha256:${'0'.repeat(64)}`)

    expect(await attachments.objectBytes(id)).toBeUndefined()
    await expect(collected(attachments.readObjectRange(id, 0, 9))).rejects.toMatchObject({ code: 'ATTACHMENT_NOT_FOUND' })
  })

  it('imports a stream under its address, an empty one included, and refuses bytes that do not match it', async () => {
    const { store: attachments, home } = await store()
    const id = AttachmentId(`sha256:${createHash('sha256').update(FILM).digest('hex')}`)
    const empty = AttachmentId(`sha256:${createHash('sha256').update(new Uint8Array(0)).digest('hex')}`)

    await attachments.importObjectStream(id, inParts(FILM, 64_000))
    await attachments.importObjectStream(empty, inParts(new Uint8Array(0), 1))
    expect(await attachments.readObject(id)).toEqual(FILM)
    expect(await attachments.objectBytes(empty)).toBe(0)

    const other = AttachmentId(`sha256:${'1'.repeat(64)}`)
    await expect(attachments.importObjectStream(other, inParts(FILM, 64_000))).rejects.toMatchObject({ code: 'ATTACHMENT_CORRUPT' })
    expect(await attachments.hasObject(other)).toBe(false)
    expect(await readdir(join(home, 'attachments', 'v1', 'tmp'))).toEqual([])
  })
})
