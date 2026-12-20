/**
 * New-message detection for `whatsapp` event triggers, and what a run may do for a person it does not know. A poll
 * reads messages a linked number already received and starts no model turn; what one person sent since the last poll
 * wakes a bot once.
 */
import type { WhatsAppEventFilter, WhatsAppMessage, WhatsAppSender } from './types.ts'

/** Most message ids a cursor keeps, newest first. */
const CURSOR_LIMIT = 1_000
/** How far back a Host that was off looks for messages, in milliseconds. */
const LOOK_BACK_MS = 2 * 86_400_000

/** What a Host remembers of one linked number: the instant it began to watch it, and the messages it has seen since. */
export interface WhatsAppCursor {
  readonly seen: string[]
  readonly since?: string | undefined
}

/** What one person sent since the last poll, as one event. */
export interface WhatsAppArrival {
  readonly sender: Omit<WhatsAppSender, 'known'>
  readonly name: string
  readonly messages: readonly WhatsAppMessage[]
}

/**
 * The instant to read messages from.
 * @param cursor - the number's cursor, or undefined before the first poll.
 * @param now - the current instant, in milliseconds since the epoch.
 * @returns an ISO instant; a first poll reads from now on, so nothing received earlier wakes a bot.
 */
export function readFrom(cursor: WhatsAppCursor | undefined, now: number): string {
  // WhatsApp dates messages in whole seconds.
  const start = cursor?.since === undefined ? Math.floor(now / 1_000) * 1_000 : Date.parse(cursor.since)
  return new Date(Math.max(start, now - LOOK_BACK_MS)).toISOString()
}

/**
 * Group the messages a cursor has not seen by the person who sent them.
 * @param messages - the messages read since {@link readFrom}, in any order.
 * @param cursor - the number's cursor, or undefined before the first poll.
 * @param since - the instant the messages were read from.
 * @returns each person's new messages, oldest first, and the cursor to store.
 */
export function newWhatsApp(
  messages: readonly WhatsAppMessage[], cursor: WhatsAppCursor | undefined, since: string,
): { arrivals: WhatsAppArrival[]; cursor: WhatsAppCursor } {
  const ordered = [...messages].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))
  const key = (message: WhatsAppMessage): string => `${message.chat}:${message.id}`
  const known = new Set(cursor?.seen)
  const chats = new Map<string, WhatsAppMessage[]>()
  for (const message of ordered) {
    if (known.has(key(message))) continue
    chats.set(message.chat, [...chats.get(message.chat) ?? [], message])
  }
  const seen = [...new Set([...ordered.map(key).reverse(), ...known])]
  const oldest = ordered[0]
  return {
    arrivals: [...chats.values()].flatMap((sent) => {
      const last = sent.at(-1)
      if (last === undefined) return []
      const sender = { account: last.account, chat: last.chat, ...last.phone === undefined ? {} : { phone: last.phone } }
      return [{ sender, name: last.name, messages: sent }]
    }),
    // A cursor too small for every id forgets the oldest; reading then starts after them, so none comes back as new.
    cursor: { seen: seen.slice(0, CURSOR_LIMIT), since: seen.length > CURSOR_LIMIT && oldest !== undefined ? oldest.at : since },
  }
}

/** The digits of a phone number. */
const digits = (value: string): string => value.replace(/\D/g, '')

/**
 * Whether what one person sent passes a trigger's filter.
 * @param filter - the trigger's filter.
 * @param arrival - the person's new messages.
 * @returns whether the person's number is listed, when numbers are, and one message holds the text, when it is given.
 */
export function matchesWhatsApp(filter: WhatsAppEventFilter, arrival: WhatsAppArrival): boolean {
  const { numbers, text } = filter
  const phone = arrival.sender.phone
  if (namesPeople(filter) && (phone === undefined || numbers?.some(number => digits(number) === digits(phone)) !== true)) return false
  return text === undefined || arrival.messages.some(message => message.text.toLowerCase().includes(text.toLowerCase()))
}

/**
 * Whether a trigger is woken only by people its owner named.
 * @param filter - the trigger's filter.
 * @returns false when anybody who writes wakes the bot.
 */
export function namesPeople(filter: WhatsAppEventFilter): boolean {
  return filter.numbers !== undefined && filter.numbers.length > 0
}

/**
 * The lines a run reads about what one person sent.
 * @param arrival - the person's new messages.
 * @param maxLength - most characters of the messages together.
 * @returns the event text, with the tool that answers.
 */
export function describeWhatsApp(arrival: WhatsAppArrival, maxLength: number): string {
  const { account, chat, phone } = arrival.sender
  return [
    `New WhatsApp message${arrival.messages.length === 1 ? '' : 's'}`,
    `From: ${[arrival.name, phone].filter(part => part !== undefined && part !== '').join(', ') || 'unknown'}`,
    `Chat: ${chat}`,
    `Answer with: mcp__${account}__send_message, recipient ${chat}`,
    arrival.messages.map(message => `[${message.at}] ${message.text === '' ? `(${message.media ?? 'no text'})` : message.text}`).join('\n').slice(0, maxLength),
  ].join('\n')
}

/** Tools every run for an unknown person keeps: finding its WhatsApp tools, and filing itself as quiet or failed. */
const OWN_TOOLS = new Set(['tool_search', 'bot_no_update', 'bot_report_failure'])
/** WhatsApp tools such a run may call, with the argument that names the chat. */
const CHAT_TOOLS: Readonly<Record<string, string>> = {
  list_messages: 'chat_jid', send_message: 'recipient', send_reply: 'chat_jid', send_reaction: 'chat_jid', send_typing: 'chat_jid',
}

/**
 * Why a run that anybody can wake by writing may not make a call. What such a person writes reaches the model, so the
 * run keeps only what it may do for that person: read and answer their chat, and call the functions an app's owner
 * made for people who write.
 * @param sender - the person who woke the run.
 * @param toolName - the tool the run called.
 * @param args - the call's arguments.
 * @returns the refusal the model reads, or undefined when the call may proceed.
 */
export function visitorRefusal(sender: WhatsAppSender, toolName: string, args: unknown): string | undefined {
  if (OWN_TOOLS.has(toolName)) return undefined
  const given = typeof args === 'object' && args !== null ? args as Readonly<Record<string, unknown>> : {}
  if (toolName === 'app_database' && given.action === 'call_for_sender') return undefined
  const prefix = `mcp__${sender.account}__`
  const argument = toolName.startsWith(prefix) ? CHAT_TOOLS[toolName.slice(prefix.length)] : undefined
  if (argument === undefined) {
    return 'Anybody can wake this bot by writing on WhatsApp, so it can only read and answer that chat, and use app_database action call_for_sender. Its owner lifts this by naming the numbers that may wake it.'
  }
  return given[argument] === sender.chat ? undefined : `This run answers one person: set ${argument} to ${sender.chat}.`
}
