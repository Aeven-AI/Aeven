/**
 * Keeps the account's workspaces the same on all of its devices through the account's synced `workspaces`
 * document, while `ctx.sync` serves the account. The document holds each workspace's title and timestamps and the
 * account's display order. A workspace's record never holds a directory path, because a folder lives on the device
 * that opened it: another device receives the workspace pathless and stores it as `remote` until it binds a
 * directory of its own. Each device states the directory it keeps each workspace in under its own key of the
 * document's `directories` map, so a path one device recorded can be read as the workspace and the place inside it.
 * Of two changes of one workspace's record made on devices that are apart, the later one wins, a removal included.
 * Session accounting stays device-local. The archive set travels: each session's latest archive or
 * unarchive wins, so a conversation reads as archived on every device or on none. The Trash travels the same way:
 * each session's and each workspace's latest move to the Trash or restore wins.
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Array as YArray, Map as YMap, Transaction, YArrayEvent, YMapEvent } from 'yjs'
import { keepLaterEntries, keepLaterWrites, laterThan, opensDocuments, WaitingKeys, type Sync, type SyncDocument } from '@aeven/sync'
import type { WorkspaceId } from './types.ts'

/**
 * The account's workspace document. The first document, {@link LEGACY_DOCUMENT}, grew to hundreds of megabytes of
 * rewritten order lists and takes minutes to open, so every device moved to this one; see {@link WorkspaceSync.carryOver}.
 */
const DOCUMENT = 'workspaces/2'

/** The document earlier builds used. It is read once without being opened, then retired on this device. */
const LEGACY_DOCUMENT = 'workspaces'

/** Device-local marker that this device carried the legacy document over and retired it. */
const CARRIED_KEY = 'workspace/carried-over'

/** One workspace as the document holds it. */
export interface SyncedWorkspace {
  /** Display title shown by every device. */
  title?: string
  /** Account the workspace belongs to. */
  owner?: string
  /** When the workspace was first registered, as a stored timestamp. */
  createdAt?: string
  /** When the title last changed or the workspace was removed, as a stored timestamp; the later write wins. */
  updatedAt?: string
  /** Set once the workspace was removed. */
  removed?: boolean
  /**
   * Set when the workspace was created without a directory. Another device then stores it as `virtual`, usable
   * as it is, instead of `remote`, which waits for a folder. Once set it stays set: a device that later binds a
   * folder of its own does not turn the workspace into a folder workspace on the others.
   */
  pathless?: true
  /**
   * Set for a workspace no list shows, registered only so its files travel. Such a workspace is kept in the
   * document's `hidden` map instead of `records`, which builds from before hidden workspaces never read, so those
   * builds neither list it nor write it back as a listed one. A record of the same id in `records` wins.
   */
  hidden?: true
}

/**
 * Whether a synced workspace entry has the field types {@link SyncedWorkspace} declares. Another device, or another
 * build, wrote it, and a value of another type would reach the stored record.
 * @param entry - the entry as the document holds it.
 * @returns whether every field it carries has its declared type.
 */
export function syncedWorkspaceReadable(entry: unknown): entry is SyncedWorkspace {
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return false
  const value = entry as Record<string, unknown>
  const text = (field: string) => value[field] === undefined || typeof value[field] === 'string'
  const mark = (field: string) => value[field] === undefined || value[field] === true
  return text('title') && text('owner') && text('createdAt') && text('updatedAt') && mark('pathless') && mark('hidden')
    && (value['removed'] === undefined || typeof value['removed'] === 'boolean')
}

/** When a workspace's entry was written, or undefined for one that does not say. */
function writtenAt(entry: SyncedWorkspace): number | undefined {
  // Another device wrote the entry, so its fields can have any type; see {@link syncedWorkspaceReadable}.
  const stamp: unknown = entry.updatedAt ?? entry.createdAt
  const time = typeof stamp === 'string' ? Date.parse(stamp) : Number.NaN
  return Number.isNaN(time) ? undefined : time
}

/** The account's workspaces as one device publishes or receives them. */
export interface SyncedWorkspaces {
  /** Every workspace of the account, the removed ones marked. */
  readonly records: readonly ({ readonly id: WorkspaceId } & SyncedWorkspace)[]
  /** The account's workspaces in display order. */
  readonly order: readonly WorkspaceId[]
}

/** Separates the workspace id from the device id in a key of the document's `directories` map. */
const DIRECTORY_KEY_SEPARATOR = '\u0000'

