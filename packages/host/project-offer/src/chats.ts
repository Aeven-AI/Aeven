/**
 * The chats of a project as a copy carries them: the readable messages of a chat's log, as the transcript file a person
 * picked to send and as the text the project brief is written from.
 * @module @aeven/host-project-offer/chats
 */

import type { Message } from '@aeven/llm'
import type { SessionEvent } from '@aeven/session'

/** One message a person reads in a chat, oldest first. */
export interface ChatLine {
  /** Who wrote it: a member's name, `Æven`, or the name {@link chatLines} is given for the chat's own account. */
  readonly author: string
  /** Its text, its parts joined by blank lines. */
  readonly text: string
  /** The images it carries, as the attachment service stores them. */
  readonly images: readonly { readonly attachmentId: string; readonly mediaType: string }[]
}

/**
 * The messages a person reads in one chat: the human messages and Æven's replies that a rewind did not discard,
 * without reasoning, tool calls and plugin context.
 * @param events - the chat's whole log.
 * @param self - the name for a human message that names no sender.
 * @returns the messages, oldest first.
 */
export function chatLines(events: readonly SessionEvent[], self: string): ChatLine[] {
  const kept: { readonly seq: number; readonly line: ChatLine }[] = []
  const edits = new Map<number, Message['content']>()
  const deleted = new Set<number>()
  for (const event of events) {
    if (event.type === 'group/edit') edits.set(event.data.seq, event.data.content)
    if (event.type === 'group/delete') deleted.add(event.data.seq)
    if (event.type === 'user/message' && event.data.source.kind === 'removal') {
      for (const seq of event.sourceEventSeqs ?? []) deleted.add(seq)
    }
  }
  for (const event of events) {
    const type = event.type as string
    if (type === 'session/rewind') {
      const from = (event.data as { seq: number }).seq
      while ((kept.at(-1)?.seq ?? -1) >= from) kept.pop()
      continue
    }
    if (type !== 'user/message' && type !== 'group/message' && type !== 'assistant/message') continue
    const message = type === 'assistant/message' ? (event.data as { message: Message }).message : event.data as Message
    if (message.role === 'user' && message.source.kind !== 'user') continue
    if (deleted.has(event.seq)) continue
    const content = type === 'group/message' ? edits.get(event.seq) ?? message.content : message.content
    const text = content.flatMap(block => block.type === 'text' && block.text.trim() !== '' ? [block.text.trim()] : []).join('\n\n')
    const images = content.flatMap(block => block.type === 'image'
      ? [{ attachmentId: String(block.attachment.attachmentId), mediaType: block.attachment.mediaType }]
      : [])
    if (text === '' && images.length === 0) continue
    const sender = message.role === 'user' ? (message.source as { sender?: { name?: string } }).sender?.name : undefined
    kept.push({ seq: Number(event.seq), line: { author: message.role === 'assistant' ? 'Æven' : sender ?? self, text, images } })
  }
  return kept.map(entry => entry.line)
}

/** The file extension of an image media type. */
function extensionOf(mediaType: string): string {
  const subtype = mediaType.split('/')[1] ?? 'bin'
  return subtype === 'jpeg' ? 'jpg' : subtype.replace(/[^a-z0-9]/g, '') || 'bin'
}

/**
 * A chat as a Markdown transcript, with each image as a file beside it.
 * @param title - the chat's title.
 * @param lines - its messages, oldest first.
 * @param folder - the transcript's folder inside the copy, such as `Chats from Olivier/Font colours`.
 * @returns the transcript's path and text, and the path each image is written to by attachment id.
 */
export function transcriptOf(
  title: string, lines: readonly ChatLine[], folder: string,
): { readonly path: string; readonly text: string; readonly images: ReadonlyMap<string, string> } {
  const images = new Map<string, string>()
  const parts = [`# ${title}`, '']
  for (const line of lines) {
    parts.push(`**${line.author}:**`, '')
    if (line.text !== '') parts.push(line.text, '')
    for (const image of line.images) {
      const name = images.get(image.attachmentId) ?? `image-${String(images.size + 1)}.${extensionOf(image.mediaType)}`
      images.set(image.attachmentId, name)
      parts.push(`![](${name})`, '')
    }
  }
  return {
    path: `${folder}/transcript.md`,
    text: `${parts.join('\n').trimEnd()}\n`,
    images: new Map([...images].map(([id, name]) => [id, `${folder}/${name}`])),
  }
}

/**
 * The text a project brief is written from: each chat under its title, its latest messages kept when the chats hold
 * more than `maxBytes`, newest chat first.
 * @param chats - each chat's title and messages, newest chat first.
 * @param maxBytes - the most UTF-8 bytes the text holds.
 * @returns the text, or an empty string when no chat holds a message.
 */
export function briefSource(chats: readonly { readonly title: string; readonly lines: readonly ChatLine[] }[], maxBytes: number): string {
  const sections: string[] = []
  let left = maxBytes
  for (const chat of chats) {
    const heading = `## Chat: ${chat.title}\n`
    const taken: string[] = []
    let size = Buffer.byteLength(heading)
    for (const line of [...chat.lines].reverse()) {
      const entry = `${line.author}: ${line.text}${line.images.length > 0 ? ` [${String(line.images.length)} image(s)]` : ''}\n`
      const bytes = Buffer.byteLength(entry)
      if (size + bytes > left) break
      taken.unshift(entry)
      size += bytes
    }
    if (taken.length === 0) continue
    sections.push(`${heading}${taken.join('')}`)
    left -= size
    if (left <= 0) break
  }
  return sections.join('\n')
}
