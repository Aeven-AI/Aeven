/**
 * Earlier versions of site folders, kept on the Host so the preview can put an app back as it was. A version is the
 * folder's files as a turn of the agent found them before its first tool ran, or as a restore found them, kept only
 * when they differ from the newest version. Each site keeps its newest `maxVersions` versions in a folder named by the
 * site's id: `index.json` lists them, `versions/` holds each version's files, each the SHA-256 of its content by its
 * place in the folder, and `files/` holds each content once, named by its SHA-256.
 * @module
 */

import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Branded } from '@aeven/brand'

/** One version of a site folder: the SHA-256 of its files' places and hashes, in place order. */
export type AppVersionId = Branded<'AppVersionId'>

/** Who changed the folder right after a kept version: the agent's turn, or the reader's restore. */
export type AppVersionAuthor = 'agent' | 'editor'

/** One kept version of a site folder. */
export interface AppVersionEntry {
  readonly version: AppVersionId
  /** When the version was kept, in epoch milliseconds: just before the change that followed it. */
  readonly at: number
  readonly by: AppVersionAuthor
}

/** One file of a site folder as it is now. */
export interface AppVersionFile {
  /** The file's place in the folder, `/`-separated. */
  readonly place: string
  /** The file's freshness token: a file whose token is unchanged since it was last read is not read again. */
  readonly token: string
  /**
   * Read the file's content.
   * @returns the content.
   */
  readonly read: () => Promise<Uint8Array>
}

/** One site's index as stored. */
interface StoredIndex {
  readonly entries: AppVersionEntry[]
}

/**
 * The SHA-256 of some bytes, in lowercase hex.
 * @param bytes - the content.
 * @returns the digest.
 */
function sha256(bytes: Uint8Array | string): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/**
 * The version of a folder's files.
 * @param files - each file's hash by its place.
 * @returns the SHA-256 of each place and hash, in place order.
 */
function versionOf(files: Readonly<Record<string, string>>): AppVersionId {
  const hash = createHash('sha256')
  for (const place of Object.keys(files).sort()) hash.update(`${place}\0${files[place] as string}\n`)
  return hash.digest('hex') as AppVersionId
}

/** Maximum concurrent file operations in one version scan, write, or prune pass. */
const FILE_CONCURRENCY = 16

/** Run an async operation over every item with at most `limit` in flight at once. */
async function mapBounded<T>(items: readonly T[], limit: number, work: (item: T) => Promise<void>): Promise<void> {
  if (items.length === 0) return
  let next = 0
  let failed = false
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (!failed && next < items.length) {
      const item = items[next] as T
      next += 1
      try {
        await work(item)
      } catch (error: unknown) {
        failed = true
        throw error
      }
    }
  })
  const results = await Promise.allSettled(workers)
  const rejected = results.find((result): result is PromiseRejectedResult => result.status === 'rejected')
  if (rejected !== undefined) throw rejected.reason
}

/** The Host's store of earlier site folder versions. */
export class AppVersions {
  /** One promise per site, so two keepings of one site never interleave their writes. */
  #queues = new Map<string, Promise<unknown>>()
  /** Each site's files as last hashed, by place: a file with the same token has the same hash. */
  #hashed = new Map<string, Map<string, { readonly token: string; readonly hash: string }>>()

  /**
   * @param root - the folder the store keeps its files in.
   * @param maxVersions - versions kept per site; the oldest go first.
   */
  constructor(private readonly root: string, private readonly maxVersions: number) {}

  /**
   * Each file's hash, reading only the files whose token changed since they were last hashed.
   * @param site - the site's id.
   * @param files - the folder's files now.
   * @returns each file's hash by its place, and the content of each file read now by its hash.
   */
  async hashes(site: string, files: readonly AppVersionFile[]): Promise<{ hashes: Record<string, string>; read: Map<string, Uint8Array> }> {
    const known = this.#hashed.get(site)
    const hashed = new Map<string, { readonly token: string; readonly hash: string }>()
    const hashes: Record<string, string> = {}
    const read = new Map<string, Uint8Array>()
    const toRead: AppVersionFile[] = []
    for (const file of files) {
      const cached = known?.get(file.place)?.token === file.token ? known.get(file.place)?.hash : undefined
      if (cached !== undefined) {
        hashed.set(file.place, { token: file.token, hash: cached })
        hashes[file.place] = cached
      } else {
        toRead.push(file)
      }
    }
    await mapBounded(toRead, FILE_CONCURRENCY, async (file) => {
      const content = await file.read()
      const hash = sha256(content)
      read.set(hash, content)
      hashed.set(file.place, { token: file.token, hash })
      hashes[file.place] = hash
    })
    this.#hashed.set(site, hashed)
    return { hashes, read }
  }

  /**
   * The version of a folder's files now.
   * @param site - the site's id.
   * @param files - the folder's files now.
   * @returns the version.
   */
  async current(site: string, files: readonly AppVersionFile[]): Promise<AppVersionId> {
    return versionOf((await this.hashes(site, files)).hashes)
  }

