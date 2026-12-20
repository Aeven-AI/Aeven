/**
 * The removable folders of an account's Aeven folder on a Host and the account's trash there. Removable are copies of
 * workspaces the Host no longer uses and folders named for old file versions, installed packages, and caches. Moving
 * one to the trash renames it into `<trash>/<entry id>/item` beside an `entry.json` record of where it came from; the
 * trash lies outside the Aeven folder, so file sync never carries it.
 * @module
 */

import { randomUUID } from 'node:crypto'
import { cp, lstat, mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, normalize, relative, sep } from 'node:path'
import { MANAGED_PROJECTS_FOLDER, MANAGED_TRANSFER_FOLDER } from '@aeven/workspace'
import type { Workspace, WorkspaceFileStatus } from '@aeven/workspace'

/** What a removable folder holds. */
export type StorageKind = 'versions' | 'packages' | 'copy'

/** A folder of the Aeven folder that can move to the trash. */
export interface StorageItem {
  /** The folder's path relative to the Aeven folder, with `/` separators; it names the folder in requests. */
  readonly id: string
  readonly kind: StorageKind
  /** Disk space the folder takes, in bytes. */
  readonly bytes: number
  /** For a copy, the title of the workspace it copies while the registry still lists it. */
  readonly title?: string
}

/** A folder in the trash. */
export interface TrashedItem {
  /** The trash entry's id; it names the entry in requests. */
  readonly id: string
  /** Where the folder came from, relative to the Aeven folder, with `/` separators. */
  readonly path: string
  readonly kind: StorageKind
  readonly bytes: number
  /** When the folder moved to the trash, in milliseconds since the epoch. */
  readonly trashedAt: number
}

/** The workspace registry reads the listing needs. */
export interface StorageRegistry {
  list(): readonly Workspace[]
  fileStatus(id: Workspace['id']): WorkspaceFileStatus | undefined
}

/** The directory names the listing offers, by kind. */
export interface StorageNames {
  /** Folders of old file versions, such as `.stversions`. */
  readonly versions: ReadonlySet<string>
  /** Folders of installed packages and caches, such as `.cache`. */
  readonly packages: ReadonlySet<string>
}

/** File states during which a Consumer writes into a workspace copy it may not have bound yet. */
const MOVING: ReadonlySet<WorkspaceFileStatus['state']> = new Set(['syncing', 'installing', 'preparing'])

/**
 * Folders whose contents belong to a package or a repository, so a folder of an offered name inside them is not the
 * agent's: the listing does not enter them.
 */
const NOT_ENTERED: ReadonlySet<string> = new Set(['node_modules', '.git', MANAGED_TRANSFER_FOLDER])

/** The record beside a trashed folder. */
const ENTRY_FILE = 'entry.json'
/** The trashed folder inside its entry. */
const ITEM = 'item'

/** Runs one file system read once fewer than a fixed number of reads are in flight. */
export type ReadSlots = <T>(read: () => Promise<T>) => Promise<T>

/**
 * Bound the file system reads of one listing, which sizes every folder it lists.
 * @param limit - most reads in flight; a positive integer.
 * @returns the slots the listing's reads run in.
 */
export function readSlots(limit: number): ReadSlots {
  let active = 0
  const waiting: Array<() => void> = []
  return async <T>(read: () => Promise<T>): Promise<T> => {
    while (active >= limit) await new Promise<void>((resolve) => { waiting.push(resolve) })
    active += 1
    try {
      return await read()
    } finally {
      active -= 1
      // The newest first: taking the oldest moves every other one, and no caller needs an order.
      waiting.pop()?.()
    }
  }
}

/** Entries of one directory sized at once, which bounds how many wait for a slot in a directory of any size. */
const SIZED_AT_ONCE = 256

/** Errors of a directory the walk cannot list, which it counts as holding nothing. */
const UNLISTED: ReadonlySet<unknown> = new Set(['ENOENT', 'EACCES', 'EPERM'])

