/**
 * The frames a generated clip is checked by, taken with ffmpeg in a private working directory that is removed
 * afterwards. A deployment without ffmpeg takes none, and the seam then makes no video it would have to check.
 * @module @aeven/media/frames
 */
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import type { GeneratedMedia } from './types.ts'

const run = promisify(execFile)

/** Frames one second of a clip gives, from which the checked ones are chosen. */
const SAMPLES_PER_SECOND = 2

/** How many frames to take of a clip, how wide, and how long it may take. */
export interface FrameOptions {
  readonly count: number
  readonly width: number
  readonly timeoutMs: number
}

/**
 * Find the ffmpeg that takes frames.
 * @param configured - the deployment's own executable, a path or a name on PATH.
 * @returns the configured one, else the bundled copy for this platform, or undefined when there is neither.
 */
export function resolveFfmpeg(configured: string | undefined): string | undefined {
  if (configured !== undefined) return configured
  let manifest: string
  try {
    manifest = createRequire(import.meta.url).resolve(`@aeven/ffmpeg-${process.platform}-${process.arch}/package.json`)
  } catch {
    // No platform package is installed for this host; the deployment then has no ffmpeg unless it names one.
    return undefined
  }
  const bundled = join(dirname(manifest), 'bin', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg')
  return existsSync(bundled) ? bundled : undefined
}

/**
 * Choose positions spread evenly over a list, its first and last included.
 * @param length - the list's length.
 * @param count - how many to choose at most.
 * @returns the positions, ascending and without repeats.
 */
export function spread(length: number, count: number): number[] {
  if (length <= count) return Array.from({ length }, (_, index) => index)
  if (count === 1) return [Math.floor(length / 2)]
  return Array.from({ length: count }, (_, index) => Math.round(index * (length - 1) / (count - 1)))
}

/**
 * Take frames spread over a clip's whole length.
 * @param ffmpeg - the executable.
 * @param clip - the clip.
 * @param options - how many frames, their width, and the time limit.
 * @param signal - ends the run.
 * @returns the frames as JPEG, in clip order.
 * @throws when ffmpeg is missing, fails or runs out of time, or the clip gives no frame.
 */
export async function videoFrames(
  ffmpeg: string, clip: GeneratedMedia, options: FrameOptions, signal?: AbortSignal,
): Promise<GeneratedMedia[]> {
  const directory = await mkdtemp(join(tmpdir(), 'aeven-media-check-'))
  try {
    const input = join(directory, 'clip')
    await writeFile(input, clip.data)
    await run(ffmpeg, [
      '-hide_banner', '-loglevel', 'error', '-nostdin', '-i', input,
      '-vf', `fps=${String(SAMPLES_PER_SECOND)},scale=${String(options.width)}:-2`, '-pix_fmt', 'yuvj420p', '-q:v', '4',
      join(directory, 'frame-%06d.jpg'),
    ], {
      cwd: directory,
      // The program gets none of the Host's environment: only where to find programs and a home it may write.
      env: { PATH: process.env['PATH'] ?? '', HOME: directory, TMPDIR: directory, ...process.platform === 'win32' ? { SystemRoot: process.env['SystemRoot'] ?? '' } : {} },
      timeout: options.timeoutMs,
      killSignal: 'SIGKILL',
      maxBuffer: 1024 * 1024,
      ...signal === undefined ? {} : { signal },
    })
    const taken = (await readdir(directory)).filter(name => name.startsWith('frame-')).sort()
    if (taken.length === 0) throw new Error('the video gave no frame')
    const chosen = new Set(spread(taken.length, options.count))
    return await Promise.all(taken.filter((_, index) => chosen.has(index)).map(async name => ({
      mediaType: 'image/jpeg',
      data: new Uint8Array(await readFile(join(directory, name))),
    })))
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
}
