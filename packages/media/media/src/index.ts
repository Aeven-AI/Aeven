/**
 * Service Definition for the generated-media capability seam (`ctx.media`):
 * image and video provider registries, registration-order-independent
 * selection, and the job vocabulary video providers map onto. Duplicate ids are
 * rejected. Selection resolves at execution time, so a provider mounted later
 * in the same tree cannot change which one an earlier call would have chosen.
 *
 * A generation made in a turn that answers a named client app, today Æven's
 * iPhone and iPad app, is checked before and after by the one registered
 * {@link MediaReviewer}, unless its provider's own service does so; without a
 * reviewer, or without its answer, nothing is made. Every other turn reaches
 * its provider directly: no check, no wait, and no failure a check could add.
 * @module @aeven/media
 */

import { Context, Service } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type {} from '@aeven/agent'
import type { ClientApp } from '@aeven/llm'
import type {
  GeneratedImage,
  GeneratedMedia,
  MediaImageModel,
  MediaImageProvider,
  MediaImageRequest,
  MediaImageResult,
  MediaReview,
  MediaReviewer,
  MediaVideoJob,
  MediaVideoModel,
  MediaVideoProvider,
  MediaVideoRequest,
} from './types.ts'
import { MediaError } from './types.ts'
import { fastStartMp4 } from './faststart.ts'
import { resolveFfmpeg, videoFrames } from './frames.ts'

export { imageMediaType } from './bytes.ts'
export { readCappedVideo, vendorJob, vendorRoute, vendorVideoProvider } from './vendor-route.ts'
export type {
  VendorJobBody, VendorRoute, VendorRouteConfig, VendorVideoRoutes,
} from './vendor-route.ts'
export { MediaError } from './types.ts'
export type {
  GeneratedImage,
  GeneratedMedia,
  MediaImageBackground,
  MediaImageModel,
  MediaErrorCode,
  MediaImageProvider,
  MediaImageReference,
  MediaImageRequest,
  MediaImageResult,
  MediaProvider,
  MediaReview,
  MediaReviewer,
  MediaVerdict,
  MediaVideoJob,
  MediaVideoModel,
  MediaVideoProvider,
  MediaVideoRequest,
  MediaVideoStatus,
} from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    media: MediaRuntime
  }
}

/**
 * Config for the media seam. Each field pins which provider wins for one kind;
 * both are optional, and a single registered usable provider auto-selects. A
 * request may also name its provider, which outranks both.
 */
export interface MediaRuntimeConfig {
  /** Explicit image provider id. Omitted = auto-select when exactly one usable. */
  readonly imageProvider?: string
  /** Explicit video provider id. Omitted = auto-select when exactly one usable. */
  readonly videoProvider?: string
  /**
   * ffmpeg executable, a path or a name on PATH, that takes the frames a clip is checked by. Omitted = the bundled
   * `@aeven/ffmpeg-<platform>-<arch>` copy. A deployment with neither makes no video for a turn that is checked,
   * through a provider that does not check its own. Looked for only when such a turn asks for a video.
   */
  readonly ffmpegPath?: string
  /** How many frames, spread over the clip, one clip is checked by. */
  readonly checkFrames?: number
  /** Width of a checked frame in pixels. */
  readonly checkFrameWidth?: number
  /** Wall-clock limit for taking one clip's frames, in milliseconds. */
  readonly checkFramesTimeoutMs?: number
}

/** Selection inputs resolved per call. */
interface Selection<P> {
  readonly requestedId?: string
  readonly configuredId?: string
  readonly providers: ReadonlyMap<string, P>
}

/**
 * The generated-media service, registered as `ctx.media`.
 *
 * Selection precedence, resolved at execution time: the request's own
 * `provider`, then the configured id, then the single usable provider. Every
 * other case is a {@link MediaError} rather than a silent pick, so adding a
 * second provider never quietly redirects existing calls.
 */
export class MediaRuntime extends Service {
  static Config: z<MediaRuntimeConfig> = z.object({
    imageProvider: z.string(),
    videoProvider: z.string(),
    ffmpegPath: z.string(),
    checkFrames: z.natural().min(1).default(8),
    checkFrameWidth: z.natural().min(64).default(640),
    checkFramesTimeoutMs: z.natural().min(1).default(60_000),
  })

  private imageProviders = new Map<string, MediaImageProvider>()
  private videoProviders = new Map<string, MediaVideoProvider>()
  private readonly imageProviderId: string | undefined
  private readonly videoProviderId: string | undefined
  private reviewer: MediaReviewer | undefined
  private readonly ffmpegPath: string | undefined
  private readonly frames: { readonly count: number; readonly width: number; readonly timeoutMs: number }

