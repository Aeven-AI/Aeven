/**
 * Service Definition for file sync (`ctx.fileSync`): a folder on this device is kept the same as the folder with the
 * same id on the account's other devices, peer to peer. Consumers decide which folders travel and where they live;
 * the provider owns the transport, its process, and how changes reach the peers it is given.
 * @module @aeven/file-sync
 */
import { Context, Service } from '@deepseek-ai/cordis'
import type { Branded } from '@aeven/brand'

/** One device's identity on the file transport, distinct from its account sync device id. */
export type FileSyncPeerId = Branded<'FileSyncPeerId'>

/** One synchronized folder's id, the same on every device that holds the folder; random, never a path or title. */
export type FileSyncFolderId = Branded<'FileSyncFolderId'>

/** One file two devices changed differently: the version kept under its name and the copy the transport set aside. */
export interface FileSyncConflict {
  /** `/`-separated path of the file, relative to the folder. */
  path: string
  /** `/`-separated path of the other version's copy, relative to the folder. */
  copy: string
}

/** The name of a conflict copy: `<name>.sync-conflict-<date>-<time>-<device><ext>`. */
const CONFLICT_COPY = /^(?<dir>(?:.*\/)?)(?<stem>[^/]*?)\.sync-conflict-\d{8}-\d{6}-[A-Z0-9]{7}(?<ext>(?:\.[^./]*)?)$/u

/**
 * The file a conflict copy stands beside: {@link FileSyncConflict.copy} names such a copy. A reader of a folder's
 * files, such as a publish or a search, leaves copies out with it, since a copy is another device's version of a file.
 * @param path - a `/`-separated path, or a file's name alone.
 * @returns the path of the file itself, or undefined for a path that names no conflict copy.
 */
export function conflictOriginal(path: string): string | undefined {
  const match = CONFLICT_COPY.exec(path)
  if (match?.groups === undefined) return undefined
  return `${match.groups.dir ?? ''}${match.groups.stem ?? ''}${match.groups.ext ?? ''}`
}

/** A folder this device shares with its account's other devices. */
export interface FileSyncFolder {
  /** The folder's id on every device. */
  id: FileSyncFolderId
  /** The account whose peers the folder is shared with. */
  owner: string
  /** Absolute directory on this device; created when absent. */
  path: string
  /**
   * The only peers of the account the folder travels to, such as the one device a transfer is for; absent shares it
   * with every peer {@link FileSync.setPeers} lists for the account. A listed peer the account does not list is ignored.
   */
  peers?: readonly FileSyncPeerId[]
  /**
   * The folder holds only files a Host makes again from other data, such as pictures of documents. When two devices
   * change one of its files differently the newer change stays, and no conflict copy of the other is kept; copies
   * an earlier version left in the folder are removed. Absent, a conflict keeps both versions.
   */
  derived?: boolean
  /**
   * The folder carries files a Host chose one by one, such as the work of a repository, so every file in it travels.
   * Every device sharing it sets this. Absent, files the user's ignore patterns name stay behind.
   */
  exact?: boolean
}

/** Where one shared folder stands on this device. */
export type FileSyncFolderState =
  /** Reading the folder to find changes. */
  | 'scanning'
  /** Receiving changes from peers. */
  | 'syncing'
  /** Holds every file the account's devices agree on. */
  | 'idle'
  /** The folder cannot sync, for example because its directory is gone; see {@link FileSyncFolderStatus.error}. */
  | 'error'

/** One shared folder's state and the size of what the account's devices hold in it. */
export interface FileSyncFolderStatus {
  /** Current state. */
  state: FileSyncFolderState
  /** Bytes and files in the folder as the account's devices agree on it. */
  globalBytes: number
  globalFiles: number
  /** Bytes and files this device still has to receive. */
  needBytes: number
  needFiles: number
  /**
   * Files this device cannot store, such as names its filesystem rejects; they stay counted in
   * {@link FileSyncFolderStatus.needFiles} because the peers still hold them.
   */
  failedFiles: number
  /** Why the folder cannot sync; present only in `error`. */
  error?: string
}

