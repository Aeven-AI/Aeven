/**
 * The default application of each file extension, as the desktop last listed it for a file, saved in the Host's
 * storage domain and carried into the app's index page, so a file's open button shows its application from the
 * first render instead of waiting for the desktop query.
 * @module @aeven/api-session-controller/src/default-applications
 */

import { extname } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { z } from 'zod'
import type {} from '@aeven/host-webserver'
import type { NativeFileApplication } from '@aeven/native-command'
import { defineDomain, domainTable, type KvTable } from '@aeven/storage-domain'

/** Page global in which the Host writes each extension's saved default application. */
export const DEFAULT_APPLICATIONS_GLOBAL = '__AVN_DEFAULT_APPLICATIONS__'

/** Page global in which the Host writes whether it opens paths on a desktop, which decides how a file's bar starts. */
export const OPENS_PATHS_GLOBAL = '__AVN_OPENS_PATHS__'

/** One extension's default application, as the open button draws it. */
export interface SavedApplication {
  readonly id: string
  readonly name: string
  readonly icon: string | null
}

const savedApplicationSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  icon: z.string().nullable(),
}) satisfies z.ZodType<SavedApplication>

/** One record per lower-case file extension, without its dot. */
export const defaultApplicationsDomainSpec = defineDomain({
  name: 'default_applications',
  version: 0,
  tables: {
    extensions: domainTable<string, SavedApplication>(savedApplicationSchema),
  },
})

/**
 * The extension a path's default application is saved under.
 * @param path - a file path.
 * @returns the lower-case extension without its dot, or undefined for a path without one.
 */
function extensionOf(path: string): string | undefined {
  const extension = extname(path).slice(1).toLowerCase()
  return extension === '' ? undefined : extension
}

/** Saves each extension's default application and carries the saved set into the index page. */
export class DefaultApplications {
  private table: KvTable<string, SavedApplication> | undefined
  private readonly ctx: Context

  /**
   * @param ctx - Host context; the saved set is kept only where the storage domain is composed.
   * @param shown - whether this Host opens files on a desktop, which is when the open button shows.
   */
  constructor(ctx: Context, shown: () => boolean) {
    this.ctx = ctx
    ctx.inject(['storageDomain'], async (storageCtx) => {
      const closed = new AbortController()
      storageCtx.effect(() => () => {
        closed.abort()
        this.table = undefined
      }, 'session-controller.default-applications')
      let domain: Awaited<ReturnType<typeof storageCtx.storageDomain.open<typeof defaultApplicationsDomainSpec>>>
      try {
        domain = await storageCtx.storageDomain.open(defaultApplicationsDomainSpec)
      } catch (error: unknown) {
        // Storage that closed while the domain opened belongs to a Host going away; any other failure is reported.
        if (!closed.signal.aborted) throw error
        return
      }
      if (!closed.signal.aborted) this.table = domain.table('extensions')
    })
    ctx.on('webserver/index-inject', (table) => {
      table.push({ kind: 'global', name: OPENS_PATHS_GLOBAL, value: shown() })
      if (!shown() || this.table === undefined) return
      table.push({ kind: 'global', name: DEFAULT_APPLICATIONS_GLOBAL, value: Object.fromEntries(this.table.entries()) })
    })
  }

  /**
   * Save the default application of a file's extension from a fresh desktop listing.
   * @param path - the listed file.
   * @param applications - the desktop's handlers for it.
   * @returns resolution once the saved set holds the listing's default, or the failed write is logged; the listing
   * itself stands either way.
   */
  async remember(path: string, applications: readonly NativeFileApplication[]): Promise<void> {
    const extension = extensionOf(path)
    const table = this.table
    if (extension === undefined || table === undefined) return
    const preferred = applications.find(application => application.default)
    const saved = table.get(extension)
    try {
      if (preferred === undefined) {
        if (saved !== undefined) await table.delete(extension)
      } else if (saved?.id !== preferred.id || saved.name !== preferred.name || saved.icon !== preferred.icon) {
        await table.put(extension, { id: preferred.id, name: preferred.name, icon: preferred.icon })
      }
    } catch (error: unknown) {
      this.ctx.logger('session-controller').warn(`saving the default application of .${extension} failed: ${String(error)}`)
    }
  }
}
