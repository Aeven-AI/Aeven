import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Packr } from 'msgpackr'
import { create } from 'tar'
import { afterEach, describe, expect, it } from 'vitest'
import { DESKTOP_PACKAGES_DIR } from '../src/core-package-set.ts'
import { isExecutableMode, pnpmCasPath, type PnpmStoreFileRecord } from '../src/pnpm-store-index.ts'
import { archivePnpmStore, extractPnpmStoreArchives, mergePnpmStore } from '../src/seed-store.ts'
import {
  deduplicateSeedStoreFirstPartyObjects,
  hydrateSeedStoreFromDesktopPackages,
} from '../src/seed-store-dedup.ts'

const packr = new Packr({ moreTypes: true, useRecords: true })
const tempDirs: string[] = []

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function sha512Hex(body: Buffer | string): string {
  return createHash('sha512').update(body).digest('hex')
}

function writeCasObject(versionRoot: string, body: Buffer | string, mode: number): PnpmStoreFileRecord {
  const buf = typeof body === 'string' ? Buffer.from(body) : body
  const digest = sha512Hex(buf)
  const path = pnpmCasPath(versionRoot, digest, isExecutableMode(mode))
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, buf, { mode })
  return { checkedAt: 1, digest, mode, size: buf.length }
}

function createPackageTarball(destPath: string, files: Readonly<Record<string, { content: string; mode?: number }>>): void {
  const stage = makeTempDir('avn-tgz-stage-')
  const pkgDir = join(stage, 'package')
  for (const [relPath, entry] of Object.entries(files)) {
    const target = join(pkgDir, relPath)
    mkdirSync(dirname(target), { recursive: true })
    writeFileSync(target, entry.content, { mode: entry.mode ?? 0o644 })
  }
  mkdirSync(dirname(destPath), { recursive: true })
  create({ cwd: stage, file: destPath, gzip: true, sync: true }, ['package'])
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true })
  }
})

describe('seed-store first-party deduplication and hydration', () => {
  it('deduplicates matching first-party CAS objects while keeping signed/modified and shared objects, then hydrates identically', async () => {
    const seedRoot = makeTempDir('avn-seed-dedup-')
    const storeRoot = join(seedRoot, 'store')
    const versionRoot = join(storeRoot, 'v11')
    mkdirSync(join(versionRoot, 'files'), { recursive: true })

    const jsBody = 'export const hello = "aeven"\n'
    const binBody = '#!/usr/bin/env node\nconsole.log("ok")\n'
    const sharedBody = '{"shared":true}\n'
    const unsignedNativeBody = 'unsigned-macho-bytes'
    const signedNativeBody = 'apple-signed-macho-bytes'

    const tarballName = 'aeven-web-0.3.90-alpha.tgz'
    createPackageTarball(join(seedRoot, DESKTOP_PACKAGES_DIR, tarballName), {
      'lib/index.js': { content: jsBody, mode: 0o644 },
      'bin/run.js': { content: binBody, mode: 0o755 },
      'shared.json': { content: sharedBody, mode: 0o644 },
      'native/addon.node': { content: unsignedNativeBody, mode: 0o755 },
    })

    const jsRecord = writeCasObject(versionRoot, jsBody, 0o644)
    const binRecord = writeCasObject(versionRoot, binBody, 0o755)
    const sharedRecord = writeCasObject(versionRoot, sharedBody, 0o644)
    // Simulate macOS code-signing rewriting the native binary inside the store after pnpm install.
    const signedRecord = writeCasObject(versionRoot, signedNativeBody, 0o755)

    const database = new DatabaseSync(join(versionRoot, 'index.db'))
    database.exec('CREATE TABLE package_index (key TEXT PRIMARY KEY, data BLOB)')
    const insert = database.prepare('INSERT INTO package_index (key, data) VALUES (?, ?)')
    insert.run(
      `sha512-first\tfile:${DESKTOP_PACKAGES_DIR}/${tarballName}`,
      packr.pack({
        algo: 'sha512',
        files: new Map<string, PnpmStoreFileRecord>([
          ['lib/index.js', jsRecord],
          ['bin/run.js', binRecord],
          ['shared.json', sharedRecord],
          ['native/addon.node', signedRecord],
        ]),
      }),
    )
    insert.run(
      'sha512-third\tthird-party@1.0.0',
      packr.pack({
        algo: 'sha512',
        files: new Map<string, PnpmStoreFileRecord>([['shared.json', sharedRecord]]),
      }),
    )
    database.close()

    const dedup = await deduplicateSeedStoreFirstPartyObjects(seedRoot, storeRoot)
    expect(dedup.scannedTarballs).toBe(1)
    expect(dedup.deduplicatedObjects).toBe(2) // lib/index.js and bin/run.js
    expect(dedup.deduplicatedBytes).toBe(jsRecord.size + binRecord.size)

    // Matching first-party objects were removed from storeRoot.
    expect(existsSync(pnpmCasPath(versionRoot, jsRecord.digest, false))).toBe(false)
    expect(existsSync(pnpmCasPath(versionRoot, binRecord.digest, true))).toBe(false)
    // Shared third-party object and signed native object were kept in storeRoot.
    expect(existsSync(pnpmCasPath(versionRoot, sharedRecord.digest, false))).toBe(true)
    expect(existsSync(pnpmCasPath(versionRoot, signedRecord.digest, true))).toBe(true)

    // Archive, extract, hydrate, and merge into a fresh persistent store.
    archivePnpmStore(seedRoot, storeRoot, 4)
    const extractedStore = makeTempDir('avn-extracted-')
    const persistentStore = makeTempDir('avn-persistent-')
    await extractPnpmStoreArchives(seedRoot, extractedStore)
    const hydrated = await hydrateSeedStoreFromDesktopPackages(seedRoot, extractedStore)
    expect(hydrated.size).toBe(2)

    await mergePnpmStore(extractedStore, persistentStore)
    const mergedV11 = join(persistentStore, 'v11')
    expect(readFileSync(pnpmCasPath(mergedV11, jsRecord.digest, false), 'utf8')).toBe(jsBody)
    expect(readFileSync(pnpmCasPath(mergedV11, binRecord.digest, true), 'utf8')).toBe(binBody)
    expect(readFileSync(pnpmCasPath(mergedV11, sharedRecord.digest, false), 'utf8')).toBe(sharedBody)
    expect(readFileSync(pnpmCasPath(mergedV11, signedRecord.digest, true), 'utf8')).toBe(signedNativeBody)
    if (process.platform !== 'win32') {
      expect(statSync(pnpmCasPath(mergedV11, binRecord.digest, true)).mode & 0o111).not.toBe(0)
    }

    // Re-hydrating when persistentStore already holds the objects skips all of them.
    const secondExtract = makeTempDir('avn-extracted-2-')
    await extractPnpmStoreArchives(seedRoot, secondExtract, persistentStore)
    const hydratedAgain = await hydrateSeedStoreFromDesktopPackages(seedRoot, secondExtract, persistentStore)
    expect(hydratedAgain.size).toBe(0)
  })
})
