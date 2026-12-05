/**
 * The film a `show_motion` call recorded, and the render of the page an earlier call stored.
 * @module
 */
import { basename, extname, join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import { readFetchedAttachment } from '@aeven/api-session-controller'
import type { FileAttachmentRef } from '@aeven/attachment'
import { recordedRender, recordRender, type MotionQuality } from '@aeven/motion'
import type {} from '@aeven/sandbox-policy'
import type { ExportedFilm, ExportJobs, ExportOutcome } from './exports.ts'

/** What a `show_motion` call recorded: its Turn, its composition folder, and the film it stored. */
export interface RecordedFilm {
  /** The Turn of the call's result. */
  readonly turn: number | undefined
  /** The call the result settles. */
  readonly callId: string
  readonly dir: string | undefined
  /** The film stored as a page: the composition bundled into one document. */
  readonly film: FileAttachmentRef | undefined
  /** The film stored as a video, by the call itself or by a `tool/result-file` event added after it. */
  readonly video: FileAttachmentRef | undefined
}

/**
 * The film a conversation's `show_motion` call recorded.
 * @param events - the conversation's events.
 * @param callId - the call's id.
 * @returns the call's folder and stored film, or undefined when no call of the log matches. A video that a
 *   `tool/result-file` event added inside a range a later `session/rewind` discarded is not reported.
 */
export function recordedFilm(
  events: readonly { readonly type: string; readonly seq?: number; readonly data?: unknown }[],
  callId: string,
): RecordedFilm | undefined {
  // A rewind discards the events from its target up to itself, and a client drops them with it. A video added to an
  // earlier call inside that range is one no client shows, so the call counts as having none and gains it again.
  const rewound: { readonly start: number; readonly end: number }[] = []
  for (const event of events) {
    if (event.type !== 'session/rewind' || event.seq === undefined) continue
    const target = (event.data as { readonly seq?: unknown } | undefined)?.seq
    if (typeof target === 'number') rewound.push({ start: target, end: event.seq })
  }
  let found: RecordedFilm | undefined
  for (const event of events) {
    if (event.type === 'tool/result-file' && found !== undefined) {
      const { seq } = event
      if (seq !== undefined && rewound.some(range => seq >= range.start && seq < range.end)) continue
      const data = event.data as { readonly callId?: unknown; readonly file?: FileAttachmentRef }
      if (data.callId === found.callId && data.file?.mediaType === 'video/mp4') found = { ...found, video: data.file }
      continue
    }
    if (event.type !== 'tool/result' || found !== undefined) continue
    const data = event.data as {
      readonly turn?: unknown
      readonly message?: { readonly source?: { readonly callId?: unknown } }
      readonly meta?: unknown
    }
    const meta = data.meta as { readonly compositionDir?: unknown; readonly film?: FileAttachmentRef } | undefined
    const stored = typeof meta?.film?.attachmentId === 'string' ? meta.film : undefined
    if (data.message?.source?.callId !== callId) continue
    const video = stored?.mediaType === 'video/mp4' ? stored : undefined
    found = {
      turn: typeof data.turn === 'number' ? data.turn : undefined,
      callId,
      dir: typeof meta?.compositionDir === 'string' ? meta.compositionDir : undefined,
      film: video === undefined ? stored : undefined,
      video,
    }
  }
  return found
}

/** Where, under a conversation's workspace root, a stored film's MP4 is rendered; syncing skips `.cache`. */
const STORED_FILM_RENDERS = join('.cache', 'aeven-motion')

/**
 * Render the page a `show_motion` call stored into
 * `.cache/aeven-motion/<film>/<name>.mp4` under the conversation's workspace root, joining a render already running
 * under `key`. A stored film never changes, so an MP4 recorded at the same quality is used instead of a render.
 * @param ctx - context carrying the motion renderer and, while present, the attachment store.
 * @param jobs - the route's running exports.
 * @param key - the call or film the export is for.
 * @param film - the stored film's reference.
 * @param root - the conversation's workspace root.
 * @param quality - export quality.
 * @param signal - the export's lifetime, which outlasts the requests asking for it.
 * @param sandboxPolicy - the caller's sandbox policy, for a renderer confined to the account's sandbox.
 * @param mediaDir - the call's composition folder where this Host holds it, which supplies media the page names by
 *   relative path; omitted, the render runs in `root`.
 * @returns the film, the render's failure, or its progress.
 */
export function exportStoredFilm(
  ctx: Context, jobs: ExportJobs, key: string, film: FileAttachmentRef, root: string, quality: MotionQuality, signal: AbortSignal,
  sandboxPolicy?: ReturnType<Context['sandboxPolicy']['resolve']>, mediaDir?: string,
): Promise<ExportOutcome> {
  const folder = String(film.attachmentId).replace(/^sha256:/, '').replace(/[^0-9a-f]/gi, '').slice(0, 32)
  const outputPath = join(root, STORED_FILM_RENDERS, folder, `${basename(film.name, extname(film.name)) || 'film'}.mp4`)
  return jobs.request(key, async (onProgress): Promise<ExportedFilm> => {
    const recorded = await recordedRender(outputPath, quality)
    if (recorded !== undefined) return recorded
    const attachments = ctx.get('attachments')
    if (attachments === undefined) throw new Error('this Host stores no films')
    const stored = await readFetchedAttachment(ctx, String(film.attachmentId), () => attachments.readFile(film, signal))
    const page = new TextDecoder().decode(stored.data)
    const spec = ctx.motion.resolve({
      compositionDir: mediaDir ?? root, page, outputPath, quality, ...sandboxPolicy === undefined ? {} : { sandboxPolicy },
    })
    const rendered = await ctx.motion.render(spec, signal, onProgress)
    await recordRender(rendered, quality)
    return rendered
  })
}
