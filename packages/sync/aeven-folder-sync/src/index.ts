/**
 * The account's Aeven folder: the directory where Aeven keeps the files it makes for the user, such as decks, CVs,
 * films, and their previews, kept the same on every device of the account through file sync.
 *
 * Without `perAccount` the folder belongs to one account of this device: the first to attach records itself in the
 * folder's `.aeven-account` file, and the device's other accounts get no Aeven folder here, so one account's files
 * never travel with another's.
 *
 * Each device shares its Aeven folder under one folder id derived from the account, so the account's devices and its
 * encrypted file cloud copy all join the same folder without coordinating. Each device also publishes where its Aeven
 * folder lives in the account's `aeven-folder/paths` document, so a path one device wrote, such as an image a reply
 * shows, resolves to the same file on another device with {@link AevenFolder.localPath}. The model's runtime context
 * names the folder as the place for the files it makes for the user.
 *
 * A Host that serves an account's readers without workspace file sync, such as Aeven Cloud, sets `announcePeer`: it
 * then lists itself, marked hosted, in the account's `file-sync/peers` document and shares with the devices listed
 * there, so its copy of the folder serves the account's readers while every desktop is offline. It does so only while
 * it holds the account key: the relay holds it, or the user unlocked a passkey-protected account there.
 * @module @aeven/aeven-folder-sync
 */

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, sep } from 'node:path'
import { Service, type Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { Map as YMap, Transaction, YMapEvent } from 'yjs'
import { brandString } from '@aeven/brand'
import type {} from '@aeven/file-sync'
import type {} from '@aeven/host-account-data'
import type { FileSync, FileSyncFolderId, FileSyncPeerId } from '@aeven/file-sync'
import type { SyncDocument } from '@aeven/sync'
import type {} from '@aeven/sync'
import type {} from '@aeven/system-prompt'
import type {} from '@aeven/agent'
import type {} from '@aeven/working-directory'
import type {} from '@aeven/session-persistence'
import type {} from '@aeven/workspace'
import {
  deleteFromTrash, listRemovable, moveToTrash, readSlots, restoreFromTrash, sweepTrash,
  type ReadSlots, type StorageItem, type StorageNames, type StorageRegistry, type TrashedItem,
} from './storage.ts'

export type { StorageItem, StorageKind, TrashedItem } from './storage.ts'

/** The removable folders of an account's Aeven folder on this device and its trash. */
export interface AevenFolderStorage {
  /** Folders that can move to the trash. */
  readonly items: readonly StorageItem[]
  /** Folders in the trash, newest first. */
  readonly trash: readonly TrashedItem[]
  /** How long a folder stays in the trash before it is deleted, in milliseconds. */
  readonly keepMs: number
}

/** Where removable folders go and which folders are removable. */
export interface StorageConfig {
  /** Absolute directory holding each account's trash at `<trashPath>/<account>`, outside the Aeven folder. */
  trashPath: string
  /** Directory names of old file versions, removable wherever they lie in the folder, such as `.stversions`. */
  versionFolders: string[]
  /** Directory names of installed packages and caches, removable wherever they lie in the folder, such as `.cache`. */
  packageFolders: string[]
  /** Days a folder stays in the trash before it is deleted. */
  trashDays: number
  /** Interval between passes that delete expired trash entries of every account, in milliseconds. */
  sweepMs: number
  /** Most file system reads in flight while one operation lists and sizes an account's folders and trash. */
  readConcurrency: number
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** The account's Aeven folder on this device. */
    aevenFolder: AevenFolder
  }
}

/** The document mapping each device of the account to the absolute path of its Aeven folder. */
const PATHS = 'aeven-folder/paths'

/** The document mapping each device of the account to its file transport peer id. */
const PEERS = 'file-sync/peers'

/** One device's file transport identity as the peers document holds it. */
interface SyncedPeer {
  peer: string
  /** The device is a Host serving the account's readers, which listed itself while it held the account key. */
  hosted?: true
}

/** One day in milliseconds. */
const DAY_MS = 86_400_000

/** An account id usable as one directory name. */
const PLAIN_SEGMENT = /^[A-Za-z0-9_-]{1,128}$/u

/**
 * The offered directory names of a storage configuration, by kind.
 * @param config - the storage configuration.
 * @returns the names.
 */
function namesOf(config: StorageConfig): StorageNames {
  return { versions: new Set(config.versionFolders), packages: new Set(config.packageFolders) }
}

/** The file inside a shared Aeven folder naming the one account it belongs to. */
const OWNER_FILE = '.aeven-account'

