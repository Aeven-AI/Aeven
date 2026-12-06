/**
 * render-motion: turn an animated HTML page into an MP4, inside the sandbox.
 *
 *   render-motion <page.html | -> <out.mp4> [--seconds N] [--fps N] [--width N] [--height N] [--audio FILE]
 *                 [--crf N] [--quality draft|standard|high] [--still-times S,S,...] [--still-width N]
 *                 [--still-region X,Y,W,H] [--audit-times S,S,...] [--json]
 *
 * A page carrying a HyperFrames composition is rendered by HyperFrames' producer, as the desktop renders it: the
 * film keeps its audio tracks and the frames of its video clips, and its length and frame size are the
 * composition's. The page's base64 `data:` URLs are written out as files, the files of the working directory stand
 * beside it under their relative paths, so media the page names relatively is read from the composition folder the
 * command runs in, and GSAP requested from a CDN is read from the image. `--quality draft|standard|high` (default
 * `standard`) picks the encode; `--seconds`, `--width`, `--height`, `--audio` and `--crf` do not apply. The render
 * works in a `.render-*` folder beside the output, with mode 0770 so the account folder's ACL lets the Host read it,
 * removed when it ends; one left by a killed render is removed by
 * a later render once it is an hour old.
 *
 * Any other page is driven frame by frame: a GSAP global timeline is paused and sought, or the page's own
 * `window.seek(seconds)` is called. Without `--seconds`, the GSAP timeline's duration is used, up to 120 s. GSAP
 * requested from a CDN is served from the image; every other network request fails, so fonts come from the
 * installed families. Frames stream straight into ffmpeg's libx264 at `--crf` (default 23).
 *
 * A page of `-` is read from stdin.
 *
 * `--still-times S,S,...` also takes a frame at each of those film times (up to
 * 16; a time past the end takes the last frame; a composition's stills are frames of the written film), scaled to `--still-width`
 * pixels wide (default 960). `--still-region X,Y,W,H` crops each still to that
 * rectangle of the frame first, clamped to the frame; a region narrower than
 * `--still-width` keeps its own pixels. `--audit-times S,S,...` (up to 240) calls
 * the page's `window.__avnMotionAudit(times)`, which the Host adds to a
 * HyperFrames composition it wants measured, and returns its answer as `audit`.
 * `--json` replaces the summary line with one JSON line:
 * `{ seconds, width, height, fps, frames, encoder, stills: [{ seconds, png }], audit }`,
 * each still's PNG in base64; `audit` is present only with `--audit-times`, and
 * null when the page defines no audit.
 *
 * host/install-motion.sh installs it as /opt/aeven-sandbox/motion/render-motion.mjs, run by
 * the /opt/aeven-sandbox/bin/render-motion wrapper.
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmodSync, copyFileSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const IMAGE = process.env.AEVEN_SANDBOX_IMAGE ?? '/opt/aeven-sandbox'
process.env.PLAYWRIGHT_BROWSERS_PATH ??= `${IMAGE}/ms-playwright`
const { chromium } = require(`${IMAGE}/node/node_modules/playwright-core`)
const GSAP_DIR = `${IMAGE}/node/node_modules/gsap/dist`
const PRODUCER = `${IMAGE}/node/node_modules/@hyperframes/producer/dist/index.js`
const QUALITIES = ['draft', 'standard', 'high']
/** A base64 `data:` URL: its media type and payload. */
const DATA_URL = /data:([A-Za-z]+\/[\w.+-]+);base64,([A-Za-z0-9+/]+={0,2})/g
/** File extensions by media type, for a written file a browser and ffmpeg recognise; others take their subtype. */
const EXTENSIONS = {
  'audio/mpeg': 'mp3', 'audio/mp4': 'm4a', 'audio/x-wav': 'wav', 'image/jpeg': 'jpg', 'image/svg+xml': 'svg',
  'video/quicktime': 'mov', 'application/font-woff2': 'woff2',
}
/** A script tag that loads a GSAP file from a CDN: the tag up to its URL, the quote, the URL, and the file name. */
const GSAP_SCRIPT = /(<script\b[^>]*\bsrc=)(["'])(https?:\/\/[^"']*gsap[^"']*\/([A-Za-z0-9_-]+(?:\.min)?\.js))\2/gi
/** Age past which a `.render-*` folder belongs to a render that was killed, in milliseconds. */
const STALE_MS = 60 * 60 * 1000
/** Seconds before a film's end that its last still is taken at, so the seek still lands on a frame. */
const LAST_FRAME_MARGIN = 0.05

