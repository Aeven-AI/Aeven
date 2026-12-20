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
 *
 * A device that does not hold a folder asks the device that does to publish it through `requests/<key>.json`, one
 * request per folder at a time; that device answers in `results/<key>.json`: started, then published or failed. The
 * list names the device that wrote it, which is the device a request goes to.
 * @module
 */
import { createHash, randomBytes } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { brandString } from '@aeven/brand'
import type { SessionId } from '@aeven/session'
import { COPY_CONCURRENCY, FILE_CONCURRENCY, mapBounded } from './bounded.ts'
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

/** Metadata of one file of a kept copy, without its bytes. */
export interface KeptFileInfo {
  /** Absolute path to the stored file on disk. */
  readonly path: string
  /** File size in bytes. */
  readonly size: number
  /** Changes whenever the file's bytes do. */
  readonly tag: string
}

/** Account ids a folder is kept for; any other owner keeps and reads nothing. */
const OWNER = /^[A-Za-z0-9_-]{1,128}$/
const HASH = /^[0-9a-f]{64}$/

/** A folder's list as stored: each file's hash and size by its place in the folder. */
type Listed = ReadonlyMap<string, { readonly hash: string; readonly size: number }>

/** A request that the device holding a folder publish its site. */
export interface PublishRequest {
  /** Identifies this request among the folder's requests; its result carries it. */
  readonly id: string
  /** The site's identifier, as the account's devices record it. */
  readonly site: string
  /** The conversation the site belongs to. */
  readonly sessionId: string
  /** The site's folder as its site records it, empty for the workspace root. */
  readonly folder: string
  /** The page published from, inside the folder. */
  readonly page: string
  /** When it was asked, in milliseconds since the Unix epoch on the asking device's clock. */
  readonly at: number
  /** The device asked; absent from an earlier version, which asks the device that wrote the account's copy. */
  readonly device?: string
}

/** How the device holding a folder answered a {@link PublishRequest}. */
export type PublishResult =
  | { readonly id: string; readonly state: 'started' }
  | {
    readonly id: string
    readonly state: 'published'
    /** The published copy's address and time, and the digest of its files as the publish recorded it. */
    readonly published: { readonly url: string; readonly at: number; readonly digest?: string }
  }
  | { readonly id: string; readonly state: 'failed'; readonly status: number; readonly error: string }

/** Request identifiers: what {@link PageCopies.request} writers mint. */
const REQUEST_ID = /^[0-9a-f]{16,64}$/

/**
 * Parse a stored request.
 * @param text - the request file's text.
 * @returns the request, or undefined for text that is not a request this version wrote.
 */
function requestIn(text: string): PublishRequest | undefined {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return undefined
  }
  const asked = value as { version?: unknown } & { [K in keyof PublishRequest]?: unknown } | null
  if (typeof asked !== 'object' || asked === null || asked.version !== 1) return undefined
  if (typeof asked.id !== 'string' || !REQUEST_ID.test(asked.id) || typeof asked.site !== 'string' || asked.site === ''
    || typeof asked.sessionId !== 'string' || asked.sessionId === '' || typeof asked.folder !== 'string'
    || typeof asked.page !== 'string' || asked.page === '' || typeof asked.at !== 'number') {
    return undefined
  }
  return {
    id: asked.id, site: asked.site, sessionId: asked.sessionId, folder: asked.folder, page: asked.page, at: asked.at,
    ...typeof asked.device === 'string' ? { device: asked.device } : {},
  }
}

/**
 * Parse a stored result.
 * @param text - the result file's text.
 * @returns the result, or undefined for text that is not a result this version wrote.
 */
function resultIn(text: string): PublishResult | undefined {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return undefined
  }
  const told = value as { version?: unknown; id?: unknown; state?: unknown; published?: unknown; status?: unknown; error?: unknown } | null
  if (typeof told !== 'object' || told === null || told.version !== 1 || typeof told.id !== 'string') return undefined
  switch (told.state) {
    case 'started': return { id: told.id, state: 'started' }
    case 'published': {
      const published = told.published as { url?: unknown; at?: unknown; digest?: unknown } | null | undefined
      if (typeof published?.url !== 'string' || typeof published.at !== 'number') return undefined
      const digest = typeof published.digest === 'string' ? { digest: published.digest } : {}
      return { id: told.id, state: 'published', published: { url: published.url, at: published.at, ...digest } }
    }
    case 'failed':
      if (typeof told.status !== 'number' || typeof told.error !== 'string') return undefined
      return { id: told.id, state: 'failed', status: told.status, error: told.error }
    // A state a newer build wrote is no answer this build can act on.
    default: return undefined
  }
}

/**
 * Replace a file by renaming a sibling over it; file sync leaves `*.tmp` files where they are.
 * @param path - the file's absolute path.
 * @param content - its new content.
 */
