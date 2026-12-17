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
import type { MessageShareFileRequest, MessageShareId, MessageShareLink, MessageSharePreview, MessageShareResult } from '@aeven/host-message-share/types'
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
import { fileShareDialog, type FilePictures, type ShareLinks } from './FileShare.tsx'
import { IncludePromptRow, type IncludePromptRowInjected } from './IncludePromptRow.tsx'
import { IncludePromptPolicy, MESSAGE_SHARE_SETTINGS_NAMESPACE, type MessageShareSettings } from './include-prompt.ts'
import type { MessageShareInjected, ShareOutcome } from './slots.ts'
import { DrawnCards } from './drawn-cards.ts'
import { KnownLinks } from './known-links.ts'
import { ownerTitled } from './link-title.ts'
import { en, es, zh } from './locales.ts'

export type { MessageShareActionProps, MessageShareInjected, ShareOutcome } from './slots.ts'
export type { FilePictures, FileShareDialogProps, PicturedFile, ShareLinks } from './FileShare.tsx'
export type { MessageShareFileRequest } from '@aeven/host-message-share/types'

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
  const knownLinks = new KnownLinks()
  const known = <L extends MessageShareLink | null>(key: string, link: ShareOutcome<L>): ShareOutcome<L> => {
    if (link.ok) knownLinks.keep(key, link.value)
    return link
  }
  const remove: MessageShareInjected['remove'] = async (shareId) => {
    const removed = outcome(await ctx.remote.messageShare.delete({ shareId }))
    if (removed.ok) knownLinks.removed(shareId)
    return removed
  }
  const drawnCards = new DrawnCards(DRAWN_CARDS_KEPT)
  const kept = (key: string, card: ShareOutcome<MessageSharePreview>): ShareOutcome<MessageSharePreview> => {
    if (card.ok) drawnCards.keep(key, card.value)
    return card
  }
  const fileKey = (sessionId: string, path: string, copy: string | undefined): string => JSON.stringify(['file', sessionId, path, copy ?? null])
  const messageKey = (sessionId: string, messageId: string): string => JSON.stringify(['message', sessionId, messageId])
  // Which file each link shares, by `fileKey` without its copy: a listed link names its file only by a hash.
  const linkedFiles = new Map<MessageShareId, string>()
  const linked = (file: MessageShareFileRequest, link: ShareOutcome<MessageShareLink>): ShareOutcome<MessageShareLink> => {
    if (link.ok) linkedFiles.set(link.value.shareId, fileKey(file.sessionId, file.path, undefined))
    return link
  }
  const fileLinks: ShareLinks['fileLinks'] = async (files) => {
    const found = outcome(await ctx.remote.messageShare.fileLinks({ files }))
    if (found.ok) {
      const links = new Map(found.value.links.map(({ sessionId, path, link }) => [fileKey(sessionId, path, undefined), link]))
      for (const file of files) {
        const link = links.get(fileKey(file.sessionId, file.path, undefined)) ?? null
        knownLinks.keep(fileKey(file.sessionId, file.path, file.copy), link)
        if (link !== null) linked(file, { ok: true, value: link })
      }
    }
    return found
  }
  let filePictures: FilePictures | undefined
  const thumbnails: MessageShareInjected['thumbnails'] = async (links, show) => {
    const shared = links.filter(link => link.kind === 'file')
    if (shared.length === 0) return
    const pictured = await filePictures?.(new Set(shared.map(link => link.sessionId))) ?? []
    const urls = new Map(pictured.map(({ file, urls }) => [fileKey(file.sessionId, file.path, undefined), urls]))
    const urlsOf = (link: MessageShareLink): readonly string[] => urls.get(linkedFiles.get(link.shareId) ?? '') ?? []
    const unplaced = shared.filter(link => !linkedFiles.has(link.shareId))
    show(new Map(shared.filter(link => !unplaced.includes(link)).map(link => [link.shareId, urlsOf(link)])))
    if (unplaced.length === 0) return
    const sessions = new Set(unplaced.map(link => link.sessionId))
    const asked = pictured.filter(({ file }) => sessions.has(file.sessionId)).map(({ file }) => file)
    if (asked.length > 0) await fileLinks(asked)
    show(new Map(unplaced.map(link => [link.shareId, urlsOf(link)])))
  }
  const existingFile = async (file: MessageShareFileRequest): Promise<ShareOutcome<MessageShareLink | null>> => {
    const found = await fileLinks([file])
    return found.ok ? { ok: true, value: found.value.links[0]?.link ?? null } : found
  }
  // A dialog opened while its file's card is being drawn waits for that drawing instead of asking for a second one.
  const drawing = new Map<string, Promise<ShareOutcome<MessageSharePreview>>>()
  const drawFile = async (file: MessageShareFileRequest): Promise<ShareOutcome<MessageSharePreview>> => {
    const key = fileKey(file.sessionId, file.path, file.copy)
    const running = drawing.get(key)
    if (running !== undefined) return await running
    const drawn = ctx.remote.messageShare.previewFile(file).then(card => kept(key, outcome(card))).finally(() => { drawing.delete(key) })
    drawing.set(key, drawn)
    return await drawn
  }
  // The stored card loaded ahead of its dialog, held so the browser keeps it decoded.
  let ahead: HTMLImageElement | undefined
  ctx.provide('shareLinks', {
    FileShareDialog: fileShareDialog((sessionId, path, copy) => {
      const file = { sessionId, path, ...copy === undefined ? {} : { copy } }
      const key = fileKey(sessionId, path, copy)
      return {
        share: async () => linked(file, known(key, outcome(await ctx.remote.messageShare.createFile(file)))),
        preview: async () => await drawFile(file),
        drawn: () => drawnCards.last(key),
        known: () => knownLinks.get(key),
        existing: async () => await existingFile(file),
        list,
        thumbnails,
        remove,
      }
    }, ctx.locale.bind(NS)),
    fileLinks,
    registerPictures: (pictures) => {
      filePictures = pictures
      return () => { if (filePictures === pictures) filePictures = undefined }
    },
    prepare: async (file, draw) => {
      const key = fileKey(file.sessionId, file.path, file.copy)
      let link = knownLinks.get(key)
      if (link === undefined) {
        const found = await existingFile(file)
        if (!found.ok) return
        link = found.value
      }
      if (link?.card !== undefined) {
        if (ahead?.src === link.card) return
        ahead = new Image()
        ahead.src = link.card
      } else if (draw && drawnCards.last(key) === undefined) await drawFile(file)
    },
  })

  ctx.slots.inject('conversation.chat.assistant-actions', () => ctx.slots.register({
    name: 'conversation.chat.assistant-actions',
    id: 'share',
    // After feedback (10) and read aloud (20), so the action sits directly before branch.
    order: 30,
    locale: NS,
    inject: (sessionId): MessageShareInjected => ({
      hooks: { includePrompt: includePrompt.enabled },
      share: async messageId => known(
        messageKey(sessionId, messageId),
        outcome(await ctx.remote.messageShare.create({ sessionId, messageId })),
      ),
      preview: async messageId => kept(
        messageKey(sessionId, messageId),
        outcome(await ctx.remote.messageShare.preview({ sessionId, messageId })),
      ),
      drawn: messageId => drawnCards.last(messageKey(sessionId, messageId)),
      known: messageId => knownLinks.get(messageKey(sessionId, messageId)),
      existing: async (messageId) => {
        const found = outcome(await ctx.remote.messageShare.messageLink({ sessionId, messageId }))
        return known(messageKey(sessionId, messageId), found.ok ? { ok: true, value: found.value.link } : found)
      },
      list,
      thumbnails,
      remove,
    }),
  }, ShareAction))
}