  /**
   * @param ctx - the owning context.
   * @param config - provider pins for this deployment.
   */
  constructor(ctx: Context, config: MediaRuntimeConfig = {}) {
    super(ctx, 'media')
    this.imageProviderId = config.imageProvider
    this.videoProviderId = config.videoProvider
    this.ffmpegPath = config.ffmpegPath
    const { checkFrames, checkFrameWidth, checkFramesTimeoutMs } = MediaRuntime.Config(config) as Required<MediaRuntimeConfig>
    this.frames = { count: checkFrames, width: checkFrameWidth, timeoutMs: checkFramesTimeoutMs }
  }

  /**
   * Register the content check. One deployment has one; a second is a configuration mistake.
   * @param reviewer - the check.
   * @returns the disposer that unregisters it, disposed with the calling fiber.
   */
  registerReviewer(reviewer: MediaReviewer): () => void {
    if (this.reviewer !== undefined) {
      throw new MediaError('a media content check is already registered', 'MEDIA_DUPLICATE_PROVIDER')
    }
    const dispose = this.ctx.effect(() => {
      this.reviewer = reviewer
      return () => { this.reviewer = undefined }
    }, 'media.registerReviewer()')
    return () => void dispose()
  }

  /**
   * The client app the running turn answers, which decides whether what it makes is checked. The one place media code
   * asks this, so the seam, its providers and the tools beside it cannot disagree.
   * @returns the app, or undefined for a web, desktop or Android turn, a bot, and a call outside any turn.
   */
  clientApp(): ClientApp | undefined {
    return this.ctx.get('agents')?.currentInitiator()?.session.turnClientApp()
  }

  /**
   * Check a prompt with its references, or pictures that were made. A tool that generates without going through
   * {@link generateImage} calls this before and after its own request, where {@link clientApp} names an app.
   * @param review - what to check.
   * @param signal - cancellation forwarded to the check.
   * @throws {@link MediaError} `MEDIA_BLOCKED` when the content is refused, `MEDIA_CHECK_UNAVAILABLE` when no check is
   * registered or it gave no answer.
   */
  async review(review: MediaReview, signal?: AbortSignal): Promise<void> {
    if (this.reviewer === undefined) {
      throw new MediaError('no content check is registered, so no media is made', 'MEDIA_CHECK_UNAVAILABLE')
    }
    let verdict
    try {
      verdict = await this.reviewer.review(review, signal)
    } catch (error) {
      if (signal?.aborted === true || error instanceof MediaError) throw error
      throw new MediaError('the content check did not answer, so no media is made', 'MEDIA_CHECK_UNAVAILABLE', { cause: error })
    }
    if (!verdict.allowed) {
      throw new MediaError(
        `the content check refused ${review.stage === 'request' ? 'this request' : 'what was made'}${verdict.category === null ? '' : ` (${verdict.category})`}`,
        'MEDIA_BLOCKED',
      )
    }
  }

  /**
   * Check a finished clip by frames spread over its whole length. Its sound is not checked.
   * @param clip - the clip.
   * @param prompt - the prompt it was made from, where the caller still has it.
   * @param signal - cancellation.
   * @throws as {@link review} does; `MEDIA_CHECK_UNAVAILABLE` also when no frame could be taken.
   */
  async reviewVideo(clip: GeneratedMedia, prompt?: string, signal?: AbortSignal): Promise<void> {
    const ffmpeg = this.requireFrames()
    let images: GeneratedMedia[]
    try {
      images = await videoFrames(ffmpeg, clip, this.frames, signal)
    } catch (error) {
      if (signal?.aborted === true) throw error
      throw new MediaError('no frame of the video could be taken to check, so it is not returned', 'MEDIA_CHECK_UNAVAILABLE', { cause: error })
    }
    await this.review({ stage: 'result', images, ...prompt === undefined ? {} : { prompt } }, signal)
  }

  /**
   * The ffmpeg that takes a clip's frames. Asked before a job starts, so a deployment without one refuses before the
   * account pays for a clip nobody could check.
   * @returns the executable.
   * @throws {@link MediaError} `MEDIA_CHECK_UNAVAILABLE` when the deployment has none.
   */
  requireFrames(): string {
    const ffmpeg = resolveFfmpeg(this.ffmpegPath)
    if (ffmpeg === undefined) {
      throw new MediaError('this Host has no ffmpeg to check a video with, so none is made; set ffmpegPath on @aeven/media', 'MEDIA_CHECK_UNAVAILABLE')
    }
    return ffmpeg
  }

  /**
   * Register an image provider.
   * @param provider - the provider; its `id` is the registry key.
   * @returns the disposer that unregisters it, disposed with the calling fiber.
   */
  registerImageProvider(provider: MediaImageProvider): () => void {
    return this.registerProvider(this.imageProviders, provider)
  }

