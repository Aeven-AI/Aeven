/**
 * The bundle a copy travels as: a folder round-trips through encrypted, hash-named blobs, leaving out excluded names
 * and links, keeping the execute bit, and refusing blobs, lists, and targets that do not match.
 */
import { createHash, randomBytes } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { BundleTooLargeError, buildBundle, importBundle, openBlob, readManifest, type BuiltBundle } from '../src/bundle.ts'

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

async function folder(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'project-offer-bundle-'))
  roots.push(root)
  return root
}

/** Build options that change and leave out nothing. */
const AS_IS = { replaced: new Map<string, Uint8Array>(), leftOut: new Set<string>() }

/** A project, a scratch folder, and a content key. */
async function project(files: Record<string, string>): Promise<{ root: string; scratch: string; contentKey: Uint8Array }> {
  const root = await folder()
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(root, path, '..'), { recursive: true })
    await writeFile(join(root, path), text)
  }
  return { root, scratch: await folder(), contentKey: new Uint8Array(randomBytes(32)) }
}

/** Every blob of a built bundle, opened, keyed by hash. */
async function opener(bundle: BuiltBundle, contentKey: Uint8Array): Promise<(hash: string) => Promise<Uint8Array>> {
  const bytes = new Map(await Promise.all(bundle.blobs.map(async blob => [blob.hash, new Uint8Array(await readFile(blob.path))] as const)))
  return async hash => openBlob(hash, bytes.get(hash)!, contentKey)
}

describe('bundles', () => {
  it('round-trip a folder, leaving out excluded names and links, and keeping the execute bit', async () => {
    const { root, scratch, contentKey } = await project({
      'README.md': '# Plan',
      'src/app.js': 'console.log(1)',
      'src/empty.txt': '',
      'bin/run': '#!/bin/sh',
      'node_modules/dep/index.js': 'skip',
      'src/.git/HEAD': 'skip',
      'src/app.sync-conflict-20261212-101500-ABCDEFG.js': 'the other version',
    })
    await chmod(join(root, 'bin/run'), 0o755)
    await symlink(join(root, 'README.md'), join(root, 'link.md'))
    const bundle = await buildBundle(root, { excludes: ['node_modules', '.git'], chunkBytes: 1024, maxBytes: 1 << 20, contentKey, scratch, ...AS_IS })
    const blob = await opener(bundle, contentKey)
    const manifest = readManifest(await blob(bundle.manifest))
    expect(manifest.files.map(file => file.path)).toEqual(['bin/run', 'README.md', 'src/app.js', 'src/empty.txt'])

    const target = join(await folder(), 'Copy')
    await importBundle(target, manifest, blob)
    expect(await readFile(join(target, 'README.md'), 'utf8')).toBe('# Plan')
    expect(await readFile(join(target, 'src/app.js'), 'utf8')).toBe('console.log(1)')
    expect(await readFile(join(target, 'src/empty.txt'), 'utf8')).toBe('')
    expect((await stat(join(target, 'bin/run'))).mode & 0o100).not.toBe(0)
    expect((await stat(join(target, 'README.md'))).mode & 0o100).toBe(0)
    expect((await readdir(target)).sort()).toEqual(['README.md', 'bin', 'src'])
  })

  it('leave out the workspace marker and each named folder, but not a folder of the same name elsewhere', async () => {
    const { root, scratch, contentKey } = await project({
      '.aeven-workspace': '{"workspaceId":"ws-sender"}',
      'shop/dist/index.js': 'https://db.aeven.app/abcdefghij012345',
      'shop/src/main.ts': 'main',
      'notes/dist/keep.md': 'keep',
    })
    const bundle = await buildBundle(root, {
      excludes: [], chunkBytes: 1024, maxBytes: 1 << 20, contentKey, scratch, replaced: new Map(), leftOut: new Set(['shop/dist']),
    })
    const manifest = readManifest(await (await opener(bundle, contentKey))(bundle.manifest))
    expect(manifest.files.map(file => file.path)).toEqual(['notes/dist/keep.md', 'shop/src/main.ts'])
  })

  it('cut files into chunks no larger than chunkBytes, each named by the hash of its ciphertext', async () => {
    const { root, scratch, contentKey } = await project({ 'data.bin': '0123456789' })
    const bundle = await buildBundle(root, { excludes: [], chunkBytes: 4, maxBytes: 100, contentKey, scratch, ...AS_IS })
    const blob = await opener(bundle, contentKey)
    const [file] = readManifest(await blob(bundle.manifest)).files
    expect(file!.chunks).toHaveLength(3)
    expect(file!.size).toBe(10)
    expect(Buffer.concat(await Promise.all(file!.chunks.map(blob))).toString()).toBe('0123456789')
    for (const built of bundle.blobs) {
      const ciphertext = await readFile(built.path)
      expect(createHash('sha256').update(ciphertext).digest('hex')).toBe(built.hash)
      expect(ciphertext.length).toBe(built.size)
      // Only ciphertext reaches the scratch folder.
      expect(ciphertext.includes(Buffer.from('0123'))).toBe(false)
    }
    // The file list is one more blob.
    expect(bundle.blobs).toHaveLength(4)
  })

  it('refuse a project larger than maxBytes', async () => {
    const { root, scratch, contentKey } = await project({ 'a.txt': '12345', 'b.txt': '67890' })
    await expect(buildBundle(root, { excludes: [], chunkBytes: 4, maxBytes: 9, contentKey, scratch, ...AS_IS }))
      .rejects.toBeInstanceOf(BundleTooLargeError)
    await expect(buildBundle(root, { excludes: [], chunkBytes: 4, maxBytes: 10, contentKey, scratch, ...AS_IS }))
      .resolves.toBeDefined()
  })

  it('carry replaced bytes in place of a file, and add replaced files the folder lacks, in path order', async () => {
    const { root, scratch, contentKey } = await project({ 'app/.env': 'VITE_AEVEN_DB_KEY=x\nA=1\n', 'app/index.html': '<p>' })
    const encode = (text: string) => new TextEncoder().encode(text)
    const replaced = new Map([
      ['app/.env', encode('A=1\n')],
      ['app/.aeven/copy/structure.sql', encode('create table t (id int);')],
      ['app/.aeven/copy/app.json', encode('{}')],
      ['app/.aeven/copy/empty.txt', encode('')],
    ])
    const bundle = await buildBundle(root, { excludes: [], chunkBytes: 8, maxBytes: 100, contentKey, scratch, ...AS_IS, replaced })
    const blob = await opener(bundle, contentKey)
    const manifest = readManifest(await blob(bundle.manifest))
    expect(manifest.files.map(file => file.path)).toEqual([
      'app/.env', 'app/index.html', 'app/.aeven/copy/app.json', 'app/.aeven/copy/empty.txt', 'app/.aeven/copy/structure.sql',
    ])
    const target = join(await folder(), 'Copy')
    await importBundle(target, manifest, blob)
    expect(await readFile(join(target, 'app/.env'), 'utf8')).toBe('A=1\n')
    expect(await readFile(join(target, 'app/.aeven/copy/structure.sql'), 'utf8')).toBe('create table t (id int);')
    expect(await readFile(join(target, 'app/.aeven/copy/empty.txt'), 'utf8')).toBe('')
    for (const built of bundle.blobs) expect((await readFile(built.path)).includes(Buffer.from('create'))).toBe(false)
  })

  it('count replaced bytes, not the replaced file\'s, toward maxBytes', async () => {
    const { root, scratch, contentKey } = await project({ 'a.txt': '1234567890' })
    const replaced = new Map([['a.txt', new TextEncoder().encode('12')], ['b.txt', new TextEncoder().encode('345')]])
    await expect(buildBundle(root, { excludes: [], chunkBytes: 4, maxBytes: 5, contentKey, scratch, ...AS_IS, replaced }))
      .resolves.toBeDefined()
    await expect(buildBundle(root, { excludes: [], chunkBytes: 4, maxBytes: 4, contentKey, scratch, ...AS_IS, replaced }))
      .rejects.toBeInstanceOf(BundleTooLargeError)
  })
})