/** The directory one device of the account keeps one workspace in. */
export interface SyncedDirectory {
  readonly workspace: WorkspaceId
  /** The device's own id. */
  readonly device: string
  /** The absolute directory on that device, in that device's spelling. */
  readonly path: string
}

/** Applies another device's workspaces on this device. */
export type WorkspaceApply = (owner: string, projection: SyncedWorkspaces) => void

/** One session's archive state as the document holds it; the later `at` wins. */
export interface ArchiveMark {
  archived: boolean
  /** When a device archived or unarchived it, in milliseconds since the Unix epoch. */
  at: number
}

/** Applies the account's archive marks on this device. */
export type ArchiveApply = (owner: string, marks: ReadonlyMap<string, boolean>) => void

/** One session's or workspace's Trash state as the document holds it; the later `at` wins. */
export interface TrashMark {
  trashed: boolean
  /** When a device moved it to the Trash or restored it, in milliseconds since the Unix epoch. */
  at: number
}

/** The account's Trash marks, keyed by session id and by workspace id. */
export interface TrashMarks {
  readonly sessions: ReadonlyMap<string, TrashMark>
  readonly workspaces: ReadonlyMap<string, TrashMark>
}

/** Applies the account's Trash marks on this device. */
export type TrashApply = (owner: string, marks: TrashMarks) => void

/** Document map of each session's Trash mark. */
const TRASHED_SESSIONS = 'trashed'

/** Document map of each workspace's Trash mark. */
const TRASHED_WORKSPACES = 'trashedWorkspaces'

/** The document's maps of marks, and the field of each that holds the state. */
const MARKS = { archived: 'archived', [TRASHED_SESSIONS]: 'trashed', [TRASHED_WORKSPACES]: 'trashed' } as const

/** Mirror between the workspace registry and each account's synced document. */
export class WorkspaceSync {
  private readonly open = new Map<string, Promise<SyncDocument | undefined>>()
  /**
   * What changed while the document could not open: `records/<id>` for a removed workspace, and `<map>/on/<id>` or
   * `<map>/off/<id>` for a mark of one of the maps in {@link MARKS}.
   */
  private readonly waiting: WaitingKeys

  /**
   * @param ctx - the registry context; `sync` is read optionally.
   * @param apply - stores another device's workspaces on this device.
   * @param warn - receives failures to open the document.
   * @param now - clock for the tombstone timestamp.
   * @param applyArchive - stores the account's archive marks on this device.
   * @param applyTrash - stores the account's Trash marks on this device.
   */
  constructor(
    private readonly ctx: Context,
    private readonly apply: WorkspaceApply,
    private readonly warn: (message: string) => void,
    private readonly now: () => Date = () => new Date(),
    private readonly applyArchive?: ArchiveApply,
    private readonly applyTrash?: TrashApply,
  ) {
    this.waiting = new WaitingKeys(ctx, DOCUMENT)
  }

