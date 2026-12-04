/**
 * Browser routes behind the Motion card on a Host that renders motion films: the live preview bundle of a
 * composition folder, the user's export of that folder to an MP4, and the exported film's bytes. Every route
 * sits behind the connection service's authentication; like `/api/file`, a path names any local folder or
 * file the authenticated account may read.
 * @module @aeven/api-motion
 */
import { createReadStream } from 'node:fs'
import { copyFile, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join } from 'node:path'
import { Readable } from 'node:stream'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {} from '@aeven/client-connection'
import { currentRender, MOTION_QUEUED_STAGE, recordRender, type MotionQuality } from '@aeven/motion'
import type {} from '@aeven/motion'
import type {} from '@aeven/api-session-controller'
import type {} from '@aeven/api-workspace-files'
import type {} from '@aeven/fs'
import type {} from '@aeven/sandbox-policy'
import type {} from '@aeven/attachment'
import type { ToolCallId } from '@aeven/llm'
import type {} from '@aeven/tools/types'
import { brandString } from '@aeven/brand'
import type { Session, SessionId } from '@aeven/session'
import { WorkingDirectoryUnavailableError } from '@aeven/working-directory'
import { ExportJobs, type ExportedFilm, type ExportOutcome } from './exports.ts'
import { replayComposition } from './replay.ts'
import { exportStoredFilm, recordedFilm } from './stored-film.ts'

export const name = 'api-motion'
/**
 * The connection service carries every route. The preview, export, and film routes read Host paths and register only
 * while `ctx.motion` exists and `folderRoutes` is on; with `folderRoutes` off, the preview and export register instead
 * for folders of the caller's own conversations while `ctx.workspaceFiles` exists. The replay route reads only the
 * caller's own conversation and registers while `ctx.sessionController` exists.
 */
export const inject = ['connection']

/** Route configuration. */
export interface Config {
  /** Quality of a film the user exports from the card. */
  exportQuality: MotionQuality
  /**
   * Whether the preview, export, and film routes register while `ctx.motion` exists. They read any absolute Host
   * path the request names, so a Host serving several accounts turns them off; its preview and export then take a
   * conversation and a folder in that conversation's workspace, and its export answers with the MP4 itself.
   */
  folderRoutes: boolean
  /**
   * How long one export request waits for its render, in milliseconds, before answering 202 with the render's
   * progress so the card shows it and asks again; also keeps each request inside a proxy's read timeout.
   */
  exportWaitMs: number
  /**
   * Whether `/api/motion/film-video` renders the video of a film whose `show_motion` call stored a page and adds it
   * to the conversation. A Host whose renderer drops part of a film, such as its sound, turns this off, because the
   * video replaces the page on every device.
   */
  filmVideos: boolean
}

export const Config: z<Config> = z.object({
  exportQuality: z.union(['draft', 'standard', 'high'] as const).default('high'),
  folderRoutes: z.boolean().default(true),
  exportWaitMs: z.natural().min(250).default(1_500),
  filmVideos: z.boolean().default(true),
})

/** Exported film facts the card reads. */
export interface MotionExportResponse {
  readonly path: string
  readonly bytes: number
  readonly durationSeconds: number
  readonly width: number
  readonly height: number
}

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
 * The composition folder a request names: absolute, and holding an `index.html`.
 * @param dir - the `dir` value the request carried.
 * @returns the folder, or an error response.
 */
async function compositionFolder(dir: unknown): Promise<string | Response> {
  if (typeof dir !== 'string' || dir.length === 0 || dir.includes('\0') || !isAbsolute(dir)) return reply(400, 'absolute dir required')
  const index = await stat(join(dir, 'index.html')).catch(() => undefined)
  if (index?.isFile() !== true) return reply(404, 'no index.html in dir')
  return dir
}

/**
 * Serve a film's bytes, honouring one `Range: bytes=` span so the card can seek.
 * @param request - the GET or HEAD request.
 * @param path - absolute `.mp4` path.
 * @returns the full or partial response.
 */
