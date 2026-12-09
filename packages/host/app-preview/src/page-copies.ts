/**
 * Kept copies of page folders: for each page folder of a conversation, the files a preview of it loads, held in one
 * folder per account that file sync carries to the account's other devices. A Host that holds a page's folder keeps
 * the copy, and a Host that does not serves the page from it, so a page made on one device opens on another while
 * the first is off.
 *
 * Under `<dir>/<owner>/`, `pages/<key>.json` lists one folder's files by their place in the folder, and
 * `files/<first two hex digits>/<sha256>` holds each file's bytes once, whatever folders list it. Stored names hold
 * no part of a file's own path, so no rule of file sync that leaves out folders by name, such as `node_modules`,
 * applies to them. `sites/<key>.json` holds the folder's site as a device recorded it, so the account's devices
 * agree on the site's name and on whether it is published.
 * @module
 */
import { createHash, randomBytes } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { brandString } from '@aeven/brand'
import type { SessionId } from '@aeven/session'
import { SITE_NAME, type AdoptedSite } from './names.ts'

/** One file of a page folder: its place in the folder with `/` separators, its sha256 as hex, and its size in bytes. */
export interface KeptFile {
  readonly path: string
  readonly hash: string
  readonly size: number
}

/** One file read from a kept copy. */
export interface KeptBytes {
  readonly bytes: Uint8Array
  /** Changes whenever the file's bytes do. */
  readonly tag: string
}

/** Account ids a folder is kept for; any other owner keeps and reads nothing. */
const OWNER = /^[A-Za-z0-9_-]{1,128}$/
const HASH = /^[0-9a-f]{64}$/

/** A folder's list as stored: each file's hash and size by its place in the folder. */
type Listed = ReadonlyMap<string, { readonly hash: string; readonly size: number }>

/**
 * Parse a stored list.
 * @param text - the list file's text.
 * @returns the files it names, or undefined for text that is not a list this version wrote.
 */
function listedIn(text: string): Listed | undefined {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return undefined
  }
  if (typeof value !== 'object' || value === null || (value as { version?: unknown }).version !== 1) return undefined
  const files = (value as { files?: unknown }).files
  if (typeof files !== 'object' || files === null) return undefined
  const listed = new Map<string, { hash: string; size: number }>()
  for (const [path, entry] of Object.entries(files)) {
    const [hash, size] = Array.isArray(entry) ? entry as unknown[] : []
    if (typeof hash !== 'string' || !HASH.test(hash) || typeof size !== 'number') return undefined
    listed.set(path, { hash, size })
  }
  return listed
}

/**
 * Parse a stored site.
 * @param text - the site file's text.
 * @returns the site, or undefined for text that is not a site this version wrote.
 */
function siteIn(text: string): AdoptedSite | undefined {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return undefined
  }
  const site = value as { version?: unknown } & { [K in keyof AdoptedSite]?: unknown } | null
  if (typeof site !== 'object' || site === null || site.version !== 1) return undefined
  const stated: unknown = site.published
  const published = stated === undefined || stated === null
    ? undefined
    : stated as { page?: unknown; at?: unknown; url?: unknown; digest?: unknown }
  if (typeof site.name !== 'string' || !SITE_NAME.test(site.name) || typeof site.id !== 'string' || site.id === ''
    || typeof site.sessionId !== 'string' || typeof site.folder !== 'string' || typeof site.createdAt !== 'number'
    || (site.changedAt !== undefined && typeof site.changedAt !== 'number')
    || (site.claimed !== undefined && typeof site.claimed !== 'boolean')
    || (published !== undefined && (typeof published !== 'object' || typeof published.page !== 'string' || typeof published.at !== 'number'))) {
    return undefined
  }
  return {
    name: site.name, id: site.id, sessionId: brandString<SessionId>(site.sessionId), folder: site.folder, createdAt: site.createdAt,
    ...published === undefined ? {} : {
      published: {
        page: published.page as string, at: published.at as number, ...typeof published.url === 'string' ? { url: published.url } : {},
        ...typeof published.digest === 'string' ? { digest: published.digest } : {},
      },
    },
    ...site.claimed === undefined ? {} : { claimed: site.claimed },
    ...site.changedAt === undefined ? {} : { changedAt: site.changedAt },
  }
}

