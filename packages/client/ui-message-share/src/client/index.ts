/**
 * Message share plugin, browser half: the share action in the
 * conversation.chat.assistant-actions strip, placed before branch, with its
 * share dialog and the shared-link manager. Every call goes through the
 * generated messageShare Remote; the Host builds the snapshot from the Session
 * log and the Aeven API files each link under the signed-in account.
 * @module @aeven/client-ui-message-share/client
 */

import type { Context as ClientContext } from '@deepseek-ai/cordis'
import type { RemoteResult } from '@aeven/api-remotes/client'
import type { MessageShareLink, MessageSharePreview, MessageShareResult } from '@aeven/host-message-share/types'
// Type-only: pulls the generated Remote API and ctx.remote merge through the Client assembly boundary.
import type {} from '@aeven/api-remotes/client'
// Type-only: pulls the ui-conversation SlotMap merge (the assistant-actions entry).
import type {} from '@aeven/client-ui-conversation/client'
// Type-only: pulls the locale plugin's Context merge (ctx.locale).
import type {} from '@aeven/client-locale/client'
// Type-only: pulls the SlotRegistry service merge (ctx.slots).
import type {} from '@aeven/client-ui-renderer/client'
import type {} from '@aeven/client-ui-chat/client'
import type {} from '@aeven/client-ui-session/client'
// Type-only: pulls the ctx.settingsScope Context merge and the settings.general.item slot.
import type {} from '@aeven/client-ui-settings/client'
import { ShareAction } from './ShareAction.tsx'
import { fileShareDialog, type ShareLinks } from './FileShare.tsx'
import { IncludePromptRow, type IncludePromptRowInjected } from './IncludePromptRow.tsx'
import { IncludePromptPolicy, MESSAGE_SHARE_SETTINGS_NAMESPACE, type MessageShareSettings } from './include-prompt.ts'
import type { MessageShareInjected, ShareOutcome } from './slots.ts'
import { DrawnCards } from './drawn-cards.ts'
import { ownerTitled } from './link-title.ts'
import { en, es, zh } from './locales.ts'

export type { MessageShareActionProps, MessageShareInjected, ShareOutcome } from './slots.ts'
export type { FileShareDialogProps, ShareLinks } from './FileShare.tsx'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Public links for workspace files: the Share dialog the Files pane and the Created page open, and which files have a link. */
    shareLinks: ShareLinks
  }
}
export type { MessageShareKey } from './locales.ts'

/** Dictionary namespace owned by this plugin. */
const NS = 'share'

/** Preview cards kept for reopening the share dialog: each is a 1200×800 PNG of a few hundred kilobytes. */
const DRAWN_CARDS_KEPT = 16

/** Required services: the slot registry, the Remote namespace, the copy, the account's settings, and its conversations. */
export const inject = ['slots', 'remote', 'remote.messageShare', 'locale', 'settingsScope', 'sessions']

/**
 * Fold the carrier result and the Host's business result into one outcome;
 * a carrier failure reads as the API being unavailable.
 * @param carried - the Remote call's settled result.
 * @returns the value, or the failure code.
 */
function outcome<T>(carried: RemoteResult<MessageShareResult<T>>): ShareOutcome<T> {
  if (!carried.ok) return { ok: false, code: 'unavailable' }
  const result = carried.value
  return result.ok ? { ok: true, value: result.value } : { ok: false, code: result.error.code }
}

/**
 * Client plugin body: the per-message share entry.
 * @param ctx - client root context.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en, es }), 'ui-message-share: dictionaries')
  const includePrompt = new IncludePromptPolicy(
    ctx.settingsScope.bind<MessageShareSettings>({ namespace: MESSAGE_SHARE_SETTINGS_NAMESPACE }),
  )
  ctx.slots.inject('settings.general.item', () => ctx.slots.register({
    name: 'settings.general.item',
    id: 'share-include-prompt',
    // Under the Advanced switch (990), after Notifications (991) and Use your Chrome (992).
    order: 993,
    locale: NS,
    inject: (): IncludePromptRowInjected => ({
      hooks: { includePrompt: includePrompt.enabled },
      setIncludePrompt: (enabled) => { includePrompt.setEnabled(enabled) },
    }),
  }, IncludePromptRow))

  const titled = (link: MessageShareLink): MessageShareLink =>
    ownerTitled(link, ctx.sessions.list.getSnapshot().byId[link.sessionId]?.title)
  const list: MessageShareInjected['list'] = async (cursor) => {
    const page = outcome(await ctx.remote.messageShare.list(cursor === undefined ? {} : { cursor }))
    return page.ok ? { ok: true, value: { ...page.value, items: page.value.items.map(titled) } } : page
  }
  const remove: MessageShareInjected['remove'] = async shareId => outcome(await ctx.remote.messageShare.delete({ shareId }))
  const removeAll: MessageShareInjected['removeAll'] = async () => outcome(await ctx.remote.messageShare.deleteAll())
  const drawnCards = new DrawnCards(DRAWN_CARDS_KEPT)
  const kept = (key: string, card: ShareOutcome<MessageSharePreview>): ShareOutcome<MessageSharePreview> => {
    if (card.ok) drawnCards.keep(key, card.value)
    return card
  }
  const fileKey = (sessionId: string, path: string, copy: string | undefined): string => JSON.stringify(['file', sessionId, path, copy ?? null])
  const messageKey = (sessionId: string, messageId: string): string => JSON.stringify(['message', sessionId, messageId])
  ctx.provide('shareLinks', {
    FileShareDialog: fileShareDialog((sessionId, path, copy) => ({
      share: async () => outcome(await ctx.remote.messageShare.createFile({ sessionId, path, ...copy === undefined ? {} : { copy } })),
      preview: async () => kept(
        fileKey(sessionId, path, copy),
        outcome(await ctx.remote.messageShare.previewFile({ sessionId, path, ...copy === undefined ? {} : { copy } })),
      ),
      drawn: () => drawnCards.last(fileKey(sessionId, path, copy)),
      existing: async () => {
        const file = { sessionId, path, ...copy === undefined ? {} : { copy } }
        const found = outcome(await ctx.remote.messageShare.fileLinks({ files: [file] }))
        return found.ok ? { ok: true, value: found.value.links[0]?.link ?? null } : found
      },
      list,
      remove,
      removeAll,
    }), ctx.locale.bind(NS)),
    fileLinks: async files => outcome(await ctx.remote.messageShare.fileLinks({ files })),
  })

  ctx.slots.inject('conversation.chat.assistant-actions', () => ctx.slots.register({
    name: 'conversation.chat.assistant-actions',
    id: 'share',
    // After feedback (10) and read aloud (20), so the action sits directly before branch.
    order: 30,
    locale: NS,
    inject: (sessionId): MessageShareInjected => ({
      hooks: { includePrompt: includePrompt.enabled },
      share: async messageId => outcome(await ctx.remote.messageShare.create({ sessionId, messageId })),
      preview: async messageId => kept(
        messageKey(sessionId, messageId),
        outcome(await ctx.remote.messageShare.preview({ sessionId, messageId })),
      ),
      drawn: messageId => drawnCards.last(messageKey(sessionId, messageId)),
      existing: async (messageId) => {
        const found = outcome(await ctx.remote.messageShare.messageLink({ sessionId, messageId }))
        return found.ok ? { ok: true, value: found.value.link } : found
      },
      list,
      remove,
      removeAll,
    }),
  }, ShareAction))
}
