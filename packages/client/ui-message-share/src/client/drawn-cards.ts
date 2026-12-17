/**
 * The preview cards the share dialog drew in this page, by the message or file they show, so the dialog reopened on
 * it shows its last card at once while the Host is asked for it again.
 * @module @aeven/client-ui-message-share/client/drawn-cards
 */

import type { MessageSharePreview } from '@aeven/host-message-share/types'

/** The last drawn cards, least recently used first; past `limit` the oldest is dropped. */
export class DrawnCards {
  private readonly cards = new Map<string, MessageSharePreview>()

  /**
   * @param limit - cards kept at most.
   */
  constructor(private readonly limit: number) {}

  /**
   * The card last drawn for an item.
   * @param key - the item: its Session and message, or its Session, path and copy.
   * @returns the card, or undefined when none was drawn in this page.
   */
  last(key: string): MessageSharePreview | undefined {
    const card = this.cards.get(key)
    if (card === undefined) return undefined
    this.cards.delete(key)
    this.cards.set(key, card)
    return card
  }

  /**
   * Keep the card just drawn for an item.
   * @param key - the item, as {@link last} names it.
   * @param card - the card.
   */
  keep(key: string, card: MessageSharePreview): void {
    this.cards.delete(key)
    this.cards.set(key, card)
    for (const oldest of this.cards.keys()) {
      if (this.cards.size <= this.limit) break
      this.cards.delete(oldest)
    }
  }
}
