/**
 * Group-chat rules of a shared project's chat that the Host and the chat view both apply.
 * @module
 */

import type { SessionEvent } from './types.ts'

const CALLS_AEVEN = /(?:^|[^\p{L}\p{N}_])@(?:aeven|æven)(?![\p{L}\p{N}_])/iu

/**
 * Whether a message calls Æven in a shared project's chat, where members write to each other and Æven answers only
 * when called: its text names `@aeven`, `@Æven` or `@æven`, in any letter case, as a word of its own.
 * @param content - the message's content.
 * @returns true when the message calls Æven.
 */
export function callsAeven(content: readonly { readonly type: string; readonly text?: string }[]): boolean {
  return content.some(part => part.type === 'text' && part.text !== undefined && CALLS_AEVEN.test(part.text))
}

/**
 * Whether a shared project's chat shows members who joined later its history from before they joined: the latest
 * `group/history` event decides, and a chat that has none shows it.
 * @param events - the chat's events, oldest first.
 * @returns true when every member reads the whole history.
 */
export function historyShared(events: readonly SessionEvent[]): boolean {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index] as SessionEvent
    if (event.type === 'group/history') return event.data.shared
  }
  return true
}

/**
 * The first event a member may read of a shared project's chat. While the chat hides earlier history, a member who
 * joined after the chat began reads from the first event logged at or after their join time; otherwise from the start.
 * @param events - the chat's events, oldest first.
 * @param joinedAt - when the reader joined the project in epoch milliseconds, or undefined when the reader reads the
 *   whole chat, as `IdentityUsers.historyStart` answers.
 * @returns the seq of the first readable event, or the seq after the last event when none is.
 */
export function readableFrom(events: readonly SessionEvent[], joinedAt: number | undefined): number {
  if (joinedAt === undefined || historyShared(events)) return 0
  const first = events.find(event => event.time >= joinedAt)
  return first?.seq ?? (events.at(-1)?.seq ?? -1) + 1
}

/**
 * The events of a shared project's chat a member may read, as {@link readableFrom} bounds them.
 * @param events - the chat's events, oldest first.
 * @param joinedAt - when the reader joined the project in epoch milliseconds, or undefined when the reader reads the
 *   whole chat.
 * @returns `events` itself when the reader reads all of them, otherwise those from the bound on.
 */
export function readableEvents<E extends SessionEvent>(events: readonly E[], joinedAt: number | undefined): readonly E[] {
  const from = readableFrom(events, joinedAt)
  return from === 0 ? events : events.filter(event => event.seq >= from)
}