/** The text a site is stored as; two records of one state of a site give the same text. */
function siteText(site: AdoptedSite): string {
  return JSON.stringify({
    version: 1, name: site.name, id: site.id, sessionId: site.sessionId, folder: site.folder, createdAt: site.createdAt,
    ...site.published === undefined ? {} : { published: site.published },
    ...site.claimed === undefined ? {} : { claimed: site.claimed },
    ...site.changedAt === undefined ? {} : { changedAt: site.changedAt },
  })
}

/** The kept copies under one directory. */
export class PageCopies {
  /** Each list as last read, by its file's path, with the modification time and size it was read at. */
  private readonly lists = new Map<string, { readonly stamp: string; readonly listed: Listed | undefined }>()

  /** @param dir - absolute path of the directory that holds every account's copies. */
  constructor(private readonly dir: string) {}

  /**
   * The folder that holds one account's copies, which file sync shares.
   * @param owner - the account's id.
   * @returns the folder's absolute path, or undefined for an id that cannot name a folder.
   */
  folderOf(owner: string): string | undefined {
    return OWNER.test(owner) ? join(this.dir, owner) : undefined
  }

  /**
   * The name a page folder's copy is kept under.
   * @param sessionId - the conversation the folder's site belongs to.
   * @param folder - the folder as its site names it, empty for the workspace root.
   * @returns the name.
   */
  static keyOf(sessionId: string, folder: string): string {
    return createHash('sha256').update(`${sessionId}\0${folder}`).digest('hex').slice(0, 40)
  }

  /**
   * Keep a page folder's files, replacing the list kept before. Bytes already held are not read again, and the list
   * is written last, so a reader never finds a list naming bytes this call has yet to store.
   * @param owner - the account the folder belongs to.
   * @param key - the name {@link PageCopies.keyOf} answers for the folder.
   * @param files - every file a preview of the folder loads.
   * @param read - reads one of the files' bytes.
   */
  async keep(owner: string, key: string, files: readonly KeptFile[], read: (file: KeptFile) => Promise<Uint8Array>): Promise<void> {
    const root = this.folderOf(owner)
    if (root === undefined) return
    const replace = async (path: string, content: Uint8Array | string): Promise<void> => {
      // File sync leaves `*.tmp` files where they are, so no device receives a half-written file.
      const partial = `${path}.${randomBytes(4).toString('hex')}.tmp`
      await writeFile(partial, content)
      await rename(partial, path)
    }
    for (const file of files) {
      const folder = join(root, 'files', file.hash.slice(0, 2))
      const held = await stat(join(folder, file.hash)).then(entry => entry.size === file.size, () => false)
      if (held) continue
      await mkdir(folder, { recursive: true })
      await replace(join(folder, file.hash), await read(file))
    }
    const sorted = [...files].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
    const text = JSON.stringify({ version: 1, files: Object.fromEntries(sorted.map(file => [file.path, [file.hash, file.size]])) })
    const list = join(root, 'pages', `${key}.json`)
    if (await readFile(list, 'utf8').catch(() => undefined) === text) return
    await mkdir(join(root, 'pages'), { recursive: true })
    await replace(list, text)
  }

  /**
   * Store a folder's site for the account's other devices, replacing the one stored before.
   * @param owner - the account the site belongs to.
   * @param site - the site as this device records it.
   */
  async keepSite(owner: string, site: AdoptedSite): Promise<void> {
    const root = this.folderOf(owner)
    if (root === undefined) return
    const path = join(root, 'sites', `${PageCopies.keyOf(site.sessionId, site.folder)}.json`)
    const text = siteText(site)
    if (await readFile(path, 'utf8').catch(() => undefined) === text) return
    await mkdir(join(root, 'sites'), { recursive: true })
    const partial = `${path}.${randomBytes(4).toString('hex')}.tmp`
    await writeFile(partial, text)
    await rename(partial, path)
  }

  /**
   * Remove what is kept of a page folder: its site as stored for the account's other devices and the list of its
   * files. File sync carries the removal to those devices. The files' bytes stay, since another folder's list may
   * name the same bytes.
   * @param owner - the account the folder belongs to.
   * @param key - the name {@link PageCopies.keyOf} answers for the folder.
   */
  async forget(owner: string, key: string): Promise<void> {
    const root = this.folderOf(owner)
    if (root === undefined) return
    this.lists.delete(join(root, 'pages', `${key}.json`))
    await rm(join(root, 'sites', `${key}.json`), { force: true })
    await rm(join(root, 'pages', `${key}.json`), { force: true })
  }

