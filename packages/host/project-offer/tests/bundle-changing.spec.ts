/**
 * A file written while a copy reads it is read again, so the copy carries one consistent version of it; a file that
 * keeps changing refuses the copy.
 */
import type { FileHandle } from 'node:fs/promises'
import { randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { buildBundle, openBlob, readManifest } from '../src/bundle.ts'

/** Per file path, how many more reads append to the file while they run. */
const writes = vi.hoisted(() => new Map<string, number>())

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    open: async (path: string, flags?: string): Promise<FileHandle> => {
      const handle = await actual.open(path, flags)
      if (!writes.has(path)) return handle
      const read = handle.read.bind(handle) as (...args: unknown[]) => Promise<unknown>
      return Object.assign(handle, {
        read: async (...args: unknown[]) => {
          const left = writes.get(path) ?? 0
          if (left > 0) {
            writes.set(path, left - 1)
            await actual.appendFile(path, '!')
          }
          return await read(...args)
        },
      })
    },
  }
})

const roots: string[] = []
afterEach(async () => {
  writes.clear()
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

async function project(): Promise<{ root: string; scratch: string; contentKey: Uint8Array; file: string }> {
  const root = await mkdtemp(join(tmpdir(), 'project-offer-changing-'))
  roots.push(root)
  const scratch = join(root, '.scratch')
  const file = join(root, 'data.db')
  await writeFile(file, 'rows')
  await mkdir(scratch)
  return { root, scratch, contentKey: new Uint8Array(randomBytes(32)), file }
}

const options = (scratch: string, contentKey: Uint8Array) => ({
  excludes: ['.scratch'], chunkBytes: 1024, maxBytes: 1 << 20, contentKey, scratch,
  replaced: new Map<string, Uint8Array>(), leftOut: new Set<string>(),
})

it('reads a file written during the copy again and carries the version that held still', async () => {
  const { root, scratch, contentKey, file } = await project()
  writes.set(file, 1)
  const bundle = await buildBundle(root, options(scratch, contentKey))
  const listed = bundle.blobs.find(blob => blob.hash === bundle.manifest)!
  const manifest = readManifest(openBlob(listed.hash, await readFile(listed.path), contentKey))
  expect(manifest.files).toEqual([expect.objectContaining({ path: 'data.db', size: 5 })])
  const [chunk] = manifest.files[0]!.chunks
  const blob = bundle.blobs.find(candidate => candidate.hash === chunk)!
  expect(new TextDecoder().decode(openBlob(blob.hash, await readFile(blob.path), contentKey))).toBe('rows!')
  // The read that saw the file change adds nothing to the upload.
  expect(bundle.blobs).toHaveLength(2)
})

it('refuses the copy when a file changes on every read', async () => {
  const { root, scratch, contentKey, file } = await project()
  writes.set(file, 10)
  await expect(buildBundle(root, options(scratch, contentKey))).rejects.toThrow('data.db kept changing while the copy read it')
})
