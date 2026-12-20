/**
 * The names of preview sites: one per app folder of a conversation, kept in a JSON file so a folder's site keeps
 * its web origin, and with it the browser storage of its pages, across Host restarts.
 * @module
 */
import { randomBytes, randomInt } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { wordlist } from '@scure/bip39/wordlists/english.js'
import type { SessionId } from '@aeven/session'
import { accountNow, laterThan } from '@aeven/sync'

/** The part of a site that everyone can read: a copy of its folder, taken when its owner published it. */
export interface PublishedSite {
  /** Path, inside the folder, of the page the owner published from, which the site's root address leads to. */
  readonly page: string
  /** When the copy was taken, in milliseconds since the epoch. */
  readonly at: number
  /** The published page's public address, when the account directory holds the copy rather than this Host. */
  readonly url?: string
  /**
   * SHA-256, as hex, of the files the copy was taken from: each file's place and hash, sorted. A folder whose files
   * give another digest has changed since. Absent for a copy whose files could not be listed.
   */
  readonly digest?: string
}

/** What lets the people a site's owner invited in. */
export interface SharedSite {
  /** Origin of the app whose signed-in readers are let in, where an invited reader without access is sent. */
  readonly app: string
}

/** One app folder's site. */
export interface SiteRecord {
  /** The site's name: one DNS label, unique in the registry. */
  readonly name: string
  /** The site's identifier, which never changes; the account directory files the site under it. */
  readonly id: string
  /** The conversation whose workspace holds the folder. */
  readonly sessionId: SessionId
  /**
   * The folder the site serves at its root, as a path without a leading slash: inside the conversation's workspace,
   * else from the filesystem root. Empty for the workspace root.
   */
  readonly folder: string
  /** The account the conversation belongs to; absent on a Host that authenticates nobody. */
  readonly owner?: string
  /** When the name was assigned, in milliseconds since the epoch. */
  readonly createdAt: number
  /** The published copy, while the site has one. */
  readonly published?: PublishedSite
  /** Present while the owner has invited anyone. */
  readonly shared?: SharedSite
  /** Whether the account directory holds the name for this site; absent on a Host without one. */
  readonly claimed?: boolean
  /**
   * When the site's name or published copy last changed, in milliseconds since the epoch; absent for a site neither
   * renamed nor published since it was recorded. Of two devices' records of one site, the later change stands.
   */
  readonly changedAt?: number
}

/** A site as another device of its account recorded it: what {@link SiteNames.adopt} takes over. */
export type AdoptedSite = Pick<SiteRecord, 'name' | 'id' | 'sessionId' | 'folder' | 'createdAt' | 'published' | 'claimed' | 'changedAt'>

/** Version of the registry file's layout; a file of another version is refused. */
const FORMAT = 2

/** Words in a generated name; three words of the 2048 in the list give some 8.6 billion names. */
const NAME_WORDS = 3

/** A name as the registry assigns them: lowercase letters, digits and inner hyphens. */
export const SITE_NAME = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/

/** Names no site takes, since they read as addresses of the product itself. */
const RESERVED = new Set([
  'www', 'api', 'app', 'apps', 'chat', 'admin', 'mail', 'aeven', 'help', 'docs', 'status', 'support', 'account', 'login',
  'auth', 'preview', 'static', 'assets', 'cdn', 'blog', 'vendor',
])

/** Shortest name a reader may choose. */
const MIN_CHOSEN = 3

/** Why a chosen name was refused: not a usable name, or one a site has or had. */
export type RenameRefusal = 'invalid' | 'taken'

/** The registry's key for one folder of one conversation. */
function keyOf(sessionId: SessionId, folder: string): string {
  return `${sessionId}\n${folder}`
}

/**
 * When a change of a site is recorded: now, or just after its last change when that came from a device whose clock is
 * ahead, so the change made after seeing it stands on every device.
 */
function changeOf(record: SiteRecord): number {
  return laterThan(record.changedAt ?? record.createdAt)
}

/** What of a site a reader of its conversation sees: nothing while unpublished, else its copy, address and name. */
function publicState(record: SiteRecord | undefined): string {
  return record?.published === undefined ? '' : JSON.stringify([record.name, record.published.at, record.published.url ?? null])
}

/** The registry of site names, read from and written to one file. */
export class SiteNames {
  private readonly byName = new Map<string, SiteRecord>()
  private readonly byFolder = new Map<string, SiteRecord>()
  /** Names sites gave up; none is assigned again, so an old address never leads to another account's site. */
  private readonly released = new Set<string>()
  private writing: Promise<void> = Promise.resolve()
  private changes = 0

