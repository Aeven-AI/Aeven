/**
 * The attachments a Session log cites. Opening a chat asks for each of its pictures separately, so one pass over the
 * log answers them all: the pass runs in slices, its result is kept for as long as the loaded log, and events logged
 * later are read alone.
 * @module @aeven/api-session-controller/cited-attachments
 */
import type { FileAttachmentRef, ImageAttachmentRef } from '@aeven/attachment'
import { runInSlices, type Pausable } from '@aeven/concurrency'
import type { SessionEvent } from '@aeven/session'
import { producedFileCopies } from './produced-copies.ts'

/** Events read between two points where the pass may pause: few enough that they take well under a millisecond. */
const EVENTS_PER_STEP = 32

/** What a Session log cites, by attachment id. */
export interface CitedAttachments {
  /** The first reference of each file. */
  readonly files: ReadonlyMap<string, FileAttachmentRef>
  /** The first reference of each image. */
  readonly images: ReadonlyMap<string, ImageAttachmentRef>
  /** The base name of the produced file each stored copy holds, from the latest tool result that names the copy. */
  readonly produced: ReadonlyMap<string, string>
}

/** The citations of the first `count` events of a log. */
interface CitationIndex extends CitedAttachments {
  readonly files: Map<string, FileAttachmentRef>
  readonly images: Map<string, ImageAttachmentRef>
  readonly produced: Map<string, string>
  /** The events read from; the first `count` of them are in the maps. */
  events: readonly SessionEvent[]
  count: number
  /** Settles when the passes asked for so far ended. */
  reading: Promise<void>
}

/**
 * Citation indexes by the first event of the log they were read from: a loaded log keeps its event objects, and a
 * reader who may see only the later part of a shared chat starts at another event.
 */
const indexes = new WeakMap<SessionEvent, CitationIndex>()

/**
 * Read which attachments a Session log cites.
 * @param events - the events the caller may read, oldest first.
 * @returns the citations of those events, and of later ones of the same log that were read for another request.
 */
export async function citedAttachments(events: readonly SessionEvent[]): Promise<CitedAttachments> {
  const first = events[0]
  if (first === undefined) return emptyIndex(events)
  let index = indexes.get(first)
  if (index === undefined) {
    index = emptyIndex(events)
    indexes.set(first, index)
  }
  const current = index
  // One pass at a time: a request that arrives during a pass waits for it and reads only the events it left.
  const reading = current.reading.then(async () => {
    if (current.count >= events.length || !sameLog(current, events)) return
    current.events = events
    await runInSlices(readCitations(current))
  })
  current.reading = reading.catch(() => undefined)
  await reading
  if (current.count >= events.length && sameLog(current, events)) return current
  // Another log that begins with the same event object is read alone.
  const own = emptyIndex(events)
  await runInSlices(readCitations(own))
  return own
}

function emptyIndex(events: readonly SessionEvent[]): CitationIndex {
  return { files: new Map(), images: new Map(), produced: new Map(), events, count: 0, reading: Promise.resolve() }
}

/** Whether the events an index has read and `events` are the same log as far as both reach. */
function sameLog(index: CitationIndex, events: readonly SessionEvent[]): boolean {
  const shared = Math.min(index.count, events.length)
  return shared === 0 || index.events[shared - 1] === events[shared - 1]
}

function* readCitations(index: CitationIndex): Pausable<void> {
  for (const event of index.events.slice(index.count)) {
    attachmentInEvent(event, 'file', collectInto(index.files))
    attachmentInEvent(event, 'image', collectInto(index.images))
    for (const { attachmentId, name } of producedFileCopies(event)) index.produced.set(attachmentId, name)
    index.count++
    if (index.count % EVENTS_PER_STEP === 0) yield
  }
}

/** A matcher that accepts no reference, so the search visits each one, and that keeps the first of every id. */
function collectInto<Ref extends { readonly attachmentId: unknown }>(refs: Map<string, Ref>): (ref: Ref) => boolean {
  return (ref) => {
    const id = String(ref.attachmentId)
    if (!refs.has(id)) refs.set(id, ref)
    return false
  }
}

