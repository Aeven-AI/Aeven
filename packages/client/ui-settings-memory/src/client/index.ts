/** Settings → Memory: the signed-in user's memories, standing facts, and learned procedures, over the memoryManager Remote. */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type {} from '@aeven/client-locale/client'
import type {} from '@aeven/client-ui-settings/client'
import type {} from '@aeven/client-ui-renderer/client'
import type {} from '@aeven/api-session-controller/client'
import type { ManagedMemory, RemoteResult } from '@aeven/api-remotes/client'
import { MemorySection, type MemorySectionInjected } from './MemorySection.tsx'
import { en, es, zh, type MemoryLocaleKey } from './locales.ts'
import { ImportUploadError, uploadImport } from './import-upload.ts'

export type { MemorySectionInjected, MemorySectionProps } from './MemorySection.tsx'
export type { MemoryLocaleKey } from './locales.ts'

declare module '@aeven/client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Settings → Memory copy. */
    'settings.memory': MemoryLocaleKey
  }
}

/** Dictionary namespace owned by this plugin. */
export const NS = 'settings.memory'

/** Changes of a device that catches up arrive table by table; the page reads once after the last of them. */
const SETTLE_MS = 400

/** Services required by the Settings registration and the generated Remote face. */
export const inject = ['slots', 'locale', 'remote', 'remote.memoryManager', 'sessions']

/**
 * Unwrap one Remote result.
 * @param result - Remote outcome.
 * @returns the value.
 * @throws when the Remote call failed.
 */
async function value<T>(result: Promise<RemoteResult<T>>): Promise<T> {
  const settled = await result
  if (!settled.ok) throw new Error(`memoryManager: ${settled.error.code}: ${settled.error.message}`)
  return settled.value
}

/**
 * Register the Memory section once the `settings.section` declaration is on the ledger.
 * @param ctx - client root context.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, es }), 'ui-settings-memory: dictionaries')

  const t = ctx.locale.bind(NS)
  const remote = ctx.remote.memoryManager
  const listeners = { memory: new Set<() => void>(), facts: new Set<() => void>() }
  const pending = new Map<keyof typeof listeners, ReturnType<typeof setTimeout>>()
  const changed = (kind: keyof typeof listeners): void => {
    if (listeners[kind].size === 0) return
    clearTimeout(pending.get(kind))
    pending.set(kind, setTimeout(() => {
      pending.delete(kind)
      for (const listener of listeners[kind]) listener()
    }, SETTLE_MS))
  }
  ctx.remote.$on('sync/changed', (_owner, kind) => { if (kind === 'memory' || kind === 'facts') changed(kind) })
  ctx.on('connection/reset', () => { changed('memory'); changed('facts') })
  ctx.effect(() => () => { for (const timer of pending.values()) clearTimeout(timer) }, 'ui-settings-memory: pending reads')
  const operations: MemorySectionInjected = {
    onChange: (kind, listener) => {
      listeners[kind].add(listener)
      return () => { listeners[kind].delete(listener) }
    },
    memories: request => value(remote.memories(request)),
    editMemory: (id, summary) => value(remote.editMemory(id, summary)),
    forgetMemory: id => value(remote.forgetMemory(id)),
    invariants: () => value(remote.invariants()),
    addInvariant: text => value(remote.addInvariant(text)),
    editInvariant: (id, text) => value(remote.editInvariant(id, text)),
    removeInvariant: id => value(remote.removeInvariant(id)),
    procedures: () => value(remote.procedures()),
    procedure: id => value(remote.procedure(id)),
    editProcedure: (id, summary) => value(remote.editProcedure(id, summary)),
    openConversation: (sessionId) => { ctx.sessions.open(sessionId as ManagedMemory['sessionId']) },
    importFile: async (file, onStage) => {
      const uploadId = await uploadImport(file, onStage)
      const sessionId = await ctx.sessions.create()
      ctx.sessions.open(sessionId)
      const session = ctx.sessions.binding(sessionId)?.session
      if (session === undefined) throw new ImportUploadError('UPLOAD_FAILED', 'the new conversation is not reachable')
      const sent = await session.prompt([{ type: 'text', text: t('import.prompt') }, { type: 'file', uploadId }], 'queue')
      if (!sent.ok) throw new ImportUploadError('UPLOAD_FAILED', sent.error.message)
    },
  }

  ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'memory',
    order: 40,
    label: () => t('nav'),
    locale: NS,
    inject: () => operations,
  }, MemorySection))
}
