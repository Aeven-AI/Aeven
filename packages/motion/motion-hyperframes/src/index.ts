/**
 * HyperFrames renderer for `ctx.motion`. Chromium captures the composition frame by frame and the bundled,
 * LGPL-only ffmpeg encodes H.264. Where HyperFrames finds a working hardware encoder the bundled ffmpeg
 * carries (VideoToolbox on macOS, VAAPI on Linux) it writes the MP4 directly; elsewhere it writes a ProRes
 * intermediate that the first working fallback encoder (Media Foundation on Windows, OpenH264 on Linux)
 * re-encodes to H.264.
 * @module @aeven/motion-hyperframes
 */
import { mkdir, mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { inlineMotionMedia, MOTION_QUEUED_STAGE, type MotionAuditSamples, type MotionProgress, type MotionQuality, type MotionRenderInput, type MotionRendered } from '@aeven/motion'
import type {} from '@aeven/motion'
import type { ProducerLogger, RenderJob } from '@hyperframes/producer'
import { resolveFfBinaries } from './binaries.ts'
import type { FfBinaries } from './binaries.ts'
import { auditComposition } from './audit.ts'
import { fillAssets, unpackPage } from './unpack.ts'
import { headlessShellBuildId, resolveBrowser } from './browser.ts'
import { firstWorkingEncoder, probeFilm, takeStills, transcode } from './encode.ts'

export const name = 'motion-hyperframes'
export const inject = ['motion']

/** ProRes profiles the intermediate may use; all are 4:2:2 without alpha. */
export type IntermediateProfile = 'hq' | '422' | 'lt'

/** Executables, browser, and fallback encoding of the HyperFrames renderer. */
export interface Config {
  /** ffmpeg executable; omitted, the bundled `@aeven/ffmpeg-<platform>-<arch>` copy. */
  ffmpegPath?: string
  /** ffprobe executable; omitted, the bundled copy beside ffmpeg. */
  ffprobePath?: string
  /** Chromium executable; omitted, an installed Chrome, Chromium, Edge, or Brave, else a downloaded headless shell. */
  browserPath?: string
  /** Directory the downloaded headless shell is installed into. */
  browserCacheDir: string
  /** H.264 encoders tried in order when HyperFrames finds no hardware encoder. */
  fallbackEncoders: string[]
  /** ProRes profile of the intermediate the fallback encoder reads. */
  intermediateProfile: IntermediateProfile
  /** Fallback encoder video bitrate per quality tier. */
  fallbackBitrate: Record<MotionQuality, string>
  /** Width in pixels of the stills a render returns. */
  stillWidth: number
  /** How long the audit page may take to load a composition and report its player ready, in milliseconds. */
  auditReadyMs: number
  /**
   * Most bytes of audio and video files the bundled document embeds, so the live player plays the film's music and
   * footage; a file past it keeps its relative reference and plays only in the exported MP4. The default leaves the
   * base64 document under the attachment store's default 50 MB file limit, so the copy stored for other devices fits.
   */
  bundleMediaMaxBytes: number
}

export const Config: z<Config> = z.object({
  ffmpegPath: z.string(),
  ffprobePath: z.string(),
  browserPath: z.string(),
  browserCacheDir: z.string().required(),
  fallbackEncoders: z.array(z.string()).default(['h264_mf', 'libopenh264']),
  intermediateProfile: z.union(['hq', '422', 'lt'] as const).default('422'),
  fallbackBitrate: z.object({
    draft: z.string().default('6M'),
    standard: z.string().default('12M'),
    high: z.string().default('20M'),
  }),
  stillWidth: z.natural().min(64).default(960),
  auditReadyMs: z.natural().min(1_000).default(30_000),
  bundleMediaMaxBytes: z.natural().default(24 * 1024 * 1024),
})

/** How a host encodes H.264: HyperFrames' hardware path, or a ProRes intermediate plus a fallback encoder. */
type EncodePath = { readonly kind: 'direct'; readonly encoder: string } | { readonly kind: 'transcode'; readonly encoder: string }

/**
 * Route HyperFrames' log lines to the plugin logger; its per-frame info lines become debug lines.
 * @param ctx - plugin context.
 * @returns a producer logger.
 */
function producerLogger(ctx: Context): ProducerLogger {
  const logger = ctx.logger(name)
  const line = (message: string, meta?: Record<string, unknown>): string => meta === undefined ? message : `${message} ${JSON.stringify(meta)}`
  return {
    error: (message, meta) => { logger.error(line(message, meta)) },
    warn: (message, meta) => { logger.warn(line(message, meta)) },
    info: (message, meta) => { logger.debug(line(message, meta)) },
    debug: (message, meta) => { logger.debug(line(message, meta)) },
  }
}

/**
 * Register the HyperFrames renderer. The ffmpeg and ffprobe paths, the browser, and the encode path resolve on
 * the first render and are reused after it succeeds. A host missing ffmpeg still loads the plugin, so the rest
 * of the Host starts; each render then fails with the resolution error until the executables are present.
 * @param ctx - plugin context carrying `ctx.motion`.
 * @param config - executables, browser cache, and fallback encoding.
 */
export function apply(ctx: Context, config: Config): void {
  const logger = producerLogger(ctx)

  // HyperFrames reads its ffmpeg and ffprobe paths from these process variables on every call; the Host
  // process has no other HyperFrames user, so the plugin owns them for its lifetime.
  let binaries: FfBinaries | undefined
  const ffBinaries = (): FfBinaries => {
    if (binaries !== undefined) return binaries
    const resolved = resolveFfBinaries(config)
    process.env.HYPERFRAMES_FFMPEG_PATH = resolved.ffmpeg
    process.env.HYPERFRAMES_FFPROBE_PATH = resolved.ffprobe
    binaries = resolved
    return resolved
  }
  ctx.effect(() => {
    const previous = { ffmpeg: process.env.HYPERFRAMES_FFMPEG_PATH, ffprobe: process.env.HYPERFRAMES_FFPROBE_PATH }
    try {
      ffBinaries()
    } catch (error) {
      logger.warn(`${error instanceof Error ? error.message : String(error)}; motion exports fail until it is present`)
    }
    return () => {
      binaries = undefined
      if (previous.ffmpeg === undefined) delete process.env.HYPERFRAMES_FFMPEG_PATH
      else process.env.HYPERFRAMES_FFMPEG_PATH = previous.ffmpeg
      if (previous.ffprobe === undefined) delete process.env.HYPERFRAMES_FFPROBE_PATH
      else process.env.HYPERFRAMES_FFPROBE_PATH = previous.ffprobe
    }
  }, 'motion-hyperframes: ffmpeg paths')

  let browser: Promise<string> | undefined
  let encodePath: Promise<EncodePath> | undefined
  const memo = <T>(current: Promise<T> | undefined, make: () => Promise<T>, store: (value: Promise<T> | undefined) => void): Promise<T> => {
    if (current !== undefined) return current
    const created = make()
    store(created)
    created.catch(() => { store(undefined) })
    return created
  }

  const chooseEncodePath = async (ffmpeg: string, signal: AbortSignal): Promise<EncodePath> => {
    const { detectGpuEncoder } = await import('@hyperframes/engine')
    const gpu = await detectGpuEncoder()
    if (gpu !== null) return { kind: 'direct', encoder: `h264_${gpu}` }
    const fallback = await firstWorkingEncoder(ffmpeg, config.fallbackEncoders, signal)
    if (fallback === undefined) {
      throw new Error(`No H.264 encoder works on this ${process.platform} machine: no hardware encoder answered `
        + `and none of ${config.fallbackEncoders.join(', ')} encoded a test frame.`)
    }
    return { kind: 'transcode', encoder: fallback }
  }

  // One render at a time: each one runs a Chromium capture and an encoder that already use every core.
  let queue: Promise<unknown> = Promise.resolve()
  // Renders accepted and not yet settled, the running one included.
  let inFlight = 0

  const render = async (
    input: MotionRenderInput, signal: AbortSignal, onProgress?: (progress: MotionProgress) => void,
  ): Promise<MotionRendered> => {
    if (input.page === undefined) return await renderFolder(input.compositionDir, input, signal, onProgress)
    const unpacked = await mkdtemp(join(tmpdir(), 'avn-motion-page-'))
    try {
      await unpackPage(input.page, unpacked)
      await fillAssets(input.compositionDir, unpacked)
      return await renderFolder(unpacked, input, signal, onProgress)
    } finally {
      await rm(unpacked, { recursive: true, force: true })
    }
  }

  const renderFolder = async (
    folder: string, input: MotionRenderInput, signal: AbortSignal, onProgress?: (progress: MotionProgress) => void,
  ): Promise<MotionRendered> => {
    // HyperFrames loads on the first render: its engine, producer and font tooling are large, and most Hosts never render.
    const { createRenderJob, executeRenderJob, resolveConfig } = await import('@hyperframes/producer')
    const ff = ffBinaries()
    const chromePath = await memo(browser, async () => resolveBrowser({
      browserPath: config.browserPath,
      cacheDir: config.browserCacheDir,
      headlessShellBuildId: await headlessShellBuildId(),
    }, signal), (value) => { browser = value })
    const path = await memo(encodePath, () => chooseEncodePath(ff.ffmpeg, signal), (value) => { encodePath = value })
    const progress = (job: RenderJob): void => {
      onProgress?.({ fraction: Math.min(1, job.progress / 100), stage: job.currentStage })
    }
    const base = {
      fps: input.fps,
      quality: input.quality,
      producerConfig: { ...resolveConfig(), chromePath },
      logger,
    }
    await mkdir(dirname(input.outputPath), { recursive: true })
    if (path.kind === 'direct') {
      const job = createRenderJob({ ...base, format: 'mp4', useGpu: true })
      await executeRenderJob(job, folder, input.outputPath, progress, signal)
    } else {
      const scratch = await mkdtemp(join(tmpdir(), 'avn-motion-'))
      try {
        const intermediate = join(scratch, 'intermediate.mov')
        const job = createRenderJob({ ...base, format: 'mov', proresProfile: config.intermediateProfile })
        await executeRenderJob(job, folder, intermediate, progress, signal)
        onProgress?.({ fraction: 1, stage: 'encode' })
        await transcode(ff.ffmpeg, intermediate, input.outputPath, path.encoder, config.fallbackBitrate[input.quality], signal)
      } catch (error) {
        await rm(input.outputPath, { force: true })
        throw error
      } finally {
        await rm(scratch, { recursive: true, force: true })
      }
    }
    const facts = await probeFilm(ff.ffprobe, input.outputPath, signal)
    const { size } = await stat(input.outputPath)
    const stills = await takeStills(ff.ffmpeg, input.outputPath, facts, input.stillTimes, config.stillWidth, input.stillRegion, signal)
    const audit = input.auditTimes.length === 0 ? undefined : await audited(folder, chromePath, input.auditTimes, signal)
    return { outputPath: input.outputPath, bytes: size, encoder: path.encoder, stills, ...facts, ...audit === undefined ? {} : { audit } }
  }

  const bundle = async (compositionDir: string): Promise<string> => {
    const { bundleToSingleHtml } = await import('@hyperframes/core/compiler')
    const { injectDeterministicFontFaces } = await import('@hyperframes/core/fonts/embed')
    // The fonts travel inside the document: its player runs in an opaque-origin frame, possibly offline.
    return await injectDeterministicFontFaces(await bundleToSingleHtml(compositionDir, { runtime: 'inline' }), {
      allowSystemFontCapture: false,
      logger: { warn: (message) => { logger.warn(message) }, info: (message) => { logger.debug(message) } },
    })
  }

  // The film is already written when the audit runs, so an audit that cannot run costs the review its measurements
  // and nothing else.
  const audited = async (
    compositionDir: string, chromePath: string, times: readonly number[], signal: AbortSignal,
  ): Promise<MotionAuditSamples | undefined> => {
    try {
      return await auditComposition(await bundle(compositionDir), chromePath, times, config.auditReadyMs, signal)
    } catch (error) {
      signal.throwIfAborted()
      logger.warn(`the film was rendered but not measured: ${error instanceof Error ? error.message : String(error)}`)
      return undefined
    }
  }

  ctx.effect(() => ctx.motion.register({
    name: 'HyperFrames',
    render: (input, signal, onProgress) => {
      // A render behind another one says so until its own turn comes.
      if (inFlight > 0) onProgress?.({ fraction: 0, stage: MOTION_QUEUED_STAGE })
      inFlight += 1
      const next = queue.then(() => render(input, signal, onProgress)).finally(() => { inFlight -= 1 })
      queue = next.catch(() => {})
      return next
    },
    bundle: async (compositionDir) => {
      const inlined = await inlineMotionMedia(await bundle(compositionDir), compositionDir, config.bundleMediaMaxBytes)
      if (inlined.overBudget.length > 0) logger.warn(`bundle: media past bundleMediaMaxBytes plays only in the export: ${inlined.overBudget.join(', ')}`)
      return inlined.html
    },
  }), 'motion-hyperframes: renderer')
}