const LIMITS = { seconds: 120, fps: 60, width: 1920, height: 1920, crf: 51, 'still-width': 1920 }
/** Most stills one render returns. */
const MAX_STILLS = 16
/** Most film times one render measures. */
const MAX_AUDIT_TIMES = 240
const NUMERIC = Object.keys(LIMITS)
const usage = 'usage: render-motion <page.html | -> <out.mp4> [--seconds N] [--fps N] [--width N] [--height N] [--audio FILE] [--crf N] [--quality draft|standard|high] [--still-times S,S,...] [--still-width N] [--still-region X,Y,W,H] [--audit-times S,S,...] [--json]'
/** How long a HyperFrames composition may take to report ready, in milliseconds. */
const READY_MS = 30_000

function parse(argv) {
  const positional = []
  const options = { fps: 30, crf: 23, quality: 'standard', 'still-width': 960, json: false, stillTimes: [], auditTimes: [] }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '-' || !arg.startsWith('--')) { positional.push(arg); continue }
    const key = arg.slice(2)
    if (key === 'json') { options.json = true; continue }
    const value = argv[++i]
    if (value === undefined) throw new Error(`${arg} needs a value`)
    if (key === 'audio') options.audio = value
    else if (key === 'quality') options.quality = value
    else if (key === 'still-times') options.stillTimes = value.split(',').map(Number)
    else if (key === 'audit-times') options.auditTimes = value.split(',').map(Number)
    else if (key === 'still-region') options.stillRegion = value.split(',').map(Number)
    else if (NUMERIC.includes(key)) options[key] = Number(value)
    else throw new Error(`unknown option ${arg}`)
  }
  if (positional.length !== 2) throw new Error(usage)
  if (!QUALITIES.includes(options.quality)) throw new Error(`--quality must be one of ${QUALITIES.join(', ')}`)
  for (const key of NUMERIC) {
    const value = options[key]
    if (value === undefined) continue
    const zeroAllowed = key === 'crf'
    if (!Number.isFinite(value) || (zeroAllowed ? value < 0 : value <= 0) || value > LIMITS[key]) {
      throw new Error(`--${key} must be ${zeroAllowed ? 'from 0' : 'above 0'} up to ${LIMITS[key]}`)
    }
  }
  if (options.stillTimes.length > MAX_STILLS || options.stillTimes.some(time => !Number.isFinite(time) || time < 0)) {
    throw new Error(`--still-times takes up to ${MAX_STILLS} times of 0 seconds or more`)
  }
  if (options.auditTimes.length > MAX_AUDIT_TIMES || options.auditTimes.some(time => !Number.isFinite(time) || time < 0)) {
    throw new Error(`--audit-times takes up to ${MAX_AUDIT_TIMES} times of 0 seconds or more`)
  }
  const region = options.stillRegion
  if (region !== undefined && (region.length !== 4 || region.some(value => !Number.isFinite(value) || value < 0) || region[2] < 2 || region[3] < 2)) {
    throw new Error('--still-region takes X,Y,W,H in frame pixels, W and H at least 2')
  }
  return { ...options, page: positional[0] === '-' ? '-' : resolve(positional[0]), out: resolve(positional[1]) }
}

/** Even frame dimensions, as H.264 with yuv420p requires. */
const even = value => Math.max(2, Math.round(value / 2) * 2)