/**
 * Whether a shared folder holds everything the peers it has heard from hold, beyond files this device cannot store.
 * Before a device reaches a peer it agrees with itself on what it has, so a folder that another device announced needs
 * a second sign that its content arrived, such as a file count or a file of the announced size.
 * @param status - the folder's status, or undefined before the transport reported it.
 * @returns whether no announced change is missing here.
 */
export function folderSettled(status: FileSyncFolderStatus | undefined): status is FileSyncFolderStatus {
  return status?.state === 'idle' && missingFiles(status) === 0
}

/**
 * How many files this device still has to receive, without those it cannot store, which stay counted as needed.
 * @param status - the folder's status, or undefined before the transport reported it.
 * @returns the number of files.
 */
export function missingFiles(status: FileSyncFolderStatus | undefined): number {
  return status === undefined ? 0 : Math.max(0, status.needFiles - status.failedFiles)
}

/** Where an absolute path lies in a shared folder. */
export interface FileSyncPlace {
  /** The folder. */
  id: FileSyncFolderId
  /** The account or shared project the folder belongs to. */
  owner: string
  /** `/`-separated path relative to the folder; empty for the folder itself. */
  relative: string
}

/** The version of one file as its transport counts it: each device's change counter. */
export type FileSyncVersion = Readonly<Record<string, number>>

/**
 * The state one device left a shared folder in, for another device to wait for with {@link FileSync.holds}. A plain
 * JSON value, so it can travel in a synced document.
 */
export interface FileSyncMark {
  /** The device that took the mark. */
  peer: FileSyncPeerId
  /** The device's own count of changes in the folder. */
  sequence: number
  /** The versions of the files changed since the mark's start; absent when they were too many to list. */
  files?: Readonly<Record<string, FileSyncVersion>>
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    fileSync: FileSync
  }

  interface Events {
    /**
     * A shared folder's status changed; read it with {@link FileSync.status}.
     * @mode emit
     * @param folder - the folder whose status changed.
     */
    'file-sync/folder'(folder: FileSyncFolderId): void
  }
}

/** File sync capability. */
export abstract class FileSync extends Service {
  constructor(ctx: Context) {
    super(ctx, 'fileSync')
  }

  /**
   * This device's identity on the file transport, which the account's other devices pass to {@link setPeers}.
   * @returns the peer id, once the transport has started.
   */
  abstract peerId(): Promise<FileSyncPeerId>

  /**
   * Replace the devices an account's folders are shared with. A peer absent from the list stops receiving and
   * sending changes for every folder of the account; this device itself is ignored when listed.
   * @param owner - the account.
   * @param peers - the account's other devices' peer ids.
   * @returns when the transport applies the list.
   */
  abstract setPeers(owner: string, peers: readonly FileSyncPeerId[]): Promise<void>

  /**
   * Whether this device holds a transport connection to a peer now. A folder receives nothing from a peer that is not
   * connected, so a caller about to wait for that peer's files checks this first.
   * @param peer - a peer id another device read from {@link peerId}.
   * @returns whether the peer is connected; false while the transport is not running.
   */
  abstract connected(peer: FileSyncPeerId): Promise<boolean>

  /**
   * Whether a device a shared folder travels to is connected now, so the folder can receive files. A caller about to
   * wait for files of the folder checks this first.
   * @param id - a folder {@link share} started.
   * @returns whether any of the folder's devices is connected; false for a folder this device does not share and
   * while the transport is not running.
   */
  abstract reachable(id: FileSyncFolderId): Promise<boolean>

  /**
   * Keep a folder in sync with the account's peers. Sharing an id again with another path moves it to that path.
   * @param folder - the folder, its account, and its directory here.
   * @returns when the transport has started on the folder.
   */
  abstract share(folder: FileSyncFolder): Promise<void>