async function serveFilm(request: Request, path: string): Promise<Response> {
  const info = await stat(path).catch(() => undefined)
  if (info?.isFile() !== true) return reply(404, 'not found')
  const headers: Record<string, string> = { ...BASE_HEADERS, 'Content-Type': 'video/mp4', 'Accept-Ranges': 'bytes' }
  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get('range') ?? '')
  let start = 0
  let end = info.size - 1
  if (range !== null && (range[1] !== '' || range[2] !== '')) {
    if (range[1] === '') start = Math.max(0, info.size - Number(range[2]))
    else {
      start = Number(range[1])
      if (range[2] !== '') end = Math.min(end, Number(range[2]))
    }
    if (start > end || start >= info.size) return new Response(null, { status: 416, headers: { ...BASE_HEADERS, 'Content-Range': `bytes */${String(info.size)}` } })
    headers['Content-Range'] = `bytes ${String(start)}-${String(end)}/${String(info.size)}`
  }
  headers['Content-Length'] = String(end - start + 1)
  const status = headers['Content-Range'] === undefined ? 200 : 206
  if (request.method === 'HEAD') return new Response(null, { status, headers })
  const stream = createReadStream(path, { start, end })
  request.signal.addEventListener('abort', () => { stream.destroy() }, { once: true })
  return new Response(Readable.toWeb(stream) as ReadableStream<Uint8Array>, { status, headers })
}

/**
 * Bundle a composition rebuilt from the conversation log in a private scratch folder. The bundler inlines only
 * files inside the folder, so nothing outside the rebuilt files reaches the document.
 * @param files - the folder's files by slash-separated relative path.
 * @returns the bundled document.
 */