/**
 * Scale one PNG to `width` pixels wide through ffmpeg.
 * @param png - the full-size frame.
 * @param width - target width.
 * @returns the scaled PNG.
 */
function scalePng(png, width) {
  return new Promise((ok, fail) => {
    const ffmpeg = spawn('ffmpeg', ['-loglevel', 'error', '-f', 'png_pipe', '-i', '-', '-vf', `scale=${width}:-2`, '-f', 'image2pipe', '-c:v', 'png', '-'], { stdio: ['pipe', 'pipe', 'inherit'] })
    const chunks = []
    ffmpeg.stdout.on('data', chunk => chunks.push(chunk))
    ffmpeg.on('close', code => code === 0 ? ok(Buffer.concat(chunks)) : fail(new Error(`ffmpeg exited with ${code} scaling a still`)))
    ffmpeg.stdin.end(png)
  })
}

/**
 * The still region clamped to the frame.
 * @param job - the parsed job, its frame size settled.
 * @returns a screenshot clip, or undefined for the whole frame.
 */
function stillClip(job) {
  if (job.stillRegion === undefined) return undefined
  const [left, top, wide, high] = job.stillRegion.map(Math.round)
  const x = Math.min(left, job.width - 2)
  const y = Math.min(top, job.height - 2)
  return { x, y, width: Math.min(wide, job.width - x), height: Math.min(high, job.height - y) }
}

const launch = () => chromium.launch({ args: ['--no-sandbox', '--disable-gpu', '--disable-dev-shm-usage', '--font-render-hinting=none'] })

async function main() {
  const job = parse(process.argv.slice(2))
  if (job.page !== '-' && !existsSync(job.page)) throw new Error(`no page at ${job.page}`)
  const html = readFileSync(job.page === '-' ? 0 : job.page, 'utf8')
  if (/\sdata-composition-id\s*=/.test(html)) return await composition(job, html)
  const scratch = mkdtempSync(join(process.env.TMPDIR ?? tmpdir(), 'render-motion-'))
  try {
    const pagePath = join(scratch, 'page.html')
    writeFileSync(pagePath, html)
    const browser = await launch()
    try {
      await render(browser, job, pagePath)
    } finally {
      await browser.close()
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

/**
 * The absolute path of a command on `PATH`.
 * @param command - the command's name.
 * @returns its path.
 */
function onPath(command) {
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (dir !== '' && existsSync(join(dir, command))) return join(dir, command)
  }
  throw new Error(`${command} is not on PATH`)
}

/**
 * Run a command and collect its standard output.
 * @param command - the executable.
 * @param args - its arguments.
 * @returns standard output.
 */
function run(command, args) {
  return new Promise((ok, fail) => {
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] })
    const chunks = []
    let stderr = ''
    child.stdout.on('data', chunk => chunks.push(chunk))
    child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk })
    child.once('error', fail)
    child.once('close', code => code === 0 ? ok(Buffer.concat(chunks)) : fail(new Error(`${command} exited with ${code}: ${stderr.trim().slice(-400)}`)))
  })
}

/**
 * Write a bundled composition into `project` as a folder HyperFrames' producer renders: base64 `data:` URLs become
 * files under `assets/`, GSAP scripts asked from a CDN become files under `vendor/`, and the working directory's
 * files stand beside them under their relative paths, as hard links where the file system allows and copies
 * elsewhere. The producer refuses media that resolves outside the project, so a linked directory would not do.
 * @param html - the bundled page.
 * @param project - an empty folder.
 */