  /**
   * Open the account's document once this device syncs it and apply what other devices wrote.
   * @param owner - the account.
   * @returns the open document, or undefined while sync does not serve the account.
   */
  /* jscpd:ignore-start -- parallel to the other account-document attachers; this one mirrors a map plus its ordering array. */
  attach(owner: string): Promise<SyncDocument | undefined> {
    const existing = this.open.get(owner)
    if (existing !== undefined) return existing
    const sync = this.ctx.get('sync')
    if (sync === undefined || !opensDocuments(sync.status(owner))) return Promise.resolve(undefined)
    const opening = sync.openDocument(owner, DOCUMENT).then((handle) => {
      const records = handle.doc.getMap<SyncedWorkspace>('records')
      const hidden = handle.doc.getMap<SyncedWorkspace>('hidden')
      const order = handle.doc.getArray<WorkspaceId>('order')
      const archive = handle.doc.getMap<ArchiveMark>('archived')
      const trashedSessions = handle.doc.getMap<TrashMark>(TRASHED_SESSIONS)
      const trashedWorkspaces = handle.doc.getMap<TrashMark>(TRASHED_WORKSPACES)
      keepLaterEntries(records, writtenAt)
      keepLaterEntries(archive, mark => mark.at)
      for (const marks of [trashedSessions, trashedWorkspaces]) keepLaterEntries(marks, mark => mark.at)
      this.publishWaiting(owner, handle.doc)
      const take = () => { this.take(owner, records, hidden, order) }
      take()
      // What the earlier document held arrives beside the first projection, not before it, so opening never waits.
      void this.carryOver(owner, sync, handle.doc).then((carried) => {
        if (carried) {
          take()
          this.applyArchive?.(owner, marksOf(handle.doc.getMap<ArchiveMark>('archived')))
        }
      }, (error: unknown) => {
        // The marker stays unset, so the next start carries over again.
        this.warn(`workspace: carrying the earlier synced document over failed: ${String(error)}`)
      })
      records.observe((event: YMapEvent<SyncedWorkspace>, transaction: Transaction) => {
        if (transaction.local) return
        keepLaterWrites(event, writtenAt)
        take()
      })
      hidden.observe((_event: YMapEvent<SyncedWorkspace>, transaction: Transaction) => {
        if (!transaction.local) take()
      })
      order.observe((_event: YArrayEvent<WorkspaceId>, transaction: Transaction) => {
        if (!transaction.local) take()
      })
      archive.observe((event: YMapEvent<ArchiveMark>, transaction: Transaction) => {
        if (transaction.local) return
        keepLaterWrites(event, mark => mark.at)
        this.applyArchive?.(owner, marksOf(archive))
      })
      const trash = (event: YMapEvent<TrashMark>, transaction: Transaction): void => {
        if (transaction.local) return
        keepLaterWrites(event, mark => mark.at)
        this.applyTrash?.(owner, trashMarksOf(handle.doc))
      }
      trashedSessions.observe(trash)
      trashedWorkspaces.observe(trash)
      return handle
    }, (error: unknown) => {
      this.open.delete(owner)
      this.warn(`workspace: opening the synced document failed: ${String(error)}`)
      return undefined
    })
    this.open.set(owner, opening)
    return opening
  }
  /* jscpd:ignore-end */

  /** Write the removals and marks made while the document could not open, where no other device's write is later. */
  private publishWaiting(owner: string, doc: SyncDocument['doc']): void {
    const records = doc.getMap<SyncedWorkspace>('records')
    const parse = (key: string): { map: string; on: boolean; id: string } => {
      const [map = '', state = '', ...rest] = key.split('/')
      return map === 'records' ? { map, on: false, id: [state, ...rest].join('/') } : { map, on: state === 'on', id: rest.join('/') }
    }
    doc.transact(() => this.waiting.publish(owner, (key) => {
      const { map, id } = parse(key)
      const record = map === 'records' ? records.get(id) : undefined
      return record === undefined ? doc.getMap<{ at?: number }>(map).get(id)?.at : writtenAt(record)
    }, (key, at) => {
      const { map, on, id } = parse(key)
      if (map === 'records') this.remove(doc, id, records.get(id)?.title, at)
      else if (map in MARKS) doc.getMap(map).set(id, { [MARKS[map as keyof typeof MARKS]]: on, at })
    }))
  }

  /** Replace a workspace's record by its removal. */
  private remove(doc: SyncDocument['doc'], id: string, title: string | undefined, at: number): void {
    doc.getMap<SyncedWorkspace>('hidden').delete(id)
    const entry: SyncedWorkspace = { removed: true, ...title === undefined ? {} : { title }, updatedAt: new Date(at).toISOString() }
    doc.getMap<SyncedWorkspace>('records').set(id, entry)
  }