  /**
   * Stop syncing a folder on this device; its files stay on disk.
   * @param id - a folder {@link share} started.
   * @returns when the transport no longer serves the folder.
   */
  abstract unshare(id: FileSyncFolderId): Promise<void>

  /**
   * Read a shared folder's status.
   * @param id - the folder.
   * @returns its status, or undefined for a folder this device does not share or whose status is not known yet.
   */
  abstract status(id: FileSyncFolderId): FileSyncFolderStatus | undefined

  /**
   * Pause or resume every folder of an account on this device; a paused folder neither sends nor receives changes.
   * @param owner - the account.
   * @param paused - whether its folders pause.
   * @returns when the transport applies it.
   */
  abstract setPaused(owner: string, paused: boolean): Promise<void>

  /**
   * Look at these paths now instead of waiting for the filesystem watcher, so a change this device just made reaches
   * the peers at once.
   * @param id - a folder {@link share} started.
   * @param paths - `/`-separated paths relative to the folder.
   * @returns when the transport has queued the scan.
   */
  abstract scan(id: FileSyncFolderId, paths: readonly string[]): Promise<void>

  /**
   * The shared folder that contains a path on this device.
   * @param path - an absolute path.
   * @returns the folder and the path inside it, the innermost one when shared folders nest; undefined for a path in none.
   */
  abstract folderAt(path: string): FileSyncPlace | undefined

  /**
   * Look at these paths now and describe the state this device leaves the folder in, so another device can wait until
   * it holds the same.
   * @param id - a folder {@link share} started.
   * @param paths - `/`-separated paths relative to the folder; the empty path reads the whole folder.
   * @param since - when the changes the mark lists began, in milliseconds since the epoch.
   * @returns the mark, or undefined while the transport is not running or does not share the folder.
   */
  abstract mark(id: FileSyncFolderId, paths: readonly string[], since: number): Promise<FileSyncMark | undefined>

  /**
   * Whether this device holds at least the state another device's mark describes, whichever device it came through.
   * @param id - a folder {@link share} started.
   * @param mark - the mark {@link mark} returned on the other device.
   * @returns false while changes the mark covers are missing here; true also for a folder this device does not share.
   */
  abstract holds(id: FileSyncFolderId, mark: FileSyncMark): Promise<boolean>

  /**
   * Move one file to the front of the download queue when the account's devices hold it and this device does not yet.
   * @param id - a folder {@link share} started.
   * @param path - `/`-separated path relative to the folder.
   * @returns whether the file is on its way: false when it is already here or no device holds it.
   */
  abstract prioritize(id: FileSyncFolderId, path: string): Promise<boolean>

  /**
   * List the files of a shared folder that two devices changed differently.
   * @param id - a folder {@link share} started.
   * @param inside - `/`-separated directory in the folder whose files to list; every file when omitted.
   * @returns each conflicting file and the copy of its other version, relative to the folder.
   */
  abstract conflicts(id: FileSyncFolderId, inside?: string): Promise<FileSyncConflict[]>

  /**
   * Keep one version of a conflicting file: `file` keeps the version under its name and removes the copy, `copy`
   * moves the copy's content over the file.
   * @param id - a folder {@link share} started.
   * @param conflict - a conflict {@link conflicts} listed.
   * @param keep - which version stays.
   * @returns when the folder holds one version.
   */
  abstract resolveConflict(id: FileSyncFolderId, conflict: FileSyncConflict, keep: 'file' | 'copy'): Promise<void>

  /**
   * Publish a status change to `file-sync/folder` listeners.
   * @param folder - the folder whose status changed.
   */
  protected notifyFolder(folder: FileSyncFolderId): void {
    this.ctx.emit('file-sync/folder', folder)
  }
}

export default FileSync
