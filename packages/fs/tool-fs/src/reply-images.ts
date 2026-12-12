/**
 * Durable copies of the local images an assistant reply shows.
 *
 * A reply that names a local file as a Markdown image (`![alt](/path/shot.png)`)
 * points at this device's disk, which the account's other devices and Aeven Web
 * cannot reach once this device is offline, and which a later Turn may
 * overwrite. When a Turn is about to close, every such image of the Turn's
 * replies is saved to the attachment store as `read_image` saves one, and one
 * `reply-images/stored` event names each copy by the source the reply wrote.
 * When an Agent is created for a Session, the replies of its earlier Turns that
 * no such event covers get the same copies, one event per Turn, appended at the
 * end of the log. Session sync carries every attachment an event references, so
 * the copy reaches every device of the account, and the transcript shows it in
 * place of the file. A source that names no readable image here is skipped; the
 * reply then shows it as written, and the next Agent created for the Session
 * tries it again. A closing Turn whose reply names a local image that does not
 * exist is steered once to write the reply again with paths of files that do, so
 * the reader never gets a picture the reply invented.
 * @module @aeven/tool-fs/src/reply-images
 */

import { basename, isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import { AttachmentError } from '@aeven/attachment'
import { createUserMessage } from '@aeven/llm'
import type { MessageSource } from '@aeven/llm'
import type { ImageAttachmentRef } from '@aeven/attachment'
import type { Agent } from '@aeven/agent'
import type { Session, SessionEvent, SessionSeq } from '@aeven/session'
import { sessionDirectory, WorkingDirectoryUnavailableError } from '@aeven/working-directory'
import { imageMediaTypeForPath, sniffImageMediaType } from './read-image.ts'
import type { ReplyImage } from './types.ts'

/** A Markdown image: alt text, then a source optionally in angle brackets and an optional title. */
const MARKDOWN_IMAGE = /!\[[^\]]*\]\(\s*<([^>\n]+)>(?:\s+"[^"]*")?\s*\)|!\[[^\]]*\]\(\s*([^)\s]+)(?:\s+"[^"]*")?\s*\)/g

/** The source of the note a closing Turn gets when its reply names images that do not exist. */
const SOURCE: MessageSource = { kind: 'plugin', plugin: 'tool-fs' }

/**
 * The note that has the model write its reply again when the reply shows local images that do not exist.
 * @param sources - the image sources the reply wrote that name no file.
 * @returns the note's text.
 */
export function missingImagesText(sources: readonly string[]): string {
  return [
    'Internal check of your draft reply, not a message from the user: these images in it do not exist, so the person sees "Image not shown" in their place:',
    ...sources.map(source => `- ${source}`),
    'Show a picture by the exact path given beside it when you received it, such as a screenshot\'s normalized copy, or save it to the path you write first. Write the full reply again. Do not mention this check.',
  ].join('\n')
}

/** A source with a scheme other than `file:` names a remote or embedded resource. */
const URL_SCHEME = /^[a-z][a-z0-9+.-]*:/i

/**
 * The local file path an image source names.
 * @param source - the image source as the reply wrote it.
 * @returns the path, or undefined for a remote, embedded, or malformed source.
 */
function localPath(source: string): string | undefined {
  if (source.startsWith('//')) return undefined
  if (source.startsWith('file:')) {
    try {
      return fileURLToPath(source)
    } catch {
      // A malformed file URL names no file.
      return undefined
    }
  }
  if (URL_SCHEME.test(source)) return undefined
  try {
    return decodeURI(source)
  } catch {
    // A lone `%` is not an escape; the written source is already literal.
    return source
  }
}

/** One local image source an assistant reply writes. */
interface PendingImage {
  readonly turn: number
  readonly messageSeq: SessionSeq
  readonly source: string
  readonly path: string
}

/**
 * The local image sources the replies write that no `reply-images/stored`
 * event covers.
 * @param events - the session log.
 * @param turn - the closing Turn, whose replies alone are scanned; undefined scans every Turn.
 * @returns each reply's local sources, in log order.
 */
function pendingSources(events: readonly SessionEvent[], turn: number | undefined): PendingImage[] {
  const covered = new Set<number>()
  const pending: PendingImage[] = []
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index] as SessionEvent
    if (turn !== undefined && event.type === 'turn/start' && event.data.turn === turn) break
    if (event.type === 'reply-images/stored' && (turn === undefined || event.data.turn === turn)) {
      for (const image of event.data.images) covered.add(image.messageSeq)
      continue
    }
    if (event.type !== 'assistant/message' || (turn !== undefined && event.data.turn !== turn) || covered.has(event.seq)) continue
    const text = event.data.message.content.flatMap(block => block.type === 'text' ? [block.text] : []).join('\n')
    const seen = new Set<string>()
    const found: PendingImage[] = []
    for (const match of text.matchAll(MARKDOWN_IMAGE)) {
      const source = (match[1] ?? match[2] ?? '').trim()
      const path = localPath(source)
      if (path === undefined || path === '' || seen.has(source)) continue
      seen.add(source)
      found.push({ turn: event.data.turn, messageSeq: event.seq, source, path })
    }
    pending.push(...found.reverse())
  }
  return pending.reverse()
}