  /**
   * Register a video provider.
   * @param provider - the provider; its `id` is the registry key.
   * @returns the disposer that unregisters it, disposed with the calling fiber.
   */
  registerVideoProvider(provider: MediaVideoProvider): () => void {
    return this.registerProvider(this.videoProviders, provider)
  }

  private registerProvider<P extends { readonly id: string }>(store: Map<string, P>, provider: P): () => void {
    if (store.has(provider.id)) {
      throw new MediaError(
        `a media provider with id "${provider.id}" is already registered`,
        'MEDIA_DUPLICATE_PROVIDER',
      )
    }
    const dispose = this.ctx.effect(function* () {
      store.set(provider.id, provider)
      yield () => store.delete(provider.id)
    }, 'media.registerProvider()')
    // ctx.effect's disposer returns Promise<void>; this API is synchronous
    // fire-and-forget, so discard the always-resolved promise.
    return () => void dispose()
  }

  /**
   * Generate images through the selected provider.
   * @param request - the prompt, model, and generation controls.
   * @param signal - cancellation forwarded to the provider.
   * @returns the generated images and the provider that made them.
   */
  /**
   * Every image model the registered providers serve, in registration order.
   *
   * A provider that publishes no catalog contributes nothing, and one whose
   * catalog call fails is skipped rather than failing the whole listing: a
   * menu built from three providers is more useful than an error because one
   * route was unreachable.
   * @param signal - cancellation forwarded to every provider.
   * @returns the models, grouped by provider in registration order.
   */
  async listImageModels(signal?: AbortSignal): Promise<readonly MediaImageModel[]> {
    const listed: MediaImageModel[] = []
    for (const provider of this.imageProviders.values()) {
      if (provider.listImageModels === undefined) continue
      try {
        listed.push(...await provider.listImageModels(signal))
      } catch {
        // An unreachable or unauthorized route contributes no models; the
        // caller's menu keeps every provider that did answer.
      }
    }
    return listed
  }

  /**
   * Every video model the registered providers serve, in registration order,
   * on the same terms as {@link listImageModels}.
   * @param signal - cancellation forwarded to every provider.
   * @returns the models, grouped by provider in registration order.
   */
  async listVideoModels(signal?: AbortSignal): Promise<readonly MediaVideoModel[]> {
    const listed: MediaVideoModel[] = []
    for (const provider of this.videoProviders.values()) {
      if (provider.listVideoModels === undefined) continue
      try {
        listed.push(...await provider.listVideoModels(signal))
      } catch {
        // An unreachable or unauthorized route contributes no models; the
        // caller's menu keeps every provider that did answer.
      }
    }
    return listed
  }

  /**
   * Generate one image through the selected image provider.
   * @param request - the prompt, model, and generation controls; its `provider` names the route to use instead of the configured default.
   * @param signal - cancellation forwarded to the provider.
   * @returns the generated image.
   */
  async generateImage(request: MediaImageRequest, signal?: AbortSignal): Promise<MediaImageResult> {
    const provider = resolveProvider({
      providers: this.imageProviders,
      ...request.provider !== undefined ? { requestedId: request.provider } : {},
      ...this.imageProviderId !== undefined ? { configuredId: this.imageProviderId } : {},
    })
    const app = this.clientApp()
    if (app === undefined) return provider.generateImage(request, signal)
    if (provider.checkedUpstream === true) return provider.generateImage(request, signal, app)
    await this.review(requestReview(request), signal)
    const result = await provider.generateImage(request, signal, app)
    const images = await Promise.all(result.images.map(image => this.bytesOf(image, signal)))
    await this.review({ stage: 'result', prompt: request.prompt, images }, signal)
    return result
  }

  /** One generated image's bytes, read back from the attachment store where the provider stored it itself. */
  private async bytesOf(image: GeneratedImage, signal: AbortSignal | undefined): Promise<GeneratedMedia> {
    if (image.kind === 'bytes') return { mediaType: image.mediaType, data: image.data }
    const attachments = this.ctx.get('attachments')
    if (attachments === undefined) {
      throw new MediaError('a stored image cannot be read to check it, so it is not returned', 'MEDIA_CHECK_UNAVAILABLE')
    }
    const stored = await attachments.readImage(image.attachment, signal)
    return { mediaType: stored.ref.mediaType, data: stored.data }
  }

