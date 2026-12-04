/**
 * A motion renderer for a Host that runs every model-written page inside the calling account's sandbox, such as
 * hosted Web. `bundle()` copies a composition folder through `ctx.fs` into one document the conversation's live
 * player plays; every file and directory must resolve inside the folder, so a symbolic link a command placed there
 * cannot pull another folder's files into the document. `render()` pipes that document into the sandbox's
 * `render-motion` command under the session's sandbox policy, run in the composition folder: HyperFrames' producer
 * renders the composition there as the desktop renders it, with its audio tracks and video clips, into an H.264 MP4,
 * and the command returns the film's facts and stills.
 * @module @aeven/motion-sandbox
 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import type { FsTarget } from '@aeven/fs'
import type {} from '@aeven/fs'
import { inlineMotionMedia, withMotionAuditScript, type MotionAuditSamples, type MotionQuality, type MotionRenderInput, type MotionRendered, type MotionRenderer } from '@aeven/motion'
import type {} from '@aeven/motion'
import type {} from '@aeven/shell'

export const name = 'motion-sandbox'
/** The service the renderer registers into, the filesystem it reads compositions through, and the sandboxed shell it renders in. */
export const inject = ['motion', 'fs', 'shell']

/** Bounds on a bundle and on a render. */
export interface Config {
  /** Most files one composition folder may hold. */
  maxFiles: number
  /** Most bytes the folder's files may total. */
  maxBytes: number
  /** The sandbox command that renders a page to an MP4. */
  command: string
  /** How long one render may run, in milliseconds. */
  timeoutMs: number
  /** Most bytes of the command's JSON result, which carries the stills. */
  resultMaxBytes: number
  /** H.264 constant rate factor per quality tier for a page that is no HyperFrames composition; lower is sharper and larger. */
  crf: Record<MotionQuality, number>
  /** Pixel width of returned stills. */
  stillWidth: number
  /**
   * Most bytes of audio and video files the bundled document embeds, so the live player plays the film's music and
   * footage; a file past it keeps its relative reference and plays only in the exported MP4. The default leaves the
   * base64 document under the attachment store's default 50 MB file limit, so the copy stored for other devices fits.
   */
  bundleMediaMaxBytes: number
}

export const Config: z<Config> = z.object({
  maxFiles: z.natural().min(1).default(500),
  maxBytes: z.natural().min(1).default(64 * 1024 * 1024),
  command: z.string().default('render-motion'),
  timeoutMs: z.natural().min(1_000).default(30 * 60 * 1000),
  resultMaxBytes: z.natural().min(1_024).default(32 * 1024 * 1024),
  crf: z.object({
    draft: z.natural().max(51).default(30),
    standard: z.natural().max(51).default(23),
    high: z.natural().max(51).default(18),
  }),
  stillWidth: z.natural().min(64).default(960),
  bundleMediaMaxBytes: z.natural().default(24 * 1024 * 1024),
})

/** The command's JSON result. */
interface RenderResult {
  seconds: number
  width: number
  height: number
  encoder: string
  stills: { seconds: number; png: string }[]
  /** The page's audit samples; null when the page carries no player to seek, absent when no times were passed. */
  audit?: MotionAuditSamples | null
}

/**
 * Quote one argument for POSIX `sh`.
 * @param value - the argument.
 * @returns the single-quoted argument.
 */
function quote(value: string): string {
  return `'${value.replaceAll('\'', '\'\\\'\'')}'`
}

/**
 * Copy the composition folder's regular files that resolve inside it into `scratch`.
 * @param ctx - context carrying `ctx.fs`.
 * @param root - the resolved composition folder.
 * @param scratch - private folder the files are written to at their relative paths.
 * @param config - file and byte bounds.
 * @throws When the folder holds more files or bytes than the bounds allow.
 */
async function copyFolder(ctx: Context, root: FsTarget, scratch: string, config: Config): Promise<void> {
  let files = 0
  let bytes = 0
  const visit = async (dir: FsTarget, relative: readonly string[]): Promise<void> => {
    for (const entry of await ctx.fs.listDir(dir)) {
      // A link out of the folder resolves outside it and is left out; `renders/` holds finished films.
      if (!ctx.fs.contains(root, entry.target) || (relative.length === 0 && entry.name === 'renders')) continue
      const path = [...relative, entry.name]
      if (entry.type === 'directory') {
        await visit(entry.target, path)
        continue
      }
      if (entry.type !== 'file') continue
      files += 1
      if (files > config.maxFiles) throw new Error(`the composition holds more than ${String(config.maxFiles)} files`)
      const data = await ctx.fs.readBytes(entry.target, undefined, config.maxBytes - bytes)
      bytes += data.byteLength
      const target = join(scratch, ...path)
      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, data, { flag: 'wx' })
    }
  }
  await visit(root, [])
}

/**
 * Bundle a composition folder into one self-contained document.
 * @param ctx - context carrying `ctx.fs`.
 * @param compositionDir - absolute folder holding `index.html`.
 * @param config - file and byte bounds.
 * @param mediaMaxBytes - most bytes of audio and video files to embed; 0 for the render's page, whose command reads
 * media from the composition folder it runs in.
 * @returns the document's HTML.
 */