function attachmentBlockIn<Ref extends { readonly attachmentId: unknown }>(
  content: unknown,
  type: 'image' | 'file',
  match: (ref: Ref) => boolean,
): Ref | undefined {
  if (!Array.isArray(content)) return undefined
  for (const value of content) {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) continue
    const block = value as { readonly type?: unknown; readonly attachment?: unknown; readonly content?: unknown }
    if (block.type === type && typeof block.attachment === 'object' && block.attachment !== null) {
      const ref = block.attachment as Ref
      if (match(ref)) return ref
    }
    if (block.type === 'tool-result') {
      const nested = attachmentBlockIn(block.content, type, match)
      if (nested !== undefined) return nested
    }
  }
  return undefined
}

/**
 * Find a stored file a tool recorded in its result's presentation metadata, such as the film `show_motion` stores
 * for a device that lacks the composition folder: an object carrying a string `attachmentId` and `mediaType`, not
 * an image, and a numeric `bytes`.
 * @param value - the result's `meta`, searched through nested objects and lists.
 * @param match - whether a candidate reference is the requested one.
 * @param depth - nesting levels still searched.
 * @returns the matching reference, or undefined.
 */
function fileRefInMeta<Ref extends { readonly attachmentId: unknown }>(
  value: unknown,
  match: (ref: Ref) => boolean,
  depth = 6,
): Ref | undefined {
  if (depth < 0 || typeof value !== 'object' || value === null) return undefined
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = fileRefInMeta(item, match, depth - 1)
      if (found !== undefined) return found
    }
    return undefined
  }
  const record = value as Record<string, unknown>
  if (typeof record.attachmentId === 'string' && typeof record.mediaType === 'string'
    && !record.mediaType.startsWith('image/') && typeof record.bytes === 'number' && match(record as unknown as Ref)) {
    return record as unknown as Ref
  }
  for (const child of Object.values(record)) {
    const found = fileRefInMeta(child, match, depth - 1)
    if (found !== undefined) return found
  }
  return undefined
}

function attachmentInEvent<Ref extends { readonly attachmentId: unknown }>(
  event: SessionEvent,
  type: 'image' | 'file',
  match: (ref: Ref) => boolean,
): Ref | undefined {
  const data = event.data as {
    readonly content?: unknown
    readonly message?: { readonly content?: unknown }
    readonly inserted?: readonly { readonly content?: unknown }[]
    readonly chunk?: { readonly type?: unknown; readonly block?: unknown }
    readonly meta?: unknown
  }
  const direct = attachmentBlockIn(data.content, type, match)
  if (direct !== undefined) return direct
  const message = attachmentBlockIn(data.message?.content, type, match)
  if (message !== undefined) return message
  if (type === 'file' && event.type === 'tool/result') {
    const recorded = fileRefInMeta(data.meta, match)
    if (recorded !== undefined) return recorded
  }
  // A file added to a settled call after its result is cited by its own event.
  if (type === 'file' && (event.type as string) === 'tool/result-file') {
    const added = fileRefInMeta(event.data, match)
    if (added !== undefined) return added
  }
  for (const inserted of data.inserted ?? []) {
    const found = attachmentBlockIn(inserted.content, type, match)
    if (found !== undefined) return found
  }
  // The stored copy of a local image a reply shows is cited only by the event that recorded it.
  if (type === 'image' && (event.type as string) === 'reply-images/stored') {
    const images = (event.data as { readonly images?: readonly { readonly attachment?: Ref }[] }).images ?? []
    const shown = images.find(image => image.attachment !== undefined && match(image.attachment))
    if (shown?.attachment !== undefined) return shown.attachment
  }
  return event.type === 'assistant/chunk' && data.chunk?.type === 'block-end'
    ? attachmentBlockIn([data.chunk.block], type, match)
    : undefined
}