/**
 * Read a directory's entries, or none when it does not exist or this Host's user cannot list it.
 * @param directory - the directory.
 * @returns its entries.
 */
async function entriesOf(directory: string): Promise<import('node:fs').Dirent[]> {
  try {
    return await readdir(directory, { withFileTypes: true })
  } catch (error: unknown) {
    // A directory never made, removed during the walk, or made private by a command in the account's jail, such as a
    // `mkdtemp` folder with mode 0700, holds nothing the listing can see; one such folder never fails the listing.
    if (UNLISTED.has((error as { code?: unknown } | null)?.code)) return []
    throw error
  }
}

/**
 * The disk space a file or folder takes, counting allocated blocks the way `du` does and never following a link.
 * @param path - the file or folder.
 * @param slots - the slots its reads run in, shared by every folder one listing sizes.
 * @returns its size in bytes.
 */
export async function diskBytes(path: string, slots: ReadSlots): Promise<number> {
  const stat = await slots(() => lstat(path)).catch(() => undefined)
  if (stat === undefined) return 0
  if (!stat.isDirectory()) return stat.blocks * 512
  const entries = await slots(() => entriesOf(path))
  let total = stat.blocks * 512
  for (let start = 0; start < entries.length; start += SIZED_AT_ONCE) {
    const sizes = await Promise.all(entries.slice(start, start + SIZED_AT_ONCE).map(entry => diskBytes(join(path, entry.name), slots)))
    for (const size of sizes) total += size
  }
  return total
}

/** A path relative to `root` with `/` separators. */
function idOf(root: string, path: string): string {
  return relative(root, path).split(sep).join('/')
}

/**
 * List the removable folders of an Aeven folder. A copy in `.aeven-projects` is removable when the registry no longer
 * lists its workspace, or when its workspace is bound to another directory and is not syncing; a copy of a listed
 * workspace bound nowhere is not, because a Consumer fills a placed copy before it binds it. A folder of an offered
 * name is removable wherever it lies outside a removable copy, package, repository, and transfer folder.
 * @param folder - the account's Aeven folder.
 * @param registry - the workspace registry.
 * @param names - the offered directory names.
 * @param slots - the slots the listing's reads run in.
 * @returns the removable folders with their sizes: the copies, then the other folders, each in path order.
 */
export async function listRemovable(
  folder: string, registry: StorageRegistry, names: StorageNames, slots: ReadSlots,
): Promise<StorageItem[]> {
  const copies = new Map<string, Workspace | undefined>()
  const parent = join(folder, MANAGED_PROJECTS_FOLDER)
  const workspaces = registry.list()
  for (const entry of await slots(() => entriesOf(parent))) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue
    const directory = join(parent, entry.name)
    const workspace = workspaces.find(candidate => entry.name === candidate.id
      || (entry.name.startsWith(`${candidate.id}-`) && /^\d+$/u.test(entry.name.slice(candidate.id.length + 1))))
    if (workspace !== undefined) {
      if (workspace.path === undefined || workspace.path === directory) continue
      const status = registry.fileStatus(workspace.id)
      if (status !== undefined && MOVING.has(status.state)) continue
    }
    copies.set(directory, workspace)
  }
  const found: Array<{ path: string; kind: Exclude<StorageKind, 'copy'> }> = []
  const walk = async (directory: string): Promise<void> => {
    const below: string[] = []
    for (const entry of await slots(() => entriesOf(directory))) {
      if (!entry.isDirectory()) continue
      const path = join(directory, entry.name)
      const kind = names.versions.has(entry.name) ? 'versions' : names.packages.has(entry.name) ? 'packages' : undefined
      if (kind !== undefined) found.push({ path, kind })
      else if (!NOT_ENTERED.has(entry.name) && !copies.has(path)) below.push(path)
    }
    await Promise.all(below.map(walk))
  }
  await walk(folder)
  const byPath = (a: { id: string }, b: { id: string }): number => a.id < b.id ? -1 : a.id > b.id ? 1 : 0
  const copyItems = await Promise.all([...copies].map(async ([directory, workspace]): Promise<StorageItem> => ({
    id: idOf(folder, directory),
    kind: 'copy',
    bytes: await diskBytes(directory, slots),
    ...workspace === undefined ? {} : { title: workspace.title },
  })))
  const others = await Promise.all(found.map(async ({ path, kind }): Promise<StorageItem> => ({
    id: idOf(folder, path), kind, bytes: await diskBytes(path, slots),
  })))
  return [...copyItems.sort(byPath), ...others.sort(byPath)]
}

