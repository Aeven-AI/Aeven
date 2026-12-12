/** Which members a message of a shared project's chat mentions by `@` and their name. */

/**
 * The members a message mentions: each whose name follows an `@` as a word of its own, case ignored, other than the
 * member who wrote it. A name the `@` menu inserted reads the same as one typed by hand.
 * @param text - the message's text.
 * @param members - the project's members, as their names by account id.
 * @param sender - the account that wrote the message.
 * @returns the mentioned accounts, in the members' order.
 */
export function mentionedMembers(text: string, members: ReadonlyMap<string, string>, sender: string): string[] {
  if (!text.includes('@')) return []
  return [...members].filter(([userId, name]) => {
    if (userId === sender || name.trim() === '') return false
    const escaped = name.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    return new RegExp(`(?:^|[^\\p{L}\\p{N}_])@${escaped}(?![\\p{L}\\p{N}_])`, 'iu').test(text)
  }).map(([userId]) => userId)
}
