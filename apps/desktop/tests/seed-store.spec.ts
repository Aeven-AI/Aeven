import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { create } from 'tar'
import { afterEach, describe, expect, it } from 'vitest'
import {
  archivePnpmStore,
  extractPnpmStoreArchives,
  mergePnpmStore,
  removePnpmProjectRegistrations,
  SEED_STORE_ARCHIVE_DIR,
  SEED_STORE_ARCHIVE_MANIFEST,
} from '../src/seed-store.ts'

const temporaryRoots: string[] = []

function temporaryRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'avn-desktop-store-'))
  temporaryRoots.push(root)
  return root
}

function archiveBytes(seed: string): readonly { path: string; body: Buffer }[] {
  return [SEED_STORE_ARCHIVE_MANIFEST, ...readdirSync(join(seed, SEED_STORE_ARCHIVE_DIR))]
    .map(path => ({
      path,
      body: readFileSync(path === SEED_STORE_ARCHIVE_MANIFEST
        ? join(seed, path)
        : join(seed, SEED_STORE_ARCHIVE_DIR, path)),
    }))
}

afterEach(() => {
  for (const root of temporaryRoots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('desktop seed store cleanup', () => {
  it('removes project registrations without removing package data', () => {
    const storeRoot = temporaryRoot()
    mkdirSync(join(storeRoot, 'v11', 'projects', 'temporary-project'), { recursive: true })
    mkdirSync(join(storeRoot, 'v12', 'projects'), { recursive: true })
    mkdirSync(join(storeRoot, 'metadata', 'projects'), { recursive: true })
    writeFileSync(join(storeRoot, 'v11', 'package-data'), 'package')

    removePnpmProjectRegistrations(storeRoot)

    expect(existsSync(join(storeRoot, 'v11', 'projects'))).toBe(false)
    expect(existsSync(join(storeRoot, 'v12', 'projects'))).toBe(false)
    expect(existsSync(join(storeRoot, 'v11', 'package-data'))).toBe(true)
    expect(existsSync(join(storeRoot, 'metadata', 'projects'))).toBe(true)
  })
})

describe('desktop seed store merge', () => {
  it('preserves installed package records while the verified seed replaces matching records and files', { timeout: 30_000 }, async () => {
    const root = temporaryRoot()
    const source = join(root, 'source')
    const destination = join(root, 'destination')
    for (const store of [source, destination]) {
      mkdirSync(join(store, 'v11', 'files'), { recursive: true })
      const database = new DatabaseSync(join(store, 'v11', 'index.db'))
      database.exec('CREATE TABLE package_index (key TEXT PRIMARY KEY, data BLOB NOT NULL) WITHOUT ROWID')
      const insert = database.prepare('INSERT INTO package_index (key, data) VALUES (?, ?)')
      if (store === source) {
        insert.run('seed-only', Buffer.from('seed'))
        insert.run('shared', Buffer.from('new'))
      } else {
        insert.run('plugin-only', Buffer.from('plugin'))
        insert.run('shared', Buffer.from('old'))
      }
      database.close()
    }
    writeFileSync(join(source, 'v11', 'files', 'shared'), 'new')
    writeFileSync(join(destination, 'v11', 'files', 'shared'), 'old')
    writeFileSync(join(destination, 'v11', 'files', 'plugin'), 'plugin')

    await mergePnpmStore(source, destination)

    const database = new DatabaseSync(join(destination, 'v11', 'index.db'), { readOnly: true })
    const records = database.prepare('SELECT key, data FROM package_index ORDER BY key').all() as {
      key: string
      data: Uint8Array
    }[]
    database.close()
    expect(records.map(record => [record.key, Buffer.from(record.data).toString()])).toEqual([
      ['plugin-only', 'plugin'],
      ['seed-only', 'seed'],
      ['shared', 'new'],
    ])
    expect(readFileSync(join(destination, 'v11', 'files', 'shared'), 'utf8')).toBe('new')
    expect(readFileSync(join(destination, 'v11', 'files', 'plugin'), 'utf8')).toBe('plugin')
  })

  it('moves whole directories the store lacks and consumes the extraction', async () => {
    const root = temporaryRoot()
    const source = join(root, 'source')
    const destination = join(root, 'destination')
    mkdirSync(join(source, 'v11', 'files', 'ab'), { recursive: true })
    writeFileSync(join(source, 'v11', 'files', 'ab', 'cd'), 'package')
    const index = new DatabaseSync(join(source, 'v11', 'index.db'))
    index.exec('CREATE TABLE package_index (key TEXT PRIMARY KEY, data BLOB NOT NULL) WITHOUT ROWID')
    index.close()

    await mergePnpmStore(source, destination)

    expect(readFileSync(join(destination, 'v11', 'files', 'ab', 'cd'), 'utf8')).toBe('package')
    expect(existsSync(join(destination, 'v11', 'index.db'))).toBe(true)
    expect(existsSync(join(source, 'v11', 'files'))).toBe(false)
  })
})

describe('desktop seed store archives', () => {
  it('extracts all shards into shared parent directories without losing files', async () => {
    const root = temporaryRoot()
    const seed = join(root, 'seed')
    const store = join(seed, 'store')
    mkdirSync(join(store, 'v11', 'files'), { recursive: true })
    const names = Array.from({ length: 256 }, (_, index) => `package-${index}`)
    for (const name of names) writeFileSync(join(store, 'v11', 'files', name), name)
    archivePnpmStore(seed, store)
    expect(readdirSync(join(seed, SEED_STORE_ARCHIVE_DIR))).toHaveLength(16)

    const destination = join(root, 'extracted')
    await extractPnpmStoreArchives(seed, destination)

    expect(readdirSync(join(destination, 'v11', 'files')).sort()).toEqual([...names].sort())
    for (const name of names) expect(readFileSync(join(destination, 'v11', 'files', name), 'utf8')).toBe(name)
  })

  it('extracts package bytes and executable modes without retaining loose seed files', async () => {
    const root = temporaryRoot()
    const seed = join(root, 'seed')
    const store = join(seed, 'store')
    const executable = join(store, 'v10', 'files', 'native-addon')
    mkdirSync(join(store, 'v10', 'files'), { recursive: true })
    writeFileSync(executable, 'native')
    chmodSync(executable, 0o755)
    writeFileSync(join(store, 'v10', 'files', 'package-data'), 'package')

    archivePnpmStore(seed, store)
    const destination = join(root, 'extracted')
    await extractPnpmStoreArchives(seed, destination)

    expect(existsSync(store)).toBe(false)
    expect(readFileSync(join(destination, 'v10', 'files', 'package-data'), 'utf8')).toBe('package')
    if (process.platform !== 'win32') {
      expect(statSync(join(destination, 'v10', 'files', 'native-addon')).mode & 0o111).toBe(0o111)
    }
  })

  it('leaves out files an existing store holds at the same size and always extracts the index', async () => {
    const root = temporaryRoot()
    const seed = join(root, 'seed')
    const store = join(seed, 'store')
    mkdirSync(join(store, 'v11', 'files'), { recursive: true })
    for (const name of ['held', 'truncated', 'missing']) writeFileSync(join(store, 'v11', 'files', name), 'package')
    writeFileSync(join(store, 'v11', 'index.db'), 'seed index')
    archivePnpmStore(seed, store)
    const existing = join(root, 'existing')
    mkdirSync(join(existing, 'v11', 'files'), { recursive: true })
    writeFileSync(join(existing, 'v11', 'files', 'held'), 'package')
    writeFileSync(join(existing, 'v11', 'files', 'truncated'), 'pack')
    writeFileSync(join(existing, 'v11', 'index.db'), 'seed index')

    const destination = join(root, 'extracted')
    const extracted = await extractPnpmStoreArchives(seed, destination, existing)

    expect([...extracted].sort()).toEqual(['v11/files/missing', 'v11/files/truncated', 'v11/index.db'])
    expect(readdirSync(join(destination, 'v11', 'files')).sort()).toEqual(['missing', 'truncated'])
    expect(readFileSync(join(destination, 'v11', 'index.db'), 'utf8')).toBe('seed index')
  })

  it('produces identical shards for identical paths, bytes, and modes', () => {
    const root = temporaryRoot()
    const seeds = [join(root, 'first'), join(root, 'second')]
    for (const [index, seed] of seeds.entries()) {
      const store = join(seed, 'store')
      mkdirSync(join(store, 'nested'), { recursive: true })
      const paths = index === 0 ? ['alpha', 'nested/beta'] : ['nested/beta', 'alpha']
      for (const path of paths) {
        const target = join(store, path)
        writeFileSync(target, path)
        utimesSync(target, new Date(index * 10_000), new Date(index * 20_000))
      }
      archivePnpmStore(seed, store)
    }

    const first = archiveBytes(seeds[0] as string)
    const second = archiveBytes(seeds[1] as string)
    expect(second.map(entry => entry.path)).toEqual(first.map(entry => entry.path))
    expect(second.map(entry => entry.body)).toEqual(first.map(entry => entry.body))
  })

  it('rejects an archive whose entry count differs from the manifest', async () => {
    const root = temporaryRoot()
    const seed = join(root, 'seed')
    const store = join(seed, 'store')
    mkdirSync(store, { recursive: true })
    writeFileSync(join(store, 'package-data'), 'package')
    archivePnpmStore(seed, store)
    const manifestPath = join(seed, SEED_STORE_ARCHIVE_MANIFEST)
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      archives: { entries: number }[]
    }
    const archive = manifest.archives[0]
    if (archive === undefined) throw new Error('test seed has no archive')
    archive.entries += 1
    writeFileSync(manifestPath, JSON.stringify(manifest))

    await expect(extractPnpmStoreArchives(seed, join(root, 'extracted'))).rejects.toThrow(/unexpected entry count/u)
  })

  it('rejects duplicate paths across shards and within a shard during concurrent shard validation', async () => {
    const root = temporaryRoot()
    const seed = join(root, 'seed')
    const store = join(seed, 'store')
    mkdirSync(join(store, 'v11', 'files'), { recursive: true })
    for (let index = 0; index < 32; index += 1) {
      writeFileSync(join(store, 'v11', 'files', `pkg-${index}`), `pkg-${index}`)
    }
    archivePnpmStore(seed, store)

    const manifestPath = join(seed, SEED_STORE_ARCHIVE_MANIFEST)
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      schemaVersion: 1
      shardCount: number
      archives: { file: string; entries: number }[]
    }
    expect(manifest.archives.length).toBeGreaterThanOrEqual(2)

    // Duplicate a path across two shards by copying the first shard's bytes into the second shard's file.
    const firstShard = manifest.archives[0]!
    const secondShard = manifest.archives[1]!
    const archiveDir = join(seed, SEED_STORE_ARCHIVE_DIR)
    writeFileSync(join(archiveDir, secondShard.file), readFileSync(join(archiveDir, firstShard.file)))
    secondShard.entries = firstShard.entries
    writeFileSync(manifestPath, JSON.stringify(manifest))

    await expect(extractPnpmStoreArchives(seed, join(root, 'extracted-cross'))).rejects.toThrow(
      /assigned to the wrong archive shard|duplicate pnpm store archive path/u,
    )

    // Duplicate the same valid path twice inside a single shard to reach the duplicate-path guard directly.
    const dupSeed = join(root, 'dup-seed')
    const dupStore = join(dupSeed, 'store')
    mkdirSync(join(dupStore, 'v11', 'files'), { recursive: true })
    writeFileSync(join(dupStore, 'v11', 'files', 'pkg-0'), 'pkg-0')
    archivePnpmStore(dupSeed, dupStore, 1)
    const dupStaging = join(root, 'dup-staging')
    mkdirSync(join(dupStaging, 'v11', 'files'), { recursive: true })
    writeFileSync(join(dupStaging, 'v11', 'files', 'pkg-0'), 'pkg-0')
    create({
      cwd: dupStaging,
      file: join(dupSeed, SEED_STORE_ARCHIVE_DIR, 'store-00.tar'),
      noDirRecurse: true,
      noMtime: true,
      portable: true,
      sync: true,
    }, ['v11/files/pkg-0', 'v11/files/pkg-0'])
    const dupManifestPath = join(dupSeed, SEED_STORE_ARCHIVE_MANIFEST)
    const dupManifest = JSON.parse(readFileSync(dupManifestPath, 'utf8')) as {
      archives: { file: string; entries: number }[]
    }
    dupManifest.archives[0]!.entries = 2
    writeFileSync(dupManifestPath, JSON.stringify(dupManifest))

    await expect(extractPnpmStoreArchives(dupSeed, join(root, 'extracted-dup'))).rejects.toThrow(
      /duplicate pnpm store archive path/u,
    )
  })

  it('rejects invalid tar entries during concurrent shard validation', async () => {
    const root = temporaryRoot()
    const seed = join(root, 'seed')
    const store = join(seed, 'store')
    mkdirSync(join(store, 'v11', 'files'), { recursive: true })
    for (let index = 0; index < 32; index += 1) {
      writeFileSync(join(store, 'v11', 'files', `pkg-${index}`), `pkg-${index}`)
    }
    archivePnpmStore(seed, store)

    const manifestPath = join(seed, SEED_STORE_ARCHIVE_MANIFEST)
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
      archives: { file: string; entries: number }[]
    }
    const targetShard = manifest.archives[0]!
    const staging = join(root, 'staging')
    mkdirSync(join(staging, 'v11', 'files'), { recursive: true })
    writeFileSync(join(staging, 'v11', 'files', 'real'), 'real')
    symlinkSync('real', join(staging, 'v11', 'files', 'link'))
    create({
      cwd: staging,
      file: join(seed, SEED_STORE_ARCHIVE_DIR, targetShard.file),
      noDirRecurse: true,
      noMtime: true,
      portable: true,
      sync: true,
    }, ['v11/files/link'])
    targetShard.entries = 1
    writeFileSync(manifestPath, JSON.stringify(manifest))

    await expect(extractPnpmStoreArchives(seed, join(root, 'extracted-invalid'))).rejects.toThrow(
      /unsupported pnpm store archive entry type/u,
    )
  })
})