/**
 * Move a folder into the trash: the record is written first, so a folder in the trash always has one.
 * @param folder - the account's Aeven folder.
 * @param trash - the account's trash directory.
 * @param item - a folder {@link listRemovable} just listed.
 * @param now - the current time, in milliseconds since the epoch.
 * @returns when the folder is in the trash.
 */
export async function moveToTrash(folder: string, trash: string, item: StorageItem, now: number): Promise<void> {
  const entry = join(trash, randomUUID())
  await mkdir(entry, { recursive: true, mode: 0o700 })
  const record: Omit<TrashedItem, 'id'> = { path: item.id, kind: item.kind, bytes: item.bytes, trashedAt: now }
  await writeFile(join(entry, ENTRY_FILE), `${JSON.stringify(record)}\n`)
  try {
    await move(join(folder, ...item.id.split('/')), join(entry, ITEM))
  } catch (error: unknown) {
    // Once the copy is whole, removing the folder may have taken part of it: the entry keeps the only whole copy.
    if (!(error instanceof SourceLeftError)) await rm(entry, { recursive: true, force: true })
    throw error
  }
}

/** A move whose copy is whole at its new path, while removing the folder at its old path failed part way. */
class SourceLeftError extends Error {
  /** @param cause - why removing the old folder failed. */
  constructor(cause: unknown) {
    super(`the folder was copied, but removing it from its old place failed: ${String(cause)}`, { cause })
  }
}

/**
 * Rename a folder, copying then removing it when the two places lie on different file systems. A Host whose account
 * folders are a separate file system with a quota per account takes this path both ways, so a folder in the trash no
 * longer counts toward the account's quota and a restored one counts again. A copy that fails, such as one the quota
 * refuses, is removed and the folder stays where it was. Once the copy is whole, a failure removing the folder throws
 * {@link SourceLeftError}, and the copy stays.
 * @param from - the folder.
 * @param to - its new path, which must not exist.
 * @returns when the folder is at its new path.
 */
async function move(from: string, to: string): Promise<void> {
  try {
    await rename(from, to)
  } catch (error: unknown) {
    if ((error as { code?: unknown } | null)?.code !== 'EXDEV') throw error
    try {
      await cp(from, to, { recursive: true, verbatimSymlinks: true, errorOnExist: true, force: false })
    } catch (copyError: unknown) {
      await rm(to, { recursive: true, force: true })
      throw copyError
    }
    await rm(from, { recursive: true, force: true }).catch((error: unknown) => { throw new SourceLeftError(error) })
  }
}

/**
 * Parse a trash entry's record, a file this module wrote that a later build reads back.
 * @param id - the entry id.
 * @param text - the record's text.
 * @returns the entry, or undefined for a record this build cannot read.
 */
function parseRecord(id: string, text: string): TrashedItem | undefined {
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch {
    // A record cut short by a crash names no folder; its entry stays until the trash empties.
    return undefined
  }
  if (typeof value !== 'object' || value === null) return undefined
  const { path, kind, bytes, trashedAt } = value as Record<string, unknown>
  if (typeof path !== 'string' || !relativeInside(path)) return undefined
  if (kind !== 'versions' && kind !== 'packages' && kind !== 'copy') return undefined
  if (typeof bytes !== 'number' || typeof trashedAt !== 'number') return undefined
  return { id, path, kind, bytes, trashedAt }
}

