/**
 * Deduplicate first-party `file:desktop-packages/*.tgz` CAS objects out of the
 * Desktop seed's `store-archives/*.tar` and hydrate them back from the
 * integrity-verified `desktop-packages/*.tgz` tarballs at install time.
 *
 * Only CAS objects whose SHA-512 matches the `.tgz` entry byte-for-byte (and
 * that no third-party package references) are omitted from `store-archives`.
 * Any Mach-O binary rewritten by macOS signing has a different digest and stays
 * in `store-archives`, preserving Apple signature verification and offline
 * installation.
 */

import { createHash } from 'node:crypto'
import { chmodSync, existsSync, mkdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative, sep } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { list } from 'tar'
import { DESKTOP_PACKAGES_DIR } from './core-package-set.ts'
import {
  isExecutableMode,
  pnpmCasPath,
  pnpmCasReferenceKey,
  pnpmPackageFileMaps,
  pnpmStoreVersionRoots,
  readPnpmIndexRows,
} from './pnpm-store-index.ts'

const FIRST_PARTY_ID_PREFIX = `file:${DESKTOP_PACKAGES_DIR}/`

interface FirstPartyFileRecord {
  readonly relPath: string
  readonly digest: string
  readonly executable: boolean
  readonly size: number
}

interface HydrationTarget {
  readonly digest: string
  readonly executable: boolean
  readonly size: number
}

/** Totals reported after deduplicating first-party CAS objects from a seed store. */
export interface SeedStoreDedupResult {
  readonly deduplicatedObjects: number
  readonly deduplicatedBytes: number
  readonly scannedTarballs: number
}

function firstPartyTarballName(indexKey: string): string | undefined {
  const separator = indexKey.indexOf('\t')
  if (separator === -1) return undefined
  const id = indexKey.slice(separator + 1)
  if (!id.startsWith(FIRST_PARTY_ID_PREFIX)) return undefined
  const name = id.slice(FIRST_PARTY_ID_PREFIX.length)
  if (name.length === 0 || name.includes('/') || name.includes('\\')) return undefined
  return name
}

