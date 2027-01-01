/**
 * The content check of `ctx.media` for the subscription tools that call Grok Imagine and Codex themselves instead of
 * going through `ctx.media.generateImage`. In a turn of Æven's iPhone and iPad app nothing is asked of a subscription,
 * and nothing it made is returned, unless the check allowed it. In every other turn the tools call as they are.
 * @module @aeven/subscription-auth/media-check
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@aeven/agent'
import { MediaError, type MediaRuntime } from '@aeven/media'
import type { CapabilityImagineClient } from './capability-tools.ts'
import type { ImagineStoredImageReader } from './media-providers.ts'
import type { MediaStore } from './media-store.ts'

/** The part of `ctx.media` that checks prompts, pictures and clips. */
export type MediaCheck = Pick<MediaRuntime, 'clientApp' | 'review' | 'reviewVideo' | 'requireFrames'>

/**
 * The check of the media service mounted when a tool runs.
 * @param ctx - context the media service is looked up on.
 * @returns the check; without a media service a turn that is checked is refused.
 */
export function mediaCheck(ctx: Context): MediaCheck {
  const mounted = (): MediaRuntime => {
    const media = ctx.get('media')
    if (media === undefined) throw new MediaError('no content check is mounted, so no media is made', 'MEDIA_CHECK_UNAVAILABLE')
    return media
  }
  return {
    clientApp: () => ctx.get('agents')?.currentInitiator()?.session.turnClientApp(),
    review: async (review, signal) => { await mounted().review(review, signal) },
    reviewVideo: async (clip, prompt, signal) => { await mounted().reviewVideo(clip, prompt, signal) },
    requireFrames: () => mounted().requireFrames(),
  }
}

/**
 * The Imagine client with the content check before and after each generation of a turn that is checked; any other turn
 * gets the client's own answer. A video job a checked turn started stays checked when another turn asks for it, for as
 * long as this Host runs.
 * @param imagine - the client that calls xAI and stores what it answers.
 * @param check - the content check.
 * @param pictures - where the client stores the pictures it made.
 * @param clips - where the client stores the clips it made.
 * @returns a client that rejects with the check's `MediaError` in place of a refused or unchecked result.
 */
export function checkedImagine(
  imagine: CapabilityImagineClient,
  check: MediaCheck,
  pictures: ImagineStoredImageReader,
  clips: Pick<MediaStore, 'read' | 'delete'>,
): CapabilityImagineClient {
  /** Jobs a checked turn started and whose clip has not been allowed yet. */
  const jobs = new Set<string>()
  return {
    async generateImage(input, signal) {
      if (check.clientApp() === undefined) return await imagine.generateImage(input, signal)
      await check.review({ stage: 'request', prompt: input.prompt, ...input.images === undefined ? {} : { images: input.images } }, signal)
      const result = await imagine.generateImage(input, signal)
      const images = await Promise.all(result.images.map(async (image) => {
        const read = await pictures.readImage(image.attachment, signal)
        return { mediaType: read.ref.mediaType, data: read.data }
      }))
      await check.review({ stage: 'result', prompt: input.prompt, images }, signal)
      return result
    },
    async startVideo(input, signal) {
      if (check.clientApp() === undefined) return await imagine.startVideo(input, signal)
      check.requireFrames()
      await check.review({ stage: 'request', prompt: input.prompt }, signal)
      const started = await imagine.startVideo(input, signal)
      jobs.add(started.requestId)
      return started
    },
    async videoStatus(requestId, options) {
      const checked = jobs.has(requestId) || check.clientApp() !== undefined
      const result = await imagine.videoStatus(requestId, options)
      if (!checked || result.artifact === undefined) return result
      try {
        const clip = await clips.read(result.artifact.artifactId)
        await check.reviewVideo({ mediaType: clip.meta.mediaType, data: clip.data }, undefined, options?.signal)
      } catch (error) {
        // Only a refused clip goes: one the check could not answer for is asked about again at the next status call.
        if (error instanceof MediaError && error.code === 'MEDIA_BLOCKED') await clips.delete(result.artifact.artifactId)
        throw error
      }
      return result
    },
  }
}