describe('opening blobs', () => {
  it('refuses bytes that do not have the hash, and a key that did not seal them', async () => {
    const { root, scratch, contentKey } = await project({ 'a.txt': 'secret' })
    const bundle = await buildBundle(root, { excludes: [], chunkBytes: 64, maxBytes: 100, contentKey, scratch, ...AS_IS })
    const built = bundle.blobs[0]!
    const ciphertext = new Uint8Array(await readFile(built.path))
    const changed = Uint8Array.from(ciphertext)
    changed[changed.length - 1]! ^= 1
    expect(() => openBlob(built.hash, changed, contentKey)).toThrow(/does not match its hash/)
    expect(() => openBlob(built.hash, ciphertext, new Uint8Array(randomBytes(32)))).toThrow()
    expect(new TextDecoder().decode(openBlob(built.hash, ciphertext, contentKey))).toBe('secret')
  })
})

describe('file lists', () => {
  const list = (path: string, version = 1): Uint8Array =>
    new TextEncoder().encode(JSON.stringify({ version, files: [{ path, size: 0, executable: false, chunks: [] }] }))

  it('accept nested relative paths', () => {
    expect(readManifest(list('src/a b/c.txt')).files[0]!.path).toBe('src/a b/c.txt')
  })

  it.each(['../escape', 'src/../../escape', '/absolute', 'src//double', '.', 'a\\b', 'nul\0byte'])('refuse the path %j', (path) => {
    expect(() => readManifest(list(path))).toThrow()
  })

  it('refuse another version and text that is not JSON', () => {
    expect(() => readManifest(list('a.txt', 2))).toThrow()
    expect(() => readManifest(new TextEncoder().encode('not json'))).toThrow()
  })
})

describe('importing', () => {
  it('never overwrites a file in the target', async () => {
    const target = await folder()
    await writeFile(join(target, 'a.txt'), 'mine')
    const manifest = readManifest(new TextEncoder().encode(JSON.stringify({
      version: 1, files: [{ path: 'a.txt', size: 0, executable: false, chunks: [] }],
    })))
    await expect(importBundle(target, manifest, async () => new Uint8Array())).rejects.toThrow()
    expect(await readFile(join(target, 'a.txt'), 'utf8')).toBe('mine')
  })

  it('refuses a file whose chunks do not add up to its listed size', async () => {
    const target = join(await folder(), 'Copy')
    const hash = 'a'.repeat(64)
    const manifest = readManifest(new TextEncoder().encode(JSON.stringify({
      version: 1, files: [{ path: 'a.txt', size: 5, executable: false, chunks: [hash] }],
    })))
    await expect(importBundle(target, manifest, async () => Uint8Array.of(1, 2))).rejects.toThrow(/holds 2 bytes, not the 5/)
  })
})
