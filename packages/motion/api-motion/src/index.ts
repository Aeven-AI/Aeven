/**
 * The Host route that turns a film an earlier `show_motion` call stored as a page into a stored video: it renders the
 * page, stores the MP4, and appends the `tool/result-file` event that adds the video to the call. The route sits
 * behind the connection service's authentication and reads only the caller's own conversation.
 * @module @aeven/api-motion
 */
import { copyFile, mkdir, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {} from '@aeven/client-connection'
import { currentRender, MOTION_QUEUED_STAGE, recordRender, type MotionQuality } from '@aeven/motion'
import type {} from '@aeven/motion'
import type {} from '@aeven/api-session-controller'
import type {} from '@aeven/sandbox-policy'
import type {} from '@aeven/attachment'
import type { ToolCallId } from '@aeven/llm'
import type {} from '@aeven/tools/types'
import { brandString } from '@aeven/brand'
import type { Session, SessionId } from '@aeven/session'
import { WorkingDirectoryUnavailableError } from '@aeven/working-directory'
import { ExportJobs, type ExportedFilm, type ExportOutcome } from './exports.ts'
import { exportStoredFilm, recordedFilm } from './stored-film.ts'

export const name = 'api-motion'
/** The connection service carries the route, which registers while `ctx.motion` and `ctx.sessionController` exist. */
export const inject = ['connection']

/** Route configuration. */
export interface Config {
  /** Quality of the video rendered for an earlier film. */
  exportQuality: MotionQuality
  /**
   * How long one request waits for its render, in milliseconds, before answering 202 with the render's progress;
   * keeps each request inside a proxy's read timeout.
   */
  exportWaitMs: number
}

export const Config: z<Config> = z.object({
  exportQuality: z.union(['draft', 'standard', 'high'] as const).default('high'),
  exportWaitMs: z.natural().min(250).default(1_500),
})

const BASE_HEADERS = {
  'Cache-Control': 'private, no-store',
  'X-Content-Type-Options': 'nosniff',
  // Opened directly on the authenticated API origin, a response runs nothing.
  'Content-Security-Policy': "sandbox; default-src 'none'",
}

/**
 * A response carrying a plain-text or JSON body with the base headers.
 * @param status - HTTP status.
 * @param body - text, or a value sent as JSON.
 * @returns the response.
 */
function reply(status: number, body: string | object): Response {
  const json = typeof body !== 'string'
  return new Response(json ? JSON.stringify(body) : body, {
    status,
    headers: { ...BASE_HEADERS, 'Content-Type': json ? 'application/json' : 'text/plain; charset=utf-8' },
  })
}

/**
 * Register the route while a motion renderer and the session controller exist.
 * @param ctx - context carrying the connection service.
 * @param config - render quality and request wait.
 */
export function apply(ctx: Context, config: Config): void {
  ctx.inject(['motion', 'sessionController'], (callCtx) => { registerFilmVideo(callCtx, config) })
}

/** The film each `review_motion` call renders inside the composition folder, replaced by the next review. */
const REVIEW_FILM = join('renders', '.review.mp4')

/**
 * Export a composition folder into `renders/<folder>.mp4` at the configured quality, joining a render already
 * running under `key`. A current film is used instead of a render: the last export, else the agent's last review
 * render made at the same quality, which is copied into place; either counts only while no file of the folder
 * changed since it was rendered.
 * @param ctx - context carrying the motion renderer.
 * @param jobs - the route's running exports.
 * @param key - the folder or call the export is for.
 * @param dir - absolute composition folder.
 * @param quality - export quality.
 * @param signal - the export's lifetime, which outlasts the requests asking for it.
 * @param sandboxPolicy - the caller's sandbox policy, for a renderer confined to the account's sandbox.
 * @returns the film, the render's failure, or its progress.
 */
function exportFolder(
  ctx: Context, jobs: ExportJobs, key: string, dir: string, quality: MotionQuality, signal: AbortSignal,
  sandboxPolicy?: ReturnType<Context['sandboxPolicy']['resolve']>,
): Promise<ExportOutcome> {
  const outputPath = join(dir, 'renders', `${basename(dir)}.mp4`)
  return jobs.request(key, async (onProgress): Promise<ExportedFilm> => {
    const exported = await currentRender(dir, outputPath, quality)
    if (exported !== undefined) return exported
    const reviewed = await currentRender(dir, join(dir, REVIEW_FILM), quality)
    if (reviewed !== undefined) {
      await mkdir(dirname(outputPath), { recursive: true })
      await copyFile(reviewed.outputPath, outputPath)
      const copied = { ...reviewed, outputPath }
      await recordRender(copied, quality)
      return copied
    }
    const spec = ctx.motion.resolve({ compositionDir: dir, outputPath, quality, ...sandboxPolicy === undefined ? {} : { sandboxPolicy } })
    const film = await ctx.motion.render(spec, signal, onProgress)
    await recordRender(film, quality)
    return film
  })
}

/**
 * The 202 answer of an export still rendering: how far it has come, and whether it waits for another render.
 * @param progress - the render's latest progress.
 * @returns the response.
 */
function pending(progress: { fraction: number; queued: boolean }): Response {
  return reply(202, { pending: true, fraction: progress.fraction, queued: progress.queued })
}

/** The answer while another device of the account runs a turn of the conversation, so this one cannot write its log. */
function busy(): Response {
  return reply(409, { code: 'SESSION_BUSY', message: 'another device runs a turn of this conversation now' })
}

/** The answer of a Host where no folder stands for a conversation's workspace or a film's composition. */
function folderAbsent(): Response {
  return reply(404, { code: 'FOLDER_ABSENT', message: 'the film\'s folder is not on this device' })
}

/**
 * The sandbox policy a conversation's film renders under.
 * @param ctx - context with the optional `ctx.sandboxPolicy`.
 * @param session - the conversation.
 * @returns the policy, undefined on a Host without sandbox policy, or the 404 answer when no folder on this device
 *   stands for the conversation's workspace, so nothing here can render its film.
 */
function workspacePolicy(
  ctx: Context, session: Session,
): { policy: ReturnType<Context['sandboxPolicy']['resolve']> | undefined } | Response {
  try {
    return { policy: ctx.get('sandboxPolicy')?.resolve({ session }) }
  } catch (error) {
    if (!(error instanceof WorkingDirectoryUnavailableError)) throw error
    return folderAbsent()
  }
}

/**
 * Register `POST /api/motion/film-video`, which takes `{ sessionId, callId }` of a `show_motion` call in the caller's
 * own conversation. A call that already has its video answers 200 with it. Otherwise the page the call stored renders
 * under the conversation's sandbox policy, with relatively named media read from the composition folder where this
 * Host holds it; a call that stored no page renders its folder. The MP4 is stored and a `tool/result-file` event adds
 * it to the call. The answer is 200 when done, 202 with the render's progress past `exportWaitMs` (asking again joins
 * the same render), 404 `FOLDER_ABSENT` where nothing here can render the film, and 409 `SESSION_BUSY` while another
 * device runs a turn of the conversation.
 * @param ctx - context carrying the connection service, the motion renderer, the session controller and, while
 * present, the attachment store and the sandbox policy.
 * @param config - render quality and request wait.
 */
function registerFilmVideo(ctx: Context, config: Config): void {
  // Renders in progress by conversation and folder or page, so a repeated request joins the running render.
  const jobs = new ExportJobs(config.exportWaitMs)
  // A render outlives the request that started it and ends with this registration.
  const lifetime = new AbortController()
  ctx.effect(() => () => { lifetime.abort() }, 'api-motion: film renders')
  // One conversion per call: the render, the stored video, and the event that adds it to the call.
  const videoJobs = new ExportJobs(config.exportWaitMs)
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/motion/film-video',
    methods: ['POST'],
    fetch: async (request) => {
      let body: { sessionId?: unknown; callId?: unknown }
      try {
        body = await request.json() as { sessionId?: unknown; callId?: unknown }
      } catch {
        // A body that is not JSON names no call; the check below answers it.
        body = {}
      }
      const { sessionId, callId } = body
      if (typeof sessionId !== 'string' || sessionId === '' || typeof callId !== 'string' || callId === '') {
        return reply(400, 'sessionId and callId required')
      }
      const id = brandString<SessionId>(sessionId)
      let events
      try {
        events = (await ctx.sessionController.inspect(id, request.signal)).events
      } catch {
        // Another account's conversation and a missing one both read as absent.
        return reply(404, 'not found')
      }
      const recorded = recordedFilm(events, callId)
      if (recorded?.turn === undefined) return reply(404, 'the conversation shows no film for this call')
      if (recorded.video !== undefined) return reply(200, { video: recorded.video })
      const attachments = ctx.get('attachments')
      if (attachments === undefined) return reply(404, 'this Host stores no films')
      // The sandbox policy and the workspace root come from the live conversation, which this device claims to read.
      const place = await ctx.sessionController.changeLog(id, agent => ({
        workspace: workspacePolicy(ctx, agent.session), cwd: agent.session.header.cwd,
      }))
      if (place === undefined) return busy()
      const { workspace, cwd } = place.value
      if (workspace instanceof Response) return workspace
      const { policy } = workspace
      const root = policy?.workspaceRoot ?? cwd
      const { dir, film, turn } = recorded
      const index = dir === undefined ? undefined : await stat(join(dir, 'index.html')).catch(() => undefined)
      const folder = dir !== undefined && index?.isFile() === true ? dir : undefined
      // The page the call stored is the film as it was shown; a call that stored none has only its folder.
      const ask = film !== undefined && root !== undefined
        ? () => exportStoredFilm(
          ctx, jobs, `${sessionId}\u0000${String(film.attachmentId)}`, film, root, config.exportQuality, lifetime.signal, policy, folder,
        )
        : folder !== undefined
          ? () => exportFolder(ctx, jobs, `${sessionId}\u0000${folder}`, folder, config.exportQuality, lifetime.signal, policy)
          : undefined
      if (ask === undefined) return folderAbsent()
      const waited = await videoJobs.request(`${sessionId}\u0000${callId}`, async (onProgress) => {
        let outcome = await ask()
        while ('pending' in outcome) {
          onProgress({ fraction: outcome.pending.fraction, ...outcome.pending.queued ? { stage: MOTION_QUEUED_STAGE } : {} })
          outcome = await ask()
        }
        if ('error' in outcome) throw outcome.error
        const rendered = outcome.film
        const name = basename(rendered.outputPath)
        const video = await attachments.saveProducedFile({
          path: rendered.outputPath,
          mediaType: 'video/mp4',
          name,
          text: {
            text: `Motion film ${name}: ${rendered.durationSeconds.toFixed(2)} s at ${String(rendered.width)}x${String(rendered.height)}.`,
            method: 'native',
            extractor: 'api-motion',
            truncated: false,
          },
        })
        // A synced conversation is a read-only copy here until this device claims it for the change.
        const added = await ctx.sessionController.changeLog(id, (agent) => {
          const { session } = agent
          if (recordedFilm(session.snapshotEvents(), callId)?.video === undefined) {
            session.append('tool/result-file', { turn, callId: brandString<ToolCallId>(callId), file: video })
          }
        })
        if (added === undefined) throw new Error('another device runs a turn of this conversation now')
        return rendered
      })
      if ('pending' in waited) return pending(waited.pending)
      if ('error' in waited) return reply(500, { message: waited.error instanceof Error ? waited.error.message : String(waited.error) })
      return reply(200, { done: true })
    },
  }), 'api-motion: /api/motion/film-video')
}
