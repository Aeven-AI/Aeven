/** The content check `ctx.media` runs for a turn of the iPhone and iPad app, and its absence for every other turn. */
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import {
  MediaRuntime, type GeneratedImage, type MediaImageProvider, type MediaReview, type MediaReviewer, type MediaRuntimeConfig,
  type MediaVerdict, type MediaVideoProvider,
} from '../src/index.ts'
import { resolveFfmpeg, spread, videoFrames } from '../src/frames.ts'

const PNG = Uint8Array.of(137, 80, 78, 71)
const ALLOWED: MediaVerdict = { allowed: true, category: null }
const REFUSED: MediaVerdict = { allowed: false, category: 'violence' }
const REQUEST = { model: 'm', prompt: 'a red boat', references: [{ mediaType: 'image/png', data: PNG }] }

let directory: string
beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), 'aeven-check-spec-')) })
afterEach(async () => { await rm(directory, { recursive: true, force: true }) })

/** A program with ffmpeg's place on the command line that writes `frames` numbered files. */
async function ffmpeg(frames: number): Promise<string> {
  const path = join(directory, `ffmpeg-${String(frames)}`)
  await writeFile(path, `#!${process.execPath}
const { writeFileSync } = require('node:fs')
const pattern = process.argv.at(-1)
for (let i = 1; i <= ${String(frames)}; i++) writeFileSync(pattern.replace('%06d', String(i).padStart(6, '0')), 'frame ' + i)
`)
  await chmod(path, 0o755)
  return path
}

/** One runtime with a provider of each kind, whose order of work is recorded in `steps`. */
async function seam(options: {
  app?: 'ios' | (() => 'ios' | undefined)
  config?: MediaRuntimeConfig
  verdict?: (review: MediaReview) => MediaVerdict | Promise<MediaVerdict>
  reviewer?: false
  checkedUpstream?: true
  image?: GeneratedImage
}) {
  const ctx = new Context()
  await ctx.plugin(MediaRuntime, options.config)
  const app = typeof options.app === 'function' ? options.app : () => options.app as 'ios' | undefined
  ctx.provide('agents', { currentInitiator: () => ({ session: { turnClientApp: app } }) })
  const steps: string[] = []
  const reviews: MediaReview[] = []
  const reviewer: MediaReviewer = {
    review: async (review) => {
      steps.push(`check ${review.stage}`)
      reviews.push(review)
      return await (options.verdict ?? (() => ALLOWED))(review)
    },
  }
  if (options.reviewer !== false) ctx.media.registerReviewer(reviewer)
  const mark = options.checkedUpstream === undefined ? {} : { checkedUpstream: options.checkedUpstream }
  const generateImage = vi.fn<MediaImageProvider['generateImage']>(async () => {
    steps.push('generate')
    return { provider: 'p', model: 'm', images: [options.image ?? { kind: 'bytes', mediaType: 'image/png', data: PNG }] }
  })
  const startVideo = vi.fn<MediaVideoProvider['startVideo']>(async () => {
    steps.push('start')
    return { provider: 'p', id: 'job', status: 'running' }
  })
  const videoStatus = vi.fn<MediaVideoProvider['videoStatus']>(async () => ({ provider: 'p', id: 'job', status: 'succeeded' }))
  const fetchVideo = vi.fn<MediaVideoProvider['fetchVideo']>(async () => {
    steps.push('fetch')
    return { mediaType: 'video/webm', data: Uint8Array.of(1, 2) }
  })
  ctx.media.registerImageProvider({ id: 'p', available: () => true, ...mark, generateImage })
  ctx.media.registerVideoProvider({ id: 'p', available: () => true, ...mark, startVideo, videoStatus, fetchVideo })
  return { ctx, media: ctx.media, steps, reviews, generateImage, startVideo, videoStatus, fetchVideo }
}