export async function replaceFile(path: string, content: Uint8Array | string): Promise<void> {
  const partial = `${path}.${randomBytes(4).toString('hex')}.tmp`
  await writeFile(partial, content)
  await rename(partial, path)
}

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
 * Read a stored site.
 * @param value - the stored value, parsed.
 * @returns the site, or undefined for a value that is not a site.
 */
export function siteIn(value: unknown): AdoptedSite | undefined {
  const site = value as { [K in keyof AdoptedSite]?: unknown } | null | undefined
  if (typeof site !== 'object' || site === null) return undefined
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

/**
 * Parse a stored site file.
 * @param text - the file's text.
 * @returns the site, or undefined for text that is not a site this version wrote.
 */
function siteFileIn(text: string): AdoptedSite | undefined {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    return undefined
  }
  return (value as { version?: unknown } | null)?.version === 1 ? siteIn(value) : undefined
}

/**
 * The fields of a site its other devices need, without what only this Host records, such as who is invited.
 * @param site - the site, or a Host's whole record of it.
 * @returns the site's shared fields alone.
 */
export function plainSite(site: AdoptedSite): AdoptedSite {
  return {
    name: site.name, id: site.id, sessionId: site.sessionId, folder: site.folder, createdAt: site.createdAt,
    ...site.published === undefined ? {} : { published: { ...site.published } },
    ...site.claimed === undefined ? {} : { claimed: site.claimed },
    ...site.changedAt === undefined ? {} : { changedAt: site.changedAt },
  }
}