async function bundleFiles(files: ReadonlyMap<string, string>): Promise<string> {
  const scratch = await mkdtemp(join(tmpdir(), 'avn-motion-replay-'))
  try {
    for (const [path, text] of files) {
      const target = join(scratch, ...path.split('/'))
      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, text, { flag: 'wx' })
    }
    // Loaded on first use: the compiler's module graph is large and most Hosts never bundle a composition.
    const { bundleToSingleHtml } = await import('@hyperframes/core/compiler')
    const { injectDeterministicFontFaces } = await import('@hyperframes/core/fonts/embed')
    // The fonts travel inside the document, as in the renderer's own bundle.
    return await injectDeterministicFontFaces(await bundleToSingleHtml(scratch, { runtime: 'inline' }), { allowSystemFontCapture: false })
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

/**
 * Register the replay route, the preview, export, and film routes while a motion renderer exists and `folderRoutes` is
 * on, and the conversation-scoped preview and export while it is off.
 * @param ctx - context carrying the connection service.
 * @param config - export quality and whether the folder routes register.
 */
export function apply(ctx: Context, config: Config): void {
  // A film shown on another of the account's devices: its composition rebuilt from this conversation's log.
  ctx.inject(['sessionController'], (sessionCtx) => {
    sessionCtx.effect(() => sessionCtx.connection.fetch.register({
      path: '/api/motion/replay',
      methods: ['GET'],
      fetch: async (request) => {
        const params = new URL(request.url).searchParams
        const sessionId = params.get('sessionId')
        const callId = params.get('callId')
        if (sessionId === null || sessionId === '' || callId === null || callId === '') return reply(400, 'sessionId and callId required')
        let events
        try {
          events = (await sessionCtx.sessionController.inspect(brandString<SessionId>(sessionId), request.signal)).events
        } catch {
          // A missing Session and another account's Session both read as absent.
          return reply(404, 'not found')
        }
        const replay = replayComposition(events, callId)
        if ('error' in replay) return reply(404, replay.error)
        try {
          return reply(200, await bundleFiles(replay.files))
        } catch (error) {
          return reply(422, error instanceof Error ? error.message : String(error))
        }
      },
    }), 'api-motion: /api/motion/replay')
  })
  if (config.folderRoutes) ctx.inject(['motion'], (motionCtx) => { registerFolderRoutes(motionCtx, config) })
  // With the folder routes off, the preview and the export reach only a folder in the caller's own conversation.
  else {
    ctx.inject(['motion', 'workspaceFiles', 'sessionController', 'fs'], (sessionCtx) => {
      registerSessionFolderRoutes(sessionCtx, config)
    })
  }
  ctx.inject(['motion', 'sessionController', 'fs'], (callCtx) => { registerCallExport(callCtx, config) })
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
 * @returns the response the card polls on.
 */
function pending(progress: { fraction: number; queued: boolean }): Response {
  return reply(202, { pending: true, fraction: progress.fraction, queued: progress.queued })
}

/**
 * Register the preview, export, and film routes, which read the Host's own folders.
 * @param ctx - context carrying the connection service and the motion renderer.
 * @param config - export quality.
 */
function registerFolderRoutes(ctx: Context, config: Config): void {
  // The live preview: the folder bundled into one document, its scene files, runtime, images, and fonts
  // inlined, because the player loads it as `srcdoc` in an opaque-origin frame that resolves no relative URL.
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/motion/preview',
    methods: ['GET'],
    fetch: async (request) => {
      const dir = await compositionFolder(new URL(request.url).searchParams.get('dir'))
      if (dir instanceof Response) return dir
      try {
        return reply(200, await ctx.motion.bundle(dir))
      } catch (error) {
        return reply(422, error instanceof Error ? error.message : String(error))
      }
    },
  }), 'api-motion: /api/motion/preview')

  // The user's export into `renders/<folder>.mp4`: one render per folder, joined by every request while it runs, each
  // answered with the render's progress until it finishes. A render outlives the requests and ends with this
  // registration.
  const jobs = new ExportJobs(config.exportWaitMs)
  const lifetime = new AbortController()
  ctx.effect(() => () => { lifetime.abort() }, 'api-motion: folder export renders')
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/motion/export',
    methods: ['POST'],
    fetch: async (request) => {
      let body: { dir?: unknown }
      try {
        body = await request.json() as { dir?: unknown }
      } catch {
        // A body that is not JSON names no folder; the folder check below answers it.
        body = {}
      }
      const dir = await compositionFolder(body.dir)
      if (dir instanceof Response) return dir
      const outcome = await exportFolder(ctx, jobs, dir, dir, config.exportQuality, lifetime.signal)
      if ('pending' in outcome) return pending(outcome.pending)
      if ('error' in outcome) return reply(500, { message: outcome.error instanceof Error ? outcome.error.message : String(outcome.error) })
      const response: MotionExportResponse = {
        path: outcome.film.outputPath,
        bytes: outcome.film.bytes,
        durationSeconds: outcome.film.durationSeconds,
        width: outcome.film.width,
        height: outcome.film.height,
      }
      return reply(200, response)
    },
  }), 'api-motion: /api/motion/export')

  // The exported film, seekable.
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/motion/film',
    methods: ['GET', 'HEAD'],
    fetch: async (request) => {
      const path = new URL(request.url).searchParams.get('path')
      if (path === null || path.includes('\0') || !isAbsolute(path) || extname(path).toLowerCase() !== '.mp4') {
        return reply(400, 'absolute .mp4 path required')
      }
      return serveFilm(request, path)
    },
  }), 'api-motion: /api/motion/film')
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
 * Register the export of a film named by its conversation and either its `show_motion` call or the film that call
 * stored: the composition folder comes from the caller's own log, and the render runs under that conversation's
 * sandbox policy, so a Host serving many accounts renders only inside the caller's own workspace. Where this Host lacks
 * the folder, the call's stored film renders instead, as `exportStoredFilm` describes; a call without one, or a
 * conversation whose workspace has no folder on this device, answers 404 `FOLDER_ABSENT`. The response carries the
 * MP4 itself, or 202 while the render continues past `exportWaitMs`; asking again joins the same render.
 * @param ctx - context carrying the connection service, the motion renderer, the session controller, the filesystem,
 * and, while present, the attachment store and the sandbox policy.
 * @param config - export quality.
 */