async function bundle(ctx: Context, compositionDir: string, config: Config, mediaMaxBytes: number): Promise<string> {
  const root = await ctx.fs.resolve(compositionDir)
  const scratch = await mkdtemp(join(tmpdir(), 'avn-motion-bundle-'))
  try {
    await copyFolder(ctx, root, scratch, config)
    // Loaded on first use: the compiler's module graph is large and most Hosts never bundle a composition.
    const { bundleToSingleHtml } = await import('@hyperframes/core/compiler')
    const { injectDeterministicFontFaces } = await import('@hyperframes/core/fonts/embed')
    // The Host fetches the fonts and embeds them: the sandbox that renders the document has no network, and the
    // live player runs in an opaque-origin frame.
    const logger = ctx.logger(name)
    const html = await injectDeterministicFontFaces(await bundleToSingleHtml(scratch, { runtime: 'inline' }), {
      allowSystemFontCapture: false,
      logger: { warn: (message) => { logger.warn(message) }, info: (message) => { logger.debug(message) } },
    })
    if (mediaMaxBytes === 0) return html
    const inlined = await inlineMotionMedia(html, scratch, mediaMaxBytes)
    if (inlined.overBudget.length > 0) logger.warn(`bundle: media past bundleMediaMaxBytes plays only in the export: ${inlined.overBudget.join(', ')}`)
    return inlined.html
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
}

/**
 * Render one composition inside the calling account's sandbox.
 * @param ctx - context carrying `ctx.fs` and `ctx.shell`.
 * @param input - resolved render; its sandbox policy is required.
 * @param signal - cancellation.
 * @param config - render bounds.
 * @returns the written film.
 * @throws When the request carries no sandbox policy, a path leaves the policy's workspace, or the command fails.
 */
async function render(ctx: Context, input: MotionRenderInput, signal: AbortSignal, config: Config): Promise<MotionRendered> {
  const policy = input.sandboxPolicy
  if (policy === undefined) throw new Error('rendering here needs the calling session\'s sandbox policy')
  const workspace = await ctx.fs.resolve(policy.workspaceRoot, { signal })
  const composition = await ctx.fs.resolve(input.compositionDir, { signal })
  const output = await ctx.fs.resolve(input.outputPath, { signal })
  for (const target of [composition, output]) {
    if (!ctx.fs.contains(workspace, target)) throw new Error(`${target.displayPath} is outside the workspace`)
  }
  // The command reads media the page names by relative path from the folder it runs in.
  const bundled = input.page ?? await bundle(ctx, composition.displayPath, config, 0)
  const html = input.auditTimes.length === 0 ? bundled : await withMotionAuditScript(bundled)
  const region = input.stillRegion
  const command = [
    `mkdir -p ${quote(dirname(output.displayPath))} &&`,
    config.command, '-', quote(output.displayPath),
    '--fps', String(input.fps), '--quality', input.quality, '--crf', String(config.crf[input.quality]),
    ...input.stillTimes.length === 0 ? [] : ['--still-times', input.stillTimes.map(String).join(',')],
    ...region === undefined ? [] : ['--still-region', [region.x, region.y, region.width, region.height].map(value => String(Math.round(value))).join(',')],
    ...input.auditTimes.length === 0 ? [] : ['--audit-times', input.auditTimes.map(String).join(',')],
    '--still-width', String(config.stillWidth), '--json',
  ].join(' ')
  const result = await ctx.shell.run(ctx.shell.resolve({
    command,
    workdir: composition.displayPath,
    timeoutMs: config.timeoutMs,
    stdoutMaxBytes: config.resultMaxBytes,
    stdin: html,
    sandboxPolicy: policy,
    signal,
  }))
  signal.throwIfAborted()
  if (result.timedOut) throw new Error(`the render ran longer than ${String(Math.round(config.timeoutMs / 1000))} s`)
  const line = result.stdout.text.trim().split('\n').pop() ?? ''
  if (result.exitCode !== 0 || result.stdout.truncated || !line.startsWith('{')) {
    const reason = result.stderr.text.trim().split('\n').slice(-3).join(' ')
    throw new Error(reason.length > 0 ? reason : `${config.command} exited with ${String(result.exitCode)}`)
  }
  const film = JSON.parse(line) as RenderResult
  const info = await ctx.fs.stat(output, signal)
  if (info?.type !== 'file') throw new Error(`${config.command} wrote no film at ${output.displayPath}`)
  return {
    outputPath: output.displayPath,
    bytes: info.size ?? 0,
    durationSeconds: film.seconds,
    width: film.width,
    height: film.height,
    encoder: film.encoder,
    stills: film.stills.map(still => ({ seconds: still.seconds, png: new Uint8Array(Buffer.from(still.png, 'base64')) })),
    ...film.audit === undefined || film.audit === null ? {} : { audit: film.audit },
  }
}

/**
 * Register the sandboxed renderer.
 * @param ctx - context carrying `ctx.motion`, `ctx.fs`, and `ctx.shell`.
 * @param config - bundle and render bounds.
 */
export function apply(ctx: Context, config: Config): void {
  const renderer: MotionRenderer = {
    name: 'sandbox',
    render: (input, signal) => render(ctx, input, signal, config),
    bundle: compositionDir => bundle(ctx, compositionDir, config, config.bundleMediaMaxBytes),
  }
  ctx.effect(() => ctx.motion.register(renderer), 'motion-sandbox: renderer')
}