function writeProject(html, project) {
  mkdirSync(join(project, 'assets'))
  const unpacked = html.replace(DATA_URL, (_match, mediaType, payload) => {
    const data = Buffer.from(payload, 'base64')
    const type = mediaType.toLowerCase()
    const extension = EXTENSIONS[type] ?? type.split('/')[1]?.replace(/^x-/, '').replace(/[^a-z0-9]/g, '') ?? 'bin'
    const name = `assets/${createHash('sha256').update(data).digest('hex').slice(0, 32)}.${extension}`
    writeFileSync(join(project, name), data)
    return name
  })
  const local = unpacked.replace(GSAP_SCRIPT, (tag, head, quote, _url, name) => {
    if (!existsSync(`${GSAP_DIR}/${name}`)) return tag
    mkdirSync(join(project, 'vendor'), { recursive: true })
    copyFileSync(`${GSAP_DIR}/${name}`, join(project, 'vendor', name))
    return `${head}${quote}vendor/${name}${quote}`
  })
  writeFileSync(join(project, 'index.html'), local)
  const place = (from, to) => {
    for (const entry of readdirSync(from, { withFileTypes: true })) {
      // `renders/` holds finished films and this render's own folder; dot entries are not media.
      if (entry.name.startsWith('.') || (from === '.' && entry.name === 'renders')) continue
      const source = join(from, entry.name)
      const target = join(to, entry.name)
      if (entry.isDirectory()) {
        mkdirSync(target, { recursive: true })
        place(source, target)
      } else if (entry.isFile() && !existsSync(target)) {
        try {
          linkSync(source, target)
        } catch {
          // Another file system, or a sandbox rule against linking across directories: the bytes are copied.
          copyFileSync(source, target)
        }
      }
    }
  }
  place('.', project)
}

/** The headless Chromium the image installed for Playwright. */
function chromePath() {
  const root = process.env.PLAYWRIGHT_BROWSERS_PATH
  for (const build of readdirSync(root).filter(name => name.startsWith('chromium_headless_shell-')).sort().reverse()) {
    for (const platform of readdirSync(join(root, build), { withFileTypes: true })) {
      const binary = join(root, build, platform.name, 'chrome-headless-shell')
      if (platform.isDirectory() && existsSync(binary)) return binary
    }
  }
  throw new Error(`no headless Chromium under ${root}`)
}

/**
 * The ffmpeg filter that crops a frame to the still region and scales it down to the still width.
 * @param job - the parsed job, its frame size settled.
 * @returns the `-vf` value.
 */
function stillFilter(job) {
  const clip = stillClip(job)
  const width = even(job['still-width'])
  if (clip === undefined) return `scale=${Math.min(width, job.width)}:-2`
  return `crop=${even(clip.width)}:${even(clip.height)}:${clip.x}:${clip.y},scale=${Math.min(width, even(clip.width))}:-2`
}

/**
 * Render a HyperFrames composition with HyperFrames' producer, then take stills from the written film.
 * @param job - the parsed job.
 * @param html - the bundled composition.
 */