  /**
   * @param file - absolute path of the registry file.
   * @param changed - told the records one write stored, such as to share them with the account's other devices.
   * @param shown - told a record whose conversation now has other published sites, names or addresses: the record as
   * stored, or as it was for a site that is gone.
   */
  constructor(
    private readonly file: string,
    private readonly changed?: (records: readonly SiteRecord[]) => void,
    private readonly shown?: (record: SiteRecord) => void,
  ) {}

  /** A number that grows with every change of the registry. */
  get revision(): number {
    return this.changes
  }

  /**
   * Read the registry file.
   * @throws when the file exists and is not a registry of this version.
   */
  async load(): Promise<void> {
    let text: string
    try {
      text = await readFile(this.file, 'utf8')
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      throw error
    }
    const parsed = JSON.parse(text) as { format?: unknown; sites?: unknown; released?: unknown }
    if (parsed.format !== FORMAT || !Array.isArray(parsed.sites)) {
      throw new Error(`app-preview: "${this.file}" is not a site registry of format ${String(FORMAT)}`)
    }
    for (const entry of parsed.sites as unknown[]) {
      const site = entry as Partial<SiteRecord> | null
      if (site === null || typeof site !== 'object' || typeof site.name !== 'string' || !SITE_NAME.test(site.name)
        || typeof site.id !== 'string' || site.id === '' || typeof site.sessionId !== 'string' || typeof site.folder !== 'string'
        || typeof site.createdAt !== 'number'
        || (site.owner !== undefined && typeof site.owner !== 'string')
        || (site.published !== undefined && (typeof site.published !== 'object' || typeof site.published.page !== 'string'
          || typeof site.published.at !== 'number'))
        || (site.shared !== undefined && (typeof site.shared !== 'object' || typeof site.shared.app !== 'string'))
        || (site.claimed !== undefined && typeof site.claimed !== 'boolean')
        || (site.changedAt !== undefined && typeof site.changedAt !== 'number')) {
        throw new Error(`app-preview: "${this.file}" holds a malformed site record`)
      }
      const record: SiteRecord = {
        name: site.name, id: site.id, sessionId: site.sessionId, folder: site.folder, createdAt: site.createdAt,
        ...site.owner === undefined ? {} : { owner: site.owner },
        ...site.published === undefined ? {} : {
          published: {
            page: site.published.page, at: site.published.at, ...typeof site.published.url === 'string' ? { url: site.published.url } : {},
            ...typeof site.published.digest === 'string' ? { digest: site.published.digest } : {},
          },
        },
        ...site.shared === undefined ? {} : { shared: { app: site.shared.app } },
        ...site.claimed === undefined ? {} : { claimed: site.claimed },
        ...site.changedAt === undefined ? {} : { changedAt: site.changedAt },
      }
      this.byName.set(record.name, record)
      this.byFolder.set(keyOf(record.sessionId, record.folder), record)
    }
    if (Array.isArray(parsed.released)) {
      for (const name of parsed.released as unknown[]) {
        if (typeof name === 'string') this.released.add(name)
      }
    }
  }

  /**
   * The site a name belongs to.
   * @param name - a site name.
   * @returns the record, or undefined for a name never assigned.
   */
  find(name: string): SiteRecord | undefined {
    return this.byName.get(name)
  }

  /**
   * The site of a conversation's folder, assigned on first use and written to the file before it is returned.
   * @param sessionId - the conversation.
   * @param folder - the folder, as {@link SiteRecord.folder} states it.
   * @param owner - the account the conversation belongs to, when the Host authenticates.
   * @returns the folder's record.
   */
  async of(sessionId: SessionId, folder: string, owner: string | undefined): Promise<SiteRecord> {
    const known = this.byFolder.get(keyOf(sessionId, folder))
    if (known !== undefined) return known
    return this.put({
      name: this.generated(), id: randomBytes(16).toString('hex'), sessionId, folder, createdAt: accountNow(),
      ...owner === undefined ? {} : { owner },
    })
  }

  /**
   * The site a conversation's folder already has.
   * @param sessionId - the conversation.
   * @param folder - the folder, as {@link SiteRecord.folder} states it.
   * @returns the record, or undefined when the folder was never given a site.
   */
  known(sessionId: SessionId, folder: string): SiteRecord | undefined {
    return this.byFolder.get(keyOf(sessionId, folder))
  }