describe('a turn of the iPhone and iPad app', () => {
  it('checks the prompt and references before an image, and the image after it', async () => {
    const { media, steps, reviews, generateImage } = await seam({ app: 'ios' })
    await media.generateImage(REQUEST)
    expect(steps).toEqual(['check request', 'generate', 'check result'])
    expect(reviews).toEqual([
      { stage: 'request', prompt: 'a red boat', images: REQUEST.references },
      { stage: 'result', prompt: 'a red boat', images: [{ mediaType: 'image/png', data: PNG }] },
    ])
    expect(generateImage).toHaveBeenCalledWith(REQUEST, undefined, 'ios')
  })

  it('asks no provider for a refused request, and returns no refused image', async () => {
    const before = await seam({ app: 'ios', verdict: () => REFUSED })
    await expect(before.media.generateImage(REQUEST)).rejects.toMatchObject({ code: 'MEDIA_BLOCKED', message: 'the content check refused this request (violence)' })
    expect(before.steps).toEqual(['check request'])
    const after = await seam({ app: 'ios', verdict: review => review.stage === 'result' ? REFUSED : ALLOWED })
    await expect(after.media.generateImage(REQUEST)).rejects.toMatchObject({ code: 'MEDIA_BLOCKED' })
    expect(after.steps).toEqual(['check request', 'generate', 'check result'])
  })

  it('makes nothing without a check or without its answer', async () => {
    const none = await seam({ app: 'ios', reviewer: false })
    await expect(none.media.generateImage(REQUEST)).rejects.toMatchObject({ code: 'MEDIA_CHECK_UNAVAILABLE' })
    await expect(none.media.startVideo(REQUEST)).rejects.toMatchObject({ code: 'MEDIA_CHECK_UNAVAILABLE' })
    const down = await seam({ app: 'ios', verdict: () => { throw new Error('connection refused') } })
    await expect(down.media.generateImage(REQUEST)).rejects.toMatchObject({ code: 'MEDIA_CHECK_UNAVAILABLE' })
    expect([...none.steps, ...down.steps]).toEqual(['check request'])
  })

  it('reads an image the provider stored itself back to check it', async () => {
    const attachment = { attachmentId: 'a' } as unknown as Extract<GeneratedImage, { kind: 'attachment' }>['attachment']
    const { ctx, media, reviews } = await seam({ app: 'ios', image: { kind: 'attachment', attachment } })
    await expect(media.generateImage(REQUEST)).rejects.toMatchObject({ code: 'MEDIA_CHECK_UNAVAILABLE' })
    ctx.provide('attachments', { readImage: async () => ({ ref: { mediaType: 'image/webp' }, data: PNG }) })
    await media.generateImage(REQUEST)
    expect(reviews.at(-1)?.images).toEqual([{ mediaType: 'image/webp', data: PNG }])
  })

  it('leaves a provider that checks its own to do so, and tells it the app', async () => {
    const { media, steps, generateImage, startVideo, videoStatus, fetchVideo } = await seam({ app: 'ios', checkedUpstream: true })
    await media.generateImage(REQUEST)
    const job = await media.startVideo(REQUEST)
    await media.fetchVideo(await media.videoStatus(job))
    expect(steps).toEqual(['generate', 'start', 'fetch'])
    for (const call of [generateImage, startVideo, videoStatus, fetchVideo]) expect(call.mock.lastCall?.[2]).toBe('ios')
  })

  it('checks a clip by frames spread over its length', async () => {
    const { media, steps, reviews } = await seam({ app: 'ios', config: { ffmpegPath: await ffmpeg(5), checkFrames: 3 } })
    const job = await media.startVideo(REQUEST)
    await media.fetchVideo(job)
    expect(steps).toEqual(['check request', 'start', 'fetch', 'check result'])
    expect(reviews[1]?.images?.map(image => [image.mediaType, Buffer.from(image.data).toString()])).toEqual([
      ['image/jpeg', 'frame 1'], ['image/jpeg', 'frame 3'], ['image/jpeg', 'frame 5'],
    ])
  })

  it('returns no clip that is refused or gives no frame', async () => {
    const refused = await seam({ app: 'ios', config: { ffmpegPath: await ffmpeg(2) }, verdict: review => review.stage === 'result' ? REFUSED : ALLOWED })
    await expect(refused.media.fetchVideo(await refused.media.startVideo(REQUEST))).rejects.toMatchObject({ code: 'MEDIA_BLOCKED' })
    const empty = await seam({ app: 'ios', config: { ffmpegPath: await ffmpeg(0) } })
    await expect(empty.media.fetchVideo(await empty.media.startVideo(REQUEST))).rejects.toMatchObject({ code: 'MEDIA_CHECK_UNAVAILABLE' })
  })

  it('keeps a video job checked when another client\'s turn reads it', async () => {
    let app: 'ios' | undefined = 'ios'
    const { media, steps, videoStatus, fetchVideo } = await seam({ app: () => app, config: { ffmpegPath: await ffmpeg(1) } })
    const started = await media.startVideo(REQUEST)
    app = undefined
    const finished = await media.videoStatus(started)
    await media.fetchVideo(finished)
    expect(steps).toEqual(['check request', 'start', 'fetch', 'check result'])
    expect(videoStatus).toHaveBeenCalledWith('job', undefined, 'ios')
    expect(fetchVideo).toHaveBeenCalledWith('job', undefined, 'ios')
  })
})