  /**
   * Bring what only the legacy document held into this one, once per device: each workspace's record, removal
   * markers included, and each session's archive mark. The legacy document is read without being opened and then
   * retired here. A record or mark this document already holds wins unless the legacy one is later, the same
   * later-write rule the document applies between devices, so devices that each carry over agree.
   * @param owner - the account.
   * @param sync - the account's sync service.
   * @param doc - this document, open.
   * @returns whether this call carried the legacy document over.
   */
  private async carryOver(owner: string, sync: Sync, doc: SyncDocument['doc']): Promise<boolean> {
    if (sync.localValue(owner, CARRIED_KEY) === '1') return false
    const legacy = await sync.documentEntries(owner, LEGACY_DOCUMENT, ['records', 'archived'])
    const records = doc.getMap<SyncedWorkspace>('records')
    const archive = doc.getMap<ArchiveMark>('archived')
    const order = doc.getArray<WorkspaceId>('order')
    const stamp = (entry: SyncedWorkspace | undefined): string => entry?.updatedAt ?? entry?.createdAt ?? ''
    doc.transact(() => {
      for (const [id, written] of Object.entries(legacy['records'] ?? {})) {
        // Stored values come from other devices' documents, so they are checked before they are trusted.
        const latest = written.filter((entry): entry is SyncedWorkspace => typeof entry === 'object' && entry !== null)
          .reduce<SyncedWorkspace | undefined>((best, entry) => best === undefined || stamp(entry) >= stamp(best) ? entry : best, undefined)
        if (latest === undefined) continue
        const held = records.get(id)
        if (held === undefined || stamp(latest) > stamp(held)) records.set(id, latest)
      }
      for (const [id, written] of Object.entries(legacy['archived'] ?? {})) {
        const latest = written
          .filter((mark): mark is ArchiveMark => typeof mark === 'object' && mark !== null && typeof (mark as ArchiveMark).at === 'number')
          .reduce<ArchiveMark | undefined>((best, mark) => best === undefined || mark.at >= best.at ? mark : best, undefined)
        if (latest === undefined) continue
        const held = archive.get(id)
        if (held === undefined || latest.at > held.at) archive.set(id, latest)
      }
      // A carried workspace no device here orders yet still needs a place in the list.
      const listed = new Set(order.toArray())
      const missing = [...records.entries()]
        .filter(([id, entry]) => entry.removed !== true && !listed.has(id as WorkspaceId))
        .map(([id]) => id as WorkspaceId)
      if (missing.length > 0) order.insert(order.length, missing)
    })
    await sync.retireDocument(owner, LEGACY_DOCUMENT)
    sync.setLocalValue(owner, CARRIED_KEY, '1')
    return true
  }

  private take(
    owner: string,
    records: YMap<SyncedWorkspace>,
    hidden: YMap<SyncedWorkspace>,
    order: YArray<WorkspaceId>,
  ): void {
    // Entries come from other devices of the account, so each is checked before it is trusted; one this build cannot
    // read is left out, and the account's other workspaces still arrive.
    const readable = (map: YMap<SyncedWorkspace>) => [...map.entries()].filter(([id, entry]) => {
      if (syncedWorkspaceReadable(entry)) return true
      this.warn(`workspace: account '${owner}' holds workspace '${id}' in a form this device cannot read; it was left out`)
      return false
    })
    const projection: SyncedWorkspaces = {
      records: [
        ...readable(records).map(([id, entry]) => ({ id: id as WorkspaceId, ...entry })),
        // A listed or removed record of the same id wins over the hidden one.
        ...readable(hidden).filter(([id]) => !records.has(id))
          .map(([id, entry]) => ({ id: id as WorkspaceId, ...entry, hidden: true as const })),
      ],
      // Concurrent replacements of the list leave duplicates in it; see {@link publish}. A hidden workspace is
      // not in the list, which builds from before hidden workspaces also read.
      order: [...new Set(order.toArray())],
    }
    this.apply(owner, projection)
  }

  /**
   * Accounts this device has opened a document for.
   * @returns the account ids.
   */
  owners(): readonly string[] {
    return [...this.open.keys()]
  }

  /**
   * Publish one account's workspaces after a local change. A workspace this device does not hold is left as the
   * document has it, since it may be one this device has not received yet; only {@link forget} removes one. A removal
   * or a later title the document holds and this device has not stored yet stays.
   * @param owner - the account.
   * @param projection - its workspaces and their order.
   */
  async publish(owner: string, projection: SyncedWorkspaces): Promise<void> {
    const handle = await this.attach(owner)
    if (handle === undefined) return
    const records = handle.doc.getMap<SyncedWorkspace>('records')
    const hidden = handle.doc.getMap<SyncedWorkspace>('hidden')
    const order = handle.doc.getArray<WorkspaceId>('order')
    const unlisted = new Set<WorkspaceId>()
    handle.doc.transact(() => {
      for (const { id, ...entry } of projection.records) {
        if (entry.hidden === true) {
          // A record another device already lists stays listed; this device reveals its own copy when it takes it.
          if (!records.has(id)) {
            unlisted.add(id)
            if (JSON.stringify(hidden.get(id)) !== JSON.stringify(entry)) hidden.set(id, entry)
            continue
          }
        } else if (hidden.has(id)) {
          hidden.delete(id)
        }
        const { hidden: _hidden, ...listed } = entry
        const prior = records.get(id)
        if (prior?.removed === true) continue
        const ahead = prior !== undefined && (writtenAt(prior) ?? 0) > (writtenAt(listed) ?? 0)
        const next = {
          ...listed,
          ...ahead ? { title: prior.title, updatedAt: prior.updatedAt } : {},
          ...prior?.pathless === true ? { pathless: true as const } : {},
        }
        if (JSON.stringify(prior) !== JSON.stringify(next)) records.set(id, next)
      }
      const held = new Set(projection.order)
      const current = order.toArray()
      const ordered = projection.order.filter(id => !unlisted.has(id))
      // Workspaces this device has not received yet keep their place after the ones it orders. Each id is listed
      // once: two devices that replaced the list at the same time each kept their copy, so the list holds
      // duplicates that only a rewrite removes.
      const next = [...new Set([...ordered, ...current.filter(id => !held.has(id))])]
      // An unchanged order writes nothing: every write of the list is a whole copy of it in the document's history.
      if (current.length === next.length && current.every((id, index) => id === next[index])) return
      order.delete(0, order.length)
      order.insert(0, next)
    })
  }

