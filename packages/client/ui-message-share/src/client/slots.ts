/**
 * The share entry's injected face. The target
 * 'conversation.chat.assistant-actions' slot is declared and typed by
 * ui-conversation; this package only contributes the entry, so no SlotMap
 * merge lives here.
 * @module @aeven/client-ui-message-share/client/slots
 */

import type { SnapshotStore } from '@aeven/client-store'
import type { InjectFace, PropsLocale, PropsRuntime } from '@aeven/client-ui-slots'
import type {} from '@aeven/client-ui-conversation/client'
import type { MessageId } from '@aeven/api-remotes/client'
import type {
  MessageShareCursor, MessageShareDeleteValue, MessageShareFailureCode,
  MessageShareId, MessageShareLink, MessageShareListValue, MessageSharePreview,
} from '@aeven/host-message-share/types'
// Type-only: pulls this package's LocaleNamespaceMap merge (the 'share' seat).
import type {} from './locales.ts'

/** A settled share call: its value, or the failure code the dialogs translate. */
export type ShareOutcome<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly code: MessageShareFailureCode }

/** The link verbs one Session's share entries call. */
export interface MessageShareInjected {
  hooks: {
    /** Whether a link also shows the question, bound as useIncludePrompt; the dialog says what becomes public. */
    includePrompt: SnapshotStore<boolean>
  }
  /**
   * Publish one assistant message, or refresh the link it already has.
   * @param messageId - the finalized assistant message.
   */
  share: (messageId: MessageId) => Promise<ShareOutcome<MessageShareLink>>
  /**
   * Draw the card the message's link will unfurl with; nothing is published.
   * @param messageId - the finalized assistant message.
   */
  preview: (messageId: MessageId) => Promise<ShareOutcome<MessageSharePreview>>
  /**
   * The card last drawn for the message in this page, shown while it is drawn again.
   * @param messageId - the finalized assistant message.
   * @returns the card, or undefined when none was drawn yet.
   */
  drawn: (messageId: MessageId) => MessageSharePreview | undefined
  /**
   * The link this page last saw on the message, shown while {@link existing} asks again.
   * @param messageId - the finalized assistant message.
   * @returns the link, null when it had none, or undefined when nothing asked yet.
   */
  known: (messageId: MessageId) => MessageShareLink | null | undefined
  /**
   * Find the link the message already has; null when it has none.
   * @param messageId - the finalized assistant message.
   */
  existing: (messageId: MessageId) => Promise<ShareOutcome<MessageShareLink | null>>
  /**
   * Read one page of the signed-in account's links, newest first.
   * @param cursor - the previous page's cursor; absent for the first page.
   */
  list: (cursor?: MessageShareCursor) => Promise<ShareOutcome<MessageShareListValue>>
  /**
   * Find the shared files' own thumbnails, the pictures their Created cards show.
   * @param links - the links to find them for.
   * @param show - takes each file link's picture addresses, in the order to try them, empty for a file without one:
   * first those of the files this page knows, then those the Host had to place. A message's link is left out.
   */
  thumbnails: (
    links: readonly MessageShareLink[], show: (found: ReadonlyMap<MessageShareId, readonly string[]>) => void,
  ) => Promise<void>
  /**
   * Delete one link.
   * @param shareId - the link to delete.
   */
  remove: (shareId: MessageShareId) => Promise<ShareOutcome<MessageShareDeleteValue>>
}

/** Full props of one assistant-message share entry. */
export type MessageShareActionProps =
  PropsRuntime<'conversation.chat.assistant-actions'>
  & InjectFace<MessageShareInjected>
  & PropsLocale<'share'>