function registerCallExport(ctx: Context, config: Config): void {
  // Renders in progress by conversation and folder or film, so a repeated request joins the running render.
  const jobs = new ExportJobs(config.exportWaitMs)
  // A render outlives the request that started it and ends with this registration.
  const lifetime = new AbortController()
  ctx.effect(() => () => { lifetime.abort() }, 'api-motion: export renders')
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/motion/export-call',
    methods: ['POST'],
    fetch: async (request) => {
      let body: { sessionId?: unknown; callId?: unknown; attachmentId?: unknown }
      try {
        body = await request.json() as { sessionId?: unknown; callId?: unknown; attachmentId?: unknown }
      } catch {
        // A body that is not JSON names no call; the check below answers it.
        body = {}
      }
      const match = typeof body.callId === 'string' && body.callId !== '' ? { callId: body.callId }
        : typeof body.attachmentId === 'string' && body.attachmentId !== '' ? { attachmentId: body.attachmentId }
          : undefined
      if (typeof body.sessionId !== 'string' || body.sessionId === '' || match === undefined) {
        return reply(400, 'sessionId and callId or attachmentId required')
      }
      // Another account's conversation reads as absent.
      const found = await ctx.sessionController.resolveAgent(brandString<SessionId>(body.sessionId))
      if ('error' in found) return reply(404, 'not found')
      const session = found.agent.session
      const recorded = recordedFilm(session.snapshotEvents(), match)
      if (recorded === undefined) return reply(404, 'the conversation shows no film for this call')
      const workspace = workspacePolicy(ctx, session)
      if (workspace instanceof Response) return workspace
      const { policy } = workspace
      // A stored film renders under the workspace root the conversation's sandbox policy names, else its folder.
      const root = policy?.workspaceRoot ?? session.header.cwd
      const index = recorded.dir === undefined ? undefined : await stat(join(recorded.dir, 'index.html')).catch(() => undefined)
      // Renders join by what they render, so a call and its film asked for at once share one render.
      const waited = recorded.dir !== undefined && index?.isFile() === true
        ? await exportFolder(ctx, jobs, `${body.sessionId}\u0000${recorded.dir}`, recorded.dir, config.exportQuality, lifetime.signal, policy)
        : recorded.film === undefined || root === undefined
          ? undefined
          : await exportStoredFilm(ctx, jobs, `${body.sessionId}\u0000${String(recorded.film.attachmentId)}`, recorded.film, root, config.exportQuality, lifetime.signal, policy)
      if (waited === undefined) return folderAbsent()
      if ('pending' in waited) return pending(waited.pending)
      if ('error' in waited) return reply(500, { message: waited.error instanceof Error ? waited.error.message : String(waited.error) })
      return await filmBytes(ctx, waited.film, request.signal)
    },
  }), 'api-motion: /api/motion/export-call')

  if (!config.filmVideos) return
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
      const recorded = recordedFilm(events, { callId })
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
          if (recordedFilm(session.snapshotEvents(), { callId })?.video === undefined) {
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

/**
 * Answer an export with the exported MP4 itself, read through `ctx.fs`, for a browser that cannot read Host paths.
 * @param ctx - context carrying the filesystem.
 * @param film - the exported film.
 * @param signal - the request's lifetime.
 * @returns the MP4 as an attachment, or 500 with the read's failure.
 */
async function filmBytes(ctx: Context, film: ExportedFilm, signal: AbortSignal): Promise<Response> {
  try {
    const target = await ctx.fs.resolve(film.outputPath, { signal })
    const data = await ctx.fs.readBytes(target, signal, Math.max(1, film.bytes))
    return new Response(new Uint8Array(data), {
      status: 200,
      headers: {
        ...BASE_HEADERS,
        'Content-Type': 'video/mp4',
        'Content-Length': String(data.byteLength),
        'Content-Disposition': `attachment; filename="${basename(film.outputPath).replaceAll('"', '')}"`,
      },
    })
  } catch (error) {
    return reply(500, { message: error instanceof Error ? error.message : String(error) })
  }
}

/**
 * Register the preview and the export of a composition folder named by a conversation and a path in its workspace,
 * for a Host serving several accounts. The folder's `index.html` resolves under the read rule of
 * `/api/workspace-file`, so a folder outside the caller's own conversations reads as absent; the export renders under
 * that conversation's sandbox policy and answers with the MP4 itself, or 202 while the render continues past
 * `exportWaitMs`. A preview that names no conversation answers 204, as no folder is served for it.
 * @param ctx - context carrying the connection service, the motion renderer, the workspace files, the session
 * controller, and the filesystem.
 * @param config - export quality.
 */
function registerSessionFolderRoutes(ctx: Context, config: Config): void {
  /** The folder on this Host, or the response refusing it. */
  const located = async (sessionId: string, dir: unknown, signal: AbortSignal): Promise<string | Response> => {
    if (typeof dir !== 'string' || dir === '' || dir.includes('\0')) return reply(400, 'dir required')
    let index
    try {
      index = await ctx.workspaceFiles.locateFile(brandString<SessionId>(sessionId), `${dir}/index.html`, signal, false)
    } catch {
      // Another account's conversation, a missing one, and a path the read rule refuses all read as absent.
      index = undefined
    }
    if (index?.info.type !== 'file') return folderAbsent()
    return dirname(index.target.displayPath)
  }

  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/motion/preview',
    methods: ['GET'],
    fetch: async (request) => {
      const params = new URL(request.url).searchParams
      const sessionId = params.get('sessionId')
      if (sessionId === null || sessionId === '') return new Response(null, { status: 204, headers: BASE_HEADERS })
      const dir = await located(sessionId, params.get('dir'), request.signal)
      if (dir instanceof Response) return dir
      try {
        return reply(200, await ctx.motion.bundle(dir))
      } catch (error) {
        return reply(422, error instanceof Error ? error.message : String(error))
      }
    },
  }), 'api-motion: /api/motion/preview (conversation folders)')

  const jobs = new ExportJobs(config.exportWaitMs)
  // A render outlives the request that started it and ends with this registration.
  const lifetime = new AbortController()
  ctx.effect(() => () => { lifetime.abort() }, 'api-motion: conversation folder renders')
  ctx.effect(() => ctx.connection.fetch.register({
    path: '/api/motion/export',
    methods: ['POST'],
    fetch: async (request) => {
      let body: { sessionId?: unknown; dir?: unknown }
      try {
        body = await request.json() as { sessionId?: unknown; dir?: unknown }
      } catch {
        // A body that is not JSON names no conversation; the check below answers it.
        body = {}
      }
      if (typeof body.sessionId !== 'string' || body.sessionId === '') return reply(400, 'sessionId and dir required')
      const found = await ctx.sessionController.resolveAgent(brandString<SessionId>(body.sessionId))
      if ('error' in found) return reply(404, 'not found')
      const dir = await located(body.sessionId, body.dir, request.signal)
      if (dir instanceof Response) return dir
      const policy = ctx.get('sandboxPolicy')?.resolve({ session: found.agent.session })
      const waited = await exportFolder(ctx, jobs, `${body.sessionId}\u0000${dir}`, dir, config.exportQuality, lifetime.signal, policy)
      if ('pending' in waited) return pending(waited.pending)
      if ('error' in waited) return reply(500, { message: waited.error instanceof Error ? waited.error.message : String(waited.error) })
      return await filmBytes(ctx, waited.film, request.signal)
    },
  }), 'api-motion: /api/motion/export (conversation folders)')
}