/** The text a site is stored as; two records of one state of a site give the same text. */
function siteText(site: AdoptedSite): string {
  return JSON.stringify({ version: 1, ...plainSite(site) })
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
   * @param device - the account's id for this device, which publish requests for the folder go to; absent when this
   * device has none, such as without account sync.
   * @returns the stored names that changed, relative to the account's folder, for file sync to look at first.
   */
  async keep(
    owner: string, key: string, files: readonly KeptFile[], read: (file: KeptFile) => Promise<Uint8Array>, device?: string,
  ): Promise<string[]> {
    const root = this.folderOf(owner)
    if (root === undefined) return []
    const changed: string[] = []
    // Two places of a folder can hold the same bytes, which are stored once.
    await mapBounded([...new Map(files.map(file => [file.hash, file])).values()], COPY_CONCURRENCY, async (file) => {
      const folder = join(root, 'files', file.hash.slice(0, 2))
      const held = await stat(join(folder, file.hash)).then(entry => entry.size === file.size, () => false)
      if (held) return
      await mkdir(folder, { recursive: true })
      await replaceFile(join(folder, file.hash), await read(file))
      changed.push(`files/${file.hash.slice(0, 2)}/${file.hash}`)
    })
    const sorted = [...files].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
    const text = JSON.stringify({
      version: 1,
      ...device === undefined ? {} : { device },
      files: Object.fromEntries(sorted.map(file => [file.path, [file.hash, file.size]])),
    })
    const list = join(root, 'pages', `${key}.json`)
    if (await readFile(list, 'utf8').catch(() => undefined) === text) return changed
    await mkdir(join(root, 'pages'), { recursive: true })
    await replaceFile(list, text)
    return [...changed, `pages/${key}.json`]
  }

  /**
   * When a folder's copy last changed, on the clock of the device that kept it; file sync keeps files' own times.
   * @param owner - the account the folder belongs to.
   * @param key - the name {@link PageCopies.keyOf} answers for the folder.
   * @returns milliseconds since the epoch, or undefined when no copy is kept.
   */
  async keptAt(owner: string, key: string): Promise<number | undefined> {
    const root = this.folderOf(owner)
    return root === undefined ? undefined : stat(join(root, 'pages', `${key}.json`)).then(entry => entry.mtimeMs, () => undefined)
  }

  /**
   * The device that wrote a kept folder's list, which holds the folder.
   * @param owner - the account the folder belongs to.
   * @param key - the name {@link PageCopies.keyOf} answers for the folder.
   * @returns the account's id for that device, or undefined when no copy is kept or its writer named no device.
   */
  async holder(owner: string, key: string): Promise<string | undefined> {
    const root = this.folderOf(owner)
    if (root === undefined) return undefined
    try {
      const device = (JSON.parse(await readFile(join(root, 'pages', `${key}.json`), 'utf8')) as { device?: unknown } | null)?.device
      return typeof device === 'string' && device !== '' ? device : undefined
    } catch {
      // No list, or one a sync conflict left unreadable: no device is known to hold the folder.
      return undefined
    }
  }

  /**
   * Ask the device holding a folder to publish its site, in place of any request asked before.
   * @param owner - the account the folder belongs to.
   * @param key - the name {@link PageCopies.keyOf} answers for the folder.
   * @param asked - the request.
   * @returns the stored name, relative to the account's folder, for file sync to look at first.
   */
  async request(owner: string, key: string, asked: PublishRequest): Promise<string | undefined> {
    const root = this.folderOf(owner)
    if (root === undefined || !REQUEST_ID.test(asked.id)) return undefined
    await mkdir(join(root, 'requests'), { recursive: true })
    await replaceFile(join(root, 'requests', `${key}.json`), JSON.stringify({ version: 1, ...asked }))
    return `requests/${key}.json`
  }

  /**
   * Withdraw a folder's request, such as once it is answered or its asker stopped waiting; file sync carries the
   * removal to the account's other devices.
   * @param owner - the account the folder belongs to.
   * @param key - the name {@link PageCopies.keyOf} answers for the folder.
   * @param id - the request's identifier; a newer request of the folder stays.
   * @returns the removed name, relative to the account's folder, or undefined when nothing was removed.
   */
  async withdraw(owner: string, key: string, id: string): Promise<string | undefined> {
    const root = this.folderOf(owner)
    if (root === undefined) return undefined
    const path = join(root, 'requests', `${key}.json`)
    if (requestIn(await readFile(path, 'utf8').catch(() => ''))?.id !== id) return undefined
    await rm(path, { force: true })
    return `requests/${key}.json`
  }

  /**
   * Read the account's requests.
   * @param owner - the account.
   * @returns each request with the name of its folder from {@link PageCopies.keyOf}; a file that is not a request,
   * such as a copy file sync made of two devices' concurrent writes, is left out.
   */
  async requests(owner: string): Promise<Array<{ readonly key: string; readonly request: PublishRequest }>> {
    const root = this.folderOf(owner)
    if (root === undefined) return []
    const found: Array<{ key: string; request: PublishRequest }> = []
    for (const name of await readdir(join(root, 'requests')).catch(() => [])) {
      const key = /^([0-9a-f]{40})\.json$/.exec(name)?.[1]
      const request = key === undefined ? undefined : requestIn(await readFile(join(root, 'requests', name), 'utf8').catch(() => ''))
      if (key === undefined || request === undefined) continue
      if (PageCopies.keyOf(request.sessionId, request.folder) === key) found.push({ key, request })
    }
    return found
  }

  /**
   * Answer a folder's request, in place of any answer given before.
   * @param owner - the account the folder belongs to.
   * @param key - the name {@link PageCopies.keyOf} answers for the folder.
   * @param result - the answer.
   * @returns the stored name, relative to the account's folder, for file sync to look at first.
   */
  async answer(owner: string, key: string, result: PublishResult): Promise<string | undefined> {
    const root = this.folderOf(owner)
    if (root === undefined) return undefined
    await mkdir(join(root, 'results'), { recursive: true })
    await replaceFile(join(root, 'results', `${key}.json`), JSON.stringify({ version: 1, ...result }))
    return `results/${key}.json`
  }

  /**
   * Read a folder's latest answer.
   * @param owner - the account the folder belongs to.
   * @param key - the name {@link PageCopies.keyOf} answers for the folder.
   * @returns the answer, or undefined when none is stored or it is not one this version wrote.
   */
  async resultOf(owner: string, key: string): Promise<PublishResult | undefined> {
    const root = this.folderOf(owner)
    if (root === undefined) return undefined
    return resultIn(await readFile(join(root, 'results', `${key}.json`), 'utf8').catch(() => ''))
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
    await replaceFile(path, text)
  }

  /**
   * Remove what is kept of a page folder: its site as stored for the account's other devices, the list of its
   * files, and its publish request and answer. File sync carries the removal to those devices. The files' bytes
   * stay, since another folder's list may name the same bytes.
   * @param owner - the account the folder belongs to.
   * @param key - the name {@link PageCopies.keyOf} answers for the folder.
   */
  async forget(owner: string, key: string): Promise<void> {
    const root = this.folderOf(owner)
    if (root === undefined) return
    this.lists.delete(join(root, 'pages', `${key}.json`))
    for (const kind of ['sites', 'pages', 'requests', 'results']) await rm(join(root, kind, `${key}.json`), { force: true })
  }

  /**
   * Keep a page folder's copy under the name of the conversation its log moved to: its file list takes the new name,
   * and its site as stored for the account's other devices, publish request and answer go, since the site is stored
   * again under the new name. File sync carries both names' changes to those devices.
   * @param owner - the account the folder belongs to.
   * @param from - the name {@link PageCopies.keyOf} answered for the folder in the moved conversation.
   * @param to - the name it answers in the conversation the log moved to.
   * @returns the stored names that changed, relative to the account's folder, for file sync to look at first.
   */
  async move(owner: string, from: string, to: string): Promise<string[]> {
    const root = this.folderOf(owner)
    if (root === undefined) return []
    const listed = join(root, 'pages', `${from}.json`)
    this.lists.delete(listed)
    this.lists.delete(join(root, 'pages', `${to}.json`))
    const changed: string[] = []
    try {
      await rename(listed, join(root, 'pages', `${to}.json`))
      changed.push(`pages/${from}.json`, `pages/${to}.json`)
    } catch (error: unknown) {
      // A folder no device kept a copy of has no list to move.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    for (const kind of ['sites', 'requests', 'results']) {
      await rm(join(root, kind, `${from}.json`), { force: true })
      changed.push(`${kind}/${from}.json`)
    }
    return changed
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
    const keys = (await readdir(join(root, 'sites')).catch(() => []))
      .map(name => /^([0-9a-f]{40})\.json$/.exec(name)?.[1])
      .filter(key => key !== undefined)
    const read = new Map<string, AdoptedSite>()
    await mapBounded(keys, FILE_CONCURRENCY, async (key) => {
      const site = siteFileIn(await readFile(join(root, 'sites', `${key}.json`), 'utf8').catch(() => ''))
      if (site !== undefined && PageCopies.keyOf(site.sessionId, site.folder) === key) read.set(key, site)
    })
    // In the order of their names, whichever was read first.
    for (const key of keys) {
      const site = read.get(key)
      if (site !== undefined) found.set(key, site)
    }
    return found
  }

  /**
   * A value that changes whenever a site file of the account is stored or removed, read without reading the files.
   * @param owner - the account.
   * @returns the sites folder's modification time, or undefined while none is stored.
   */
  async sitesStamp(owner: string): Promise<number | undefined> {
    const root = this.folderOf(owner)
    return root === undefined ? undefined : stat(join(root, 'sites')).then(entry => entry.mtimeMs, () => undefined)
  }

  /** A folder's list as stored now, read again only when its file changed. */
  private async listOf(root: string, key: string): Promise<Listed | undefined> {
    const path = join(root, 'pages', `${key}.json`)
    const entry = await stat(path).catch(() => undefined)
    if (entry === undefined) {
      this.lists.delete(path)
      return undefined
    }
    // Every write replaces the file, so two writes within the clock's step still differ in their inode.
    const stamp = `${String(entry.ino)}:${String(entry.mtimeMs)}:${String(entry.size)}`
    const known = this.lists.get(path)
    if (known?.stamp === stamp) return known.listed
    const listed = listedIn(await readFile(path, 'utf8').catch(() => ''))
    this.lists.set(path, { stamp, listed })
    return listed
  }

  /**
   * Stat one file of a kept page folder without reading its bytes.
   * @param owner - the account the folder belongs to.
   * @param key - the name {@link PageCopies.keyOf} answers for the folder.
   * @param path - the file's place in the folder with `/` separators.
   * @returns the file's metadata, `directory` for a folder of the copy, or undefined for a place the copy does not
   * hold and for a file whose bytes have yet to arrive on this device.
   */
  async stat(owner: string, key: string, path: string): Promise<KeptFileInfo | 'directory' | undefined> {
    const found = await this.entryOf(owner, key, path)
    if (found === undefined || found === 'directory') return found
    const { stored, file } = found
    const entry = await stat(stored).catch(() => undefined)
    return entry === undefined || !entry.isFile() || entry.size !== file.size
      ? undefined
      : { path: stored, size: file.size, tag: file.hash }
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
    const found = await this.entryOf(owner, key, path)
    if (found === undefined || found === 'directory') return found
    const { stored, file } = found
    const bytes = await readFile(stored).catch(() => undefined)
    return bytes === undefined || bytes.byteLength !== file.size ? undefined : { bytes, tag: file.hash }
  }

  /**
   * Find one file of a kept page folder in the folder's listing.
   * @param owner - the account the folder belongs to.
   * @param key - the name {@link PageCopies.keyOf} answers for the folder.
   * @param path - the file's place in the folder with `/` separators.
   * @returns the file's listing entry and where its bytes are stored, `directory` for a folder of the copy, or
   * undefined for a place the copy does not hold.
   */
  private async entryOf(owner: string, key: string, path: string) {
    const root = this.folderOf(owner)
    const listed = root === undefined ? undefined : await this.listOf(root, key)
    if (root === undefined || listed === undefined) return undefined
    const file = listed.get(path)
    if (file !== undefined) return { stored: join(root, 'files', file.hash.slice(0, 2), file.hash), file }
    const inside = `${path}/`
    for (const place of listed.keys()) if (place.startsWith(inside)) return 'directory' as const
    return undefined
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