  /**
   * Keep a folder's files as they are now, unless they are the newest version already.
   * @param site - the site's id.
   * @param files - the folder's files now.
   * @param by - who may change them next.
   * @param now - the time, in epoch milliseconds.
   */
  async keep(site: string, files: readonly AppVersionFile[], by: AppVersionAuthor, now: number): Promise<void> {
    await this.#serially(site, async () => {
      const { hashes, read } = await this.hashes(site, files)
      const version = versionOf(hashes)
      const index = await this.#index(site)
      if (index.entries[0]?.version === version) return
      const folder = this.#folder(site)
      await mkdir(join(folder, 'files'), { recursive: true })
      await mkdir(join(folder, 'versions'), { recursive: true })
      const uniqueByHash = new Map<string, AppVersionFile>()
      for (const file of files) {
        const hash = hashes[file.place] as string
        if (!uniqueByHash.has(hash)) uniqueByHash.set(hash, file)
      }
      await mapBounded([...uniqueByHash], FILE_CONCURRENCY, async ([hash, file]) => {
        const stored = join(folder, 'files', hash)
        if (await exists(stored)) return
        // A file hashed by an earlier keeping whose content the store no longer holds is read again.
        const content = read.get(hash) ?? await file.read()
        if (sha256(content) !== hash) throw new Error(`${file.place} changed while its version was kept`)
        await writeFile(stored, content)
      })
      await writeFile(join(folder, 'versions', `${version}.json`), JSON.stringify(hashes))
      const entries = [{ version, at: now, by }, ...index.entries.filter(entry => entry.version !== version)]
      const kept = entries.slice(0, this.maxVersions)
      await mapBounded(entries.slice(this.maxVersions), FILE_CONCURRENCY, dropped =>
        rm(join(folder, 'versions', `${dropped.version}.json`), { force: true }))
      const staging = join(folder, `index.${String(now)}.tmp`)
      await writeFile(staging, JSON.stringify({ entries: kept } satisfies StoredIndex))
      await rename(staging, join(folder, 'index.json'))
      if (kept.length < entries.length) await this.#prune(site, kept)
    })
  }

  /**
   * The versions kept of a site, newest first.
   * @param site - the site's id.
   * @returns the versions.
   */
  async list(site: string): Promise<readonly AppVersionEntry[]> {
    return (await this.#index(site)).entries
  }

  /**
   * The files of one kept version.
   * @param site - the site's id.
   * @param version - the version.
   * @returns each file's hash by its place, or undefined when the store keeps no such version of the site.
   */
  async files(site: string, version: AppVersionId): Promise<Readonly<Record<string, string>> | undefined> {
    if (!(await this.list(site)).some(entry => entry.version === version)) return undefined
    return JSON.parse(await readFile(join(this.#folder(site), 'versions', `${version}.json`), 'utf8')) as Record<string, string>
  }

  /**
   * One kept file's content.
   * @param site - the site's id.
   * @param hash - the content's SHA-256, as a version lists it.
   * @returns the content.
   */
  async content(site: string, hash: string): Promise<Uint8Array> {
    if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error(`no kept file ${hash}`)
    return await readFile(join(this.#folder(site), 'files', hash))
  }

  #folder(site: string): string {
    return join(this.root, sha256(site))
  }

  async #index(site: string): Promise<StoredIndex> {
    try {
      return JSON.parse(await readFile(join(this.#folder(site), 'index.json'), 'utf8')) as StoredIndex
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return { entries: [] }
      throw error
    }
  }

  /** Remove the contents no kept version lists. */
  async #prune(site: string, kept: readonly AppVersionEntry[]): Promise<void> {
    const folder = this.#folder(site)
    const used = new Set<string>()
    await mapBounded(kept, FILE_CONCURRENCY, async (entry) => {
      const files = JSON.parse(await readFile(join(folder, 'versions', `${entry.version}.json`), 'utf8')) as Record<string, string>
      for (const hash of Object.values(files)) used.add(hash)
    })
    const unused = (await readdir(join(folder, 'files'))).filter(name => !used.has(name))
    await mapBounded(unused, FILE_CONCURRENCY, name => rm(join(folder, 'files', name), { force: true }))
  }

  async #serially(site: string, work: () => Promise<void>): Promise<void> {
    const previous = this.#queues.get(site) ?? Promise.resolve()
    // An earlier keeping's failure was reported to its own caller; this one runs regardless.
    const next = previous.catch(() => undefined).then(work)
    this.#queues.set(site, next)
    try {
      await next
    } catch (error: unknown) {
      // The hashes of a keeping that failed may name contents the store does not hold, so the next one reads every file.
      this.#hashed.delete(site)
      throw error
    } finally {
      if (this.#queues.get(site) === next) this.#queues.delete(site)
    }
  }
}

/**
 * Whether a path names an existing entry.
 * @param path - the path.
 * @returns true when something is there.
 */
async function exists(path: string): Promise<boolean> {
  try {
    await stat(path)
    return true
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return false
    throw error
  }
}