  /**
   * The site an identifier belongs to, whatever it is named now.
   * @param id - a site's identifier.
   * @returns the record, or undefined when no site here has the identifier.
   */
  withId(id: string): SiteRecord | undefined {
    return [...this.byName.values()].find(record => record.id === id)
  }

  /**
   * The folders whose sites have a published copy, per conversation.
   * @param owner - the account whose sites are listed; undefined lists every site, on a Host that authenticates nobody.
   * @param include - when given, decides which sites are listed in place of the owner match.
   * @returns each conversation's published folders, as {@link SiteRecord.folder} states them.
   */
  publishedFolders(owner: string | undefined, include?: (record: SiteRecord) => boolean): Record<string, string[]> {
    const folders: Record<string, string[]> = {}
    for (const record of this.byName.values()) {
      if (record.published === undefined) continue
      if (include !== undefined ? !include(record) : (owner !== undefined && record.owner !== owner)) continue
      ;(folders[record.sessionId] ??= []).push(record.folder)
    }
    return folders
  }

  /**
   * Record that a site has a published copy, or that it no longer has one, and write the file.
   * @param name - the site's name.
   * @param published - the copy, or undefined to record none.
   * @returns the updated record, or undefined for a name never assigned.
   */
  async publish(name: string, published: PublishedSite | undefined): Promise<SiteRecord | undefined> {
    const known = this.byName.get(name)
    if (known === undefined) return undefined
    const { published: _previous, ...rest } = known
    return this.put({ ...rest, ...published === undefined ? {} : { published }, changedAt: changeOf(known) })
  }

  /**
   * Record that a site's owner has invited people, or that nobody is invited, and write the file.
   * @param name - the site's name.
   * @param shared - what lets the invited in, or undefined to record that nobody is invited.
   * @returns the updated record, or undefined for a name never assigned.
   */
  async share(name: string, shared: SharedSite | undefined): Promise<SiteRecord | undefined> {
    const known = this.byName.get(name)
    if (known === undefined) return undefined
    const { shared: _previous, ...rest } = known
    return this.put(shared === undefined ? rest : { ...rest, shared })
  }

  /**
   * Record that the account directory holds a site's name, and write the file. It is no change of the site, so
   * {@link SiteRecord.changedAt} stays and a rename or publish another device made meanwhile still stands.
   * @param name - the site's name.
   * @returns the updated record, or undefined for a name never assigned.
   */
  async claim(name: string): Promise<SiteRecord | undefined> {
    const known = this.byName.get(name)
    return known === undefined ? undefined : this.put({ ...known, claimed: true })
  }

  /**
   * Give a site another generated name, for one the account directory says another site holds, and write the file.
   * @param name - the site's current name.
   * @returns the updated record, or undefined for a name never assigned.
   */
  async regenerate(name: string): Promise<SiteRecord | undefined> {
    const known = this.byName.get(name)
    if (known === undefined) return undefined
    const next = this.generated()
    this.byName.delete(name)
    this.released.add(name)
    return this.put({ ...known, name: next, changedAt: changeOf(known) })
  }

  /**
   * Every site recorded on this Host.
   * @returns the site records, in no particular order.
   */
  all(): SiteRecord[] {
    return [...this.byName.values()]
  }

  /**
   * The sites of one account.
   * @param owner - the account.
   * @returns its records.
   */
  ownedBy(owner: string): SiteRecord[] {
    return [...this.byName.values()].filter(record => record.owner === owner)
  }

  /**
   * Take over a folder's site as another device of its account recorded it, and write the file: the folder's site
   * here gets that identifier, name, published copy and times, so every device of the account shows one site for the
   * folder. A record this Host had for the folder under another name gives that name up, unless it is published and
   * the adopted site is another, unpublished one: a published site is never displaced by a draft.
   * @param site - the site as the other device recorded it.
   * @param owner - the account both devices belong to.
   * @returns the stored record, or undefined when nothing changed: another folder's site here already has the name, or
   * the folder's published site stands.
   */
  async adopt(site: AdoptedSite, owner: string): Promise<SiteRecord | undefined> {
    return (await this.adoptAll([{ site, owner }]))[0]
  }