  /**
   * Publish the removal of one workspace this device deleted.
   * @param owner - the account.
   * @param id - the removed workspace.
   * @param title - its last title, kept so a device that never received it can still name it.
   */
  async forget(owner: string, id: WorkspaceId, title: string): Promise<void> {
    const handle = await this.attach(owner)
    const at = this.now().getTime()
    if (handle === undefined) {
      this.waiting.add(owner, `records/${id}`, at)
      return
    }
    handle.doc.transact(() => {
      const prior = handle.doc.getMap<SyncedWorkspace>('records').get(id)
      this.remove(handle.doc, id, title, laterThan(prior === undefined ? undefined : writtenAt(prior), at))
    })
  }

  /**
   * State the directories this device keeps the account's workspaces in, replacing what it stated before; other
   * devices' entries stay as they are.
   * @param owner - the account.
   * @param device - this device's id.
   * @param directories - each workspace this device holds a directory for, and that directory.
   */
  async publishDirectories(owner: string, device: string, directories: ReadonlyMap<WorkspaceId, string>): Promise<void> {
    const handle = await this.attach(owner)
    if (handle === undefined) return
    const map = handle.doc.getMap<string>('directories')
    const suffix = `${DIRECTORY_KEY_SEPARATOR}${device}`
    handle.doc.transact(() => {
      for (const key of [...map.keys()]) {
        if (key.endsWith(suffix) && !directories.has(key.slice(0, -suffix.length) as WorkspaceId)) map.delete(key)
      }
      for (const [workspace, path] of directories) {
        const key = `${workspace}${suffix}`
        if (map.get(key) !== path) map.set(key, path)
      }
    })
  }

  /**
   * The directories the account's devices stated for its workspaces.
   * @param owner - the account.
   * @returns every stated directory, or an empty list while sync does not serve the account.
   */
  async directories(owner: string): Promise<readonly SyncedDirectory[]> {
    const handle = await this.attach(owner)
    if (handle === undefined) return []
    const stated: SyncedDirectory[] = []
    for (const [key, path] of handle.doc.getMap<unknown>('directories').entries()) {
      const at = key.indexOf(DIRECTORY_KEY_SEPARATOR)
      // Entries come from other devices' documents, so they are checked before they are trusted.
      if (at <= 0 || typeof path !== 'string' || path === '') continue
      stated.push({ workspace: key.slice(0, at) as WorkspaceId, device: key.slice(at + 1), path })
    }
    return stated
  }

  /**
   * The account's archive marks.
   * @param owner - the account.
   * @returns each marked session's archive state, or undefined while sync does not serve the account.
   */
  async archiveMarks(owner: string): Promise<ReadonlyMap<string, boolean> | undefined> {
    const handle = await this.attach(owner)
    return handle === undefined ? undefined : marksOf(handle.doc.getMap<ArchiveMark>('archived'))
  }

  /**
   * Record that this device archived or unarchived sessions of the account.
   * @param owner - the account.
   * @param sessionIds - the sessions.
   * @param archived - whether they are archived now.
   */
  async markArchived(owner: string, sessionIds: readonly string[], archived: boolean): Promise<void> {
    const handle = await this.attach(owner)
    const at = this.now().getTime()
    if (handle === undefined) {
      for (const id of sessionIds) this.waiting.add(owner, `archived/${archived ? 'on' : 'off'}/${id}`, at)
      return
    }
    if (sessionIds.length === 0) return
    const archive = handle.doc.getMap<ArchiveMark>('archived')
    handle.doc.transact(() => {
      for (const id of sessionIds) archive.set(id, { archived, at: laterThan(archive.get(id)?.at, at) })
    })
  }