/** One device's Aeven folder as the paths document holds it. */
interface SyncedPath {
  /** Absolute directory on that device, in that device's path syntax. */
  path: string
  /** That device's former folder of chats without a workspace, whose files were copied into the Aeven folder's `chats/`. */
  legacyChats?: string
}

/** Names inside the former chats folder that are tooling rather than work, and are not copied. */
const LEGACY_SKIPPED: ReadonlySet<string> = new Set(['node_modules', '.git', '.venv', 'venv', '__pycache__', '.cache', '.npm'])

/**
 * Where a desktop kept chats without a workspace before they moved into the Aeven folder's `chats/`: `.aeven/chats` in
 * its user folder, the default home of every earlier build. A path there resolves to the copy in this device's
 * `chats/` even before the writing device's published path arrives.
 */
const LEGACY_CHATS_PATH = /^(?:\/Users\/[^/]+|\/home\/[^/]+|[A-Za-z]:[\\/]Users[\\/][^\\/]+)[\\/]\.aeven[\\/]chats[\\/](.+)$/u

/**
 * Where a file of the Aeven folder's former `workspaces/<workspace id>/` is now, on the device that wrote it as on every other.
 * @param here - this device's Aeven folder.
 * @param segments - the file's path inside the folder.
 * @returns its place in `chats/`, or undefined for a file elsewhere, one still where it was, or one in neither place.
 */
function movedFromWorkspaces(here: string, segments: readonly string[]): string | undefined {
  if (segments[0] !== 'workspaces' || segments.length <= 2 || existsSync(join(here, ...segments))) return undefined
  const moved = join(here, 'chats', ...segments.slice(2))
  return existsSync(moved) ? moved : undefined
}

/** The file in the former chats folder marking that its contents were copied, so the copy runs once per device. */
const LEGACY_COPIED = '.copied-to-aeven-folder'

/** Plugin configuration. */
export interface Config {
  /** Absolute directory of the Aeven folder on this device, such as `~/Documents/Aeven` expanded. */
  path: string
  /**
   * Whether each account keeps its own folder at `<path>/<account>` (default false: `path` belongs to the first
   * account of this device that attaches, and the others get none). A Host serving several accounts sets true.
   */
  perAccount: boolean
  /**
   * Whether this device lists itself as a hosted peer in the account's `file-sync/peers` document and shares the
   * folder with the devices listed there (default false). For a Host serving the account's readers that runs no
   * workspace file sync, which otherwise owns that document.
   */
  announcePeer: boolean
  /**
   * Whether the model's runtime context names the folder as the place for the files it makes for the user (default
   * true). A Host whose sessions cannot write the folder sets false.
   */
  advertise: boolean
  /**
   * This device's former folder of chats without a workspace, used before such chats worked in the Aeven folder's
   * `chats/`. The entries the account's own Sessions name are copied there once, in the background, without
   * overwriting a file, except an entry a Session of another account on this device also names; the folder's own files
   * stay. Every device then finds a path into it at the same place in its own Aeven folder. Omitted, nothing is copied.
   */
  legacyChats?: string
  /** How long after the account's folder is first shared the copy of {@link legacyChats} starts, in milliseconds. */
  legacyCopyDelayMs: number
  /**
   * The account's removable folders and their trash, which {@link AevenFolder.storage} lists. Omitted, this device
   * offers no storage management: a desktop's folder is the user's own.
   */
  storage?: StorageConfig | undefined
}

/**
 * The folder id every device of an account shares its Aeven folder under: a UUID derived from the account, the form
 * the file cloud accepts.
 * @param owner - the account.
 * @returns the folder id.
 */
export function aevenFolderId(owner: string): FileSyncFolderId {
  const hex = createHash('sha256').update(`aeven-folder:${owner}`).digest('hex')
  const variant = ((Number.parseInt(hex[16] ?? '0', 16) & 0x3) | 0x8).toString(16)
  return brandString<FileSyncFolderId>(`${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`)
}

/**
 * The folders shared on their own that lie inside a directory, such as a workspace's copy; tooling folders hold none.
 * @param directory - the absolute directory.
 * @param folderAt - the shared folder containing a path, as file sync answers it.
 * @returns their ids.
 */