  /**
   * Take over several folders' sites as {@link SiteNames.adopt} does each, in order, and write the file once.
   * @param sites - each site as the other device recorded it, with the account it belongs to here.
   * @returns the stored records, without those that changed nothing.
   */
  async adoptAll(sites: ReadonlyArray<{ readonly site: AdoptedSite; readonly owner: string }>): Promise<SiteRecord[]> {
    const shown: SiteRecord[] = []
    const stored: SiteRecord[] = []
    for (const { site, owner } of sites) {
      const before = this.byFolder.get(keyOf(site.sessionId, site.folder))
      const record = this.takeOver(site, owner)
      if (record === undefined) continue
      this.set(record)
      stored.push(record)
      if (publicState(before) !== publicState(record)) shown.push(record)
    }
    if (stored.length === 0) return stored
    await this.save()
    this.changed?.(stored)
    for (const record of shown) this.shown?.(record)
    return stored
  }

  /** The record an adopted site gets, with the name it displaces given up; undefined when the site is refused. */
  private takeOver(site: AdoptedSite, owner: string): SiteRecord | undefined {
    const key = keyOf(site.sessionId, site.folder)
    const named = this.byName.get(site.name)
    if (named !== undefined && keyOf(named.sessionId, named.folder) !== key) return undefined
    const known = this.byFolder.get(key)
    if (known?.published !== undefined && known.id !== site.id && site.published === undefined) return undefined
    if (known !== undefined && known.name !== site.name) {
      this.byName.delete(known.name)
      this.released.add(known.name)
    }
    this.released.delete(site.name)
    return {
      name: site.name, id: site.id, sessionId: site.sessionId, folder: site.folder, owner, createdAt: site.createdAt,
      ...site.published === undefined ? {} : { published: site.published },
      // The people invited are the site's, so they stay with a record of the same site.
      ...known?.id !== site.id || known.shared === undefined ? {} : { shared: known.shared },
      ...site.claimed === undefined ? {} : { claimed: site.claimed },
      ...site.changedAt === undefined ? {} : { changedAt: site.changedAt },
    }
  }

  /**
   * Take over a site another account transferred to `owner` for a folder of one of its conversations, and write the
   * file: a record of the same site that the sender's conversation still holds here, on a Host both accounts use, is
   * dropped first, then the site is adopted as {@link SiteNames.adopt} does. It counts as older than the site the
   * folder had, so the account's devices, which keep the older of two sites of one folder, all keep the transferred one.
   * @param site - the transferred site, as the account directory holds it for `owner`.
   * @param owner - the account the site was transferred to.
   * @returns the stored record, or undefined when another folder of the same account here already has the name.
   */
  async transferIn(site: AdoptedSite, owner: string): Promise<SiteRecord | undefined> {
    const stale = this.byName.get(site.name)
    if (stale !== undefined && stale.owner !== owner && stale.id === site.id) await this.remove(site.name)
    const displaced = this.known(site.sessionId, site.folder)
    const replaces = displaced !== undefined && displaced.id !== site.id
    const createdAt = replaces ? Math.min(site.createdAt, displaced.createdAt - 1) : site.createdAt
    return await this.adopt({ ...site, createdAt }, owner)
  }

  /**
   * The sites of one conversation.
   * @param sessionId - the conversation.
   * @returns its records.
   */
  ofSession(sessionId: SessionId): SiteRecord[] {
    return [...this.byName.values()].filter(record => record.sessionId === sessionId)
  }

  /**
   * Give a moved conversation's sites to the conversation that holds its log under a new id, keeping each site's
   * name, address, published copy and invited people, and write the file. A site the new conversation already has for
   * the same folder gives up its name, unless it is published and the moved one is not: then the moved one does.
   * Two published ones both stay, the moved one with the conversation it was in, and a site both conversations record
   * stays as the new one has it.
   * @param from - the conversation that was moved.
   * @param to - the conversation its log was written into.
   * @returns the moved records.
   */
  async moveSession(from: SessionId, to: SessionId): Promise<SiteRecord[]> {
    const moved: SiteRecord[] = []
    let dropped = false
    for (const record of this.ofSession(from)) {
      this.byFolder.delete(keyOf(from, record.folder))
      const displaced = this.byFolder.get(keyOf(to, record.folder))
      if (displaced?.id === record.id) {
        // One site recorded twice, its name as the conversation that has it now says.
        if (record.name !== displaced.name) {
          this.byName.delete(record.name)
          this.released.add(record.name)
        }
        this.byName.set(displaced.name, displaced)
        dropped = true
        continue
      }
      if (displaced?.published !== undefined && record.published !== undefined) {
        this.byFolder.set(keyOf(from, record.folder), record)
        continue
      }
      if (displaced?.published !== undefined && record.published === undefined) {
        this.byName.delete(record.name)
        this.released.add(record.name)
        dropped = true
        continue
      }
      if (displaced !== undefined) {
        this.byName.delete(displaced.name)
        this.released.add(displaced.name)
      }
      const next: SiteRecord = { ...record, sessionId: to, changedAt: changeOf(record) }
      this.byName.set(next.name, next)
      this.byFolder.set(keyOf(to, next.folder), next)
      moved.push(next)
    }
    if (moved.length === 0 && !dropped) return moved
    await this.save()
    if (moved.length > 0) this.changed?.(moved)
    for (const record of moved) {
      if (record.published === undefined) continue
      this.shown?.({ ...record, sessionId: from })
      this.shown?.(record)
    }
    return moved
  }