function normalizeTarEntryPath(entryPath: string): string {
  const stripped = entryPath.replace(/^\.\//u, '')
  const slash = stripped.indexOf('/')
  return slash === -1 ? stripped : stripped.slice(slash + 1)
}

/**
 * Stream a `.tgz` tarball and invoke `onFile` with each regular file's
 * package-relative path, raw bytes, and SHA-512 hex digest.
 */
async function readTarballFiles(
  tarballPath: string,
  onFile: (relPath: string, content: Buffer, digest: string) => void,
): Promise<void> {
  await list({
    file: tarballPath,
    onReadEntry: (entry) => {
      if (entry.type !== 'File' && entry.type !== 'OldFile') {
        entry.resume()
        return
      }
      const relPath = normalizeTarEntryPath(entry.path)
      const chunks: Buffer[] = []
      const hash = createHash('sha512')
      entry.on('data', (chunk: Buffer) => {
        chunks.push(chunk)
        hash.update(chunk)
      })
      entry.on('end', () => {
        onFile(relPath, Buffer.concat(chunks), hash.digest('hex'))
      })
    },
    strict: true,
  })
}

/**
 * Delete first-party CAS objects from `storeRoot` when they match the shipped
 * `seedRoot/desktop-packages/*.tgz` bytes and are not referenced by any
 * third-party package. Keeps `index.db` rows intact so runtime hydration can
 * restore the omitted CAS objects from `desktop-packages/*.tgz`.
 * @param seedRoot - Seed directory containing `desktop-packages/`.
 * @param storeRoot - Loose pnpm store before archiving into `store-archives/`.
 * @returns Deduplication totals.
 */
export async function deduplicateSeedStoreFirstPartyObjects(
  seedRoot: string,
  storeRoot: string,
): Promise<SeedStoreDedupResult> {
  const roots = pnpmStoreVersionRoots(storeRoot)
  let deduplicatedObjects = 0
  let deduplicatedBytes = 0
  let scannedTarballs = 0

  for (const versionRoot of roots) {
    const database = new DatabaseSync(join(versionRoot, 'index.db'))
    try {
      const rows = readPnpmIndexRows(database)
      const thirdPartyKeys = new Set<string>()
      const firstPartyRows: Array<{
        readonly tarball: string
        readonly records: readonly FirstPartyFileRecord[]
      }> = []

      for (const row of rows) {
        const tarball = firstPartyTarballName(row.key)
        const fileMaps = pnpmPackageFileMaps(row.value, row.key)
        if (tarball === undefined) {
          for (const files of fileMaps) {
            for (const record of files.values()) {
              thirdPartyKeys.add(pnpmCasReferenceKey(record.digest, isExecutableMode(record.mode)))
            }
          }
          continue
        }
        const records: FirstPartyFileRecord[] = []
        for (const files of fileMaps) {
          for (const [relPath, record] of files) {
            records.push({
              relPath,
              digest: record.digest,
              executable: isExecutableMode(record.mode),
              size: record.size,
            })
          }
        }
        firstPartyRows.push({ tarball, records })
      }

      const deletedKeys = new Set<string>()
      for (const entry of firstPartyRows) {
        const tarballPath = join(seedRoot, DESKTOP_PACKAGES_DIR, entry.tarball)
        if (!existsSync(tarballPath)) continue
        scannedTarballs += 1
        const tarballDigests = new Map<string, string>()
        await readTarballFiles(tarballPath, (relPath, _content, digest) => {
          tarballDigests.set(relPath, digest)
        })
        for (const record of entry.records) {
          const key = pnpmCasReferenceKey(record.digest, record.executable)
          if (thirdPartyKeys.has(key) || deletedKeys.has(key)) continue
          if (tarballDigests.get(record.relPath) !== record.digest) continue
          const casPath = pnpmCasPath(versionRoot, record.digest, record.executable)
          if (!existsSync(casPath)) continue
          unlinkSync(casPath)
          deletedKeys.add(key)
          deduplicatedObjects += 1
          deduplicatedBytes += record.size
        }
      }
    } finally {
      database.close()
    }
  }

  return { deduplicatedObjects, deduplicatedBytes, scannedTarballs }
}

/**
 * Populate any first-party CAS objects omitted from `store-archives` into
 * `extractedStore` by reading `seedRoot/desktop-packages/*.tgz`. Skips objects
 * already present in `extractedStore` or `existingStore` with the expected size.
 * @param seedRoot - Verified seed directory containing `desktop-packages/`.
 * @param extractedStore - Temporary staging store directory populated by `extractPnpmStoreArchives`.
 * @param existingStore - Optional persistent pnpm store to avoid rewriting existing CAS objects.
 * @returns Store-relative POSIX paths of all CAS objects written to `extractedStore`.
 */
export async function hydrateSeedStoreFromDesktopPackages(
  seedRoot: string,
  extractedStore: string,
  existingStore?: string,
): Promise<ReadonlySet<string>> {
  const hydrated = new Set<string>()
  const versionDirs = pnpmStoreVersionRoots(extractedStore).filter(dir => existsSync(join(dir, 'index.db')))
  // An archive set that only contained `index.db` (if all files were skipped or deduped) may not have `files/` yet.
  const indexRoots = versionDirs.length > 0
    ? versionDirs
    : (() => {
      const found: string[] = []
      for (const candidate of ['v11', 'v10', 'v3']) {
        const dir = join(extractedStore, candidate)
        if (existsSync(join(dir, 'index.db'))) found.push(dir)
      }
      return found
    })()

  for (const versionRoot of indexRoots) {
    const versionName = basename(versionRoot)
    // Read-only: hydration only adds CAS objects, and a read-only open never creates a missing database.
    const database = new DatabaseSync(join(versionRoot, 'index.db'), { readOnly: true })
    try {
      const rows = readPnpmIndexRows(database)
      const neededByTarball = new Map<string, Map<string, HydrationTarget[]>>()

      for (const row of rows) {
        const tarball = firstPartyTarballName(row.key)
        if (tarball === undefined) continue
        for (const files of pnpmPackageFileMaps(row.value, row.key)) {
          for (const [relPath, record] of files) {
            const executable = isExecutableMode(record.mode)
            const stagedPath = pnpmCasPath(versionRoot, record.digest, executable)
            if (existsSync(stagedPath)) continue
            if (existingStore !== undefined) {
              const existingPath = pnpmCasPath(join(existingStore, versionName), record.digest, executable)
              const existingStat = statSync(existingPath, { throwIfNoEntry: false })
              if (existingStat?.isFile() === true && existingStat.size === record.size) continue
            }
            let byPath = neededByTarball.get(tarball)
            if (byPath === undefined) {
              byPath = new Map()
              neededByTarball.set(tarball, byPath)
            }
            const listForPath = byPath.get(relPath) ?? []
            listForPath.push({ digest: record.digest, executable, size: record.size })
            byPath.set(relPath, listForPath)
          }
        }
      }

      for (const [tarball, byPath] of neededByTarball) {
        const tarballPath = join(seedRoot, DESKTOP_PACKAGES_DIR, tarball)
        if (!existsSync(tarballPath)) {
          throw new Error(`desktop seed: missing local package tarball ${DESKTOP_PACKAGES_DIR}/${tarball}`)
        }
        await readTarballFiles(tarballPath, (relPath, content, digest) => {
          const targets = byPath.get(relPath)
          if (targets === undefined) return
          for (const target of targets) {
            if (target.digest !== digest) continue
            const destination = pnpmCasPath(versionRoot, target.digest, target.executable)
            if (existsSync(destination)) continue
            mkdirSync(dirname(destination), { recursive: true, mode: 0o700 })
            writeFileSync(destination, content, { mode: target.executable ? 0o755 : 0o644 })
            if (process.platform !== 'win32') chmodSync(destination, target.executable ? 0o755 : 0o644)
            hydrated.add(relative(extractedStore, destination).split(sep).join('/'))
          }
        })
      }
    } finally {
      database.close()
    }
  }

  return hydrated
}