async function composition(job, html) {
  const renders = dirname(job.out)
  mkdirSync(renders, { recursive: true })
  for (const name of readdirSync(renders)) {
    if (name.startsWith('.render-') && Date.now() - statSync(join(renders, name)).mtimeMs > STALE_MS) rmSync(join(renders, name), { recursive: true, force: true })
  }
  // Beside the output: extracted video frames outgrow the sandbox's in-memory /tmp, and the film moves into place by rename.
  const scratch = mkdtempSync(join(renders, '.render-'))
  // mkdtemp's mode 0700 clears the folder's ACL mask, so the Host could not list or copy a folder a killed render
  // leaves, and its Manage storage could not move the cache holding it to the trash.
  chmodSync(scratch, 0o770)
  try {
    const project = join(scratch, 'project')
    mkdirSync(project)
    writeProject(html, project)
    mkdirSync(join(scratch, 'tmp'))
    process.env.TMPDIR = join(scratch, 'tmp')
    const ffmpeg = onPath('ffmpeg')
    const ffprobe = onPath('ffprobe')
    process.env.HYPERFRAMES_FFMPEG_PATH = ffmpeg
    process.env.HYPERFRAMES_FFPROBE_PATH = ffprobe
    // The producer logs through console.log; standard output carries only this command's result.
    console.log = console.error
    const { createRenderJob, executeRenderJob, resolveConfig } = await import(PRODUCER)
    const film = join(scratch, 'film.mp4')
    const render = createRenderJob({ fps: job.fps, quality: job.quality, format: 'mp4', useGpu: false, producerConfig: { ...resolveConfig(), chromePath: chromePath() } })
    await executeRenderJob(render, project, film)
    const facts = JSON.parse((await run(ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height:format=duration', '-of', 'json', film])).toString('utf8'))
    const stream = facts.streams?.[0]
    if (stream?.width === undefined || stream.height === undefined) throw new Error('the render wrote no video stream')
    const seconds = Number(facts.format?.duration ?? 0)
    job.width = stream.width
    job.height = stream.height
    const last = Math.max(0, seconds - LAST_FRAME_MARGIN)
    const stills = []
    for (const time of job.stillTimes) {
      const at = Math.round(Math.min(time, last) * 1000) / 1000
      const png = await run(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-ss', String(at), '-i', film, '-frames:v', '1', '-vf', stillFilter(job), '-f', 'image2pipe', '-c:v', 'png', '-'])
      stills.push({ seconds: at, png: png.toString('base64') })
    }
    const audit = job.auditTimes.length === 0 ? undefined : await audited(job, html, scratch, last)
    renameSync(film, job.out)
    const frames = Math.max(1, Math.round(seconds * job.fps))
    process.stdout.write(job.json
      ? `${JSON.stringify({ seconds, width: job.width, height: job.height, fps: job.fps, frames, encoder: 'libx264', stills, ...audit === undefined ? {} : { audit } })}\n`
      : `render-motion: wrote ${job.out} (${frames} frames, ${seconds.toFixed(2)} s, ${job.width}x${job.height} at ${job.fps} fps)\n`)
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

/**
 * Measure a composition at the audit times through the page's `window.__avnMotionAudit`.
 * @param job - the parsed job, its frame size settled.
 * @param html - the bundled composition.
 * @param scratch - folder the page is written to.
 * @param last - the film's last frame time.
 * @returns the audit's answer, or null when the page defines no audit.
 */
async function audited(job, html, scratch, last) {
  const pagePath = join(scratch, 'audit.html')
  writeFileSync(pagePath, html)
  const browser = await launch()
  try {
    const page = await browser.newPage({ viewport: { width: job.width, height: job.height } })
    await page.route('**/*', route => localOnly(route))
    await page.goto(`file://${pagePath}`, { waitUntil: 'load' })
    await page.evaluate(() => document.fonts.ready)
    await page.waitForFunction(() => globalThis.__playerReady === true && globalThis.__player !== undefined, undefined, { timeout: READY_MS })
      .catch(() => { throw new Error('the HyperFrames composition did not report ready within 30 s') })
    await page.evaluate(() => globalThis.__player.pause?.())
    return await page.evaluate(times => typeof globalThis.__avnMotionAudit === 'function' ? globalThis.__avnMotionAudit(times) : null,
      job.auditTimes.map(time => Math.min(time, last)))
  } finally {
    await browser.close()
  }
}

/**
 * Answer a page's request from local data only: files, inline data, and GSAP from the image in place of a CDN.
 * @param route - the intercepted request.
 * @returns the route's settlement.
 */
function localOnly(route) {
  const url = route.request().url()
  if (url.startsWith('file://') || url.startsWith('data:') || url.startsWith('blob:')) return route.continue()
  // A page written for the web loads GSAP from a CDN; serve the bundled copy.
  const name = new URL(url).pathname.split('/').pop() ?? ''
  if (/gsap/i.test(url) && /^[A-Za-z0-9_-]+(?:\.min)?\.js$/.test(name) && existsSync(`${GSAP_DIR}/${name}`)) {
    return route.fulfill({ contentType: 'application/javascript', body: readFileSync(`${GSAP_DIR}/${name}`) })
  }
  return route.abort()
}

async function render(browser, job, pagePath) {
  const page = await browser.newPage({ viewport: { width: even(job.width ?? 1280), height: even(job.height ?? 720) } })
  await page.route('**/*', route => localOnly(route))
  await page.goto(`file://${pagePath}`, { waitUntil: 'load' })
  await page.evaluate(() => document.fonts.ready)
  job.width = even(job.width ?? 1280)
  job.height = even(job.height ?? 720)
  const timeline = await page.evaluate(() => {
    const g = globalThis.gsap
    if (g?.globalTimeline) {
      g.globalTimeline.pause()
      return { driver: 'gsap', duration: g.globalTimeline.duration() }
    }
    return { driver: typeof globalThis.seek === 'function' ? 'seek' : undefined, duration: 0 }
  })
  const seconds = job.seconds ?? (timeline.duration > 0 ? timeline.duration : undefined)
  if (seconds === undefined || seconds <= 0) throw new Error('the page has no timeline; pass --seconds and define window.seek(seconds)')
  if (seconds > LIMITS.seconds) throw new Error(`the film is ${seconds.toFixed(1)} s; the limit is ${LIMITS.seconds} s`)
  if (timeline.driver === undefined) throw new Error('the page needs a GSAP timeline or a window.seek(seconds) function')
  const seekTo = s => page.evaluate(async ([driver, t]) => {
    if (driver === 'gsap') globalThis.gsap.globalTimeline.seek(t, false)
    else await globalThis.seek(t)
  }, [timeline.driver, s])

  const frames = Math.max(1, Math.round(seconds * job.fps))
  const ffmpegArgs = ['-loglevel', 'error', '-y', '-f', 'image2pipe', '-framerate', String(job.fps), '-i', '-']
  if (job.audio) ffmpegArgs.push('-i', resolve(job.audio), '-shortest', '-c:a', 'aac')
  ffmpegArgs.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', String(job.crf), '-pix_fmt', 'yuv420p', '-movflags', '+faststart', job.out)
  const ffmpeg = spawn('ffmpeg', ffmpegArgs, { stdio: ['pipe', 'inherit', 'inherit'] })
  const finished = new Promise((ok, fail) => ffmpeg.on('close', code => code === 0 ? ok() : fail(new Error(`ffmpeg exited with ${code}`))))
  for (let i = 0; i < frames; i++) {
    await seekTo(i / job.fps)
    const jpeg = await page.screenshot({ type: 'jpeg', quality: 92 })
    if (!ffmpeg.stdin.write(jpeg)) await new Promise(r => ffmpeg.stdin.once('drain', r))
  }
  ffmpeg.stdin.end()
  await finished

  // A time at or past the end takes the film's last frame.
  const last = Math.max(0, frames - 1) / job.fps
  const stills = []
  const clip = stillClip(job)
  const stillSource = clip?.width ?? job.width
  for (const time of job.stillTimes) {
    const at = Math.round(Math.min(time, last) * 1000) / 1000
    await seekTo(at)
    const png = await page.screenshot(clip === undefined ? { type: 'png' } : { type: 'png', clip })
    const scaled = job['still-width'] < stillSource ? await scalePng(png, even(job['still-width'])) : png
    stills.push({ seconds: at, png: scaled.toString('base64') })
  }
  if (job.json) {
    console.log(JSON.stringify({ seconds, width: job.width, height: job.height, fps: job.fps, frames, encoder: 'libx264', stills, ...job.auditTimes.length === 0 ? {} : { audit: null } }))
  } else {
    console.log(`render-motion: wrote ${job.out} (${frames} frames, ${seconds.toFixed(2)} s, ${job.width}x${job.height} at ${job.fps} fps)`)
  }
}

main().catch((error) => { console.error(`render-motion: ${error.message}`); process.exit(1) })
