/**
 * The export of a stored film on a Host that lacks the call's folder: the call is found by its id or its film's,
 * the stored page renders under the workspace root's `.cache/aeven-motion`, and a film rendered once at the same
 * quality is reused.
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import type { FileAttachmentRef } from '@aeven/attachment'
import type { MotionRenderRequest, MotionRenderSpec } from '@aeven/motion'
import { ExportJobs } from '../src/exports.ts'
import { exportStoredFilm, recordedFilm } from '../src/stored-film.ts'

const FILM = { attachmentId: 'sha256:7b86347a0d861adce49a70b651ef870133906461ddfb53e3e0a21164ddfbbebf', name: 'aeven-demo.html' } as unknown as FileAttachmentRef
const PAGE = '<html data-composition-id="demo">film</html>'

const VIDEO = { attachmentId: 'sha256:video', mediaType: 'video/mp4', bytes: 9, name: 'aeven-demo.mp4' } as unknown as FileAttachmentRef
const DIR = '/Users/me/motion/aeven-demo'

/** A `show_motion` result as the conversation log holds it. */
function shown(callId: string, film: FileAttachmentRef | undefined) {
  return {
    type: 'tool/result',
    data: { turn: 3, message: { source: { callId } }, meta: { compositionDir: DIR, ...film === undefined ? {} : { film } } },
  }
}

describe('recordedFilm', () => {
  const events = [{ type: 'user/message' }, shown('call-1', undefined), shown('call-2', FILM)]

  it('finds a call by its id with its Turn, folder and stored page', () => {
    expect(recordedFilm(events, { callId: 'call-2' })).toEqual({ turn: 3, callId: 'call-2', dir: DIR, film: FILM, video: undefined })
    expect(recordedFilm(events, { callId: 'call-1' })).toEqual({ turn: 3, callId: 'call-1', dir: DIR, film: undefined, video: undefined })
  })

  it('finds a call by the film it stored', () => {
    expect(recordedFilm(events, { attachmentId: String(FILM.attachmentId) })).toMatchObject({ callId: 'call-2', film: FILM })
  })

  it('finds nothing for a call or film the log does not hold', () => {
    expect(recordedFilm(events, { callId: 'call-3' })).toBeUndefined()
    expect(recordedFilm(events, { attachmentId: 'sha256:other' })).toBeUndefined()
  })

  it('reads a film its call stored as a video as that video, not as a page', () => {
    expect(recordedFilm([shown('call-4', VIDEO)], { callId: 'call-4' })).toMatchObject({ film: undefined, video: VIDEO })
  })

  it('reads the video a later event added to the call, and only to that call', () => {
    const added = [...events, { type: 'tool/result-file', data: { turn: 3, callId: 'call-2', file: VIDEO } }]
    expect(recordedFilm(added, { callId: 'call-2' })).toMatchObject({ film: FILM, video: VIDEO })
    expect(recordedFilm(added, { callId: 'call-1' })).toMatchObject({ video: undefined })
  })
})

describe('exportStoredFilm', () => {
  let root: string
  let requests: MotionRenderRequest[]
  let render: ReturnType<typeof vi.fn<(spec: MotionRenderSpec) => Promise<unknown>>>
  let ctx: Context

  /** The context the export reads, with or without an attachment store. */
  const context = (stores: boolean): Context => ({
    get: (name: string) => (name === 'attachments' && stores
      ? { readFile: (ref: FileAttachmentRef) => Promise.resolve({ ref, data: new TextEncoder().encode(PAGE) }) }
      : undefined),
    motion: {
      resolve: (request: MotionRenderRequest) => {
        requests.push(request)
        return { ...request, renderer: {} } as unknown as MotionRenderSpec
      },
      render,
    },
  }) as unknown as Context

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'avn-stored-film-'))
    requests = []
    render = vi.fn(async (spec: MotionRenderSpec) => {
      await mkdir(dirname(spec.outputPath), { recursive: true })
      await writeFile(spec.outputPath, 'mp4')
      return { outputPath: spec.outputPath, bytes: 3, durationSeconds: 120, width: 1920, height: 1080, encoder: 'libx264', stills: [], findings: [] }
    })
    ctx = context(true)
  })

  afterEach(async () => { await rm(root, { recursive: true, force: true }) })

  it('renders the stored page in the workspace root into its .cache/aeven-motion folder', async () => {
    const policy = { workspaceRoot: root } as Parameters<typeof exportStoredFilm>[7]
    const outcome = await exportStoredFilm(ctx, new ExportJobs(5_000), 'k', FILM, root, 'high', new AbortController().signal, policy)
    const outputPath = join(root, '.cache', 'aeven-motion', '7b86347a0d861adce49a70b651ef8701', 'aeven-demo.mp4')
    expect(outcome).toMatchObject({ film: { outputPath, durationSeconds: 120 } })
    expect(requests).toEqual([{ compositionDir: root, page: PAGE, outputPath, quality: 'high', sandboxPolicy: policy }])
  })

  it('reuses the film rendered at the same quality instead of rendering again', async () => {
    const signal = new AbortController().signal
    await exportStoredFilm(ctx, new ExportJobs(5_000), 'k', FILM, root, 'high', signal)
    const again = await exportStoredFilm(ctx, new ExportJobs(5_000), 'k', FILM, root, 'high', signal)
    expect(again).toMatchObject({ film: { durationSeconds: 120 } })
    expect(render).toHaveBeenCalledTimes(1)
    await exportStoredFilm(ctx, new ExportJobs(5_000), 'k', FILM, root, 'draft', signal)
    expect(render).toHaveBeenCalledTimes(2)
  })

  it('fails the export on a Host that stores no films', async () => {
    const outcome = await exportStoredFilm(context(false), new ExportJobs(5_000), 'k', FILM, root, 'high', new AbortController().signal)
    expect(outcome).toEqual({ error: new Error('this Host stores no films') })
  })
})