async function foldersInside(directory: string, folderAt: FileSync['folderAt']): Promise<FileSyncFolderId[]> {
  const found: FileSyncFolderId[] = []
  const pending = [directory]
  for (let current = pending.pop(); current !== undefined; current = pending.pop()) {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      if (!entry.isDirectory() || LEGACY_SKIPPED.has(entry.name)) continue
      const path = join(current, entry.name)
      const place = folderAt(path)
      if (place?.relative === '') found.push(place.id)
      pending.push(path)
    }
  }
  return found
}

/** The account's Aeven folder on this device, shared through file sync while it runs. */
export class AevenFolder extends Service {
  /** Deployment configuration; see {@link Config}. */
  static Config: z<Partial<Config>, Config> = z.object({
    path: z.string().required(),
    perAccount: z.boolean().default(false),
    announcePeer: z.boolean().default(false),
    advertise: z.boolean().default(true),
    legacyChats: z.string(),
    legacyCopyDelayMs: z.natural().default(120_000),
    storage: z.union([z.object({
      trashPath: z.string().required(),
      versionFolders: z.array(z.string()).default([]),
      packageFolders: z.array(z.string()).default([]),
      trashDays: z.natural().min(1).default(30),
      sweepMs: z.natural().min(60_000).default(21_600_000),
      readConcurrency: z.natural().min(1).default(16),
    }), z.const(undefined)]),
  })

  private readonly documents = new Map<string, Promise<SyncDocument | undefined>>()
  private readonly peerDocuments = new Map<string, Promise<SyncDocument | undefined>>()
  /** Each account's answer from {@link folderNow}, including undefined for an account another one shut out. */
  private readonly claimed = new Map<string, string | undefined>()
  /** Each account's folder once {@link folderOf} settled, for the synchronous runtime context. */
  private readonly settled = new Map<string, string>()
  /** Accounts whose folder the running file sync took; the others are shared on their next status change. */
  private readonly shared = new Set<string>()
  /** Purged accounts whose data here was erased, which get no folder again. */
  private readonly erased = new Set<string>()
  /** Each account's last pending storage operation, which the next one waits for. */
  private readonly storageQueue = new Map<string, Promise<void>>()