  /**
   * Forget a site, as when its conversation is deleted, and write the file. Its name is never assigned again.
   * @param name - the site's name.
   * @returns the record it had, or undefined for a name never assigned.
   */
  async remove(name: string): Promise<SiteRecord | undefined> {
    const known = this.byName.get(name)
    if (known === undefined) return undefined
    this.byName.delete(name)
    this.byFolder.delete(keyOf(known.sessionId, known.folder))
    this.released.add(name)
    await this.save()
    if (known.published !== undefined) this.shown?.(known)
    return known
  }

  /**
   * Why a name cannot be given to a site.
   * @param chosen - the name asked for.
   * @returns the refusal, or undefined for a name this registry can assign.
   */
  refusal(chosen: string): RenameRefusal | undefined {
    // `--` is left to the hosts a deployment forms around a name, such as a `p--` prefix, and to `xn--` labels.
    if (chosen.length < MIN_CHOSEN || !SITE_NAME.test(chosen) || chosen.includes('--') || RESERVED.has(chosen)) return 'invalid'
    return this.byName.has(chosen) || this.released.has(chosen) ? 'taken' : undefined
  }

  /**
   * Give a site the name its owner chose, and write the file. The name it had is never assigned again.
   * @param name - the site's current name.
   * @param chosen - the name asked for: lowercase letters, digits and inner hyphens, at least three characters.
   * @param claimed - whether the account directory holds the chosen name for the site.
   * @returns the updated record, or why the name was refused; undefined for a current name never assigned.
   */
  async rename(name: string, chosen: string, claimed = false): Promise<SiteRecord | RenameRefusal | undefined> {
    const known = this.byName.get(name)
    if (known === undefined) return undefined
    if (chosen === name) return known
    const refusal = this.refusal(chosen)
    if (refusal !== undefined) return refusal
    this.byName.delete(name)
    this.released.add(name)
    return this.put({ ...known, name: chosen, ...claimed ? { claimed } : {}, changedAt: changeOf(known) })
  }

  /** A name no site has or had, such as `todo-sprout-studio`: three words drawn at random from the BIP39 English list. */
  private generated(): string {
    let name: string
    do name = Array.from({ length: NAME_WORDS }, () => wordlist[randomInt(wordlist.length)]).join('-')
    while (this.byName.has(name) || this.released.has(name) || RESERVED.has(name))
    return name
  }

  private set(record: SiteRecord): void {
    this.byName.set(record.name, record)
    this.byFolder.set(keyOf(record.sessionId, record.folder), record)
  }

  /** Store a record under its name and folder, and write the file. */
  private async put(record: SiteRecord): Promise<SiteRecord> {
    const before = this.byFolder.get(keyOf(record.sessionId, record.folder))
    this.set(record)
    await this.save()
    this.changed?.([record])
    if (publicState(before) !== publicState(record)) this.shown?.(record)
    return record
  }

  /** Write the registry, after any write already under way, through a temporary file so a reader never sees half of it. */
  private save(): Promise<void> {
    this.changes += 1
    const write = this.writing.then(async () => {
      await mkdir(dirname(this.file), { recursive: true })
      const temporary = `${this.file}.${randomBytes(4).toString('hex')}.tmp`
      await writeFile(temporary, `${JSON.stringify({ format: FORMAT, sites: [...this.byName.values()], released: [...this.released] })}\n`)
      await rename(temporary, this.file)
    })
    // A failed write is reported to its own caller and does not block the next one.
    this.writing = write.catch(() => undefined)
    return write
  }
}