  /**
   * Start one video job through the selected provider.
   * @param request - the prompt, model, and generation controls.
   * @param signal - cancellation forwarded to the provider.
   * @returns the accepted job.
   */
  async startVideo(request: MediaVideoRequest, signal?: AbortSignal): Promise<MediaVideoJob> {
    const provider = resolveProvider({
      providers: this.videoProviders,
      ...request.provider !== undefined ? { requestedId: request.provider } : {},
      ...this.videoProviderId !== undefined ? { configuredId: this.videoProviderId } : {},
    })
    const app = this.clientApp()
    if (app === undefined) return provider.startVideo(request, signal)
    if (provider.checkedUpstream !== true) {
      this.requireFrames()
      await this.review(requestReview(request), signal)
    }
    return { ...await provider.startVideo(request, signal, app), clientApp: app }
  }

  /**
   * Read one video job's state. The job's own provider is named by the job, so
   * polling never re-runs selection and cannot drift to another provider.
   * @param job - the job to poll, as returned by {@link startVideo}.
   * @param signal - cancellation forwarded to the provider.
   * @returns the job's state now.
   */
  async videoStatus(job: MediaVideoJob, signal?: AbortSignal): Promise<MediaVideoJob> {
    const app = job.clientApp ?? this.clientApp()
    if (app === undefined) return this.videoProviderFor(job).videoStatus(job.id, signal)
    return { ...await this.videoProviderFor(job).videoStatus(job.id, signal, app), clientApp: app }
  }

  /**
   * Retrieve a succeeded job's bytes. An MP4 clip comes back with its `moov` index ahead of its media data, so a
   * browser plays it from its first bytes; every provider's clip gets this, whatever layout the upstream wrote.
   * The clip of a job started for a named client app, or read in such a turn, is checked by its frames first where the
   * provider does not check its own.
   * @param job - the succeeded job.
   * @param signal - cancellation forwarded to the provider.
   * @returns the finished clip.
   */
  async fetchVideo(job: MediaVideoJob, signal?: AbortSignal): Promise<GeneratedMedia> {
    const provider = this.videoProviderFor(job)
    const app = job.clientApp ?? this.clientApp()
    const clip = await (app === undefined ? provider.fetchVideo(job.id, signal) : provider.fetchVideo(job.id, signal, app))
    if (app !== undefined && provider.checkedUpstream !== true) await this.reviewVideo(clip, undefined, signal)
    return clip.mediaType === 'video/mp4' ? { ...clip, data: fastStartMp4(clip.data) } : clip
  }

  /** The provider that owns one job, or the missing-provider failure. */
  private videoProviderFor(job: MediaVideoJob): MediaVideoProvider {
    const provider = this.videoProviders.get(job.provider)
    if (provider === undefined) {
      throw new MediaError(
        `media video provider "${job.provider}" is not registered`,
        'MEDIA_PROVIDER_CONFIGURED_MISSING',
      )
    }
    return provider
  }
}

/** What the content check judges of one request, before anything is made. */
function requestReview(request: MediaImageRequest | MediaVideoRequest): MediaReview {
  return { stage: 'request', prompt: request.prompt, ...request.references === undefined ? {} : { images: request.references } }
}

/** Resolve the selected provider or throw the matching {@link MediaError}. */
function resolveProvider<P extends { readonly id: string; available(): boolean }>(selection: Selection<P>): P {
  const { requestedId, configuredId, providers } = selection
  const pinned = requestedId ?? configuredId
  if (pinned !== undefined) {
    const provider = providers.get(pinned)
    if (provider === undefined) {
      throw new MediaError(`media provider "${pinned}" is not registered`, 'MEDIA_PROVIDER_CONFIGURED_MISSING')
    }
    if (!provider.available()) {
      throw new MediaError(
        `media provider "${pinned}" is registered but not usable`,
        'MEDIA_PROVIDER_CONFIGURED_UNAVAILABLE',
      )
    }
    return provider
  }
  const usable = [...providers.values()].filter(provider => provider.available())
  const only = usable[0]
  if (only === undefined) {
    throw new MediaError('no usable media provider is registered', 'MEDIA_PROVIDER_UNAVAILABLE')
  }
  if (usable.length > 1) {
    throw new MediaError(
      `several usable media providers are registered (${usable.map(p => p.id).join(', ')}); name one in the request or pin one in config`,
      'MEDIA_PROVIDER_AMBIGUOUS',
    )
  }
  return only
}

export default MediaRuntime

/**
 * Reject image controls a provider does not implement.
 * @param request - The image request.
 * @param fields - Controls unsupported by the provider.
 */
export function rejectImageControls(request: MediaImageRequest, fields: readonly (keyof MediaImageRequest)[]): void {
  for (const field of fields) {
    if (request[field] !== undefined) {
      throw new MediaError(`${field} is not supported by ${request.provider ?? request.model}`, 'MEDIA_INVALID_REQUEST')
    }
  }
}
