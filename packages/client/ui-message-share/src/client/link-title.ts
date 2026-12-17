/**
 * What the owner's link manager calls a link.
 * @module @aeven/client-ui-message-share/client/link-title
 */

import type { MessageShareLink } from '@aeven/host-message-share/types'

/**
 * A link as the owner's list names it: a shared response by its conversation's title, which the public page never
 * shows, and a shared file, or a response whose conversation has no title here, by the title the link is stored under.
 * @param link - the link as the Aeven API lists it.
 * @param conversationTitle - the title of the conversation the link belongs to, when this page knows it.
 * @returns the link under the title the list shows.
 */
export function ownerTitled(link: MessageShareLink, conversationTitle: string | undefined): MessageShareLink {
  return link.kind === 'message' && conversationTitle !== undefined && conversationTitle !== ''
    ? { ...link, title: conversationTitle }
    : link
}
