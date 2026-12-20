/**
 * The site records of each account and shared project as its devices share them through account sync: the
 * `app-preview/sites` document holds one entry per page folder, so a site published, renamed or unpublished on one
 * device is recorded on every other within the time a conversation's messages take, whether or not file sync runs
 * there. A removed site leaves a tombstone, so a device that still records it does not bring it back.
 */
import type { Context } from '@deepseek-ai/cordis'
import { laterThan, opensDocuments, type SyncDocument } from '@aeven/sync'
import type { Map as YMap, Transaction } from 'yjs'
import type { AdoptedSite } from './names.ts'
import { PageCopies, plainSite, siteIn } from './page-copies.ts'

const DOCUMENT = 'app-preview/sites'
const MAP = 'sites'

/** One folder's entry: its site, or when the site was removed, in milliseconds since the epoch. */
type SiteEntry = { readonly site: AdoptedSite } | { readonly removedAt: number }

/** The sites a scope's document holds. */
export interface SharedSites {
  /** Each recorded site by its folder's name from {@link PageCopies.keyOf}. */
  readonly sites: ReadonlyMap<string, AdoptedSite>
  /** When each removed site was removed, by the same name. */
  readonly removed: ReadonlyMap<string, number>
}

/** The open `app-preview/sites` documents, by sync scope: an account, or `project-<id>` for a shared project. */
export class SiteDocuments {
  private readonly open = new Map<string, Promise<SyncDocument | undefined>>()
  /** The latest change of each open document that {@link SiteDocuments.keep} did not make, counted over them all. */
  private readonly changes = new Map<string, number>()
  private count = 0

  /**
   * @param ctx - the plugin's context; `sync` is read optionally.
   * @param arrived - told a scope whose document another device changed.
   */
  constructor(private readonly ctx: Context, private readonly arrived: (scope: string) => void) {}

  /**
   * Whether a scope's document is open or opening.
   * @param scope - the sync scope.
   * @returns true once {@link SiteDocuments.read} found sync serving the scope.
   */
  has(scope: string): boolean {
    return this.open.has(scope)
  }

  /**
   * Whether account sync serves a scope on this device, so its document can open.
   * @param scope - the sync scope.
   * @returns false without sync, and until this device holds the scope's key.
   */
  served(scope: string): boolean {
    return opensDocuments(this.ctx.get('sync')?.status(scope))
  }

  /**
   * A value that stays the same while a scope's document holds what {@link SiteDocuments.read} last answered and what
   * {@link SiteDocuments.keep} added to it.
   * @param scope - the sync scope.
   * @returns the value, 0 while sync does not serve the scope, or undefined for a document that has yet to open.
   */
  stamp(scope: string): number | undefined {
    return this.changes.get(scope) ?? (this.served(scope) ? undefined : 0)
  }

  private changedNow(scope: string): void {
    this.changes.set(scope, ++this.count)
  }

  private attach(scope: string): Promise<SyncDocument | undefined> {
    const existing = this.open.get(scope)
    if (existing !== undefined) return existing
    const sync = this.ctx.get('sync')
    if (sync === undefined || !this.served(scope)) return Promise.resolve(undefined)
    const opening = sync.openDocument(scope, DOCUMENT).then((handle) => {
      handle.doc.getMap<SiteEntry>(MAP).observe((_event, transaction: Transaction) => {
        if (transaction.local) return
        this.changedNow(scope)
        this.arrived(scope)
      })
      if (this.open.get(scope) === opening) this.changedNow(scope)
      return handle
    }, (error: unknown) => {
      // A document closed and opened anew meanwhile keeps its place.
      if (this.open.get(scope) === opening) this.open.delete(scope)
      this.ctx.logger.warn(`app-preview: opening the synced site records failed: ${String(error)}`)
      return undefined
    })
    this.open.set(scope, opening)
    return opening
  }

  private async map(scope: string): Promise<YMap<SiteEntry> | undefined> {
    return (await this.attach(scope))?.doc.getMap<SiteEntry>(MAP)
  }

  /**
   * Read a scope's sites, opening its document first.
   * @param scope - the sync scope.
   * @returns the sites and removals, or undefined while sync does not serve the scope.
   */
  async read(scope: string): Promise<SharedSites | undefined> {
    const map = await this.map(scope)
    if (map === undefined) return undefined
    const sites = new Map<string, AdoptedSite>()
    const removed = new Map<string, number>()
    for (const [key, entry] of map.entries() as Iterable<[string, Partial<{ site: unknown; removedAt: unknown }> | null]>) {
      if (typeof entry?.removedAt === 'number') {
        removed.set(key, entry.removedAt)
        continue
      }
      const site = siteIn(entry?.site)
      if (site !== undefined && PageCopies.keyOf(site.sessionId, site.folder) === key) sites.set(key, site)
    }
    return { sites, removed }
  }

  /**
   * Record a folder's site for the scope's other devices, in place of the entry before.
   * @param scope - the sync scope.
   * @param site - the site.
   */
  async keep(scope: string, site: AdoptedSite): Promise<void> {
    ;(await this.map(scope))?.set(PageCopies.keyOf(site.sessionId, site.folder), { site: plainSite(site) })
  }

  /**
   * Record that a folder's site was removed, such as with its conversation.
   * @param scope - the sync scope.
   * @param key - the folder's name from {@link PageCopies.keyOf}.
   */
  async forget(scope: string, key: string): Promise<void> {
    const map = await this.map(scope)
    const entry = map?.get(key)
    if (map !== undefined && (entry === undefined || !('removedAt' in entry))) {
      // After the site's last change, which a device whose clock is ahead may have recorded.
      map.set(key, { removedAt: laterThan(entry === undefined ? undefined : entry.site.changedAt ?? entry.site.createdAt) })
      this.changedNow(scope)
    }
  }

  /**
   * Close a scope's document, as when its documents started over under a new key or its project was left; the next
   * read opens it anew.
   * @param scope - the sync scope.
   */
  async close(scope: string): Promise<void> {
    const opening = this.open.get(scope)
    this.open.delete(scope)
    this.changes.delete(scope)
    ;(await opening)?.close()
  }

  /** Close every open document. */
  async dispose(): Promise<void> {
    await Promise.all([...this.open.keys()].map(scope => this.close(scope)))
  }
}