  /**
   * Read the sites the account's devices stored.
   * @param owner - the account.
   * @returns each stored site by its folder's name from {@link PageCopies.keyOf}; a file that is not a site of
   * that name, such as a copy file sync made of two devices' concurrent writes, is left out.
   */
  async sites(owner: string): Promise<Map<string, AdoptedSite>> {
    const found = new Map<string, AdoptedSite>()
    const root = this.folderOf(owner)
    if (root === undefined) return found
    for (const name of await readdir(join(root, 'sites')).catch(() => [])) {
      const key = /^([0-9a-f]{40})\.json$/.exec(name)?.[1]
      const site = key === undefined ? undefined : siteIn(await readFile(join(root, 'sites', name), 'utf8').catch(() => ''))
      if (key !== undefined && site !== undefined && PageCopies.keyOf(site.sessionId, site.folder) === key) found.set(key, site)
    }
    return found
  }

  /** A folder's list as stored now, read again only when its file changed. */
  private async listOf(root: string, key: string): Promise<Listed | undefined> {
    const path = join(root, 'pages', `${key}.json`)
    const entry = await stat(path).catch(() => undefined)
    if (entry === undefined) {
      this.lists.delete(path)
      return undefined
    }
    const stamp = `${String(entry.mtimeMs)}:${String(entry.size)}`
    const known = this.lists.get(path)
    if (known?.stamp === stamp) return known.listed
    const listed = listedIn(await readFile(path, 'utf8').catch(() => ''))
    this.lists.set(path, { stamp, listed })
    return listed
  }

  /**
   * Read one file of a kept page folder.
   * @param owner - the account the folder belongs to.
   * @param key - the name {@link PageCopies.keyOf} answers for the folder.
   * @param path - the file's place in the folder with `/` separators.
   * @returns the file, `directory` for a folder of the copy, or undefined for a place the copy does not hold and for
   * a file whose bytes have yet to arrive on this device.
   */
  async read(owner: string, key: string, path: string): Promise<KeptBytes | 'directory' | undefined> {
    const root = this.folderOf(owner)
    const listed = root === undefined ? undefined : await this.listOf(root, key)
    if (root === undefined || listed === undefined) return undefined
    const file = listed.get(path)
    if (file === undefined) {
      const inside = `${path}/`
      for (const place of listed.keys()) if (place.startsWith(inside)) return 'directory'
      return undefined
    }
    const bytes = await readFile(join(root, 'files', file.hash.slice(0, 2), file.hash)).catch(() => undefined)
    return bytes === undefined || bytes.byteLength !== file.size ? undefined : { bytes, tag: file.hash }
  }

  /**
   * List a kept page folder's files, for a Host that does not hold the folder to publish it from the copy.
   * @param owner - the account the folder belongs to.
   * @param key - the name {@link PageCopies.keyOf} answers for the folder.
   * @returns each file with a reader of its bytes, or undefined when no copy of the folder is kept. A reader throws
   * for a file whose bytes have yet to arrive on this device.
   */
  async files(owner: string, key: string): Promise<Array<KeptFile & { readonly read: () => Promise<Uint8Array> }> | undefined> {
    const root = this.folderOf(owner)
    const listed = root === undefined ? undefined : await this.listOf(root, key)
    if (root === undefined || listed === undefined) return undefined
    return [...listed].map(([path, { hash, size }]) => ({
      path,
      hash,
      size,
      read: async () => {
        const bytes = await readFile(join(root, 'files', hash.slice(0, 2), hash))
        if (bytes.byteLength !== size) throw new Error(`the kept copy of ${path} has yet to arrive`)
        return bytes
      },
    }))
  }

  /**
   * Whether a kept page folder lists a file. The file's bytes may still be arriving.
   * @param owner - the account the folder belongs to.
   * @param key - the name {@link PageCopies.keyOf} answers for the folder.
   * @param path - the file's place in the folder with `/` separators.
   * @returns true when the copy lists a file there.
   */
  async names(owner: string, key: string, path: string): Promise<boolean> {
    const root = this.folderOf(owner)
    return root !== undefined && (await this.listOf(root, key))?.has(path) === true
  }
}