/** Whether a `/`-separated path stays inside the directory it is relative to. */
function relativeInside(path: string): boolean {
  if (path === '' || isAbsolute(path)) return false
  const normal = normalize(path.split('/').join(sep))
  return normal !== '..' && !normal.startsWith(`..${sep}`)
}

/** One name in the trash directory, and its entry when it is a directory whose record is readable and whose folder arrived. */
interface TrashDirectory {
  readonly name: string
  readonly item: TrashedItem | undefined
}

/**
 * Read every name in the account's trash once.
 * @param trash - the account's trash directory.
 * @param slots - the slots the reads run in.
 * @returns the names, each with its entry when it is complete.
 */
async function trashDirectories(trash: string, slots: ReadSlots): Promise<TrashDirectory[]> {
  return Promise.all((await slots(() => entriesOf(trash))).map(async (entry): Promise<TrashDirectory> => {
    const { name } = entry
    if (!entry.isDirectory()) return { name, item: undefined }
    const directory = join(trash, name)
    const text = await slots(() => readFile(join(directory, ENTRY_FILE), 'utf8')).catch(() => undefined)
    const item = text === undefined ? undefined : parseRecord(name, text)
    const arrived = item !== undefined && await slots(() => lstat(join(directory, ITEM))).then(() => true, () => false)
    return { name, item: arrived ? item : undefined }
  }))
}

/** Trash entries newest first. */
function newestFirst(items: TrashedItem[]): TrashedItem[] {
  return items.sort((a, b) => b.trashedAt - a.trashedAt)
}

/**
 * List the account's trash, newest first; an entry whose folder never arrived or whose record is unreadable is left
 * out.
 * @param trash - the account's trash directory.
 * @param slots - the slots the reads run in.
 * @returns the trashed folders.
 */
export async function listTrash(trash: string, slots: ReadSlots): Promise<TrashedItem[]> {
  return newestFirst((await trashDirectories(trash, slots)).flatMap(({ item }) => item === undefined ? [] : [item]))
}

/**
 * Move a trashed folder back to where it came from, or beside it with a number when that place is taken again.
 * @param folder - the account's Aeven folder.
 * @param trash - the account's trash directory.
 * @param item - an entry {@link listTrash} just listed.
 * @returns when the folder is back.
 */
export async function restoreFromTrash(folder: string, trash: string, item: TrashedItem): Promise<void> {
  const original = join(folder, ...item.path.split('/'))
  await mkdir(dirname(original), { recursive: true })
  let target = original
  for (let index = 2; await lstat(target).then(() => true, () => false); index += 1) target = `${original}-${String(index)}`
  await move(join(trash, item.id, ITEM), target)
  await rm(join(trash, item.id), { recursive: true, force: true })
}

/**
 * Delete a trash entry and the folder in it.
 * @param trash - the account's trash directory.
 * @param id - the entry id.
 * @returns when it is gone.
 */
export function deleteFromTrash(trash: string, id: string): Promise<void> {
  return rm(join(trash, id), { recursive: true, force: true })
}

/**
 * Delete the entries that have been in the trash for `keepMs` or longer; an entry this build cannot list goes once its
 * directory is that old.
 * @param trash - the account's trash directory.
 * @param now - the current time, in milliseconds since the epoch.
 * @param keepMs - how long an entry stays.
 * @param slots - the slots the reads run in.
 * @returns the entries that stay, newest first, as {@link listTrash} lists them.
 */
export async function sweepTrash(trash: string, now: number, keepMs: number, slots: ReadSlots): Promise<TrashedItem[]> {
  const kept: TrashedItem[] = []
  for (const { name, item } of await trashDirectories(trash, slots)) {
    const since = item?.trashedAt ?? (await slots(() => lstat(join(trash, name))).catch(() => undefined))?.mtimeMs
    if (since !== undefined && since + keepMs <= now) await rm(join(trash, name), { recursive: true, force: true })
    else if (item !== undefined) kept.push(item)
  }
  return newestFirst(kept)
}