describe('every other turn', () => {
  it('reaches the provider directly: no check, no extra argument, the provider\'s own answer', async () => {
    const { media, steps, generateImage, startVideo, videoStatus, fetchVideo } = await seam({ verdict: () => REFUSED, config: { ffmpegPath: '/nowhere/ffmpeg' } })
    const signal = new AbortController().signal
    const images = await media.generateImage(REQUEST, signal)
    expect(images).toBe(await generateImage.mock.results[0]!.value)
    const job = await media.startVideo(REQUEST, signal)
    expect(job).toEqual({ provider: 'p', id: 'job', status: 'running' })
    await media.videoStatus(job, signal)
    await media.fetchVideo(job, signal)
    expect(steps).toEqual(['generate', 'start', 'fetch'])
    expect(generateImage.mock.calls).toEqual([[REQUEST, signal]])
    expect(startVideo.mock.calls).toEqual([[REQUEST, signal]])
    expect(videoStatus.mock.calls).toEqual([['job', signal]])
    expect(fetchVideo.mock.calls).toEqual([['job', signal]])
  })

  it('works with no check registered at all', async () => {
    const { media, steps } = await seam({ reviewer: false })
    await media.generateImage(REQUEST)
    await media.fetchVideo(await media.startVideo(REQUEST))
    expect(steps).toEqual(['generate', 'start', 'fetch'])
  })
})

describe('the check registration', () => {
  it('takes one reviewer, and another once the first is gone', async () => {
    const { media } = await seam({ reviewer: false })
    const reviewer: MediaReviewer = { review: async () => ALLOWED }
    const dispose = media.registerReviewer(reviewer)
    expect(() => media.registerReviewer(reviewer)).toThrow(expect.objectContaining({ code: 'MEDIA_DUPLICATE_PROVIDER' }))
    dispose()
    expect(() => media.registerReviewer(reviewer)).not.toThrow()
  })
})

describe('the frames of a clip', () => {
  it('are spread evenly, the first and last included', () => {
    expect(spread(3, 8)).toEqual([0, 1, 2])
    expect(spread(16, 4)).toEqual([0, 5, 10, 15])
    expect(spread(9, 1)).toEqual([4])
  })

  it('come from the configured program, else the bundled one', () => {
    expect(resolveFfmpeg('/opt/ffmpeg')).toBe('/opt/ffmpeg')
    const bundled = resolveFfmpeg(undefined)
    // `ffmpeg-<platform>-<arch>` from the registry, `ffmpeg/packages/<platform>-<arch>` linked from this repository.
    if (bundled !== undefined) expect(bundled).toMatch(new RegExp(`ffmpeg.*${process.platform}-${process.arch}.*ffmpeg`))
  })

  it('leave nothing behind when the program fails', async () => {
    await expect(videoFrames(join(directory, 'missing'), { mediaType: 'video/mp4', data: PNG }, { count: 1, width: 64, timeoutMs: 1000 })).rejects.toThrow()
  })
})
