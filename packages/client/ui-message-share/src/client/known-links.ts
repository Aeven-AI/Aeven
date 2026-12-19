/**
 * What this page already knows about which messages and files have a link, from the Created page's badges and from
 * earlier share dialogs, so the share dialog opens on its link at once while the Host is asked again behind it.
 * @module @aeven/client-ui-message-share/client/known-links
 */

import type { MessageShareId, MessageShareLink } from '@aeven/host-message-share/types'

/** The last answer per message or file: its link, or null for one without a link. */
export class KnownLinks {
  private readonly links = new Map<string, MessageShareLink | null>()

  /**
   * The last answer for an item.
   * @param key - the item: its Session and message, or its Session, path and copy.
   * @returns its link, null when it has none, or undefined when nothing has asked yet.
   */
  get(key: string): MessageShareLink | null | undefined {
    return this.links.get(key)
  }

  /**
   * Keep the answer for an item.
   * @param key - the item, as {@link get} names it.
   * @param link - its link, or null when it has none.
   */
  keep(key: string, link: MessageShareLink | null): void {
    this.links.set(key, link)
  }

  /**
   * Record that a link was deleted.
   * @param shareId - the deleted link.
   */
  removed(shareId: MessageShareId): void {
    for (const [key, link] of this.links) {
      if (link?.shareId === shareId) this.links.set(key, null)
    }
  }
}
