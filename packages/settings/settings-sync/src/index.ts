/**
 * Account sync Consumer for settings: every namespace registered with `reach: 'account'`, such as the file-sync
 * ignore patterns, is the same on every device of the account. Device namespaces (appearance, language, default
 * model, ports, paths, provider keys, device support) stay on the device, including those a Host keeps per account.
 * @module @aeven/settings-sync
 */
import type { Context } from '@deepseek-ai/cordis'
import type { Map as YMap, Transaction, YMapEvent } from 'yjs'
import type {} from '@aeven/settings'
import { accountNow, caughtUp, fieldTime, keepLaterFields, opensDocuments, WaitingKeys, writeField, type SyncDocument } from '@aeven/sync'

export const name = 'settings-sync'

export const inject = ['sync', 'settings']

const DOCUMENT = 'settings/account'

/** The document key that holds when a namespace's section was written. No namespace holds a `/`. */
const timeKey = (ns: string): string => `${ns}/at`

/** Whether two sections hold the same settings. A namespace reset to its defaults has no section, or an empty one. */
const same = (one: unknown, other: unknown): boolean => JSON.stringify(one ?? {}) === JSON.stringify(other ?? {})

/** The registered namespaces account sync carries. */
function accountNamespaces(ctx: Context): Set<string> {
  return new Set(ctx.settings.describe().filter(descriptor => descriptor.synced).map(descriptor => descriptor.ns as string))
}

/**
 * The raw user section of each account namespace that holds one, as `owner` keeps it: the account's own sections on
 * a provider that keeps them, otherwise the Host document's sections.
 */
async function userSections(ctx: Context, owner: string): Promise<Map<string, unknown>> {
  const sections = new Map<string, unknown>()
  for (const descriptor of await ctx.settings.describeFor(owner, { redactSecrets: true })) {
    if (descriptor.synced && descriptor.user !== undefined) sections.set(descriptor.ns, descriptor.user)
  }
  return sections
}

/**
 * Mirror the account namespaces of each account sync serves on this Host.
 * @param ctx - Host context with sync and settings.
 */
export function apply(ctx: Context): void {
  const open = new Map<string, Promise<SyncDocument | undefined>>()
  /** Every account whose sync reported here, also one whose document cannot open yet. */
  const accounts = new Set<string>()
  const waiting = new WaitingKeys(ctx, DOCUMENT)
  const perAccount = (): boolean => ctx.settings.accountSections

  /** Publish the sections changed here, and those the account turns out not to have. */
  const publish = async (owner: string, map: YMap<unknown>): Promise<void> => {
    const sections = await userSections(ctx, owner)
    map.doc?.transact(() => {
      waiting.publish(owner, ns => fieldTime(map, timeKey(ns)), (ns, at) => {
        if (!same(map.get(ns), sections.get(ns))) writeField(map, ns, sections.get(ns) ?? {}, timeKey, at)
      })
      if (!caughtUp(ctx.sync.status(owner))) return
      for (const [ns, section] of sections) if (!map.has(ns)) writeField(map, ns, section, timeKey)
    })
  }

  const take = async (owner: string, map: YMap<unknown>, keys: Iterable<string>): Promise<void> => {
    const namespaces = accountNamespaces(ctx)
    const current = await userSections(ctx, owner)
    for (const ns of keys) {
      const section = map.get(ns)
      // A section changed here meanwhile waits for its own publication.
      if (!namespaces.has(ns) || waiting.of(owner).has(ns) || typeof section !== 'object' || section === null) continue
      if (same(current.get(ns), section)) continue
      const write = perAccount() ? ctx.settings.writeFor(owner, ns, 'replace', section) : ctx.settings.replace(ns, section)
      write.catch((error: unknown) => {
        ctx.logger.warn(`settings sync: applying ${ns} failed: ${String(error)}`)
      })
    }
  }

  const failed = (error: unknown): void => {
    ctx.logger.warn(`settings sync: mirroring the account's settings failed: ${String(error)}`)
  }

  const attach = (owner: string): void => {
    accounts.add(owner)
    const existing = open.get(owner)
    if (existing !== undefined) {
      // The rest of the account's history may have arrived, which tells what its document lacks.
      void existing.then(handle => handle === undefined ? undefined : publish(owner, handle.doc.getMap<unknown>('sections'))).catch(failed)
      return
    }
    if (!opensDocuments(ctx.sync.status(owner))) return
    const opening = ctx.sync.openDocument(owner, DOCUMENT).then((handle) => {
      const map = handle.doc.getMap<unknown>('sections')
      map.observe((event: YMapEvent<unknown>, transaction: Transaction) => {
        if (transaction.local) return
        keepLaterFields(event, timeKey)
        void take(owner, map, event.keysChanged).catch(failed)
      })
      void publish(owner, map).then(() => take(owner, map, map.keys())).catch(failed)
      return handle
    }, (error: unknown) => {
      open.delete(owner)
      ctx.logger.warn(`settings sync: opening the account's settings failed: ${String(error)}`)
      return undefined
    })
    open.set(owner, opening)
  }

  ctx.on('sync/status', attach)
  // The account's documents started over under a new key; the next attach opens and seeds the document anew.
  ctx.on('sync/reset', (owner) => {
    const opening = open.get(owner)
    open.delete(owner)
    void opening?.then(handle => handle?.close())
  })
  /** Publish a section after it changed here; a section `take` stored equals the document's and changes nothing. */
  const changed = async (owner: string, ns: string): Promise<void> => {
    const at = accountNow()
    const map = (await open.get(owner))?.doc.getMap<unknown>('sections')
    if (map !== undefined && same(map.get(ns), (await userSections(ctx, owner)).get(ns))) return
    waiting.add(owner, ns, at)
    if (map !== undefined) await publish(owner, map)
  }
  // One Host document serves every account: a change to it is every synced account's change.
  ctx.on('settings/document-updated', (ns) => {
    if (perAccount() || !accountNamespaces(ctx).has(ns)) return
    for (const owner of accounts) void changed(owner, ns).catch(failed)
  })
  ctx.on('settings/account-updated', (owner, ns) => {
    if (perAccount() && accountNamespaces(ctx).has(ns)) void changed(owner, ns).catch(failed)
  })
  ctx.effect(() => async () => {
    for (const opening of open.values()) (await opening)?.close()
    open.clear()
  }, 'settings-sync.documents')
}