  /**
   * @param ctx - Host context; `sync` and `fileSync` are read optionally.
   * @param config - validated configuration.
   */
  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'aevenFolder')
    if (!isAbsolute(config.path)) throw new Error(`aeven-folder-sync: path must be absolute: ${config.path}`)
    const storage = config.storage
    if (storage !== undefined) {
      if (!isAbsolute(storage.trashPath)) throw new Error(`aeven-folder-sync: storage.trashPath must be absolute: ${storage.trashPath}`)
      ctx.effect(() => {
        void this.sweepAll(storage)
        const timer = setInterval(() => { void this.sweepAll(storage) }, storage.sweepMs)
        timer.unref()
        return () => { clearInterval(timer) }
      })
    }
    ctx.on('sync/status', (owner) => { void this.follow(owner) })
    if (config.announcePeer) ctx.on('sync/devices', (owner) => { this.refreshPeers(owner).catch(this.warn) })
    // File sync may start after the account's sync did, and a restarted one holds neither folders nor peers.
    ctx.inject(['fileSync'], () => {
      this.shared.clear()
      for (const owner of this.documents.keys()) void this.follow(owner).then(() => this.refreshPeers(owner)).catch(this.warn)
    })
    ctx.on('sync/reset', (owner) => { void this.reset(owner) })
    // A session with no folder of its own works in a folder inside this one, so the files it makes reach every device.
    ctx.on('working-directory/account-folder', (owner) => {
      try {
        return this.folderNow(owner)
      } catch (error: unknown) {
        this.warn(error)
        return undefined
      }
    })
    ctx.effect(() => async () => {
      for (const opening of [...this.documents.values(), ...this.peerDocuments.values()]) (await opening)?.close()
      this.documents.clear()
      this.peerDocuments.clear()
    }, 'aeven-folder-sync: synced documents')
    // The files Aeven made for the account are part of its data export, and go when a purged account is erased.
    ctx.inject(['accountData'], (scoped) => {
      scoped.effect(() => scoped.accountData.register({
        name: 'Aeven folder',
        export: async (owner, out) => {
          const folder = await this.ownedFolder(owner)
          if (folder !== undefined) await out.directory('Aeven folder', folder, rel => rel === OWNER_FILE || rel.startsWith('.st'))
        },
        erase: owner => this.erase(owner),
      }), 'aeven-folder-sync: account data')
    })
    if (config.advertise) ctx.inject(['systemPrompt'], (scoped) => {
      scoped.systemPrompt.context({
        name: 'aeven-folder',
        order: scoped.systemPrompt.getContextOrder('AEVEN_FOLDER'),
        text: (context) => {
          const owner = context.agent?.session.header.owner
          const folder = owner === undefined ? undefined : this.settled.get(owner)
          if (folder === undefined) return ''
          const path = JSON.stringify(folder)
          return `Aeven folder: ${path}. Every device of their account and Aeven Web receive what it holds. Save the files you make for the user in the session workspace, one folder per piece of work, unless they name another place.`
        },
      })
    })
  }

  /**
   * Delete a purged account's folder here, and only here: file sync stops before any file goes, so no deletion reaches
   * the person's other devices. The folder is then free for the device's other accounts.
   * @param owner - the purged account.
   * @throws when file sync keeps the folder, whose files then stay.
   */
  private async erase(owner: string): Promise<void> {
    this.erased.add(owner)
    await this.reset(owner)
    const folder = await this.ownedFolder(owner)
    if (folder === undefined) return
    const fileSync = this.ctx.get('fileSync')
    if (fileSync !== undefined) {
      await fileSync.unshare(aevenFolderId(owner))
      for (const id of await foldersInside(folder, path => fileSync.folderAt(path))) await fileSync.unshare(id)
    }
    // The owner file goes last, so a folder that still holds the account's files is never another account's to claim.
    const names = (await readdir(folder)).filter(name => name !== OWNER_FILE)
    for (const name of [...names, OWNER_FILE]) await rm(join(folder, name), { recursive: true, force: true })
    this.claimed.clear()
    this.settled.delete(owner)
    this.shared.delete(owner)
    for (const other of this.documents.keys()) void this.follow(other)
  }

  /**
   * The Aeven folder of an account on this device. Without `perAccount`, the first account to ask claims `path`.
   * @param owner - the account.
   * @returns its absolute directory, or undefined when another account of this device owns the folder.
   */
  folderOf(owner: string): Promise<string | undefined> {
    try {
      return Promise.resolve(this.folderNow(owner))
    } catch (error: unknown) {
      return Promise.reject(error instanceof Error ? error : new Error(String(error)))
    }
  }

  /**
   * {@link folderOf}, answered synchronously for directory resolution.
   * @param owner - the account.
   * @returns its absolute directory, or undefined when another account of this device owns the folder or the account
   * was erased.
   * @throws when the folder or its owner file cannot be created or read.
   */
  private folderNow(owner: string): string | undefined {
    if (this.erased.has(owner)) return undefined
    if (this.claimed.has(owner)) return this.claimed.get(owner)
    const folder = this.config.perAccount ? join(this.config.path, owner) : this.claim(owner)
    this.claimed.set(owner, folder)
    if (folder !== undefined) this.settled.set(owner, folder)
    return folder
  }

  /**
   * The account's Aeven folder on this device when it already has one, without claiming an unowned folder.
   * @param owner - the account.
   * @returns its absolute directory, or undefined when the account has none here.
   */
  private async ownedFolder(owner: string): Promise<string | undefined> {
    if (this.config.perAccount) {
      const folder = join(this.config.path, owner)
      return (await readdir(folder).then(() => true, () => false)) ? folder : undefined
    }
    const named = await readFile(join(this.config.path, OWNER_FILE), 'utf8').catch(() => undefined)
    return named?.trim() === owner ? this.config.path : undefined
  }

  /** Record `owner` as the folder's account unless another already is; the exclusive create settles a race. */
  private claim(owner: string): string | undefined {
    const file = join(this.config.path, OWNER_FILE)
    mkdirSync(this.config.path, { recursive: true })
    try {
      writeFileSync(file, `${owner}\n`, { flag: 'wx' })
    } catch (error: unknown) {
      // An existing file names the account that claimed the folder first.
      if ((error as { code?: unknown } | null)?.code !== 'EEXIST') throw error
    }
    return readFileSync(file, 'utf8').trim() === owner ? this.config.path : undefined
  }

  /** Whether this device manages the account's storage: its configuration names a trash. */
  get storageOffered(): boolean {
    return this.config.storage !== undefined
  }

  /**
   * List the account's removable folders and its trash here, after deleting trash entries that have expired.
   * @param owner - the account.
   * @returns the folders and the trash; both empty when the account has no folder here.
   * @throws when this device manages no storage.
   */
  storage(owner: string): Promise<AevenFolderStorage> {
    return this.inStorage(owner, async ({ folder, trash, config }) => {
      const slots = readSlots(config.readConcurrency)
      const keepMs = config.trashDays * DAY_MS
      const trashed = await sweepTrash(trash, Date.now(), keepMs, slots)
      return { items: folder === undefined ? [] : await this.removable(folder, config, slots), trash: trashed, keepMs }
    })
  }

  /**
   * Move removable folders to the account's trash. An id that no longer names a removable folder is skipped.
   * @param owner - the account.
   * @param ids - folders as {@link storage} lists them.
   * @returns the storage after the move.
   */
  trashFolders(owner: string, ids: readonly string[]): Promise<AevenFolderStorage> {
    return this.inStorage(owner, async ({ folder, trash, config }) => {
      const slots = readSlots(config.readConcurrency)
      const keepMs = config.trashDays * DAY_MS
      const wanted = new Set(ids)
      const now = Date.now()
      // Ids come from a reader, so only folders the listing names right now move; no removable folder holds another.
      const listed = folder === undefined ? [] : await this.removable(folder, config, slots)
      for (const item of listed) if (folder !== undefined && wanted.has(item.id)) await moveToTrash(folder, trash, item, now)
      const items = listed.filter(item => !wanted.has(item.id))
      return { items, trash: await sweepTrash(trash, now, keepMs, slots), keepMs }
    })
  }

  /**
   * Move trashed folders back to where they came from, numbered when that place is taken again.
   * @param owner - the account.
   * @param ids - trash entries as {@link storage} lists them; an unknown id is skipped.
   * @returns the storage after the restore.
   */
  restoreTrashed(owner: string, ids: readonly string[]): Promise<AevenFolderStorage> {
    return this.inStorage(owner, async ({ folder, trash, config }) => {
      const slots = readSlots(config.readConcurrency)
      const keepMs = config.trashDays * DAY_MS
      const wanted = new Set(ids)
      const trashed = await sweepTrash(trash, Date.now(), keepMs, slots)
      if (folder === undefined) return { items: [], trash: trashed, keepMs }
      for (const item of trashed) if (wanted.has(item.id)) await restoreFromTrash(folder, trash, item)
      const items = await this.removable(folder, config, slots)
      return { items, trash: trashed.filter(item => !wanted.has(item.id)), keepMs }
    })
  }

  /**
   * Delete trashed folders for good; with no ids, empty the account's trash.
   * @param owner - the account.
   * @param ids - trash entries as {@link storage} lists them, or undefined for every entry.
   * @returns the storage after the deletion.
   */
  deleteTrashed(owner: string, ids: readonly string[] | undefined): Promise<AevenFolderStorage> {
    return this.inStorage(owner, async ({ folder, trash, config }) => {
      const slots = readSlots(config.readConcurrency)
      const keepMs = config.trashDays * DAY_MS
      const gone = (id: string): boolean => ids === undefined || ids.includes(id)
      const trashed = await sweepTrash(trash, Date.now(), keepMs, slots)
      for (const item of trashed) if (gone(item.id)) await deleteFromTrash(trash, item.id)
      const items = folder === undefined ? [] : await this.removable(folder, config, slots)
      return { items, trash: trashed.filter(item => !gone(item.id)), keepMs }
    })
  }

  /** The removable folders of an account's folder, read in the operation's slots. */
  private removable(folder: string, config: StorageConfig, slots: ReadSlots): Promise<StorageItem[]> {
    return listRemovable(folder, this.registry(), namesOf(config), slots)
  }

  /**
   * Run one storage operation of an account after the account's earlier ones settle.
   * @param owner - the account.
   * @param run - the operation, given the account's folder here, its trash directory, and the storage configuration.
   * @returns the operation's result.
   * @throws when this device manages no storage.
   */
  private inStorage<T>(
    owner: string,
    run: (place: { folder: string | undefined; trash: string; config: StorageConfig }) => Promise<T>,
  ): Promise<T> {
    const config = this.config.storage
    if (config === undefined) return Promise.reject(new Error('aeven-folder-sync: this device manages no storage'))
    if (!PLAIN_SEGMENT.test(owner)) return Promise.reject(new Error(`aeven-folder-sync: no storage for account '${owner}'`))
    const previous = this.storageQueue.get(owner) ?? Promise.resolve()
    const next = previous.then(async () => run({ folder: await this.ownedFolder(owner), trash: join(config.trashPath, owner), config }))
    const settled = next.then(() => undefined, () => undefined)
    this.storageQueue.set(owner, settled)
    void settled.then(() => { if (this.storageQueue.get(owner) === settled) this.storageQueue.delete(owner) })
    return next
  }

  /** The workspace registry, or an empty one where none runs, for which every copy in `.aeven-projects` is unused. */
  private registry(): StorageRegistry {
    return this.ctx.get('workspaceRegistry') ?? { list: () => [], fileStatus: () => undefined }
  }

  /** Delete the expired trash entries of every account here. */
  private async sweepAll(config: StorageConfig): Promise<void> {
    const owners = await readdir(config.trashPath).catch(() => [])
    for (const owner of owners) {
      if (!PLAIN_SEGMENT.test(owner)) continue
      const keepMs = config.trashDays * DAY_MS
      await this.inStorage(owner, ({ trash }) => sweepTrash(trash, Date.now(), keepMs, readSlots(config.readConcurrency))).catch(this.warn)
    }
  }

  /**
   * Where a file inside the account's Aeven folder on any of its devices lives on this device.
   * @param owner - the account.
   * @param path - an absolute path as a device of the account wrote it.
   * @returns the same file's absolute path here, or undefined for a path inside no device's Aeven folder. A file a
   * folderless workspace's chat wrote under `workspaces/<workspace id>/`, the layout before such chats moved to
   * `chats/`, is answered at its place in `chats/` when only that copy is here.
   */
  async localPath(owner: string, path: string): Promise<string | undefined> {
    const here = await this.folderOf(owner)
    if (here === undefined) return undefined
    const inside = (root: string): string | undefined => {
      const normalized = root.replace(/[/\\]+$/, '')
      for (const separator of ['/', '\\']) {
        if (path.startsWith(`${normalized}${separator}`)) return path.slice(normalized.length + 1)
      }
      return undefined
    }
    const own = relative(here, path)
    if (own !== '' && !own.startsWith('..') && !isAbsolute(own)) return movedFromWorkspaces(here, own.split(sep)) ?? path
    const legacyMatch = LEGACY_CHATS_PATH.exec(path)?.[1]
    if (legacyMatch !== undefined) {
      const segments = legacyMatch.split(/[/\\]/)
      if (segments.includes('..')) return undefined
      const copied = join(here, 'chats', ...segments)
      if (existsSync(copied)) return copied
    }
    const document = await this.attach(owner)
    if (document === undefined) return undefined
    for (const entry of document.doc.getMap<SyncedPath>(PATHS).values()) {
      // A file a device wrote in its former chats folder is at the same place in the Aeven folder's `chats/`.
      const legacy = entry.legacyChats === undefined ? undefined : inside(entry.legacyChats)
      if (legacy !== undefined && legacy !== '') {
        const segments = legacy.split(/[/\\]/)
        if (segments.includes('..')) return undefined
        return join(here, 'chats', ...segments)
      }
      const rest = inside(entry.path)
      if (rest === undefined || rest === '') continue
      const segments = rest.split(/[/\\]/)
      if (segments.includes('..')) return undefined
      return movedFromWorkspaces(here, segments) ?? join(here, ...segments)
    }
    return undefined
  }

  /** Attach an account whose sync status changed, share its folder when file sync has not taken it yet, and announce. */
  private async follow(owner: string): Promise<void> {
    const attached = this.documents.has(owner)
    const handle = await this.attach(owner)
    const device = this.ctx.get('sync')?.status(owner).device
    if (attached && handle !== undefined && device !== undefined && !this.shared.has(owner)) {
      await this.publishPath(owner, device, handle).catch(this.warn)
    }
    if (this.config.announcePeer) await this.announce(owner)
  }

  /** Open the account's paths document, publish this device's folder, and share the folder through file sync. */
  private attach(owner: string): Promise<SyncDocument | undefined> {
    const existing = this.documents.get(owner)
    if (existing !== undefined) return existing
    const sync = this.ctx.get('sync')
    const status = sync?.status(owner)
    const device = status?.device
    if (sync === undefined || status === undefined || device === undefined || status.state === 'disabled' || status.state === 'starting') {
      return Promise.resolve(undefined)
    }
    const opening: Promise<SyncDocument | undefined> = sync.openDocument(owner, PATHS)
      .then(async (handle) => {
        try {
          await this.publishPath(owner, device, handle)
          return handle
        } catch (error) {
          handle.close()
          throw error
        }
      })
      .catch((error: unknown) => {
        // A failure anywhere in the opening leaves nothing cached, so the account's next status change tries again.
        if (this.documents.get(owner) === opening) this.documents.delete(owner)
        this.ctx.logger('aeven-folder-sync').warn(`opening the synced Aeven folder paths failed: ${String(error)}`)
        return undefined
      })
    this.documents.set(owner, opening)
    return opening
  }

  /**
   * Publish this device's folder in the account's paths document and share the folder.
   * @param owner - the account.
   * @param device - this device's id in the account.
   * @param handle - the open paths document.
   */
  private async publishPath(owner: string, device: string, handle: SyncDocument): Promise<void> {
    const path = await this.folderOf(owner)
    const map: YMap<SyncedPath> = handle.doc.getMap<SyncedPath>(PATHS)
    if (path === undefined) {
      // Another account of this device owns the folder; this account's other devices map no path to it.
      if (map.has(device)) map.delete(device)
      return
    }
    const legacyChats = this.config.legacyChats !== undefined && existsSync(this.config.legacyChats) ? this.config.legacyChats : undefined
    const published = map.get(device)
    if (published?.path !== path || published.legacyChats !== legacyChats) {
      map.set(device, legacyChats === undefined ? { path } : { path, legacyChats })
    }
    await this.share(owner, path)
    if (legacyChats !== undefined) this.copyLegacySoon(owner, legacyChats, path)
  }

  /** The pending or running copy of the former chats folder, so it starts once per run. */
  private legacyCopy: ReturnType<typeof setTimeout> | Promise<void> | undefined

  /**
   * Copy the former chats folder into the Aeven folder's `chats/` once, after {@link Config.legacyCopyDelayMs}, so a
   * starting Host serves its readers first.
   * @param owner - the account that owns the Aeven folder here.
   * @param legacy - the former chats folder.
   * @param folder - the account's Aeven folder.
   */
  private copyLegacySoon(owner: string, legacy: string, folder: string): void {
    if (this.legacyCopy !== undefined || existsSync(join(legacy, LEGACY_COPIED))) return
    const timer = setTimeout(() => {
      this.legacyCopy = this.copyLegacy(owner, legacy, folder).catch((error: unknown) => {
        // A failed copy is tried again on the next start; files already copied are skipped then.
        this.ctx.logger('aeven-folder-sync').warn(`copying ${legacy} into the Aeven folder failed: ${String(error)}`)
      })
    }, this.config.legacyCopyDelayMs)
    this.legacyCopy = timer
    this.ctx.effect(() => () => { clearTimeout(timer) }, 'aeven-folder-sync: legacy chats copy')
  }

  /**
   * Copy the entries of the former chats folder that the account's own chats name into the Aeven folder's `chats/`,
   * one at a time, never replacing a file and leaving out tooling folders, then mark the folder copied. An entry is a
   * top-level file or folder; a chat names it by a path inside it. An entry a chat of another account on this device
   * also names is left out, and so is one no chat of the account names, so one account's files never reach another's
   * devices. The originals stay.
   */
  private async copyLegacy(owner: string, legacy: string, folder: string): Promise<void> {
    const persistence = this.ctx.get('sessionPersistence')
    if (persistence === undefined) return
    const copyable = (name: string): boolean => name !== LEGACY_COPIED && !LEGACY_SKIPPED.has(name)
    const filled = (await readdir(legacy)).some(copyable)
    const prefix = `${legacy.replace(/[/\\]+$/u, '')}${sep}`
    const named = new Map<string, boolean>()
    // Reading every chat is only worth it while there is an entry one of them could name.
    for (const snapshot of filled ? await persistence.listSnapshots() : []) {
      const { events } = await persistence.inspect(snapshot.header.id)
      const text = JSON.stringify(events)
      const ours = snapshot.header.owner === owner
      for (let at = text.indexOf(prefix); at >= 0; at = text.indexOf(prefix, at + prefix.length)) {
        // An entry's name ends where a path written in prose or JSON ends; one whose name holds such a character is
        // not recognised, and so stays.
        const entry = /^[^"\\/\s`'(),;]+/u.exec(text.slice(at + prefix.length))?.[0]
        // An entry another account's chat names is never copied, whoever else names it.
        if (entry !== undefined) named.set(entry, ours && named.get(entry) !== false ? true : false)
      }
      await new Promise(resolve => setImmediate(resolve))
    }
    const target = join(folder, 'chats')
    await mkdir(target, { recursive: true })
    let copied = 0
    for (const name of await readdir(legacy)) {
      if (!copyable(name) || named.get(name) !== true) continue
      await cp(join(legacy, name), join(target, name), {
        recursive: true,
        force: false,
        errorOnExist: false,
        filter: source => !LEGACY_SKIPPED.has(basename(source)),
      })
      copied += 1
    }
    await writeFile(join(legacy, LEGACY_COPIED), `${new Date().toISOString()}\n`)
    this.ctx.logger('aeven-folder-sync').info(`copied ${String(copied)} entries of ${legacy} into ${target}`)
  }

  /** List this device as the account's hosted peer and share with the account's listed devices, while it holds the key. */
  private async announce(owner: string): Promise<void> {
    const sync = this.ctx.get('sync')
    const fileSync = this.ctx.get('fileSync')
    const status = sync?.status(owner)
    const device = status?.device
    const keyHeld = status?.protection !== undefined && !status.protection.locked
    if (sync === undefined || fileSync === undefined || device === undefined || !keyHeld) return
    if (this.peerDocuments.has(owner)) return
    const opening: Promise<SyncDocument | undefined> = sync.openDocument(owner, PEERS).then(async (handle) => {
      try {
        return await this.listPeers(owner, device, handle)
      } catch (error) {
        handle.close()
        throw error
      }
    }).catch((error: unknown) => {
      // A failure anywhere in the opening, such as reading the peer id, leaves nothing cached, so the next status tries again.
      if (this.peerDocuments.get(owner) === opening) this.peerDocuments.delete(owner)
      this.warn(error)
      return undefined
    })
    this.peerDocuments.set(owner, opening)
    await opening
  }

  /**
   * List this device as the account's hosted peer in the open peers document and share with the account's devices.
   * @param owner - the account.
   * @param device - this device's id in the account.
   * @param handle - the open peers document.
   * @returns the handle.
   */
  private async listPeers(owner: string, device: string, handle: SyncDocument): Promise<SyncDocument> {
    const fileSync = this.ctx.get('fileSync')
    if (fileSync === undefined) throw new Error('file sync stopped')
    const map: YMap<SyncedPeer> = handle.doc.getMap<SyncedPeer>('peers')
    const peer = await fileSync.peerId()
    if (map.get(device)?.peer !== peer || map.get(device)?.hosted !== true) map.set(device, { peer, hosted: true })
    const observer = (_event: YMapEvent<SyncedPeer>, transaction: Transaction): void => {
      if (!transaction.local) this.setPeers(owner, device, handle).catch(this.warn)
    }
    map.observe(observer)
    try {
      await this.setPeers(owner, device, handle)
    } catch (error) {
      map.unobserve(observer)
      throw error
    }
    return handle
  }

  /** Share an announced account's folder with the devices it lists now: a removed one stops, a joined one starts. */
  private async refreshPeers(owner: string): Promise<void> {
    const handle = await this.peerDocuments.get(owner)
    const device = this.ctx.get('sync')?.status(owner).device
    if (handle !== undefined && device !== undefined) await this.setPeers(owner, device, handle)
  }

  /** Give file sync the peers of the account's listed devices, without this one and other hosted ones. */
  private async setPeers(owner: string, device: string, handle: SyncDocument): Promise<void> {
    const sync = this.ctx.get('sync')
    const fileSync = this.ctx.get('fileSync')
    if (sync === undefined || fileSync === undefined) throw new Error('sync or file sync stopped')
    const listed = new Set((await sync.devices(owner)).map(entry => String(entry.id)))
    const peers = [...handle.doc.getMap<SyncedPeer>('peers').entries()]
      .filter(([id, entry]) => id !== device && listed.has(id) && entry.hosted !== true)
      .map(([, entry]) => brandString<FileSyncPeerId>(entry.peer))
    await fileSync.setPeers(owner, peers)
  }

  private readonly warn = (error: unknown): void => {
    this.ctx.logger('aeven-folder-sync').warn(`aeven-folder-sync: ${String(error)}`)
  }

  /**
   * Share the account's Aeven folder with its other devices and its file cloud copy, when file sync runs; a failure is
   * tried again on the account's next status change.
   */
  private async share(owner: string, path: string): Promise<void> {
    const fileSync = this.ctx.get('fileSync')
    if (fileSync === undefined) return
    try {
      await fileSync.share({ id: aevenFolderId(owner), owner, path })
      this.shared.add(owner)
    } catch (error: unknown) {
      this.ctx.logger('aeven-folder-sync').warn(`sharing the Aeven folder failed: ${String(error)}`)
    }
  }

  private async reset(owner: string): Promise<void> {
    const openings = [this.documents.get(owner), this.peerDocuments.get(owner)]
    this.documents.delete(owner)
    this.peerDocuments.delete(owner)
    for (const opening of openings) (await opening)?.close()
  }
}

export default AevenFolder