/**
 * Save the local images the replies show that no event covers yet, and record them with one event per Turn.
 * @param ctx - context carrying `fs` and `attachments`.
 * @param session - the session whose replies are stored.
 * @param turn - the closing Turn, whose replies alone are stored; undefined stores every Turn's.
 * @param signal - cancellation of the Turn or of the Agent.
 * @param confineHere - store only images inside the session's workspace; a shared project's session always does.
 * @returns the sources the replies wrote that name no file here, in log order.
 */
async function storeReplyImages(
  ctx: Context, session: Session, turn: number | undefined, signal: AbortSignal, confineHere: boolean,
): Promise<string[]> {
  // A shared project's chat stores only images from the project's folder, on every Host.
  const confine = confineHere || session.header.project !== undefined
  const pending = pendingSources(session.snapshotEvents(), turn)
  if (pending.length === 0) return []
  const attachments = ctx.get('attachments')
  if (attachments === undefined) return []
  let cwd: string | undefined
  try {
    cwd = sessionDirectory(ctx, session)
  } catch (error: unknown) {
    // A workspace with no folder on this device holds none of the files.
    if (error instanceof WorkingDirectoryUnavailableError) return []
    throw error
  }
  // Without a directory only absolute sources name a file, and a confined Host has no workspace to read from.
  if (cwd === undefined && (confine || pending.every(image => !isAbsolute(image.path)))) return []
  const root = confine && cwd !== undefined ? await ctx.fs.resolve(cwd, { signal }) : undefined
  const byteCap = Math.min(attachments.imageLimits.maxImageBytes, attachments.imageLimits.maxMessageImageBytes)
  const stored = new Map<number, ReplyImage[]>()
  const saved = new Map<string, ImageAttachmentRef>()
  const missing: string[] = []
  for (const image of pending) {
    try {
      const target = await ctx.fs.resolve(image.path, { ...cwd === undefined ? {} : { cwd }, signal })
      const key = String(target.targetKey)
      let attachment = saved.get(key)
      if (attachment === undefined) {
        if (root !== undefined && !ctx.fs.contains(root, target)) continue
        const info = await ctx.fs.stat(target, signal)
        if (info === undefined) missing.push(image.source)
        if (info?.type !== 'file' || (info.size !== undefined && info.size > byteCap)) continue
        const data = await ctx.fs.readBytes(target, signal, byteCap)
        const mediaType = imageMediaTypeForPath(target.displayPath) ?? sniffImageMediaType(data)
        if (mediaType === undefined || !attachments.imageLimits.mediaTypes.includes(mediaType)) continue
        attachment = await attachments.saveImage({ data, mediaType, name: basename(target.displayPath) })
        saved.set(key, attachment)
      }
      const images = stored.get(image.turn) ?? []
      images.push({ messageSeq: image.messageSeq, source: image.source, attachment })
      stored.set(image.turn, images)
    } catch (error: unknown) {
      signal.throwIfAborted()
      // An absent, unreadable, or refused image keeps its written source.
      const code = error instanceof AttachmentError ? error.code : (error as { code?: unknown } | null)?.code
      if (typeof code !== 'string' || !(error instanceof AttachmentError || code.startsWith('FS_'))) throw error
      if (code === 'FS_NOT_FOUND') missing.push(image.source)
      ctx.logger.debug(`session "${session.id}": reply image "${image.source}" not stored: ${code}`)
    }
  }
  signal.throwIfAborted()
  for (const [owner, images] of stored) session.append('reply-images/stored', { turn: owner, images })
  return [...new Set(missing)]
}

/** The store pass each Session runs, so a closing Turn and a backfill never store the same reply twice. */
const running = new WeakMap<Session, Promise<void>>()

/**
 * Run one store pass after the Session's previous one settles.
 * @param session - the Session whose passes are queued.
 * @param pass - the store pass.
 * @returns the pass, which rejects with its own failure only.
 */
function serialized(session: Session, pass: () => Promise<void>): Promise<void> {
  const next = (running.get(session) ?? Promise.resolve()).then(pass, pass)
  running.set(session, next.catch(() => undefined))
  return next
}

/**
 * Store the local images each Turn's replies show before the Turn closes, and
 * those of earlier Turns no event covers when an Agent is created.
 * @param ctx - context carrying `fs` and `attachments`; the listeners live as long as it.
 * @param confine - store only images inside the session's workspace; a shared project's session always does.
 */
export function applyReplyImages(ctx: Context, confine: boolean): void {
  /** The last Turn of each Agent that was steered over missing images; a Turn is steered once. */
  const steered = new WeakMap<Agent, number>()
  ctx.on('agent/turn-stopping', async ({ agent, turn, signal }) => {
    let missing: string[] = []
    await serialized(agent.session, async () => { missing = await storeReplyImages(ctx, agent.session, turn, signal, confine) })
    if (missing.length === 0 || steered.get(agent) === turn) return
    steered.set(agent, turn)
    agent.steer(createUserMessage({ content: [{ type: 'text', text: missingImagesText(missing) }], source: SOURCE }))
  })
  ctx.on('agent/created', ({ agent }) => {
    const controller = new AbortController()
    agent.ctx.effect(() => () => { controller.abort() }, 'tool-fs: reply image backfill')
    const backfill = async (): Promise<void> => { await storeReplyImages(ctx, agent.session, undefined, controller.signal, confine) }
    serialized(agent.session, backfill).catch((error: unknown) => {
      if (controller.signal.aborted) return
      ctx.logger.warn(`session "${agent.session.id}": reply image backfill failed: ${String(error)}`)
    })
  })
}
