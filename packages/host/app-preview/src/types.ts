/**
 * The event an open page follows to show which of a conversation's apps are published.
 * @module @aeven/host-app-preview/types
 */

import type { SessionId } from '@aeven/session/types'

/** Who may hear that a conversation's published sites changed. */
export interface PublishedSitesReach {
  /** The account the conversation belongs to; absent on a Host that authenticates nobody. */
  readonly owner?: string
  /** The shared project whose members share the conversation, when it is shared. */
  readonly project?: string
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * A conversation's sites were published, updated, renamed or unpublished, on this Host or on another device of
     * the account or shared project.
     * @mode emit
     * @param sessionId - the conversation.
     * @param folders - the folders whose sites are published now, as the site registry states them.
     * @param reach - the account and shared project the conversation belongs to.
     */
    'app-preview/published'(sessionId: SessionId, folders: readonly string[], reach: PublishedSitesReach): void
  }
}
