/**
 * Earlier versions of site folders, kept on the Host so the preview can put an app back as it was. A version is the
 * folder's files as a turn of the agent found them before its first tool ran, or as a restore found them, kept only
 * when they differ from the newest version. Each site keeps its newest `maxVersions` versions in a folder named by the
 * site's id: `kept/` holds one empty file per version, named `<epoch ms>.<author>.<version>`, `versions/` holds each
 * version's files, each the SHA-256 of its content by its place in the folder, and `files/` holds each content once,
 * named by its SHA-256.
 *
 * File sync carries the folder to the account's other devices, whose agents keep versions of the same site. Every
 * stored name follows from its content, so two devices never write one file differently. An `index.json`, and a
 * conflict copy of one, comes from an earlier build that listed the versions in one file; its versions are listed too.
 * @module
 */

import { createHash } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Branded } from '@aeven/brand'
import { replaceFile } from './page-copies.ts'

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

/** The name of a kept version's file in `kept/`. */
const KEPT_NAME = /^(?<at>\d+)\.(?<by>agent|editor)\.(?<version>[0-9a-f]{64})$/u

/** An earlier build's list of a site's versions, or file sync's copy of another device's. */
const INDEX_NAME = /^index(?:\.sync-conflict-[0-9A-Z-]+)?\.json$/u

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

/** A version lists a file whose content has yet to arrive here from the device that kept it. */
export class VersionContentMissingError extends Error {}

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
      const held = await this.#entries(site)
      if (held[0]?.version === version) return
      const folder = this.#folder(site)
      await mkdir(join(folder, 'files'), { recursive: true })
      await mkdir(join(folder, 'versions'), { recursive: true })
      await mkdir(join(folder, 'kept'), { recursive: true })
      const uniqueByHash = new Map<string, AppVersionFile>()
      for (const file of files) {
        const hash = hashes[file.place] as string
        if (!uniqueByHash.has(hash)) uniqueByHash.set(hash, file)
      }
      await mapBounded([...uniqueByHash], FILE_CONCURRENCY, async ([hash, file]) => {
        const stored = join(folder, 'files', hash)
        const size = await stat(stored).then(entry => entry.size, () => undefined)
        if (size !== undefined && size === (read.get(hash)?.byteLength ?? size)) return
        // A file hashed by an earlier keeping whose content the store no longer holds is read again.
        const content = read.get(hash) ?? await file.read()
        if (sha256(content) !== hash) throw new Error(`${file.place} changed while its version was kept`)
        // File sync sends what it finds under the name, so the content appears there whole.
        await replaceFile(stored, content)
      })
      // In place order, so every device stores one version as the same bytes.
      const listed = Object.fromEntries(Object.keys(hashes).sort().map(place => [place, hashes[place]]))
      const staging = join(folder, 'versions', `${version}.${String(now)}.tmp`)
      await writeFile(staging, JSON.stringify(listed))
      await rename(staging, join(folder, 'versions', `${version}.json`))
      await writeFile(join(folder, 'kept', `${String(now)}.${by}.${version}`), '')
      const entries = [{ version, at: now, by }, ...held.filter(entry => entry.version !== version)]
      if (entries.length > this.maxVersions) await this.#drop(site, entries.slice(0, this.maxVersions), entries.slice(this.maxVersions))
    })
  }

  /**
   * The versions kept of a site, newest first.
   * @param site - the site's id.
   * @returns the versions.
   */
  async list(site: string): Promise<readonly AppVersionEntry[]> {
    return await this.#entries(site)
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
   * @throws VersionContentMissingError while the store does not hold the whole content.
   */
  async content(site: string, hash: string): Promise<Uint8Array> {
    if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error(`no kept file ${hash}`)
    const content = await readFile(join(this.#folder(site), 'files', hash)).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return undefined
      throw error
    })
    if (content === undefined || sha256(content) !== hash) throw new VersionContentMissingError(`the content ${hash} is not here`)
    return content
  }

  #folder(site: string): string {
    return join(this.root, sha256(site))
  }

  /** The versions any device keeps of a site whose files are listed here, newest first, each once at its latest time. */
  async #entries(site: string): Promise<AppVersionEntry[]> {
    const folder = this.#folder(site)
    const names = async (directory: string): Promise<string[]> => await readdir(directory).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return []
      throw error
    })
    const [kept, top, files] = await Promise.all([names(join(folder, 'kept')), names(folder), names(join(folder, 'versions'))])
    const found: AppVersionEntry[] = []
    for (const name of kept) {
      const parts = KEPT_NAME.exec(name)?.groups as { at: string; by: AppVersionAuthor; version: AppVersionId } | undefined
      if (parts !== undefined) found.push({ version: parts.version, at: Number(parts.at), by: parts.by })
    }
    for (const name of top.filter(name => INDEX_NAME.test(name))) {
      found.push(...(JSON.parse(await readFile(join(folder, name), 'utf8')) as { entries: AppVersionEntry[] }).entries)
    }
    // A version another device dropped, or whose files have yet to arrive, has no list of files.
    const held = new Set(files)
    const newest = new Map<AppVersionId, AppVersionEntry>()
    for (const { version, at, by } of found.sort((left, right) => right.at - left.at)) {
      if (held.has(`${version}.json`) && !newest.has(version)) newest.set(version, { version, at, by })
    }
    return [...newest.values()]
  }

  /**
   * Remove versions, and the contents they list that no kept version does. A content no version here lists stays: it
   * may belong to a version another device keeps, whose list has yet to arrive.
   */
  async #drop(site: string, kept: readonly AppVersionEntry[], dropped: readonly AppVersionEntry[]): Promise<void> {
    const folder = this.#folder(site)
    const contents = async (entries: readonly AppVersionEntry[]): Promise<Set<string>> => {
      const hashes = new Set<string>()
      await mapBounded(entries, FILE_CONCURRENCY, async (entry) => {
        const files = JSON.parse(await readFile(join(folder, 'versions', `${entry.version}.json`), 'utf8')) as Record<string, string>
        for (const hash of Object.values(files)) hashes.add(hash)
      })
      return hashes
    }
    const used = await contents(kept)
    const unused = [...await contents(dropped)].filter(hash => !used.has(hash))
    const gone = new Set<string>(dropped.map(entry => entry.version))
    const markers = (await readdir(join(folder, 'kept'))).filter(name => gone.has(KEPT_NAME.exec(name)?.groups?.version ?? ''))
    await mapBounded(markers, FILE_CONCURRENCY, name => rm(join(folder, 'kept', name), { force: true }))
    await mapBounded([...gone], FILE_CONCURRENCY, version => rm(join(folder, 'versions', `${version}.json`), { force: true }))
    await mapBounded(unused, FILE_CONCURRENCY, hash => rm(join(folder, 'files', hash), { force: true }))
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