  /**
   * The account's Trash marks.
   * @param owner - the account.
   * @returns each marked session's and workspace's Trash state, or undefined while sync does not serve the account.
   */
  async trashMarks(owner: string): Promise<TrashMarks | undefined> {
    const handle = await this.attach(owner)
    return handle === undefined ? undefined : trashMarksOf(handle.doc)
  }

  /**
   * Record that this device moved sessions or workspaces of the account to the Trash, or restored them. A mark always
   * carries a later time than the one it replaces, whose device's clock can be ahead of this one's.
   * @param owner - the account.
   * @param kind - whether the ids name sessions or workspaces.
   * @param ids - the sessions or workspaces.
   * @param trashed - whether they are in the Trash now.
   * @param at - when they entered the Trash or left it, in milliseconds since the Unix epoch.
   */
  async markTrashed(owner: string, kind: 'sessions' | 'workspaces', ids: readonly string[], trashed: boolean, at: number): Promise<void> {
    const handle = await this.attach(owner)
    const map = kind === 'sessions' ? TRASHED_SESSIONS : TRASHED_WORKSPACES
    if (handle === undefined) {
      for (const id of ids) this.waiting.add(owner, `${map}/${trashed ? 'on' : 'off'}/${id}`, at)
      return
    }
    if (ids.length === 0) return
    const marks = handle.doc.getMap<TrashMark>(map)
    handle.doc.transact(() => {
      for (const id of ids) marks.set(id, { trashed, at: laterThan(marks.get(id)?.at, at) })
    })
  }

  /**
   * Drop an erased session's archive and Trash marks, so the account's documents keep nothing about it.
   * @param owner - the account.
   * @param sessionId - the erased session.
   */
  async unmark(owner: string, sessionId: string): Promise<void> {
    const handle = await this.attach(owner)
    if (handle === undefined) return
    const archive = handle.doc.getMap<ArchiveMark>('archived')
    const trash = handle.doc.getMap<TrashMark>(TRASHED_SESSIONS)
    handle.doc.transact(() => {
      if (archive.has(sessionId)) archive.delete(sessionId)
      if (trash.has(sessionId)) trash.delete(sessionId)
    })
  }

  /**
   * Drop a deleted workspace's Trash mark.
   * @param owner - the account.
   * @param workspaceId - the deleted workspace.
   */
  async unmarkWorkspace(owner: string, workspaceId: WorkspaceId): Promise<void> {
    const handle = await this.attach(owner)
    if (handle === undefined) return
    const trash = handle.doc.getMap<TrashMark>(TRASHED_WORKSPACES)
    if (trash.has(workspaceId)) trash.delete(workspaceId)
  }

  /* jscpd:ignore-start -- identical in every account-document mirror; each owns its own open map and document. */
  /**
   * Close the account's document because its documents started over under a new key; the next attach opens it anew.
   * @param owner - the account.
   * @returns when the document is closed.
   */
  async reset(owner: string): Promise<void> {
    const opening = this.open.get(owner)
    this.open.delete(owner)
    ;(await opening)?.close()
  }

  /** Close every open document. */
  async dispose(): Promise<void> {
    for (const opening of this.open.values()) (await opening)?.close()
    this.open.clear()
  }
  /* jscpd:ignore-end */
}

/**
 * @param archive - the document's archive map.
 * @returns each marked session's archive state.
 */
function marksOf(archive: YMap<ArchiveMark>): ReadonlyMap<string, boolean> {
  return new Map([...archive.entries()].map(([id, mark]) => [id, mark.archived]))
}

/**
 * @param doc - the account's workspace document.
 * @returns each marked session's and workspace's Trash state; a mark another device wrote is checked before it is trusted.
 */
function trashMarksOf(doc: SyncDocument['doc']): TrashMarks {
  const read = (name: string): ReadonlyMap<string, TrashMark> => new Map([...doc.getMap<unknown>(name).entries()]
    .filter((entry): entry is [string, TrashMark] => {
      const mark = entry[1] as Partial<TrashMark> | null
      return typeof mark === 'object' && mark !== null && typeof mark.trashed === 'boolean' && typeof mark.at === 'number'
    }))
  return { sessions: read(TRASHED_SESSIONS), workspaces: read(TRASHED_WORKSPACES) }
}
