/**
 * A bundled film turned back into a composition folder, for HyperFrames' producer, which refuses an `index.html` past
 * its size limit and so cannot render a bundle that carries its media inline.
 * @module @aeven/motion-hyperframes/unpack
 */
import { createHash } from 'node:crypto'
import { cp, mkdir, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

/** A base64 `data:` URL: its media type and payload. */
const DATA_URL = /data:([A-Za-z]+\/[\w.+-]+);base64,([A-Za-z0-9+/]+={0,2})/g

/** File extensions by media type, for a written file a browser and ffmpeg recognise; others take their subtype. */
const EXTENSIONS: Readonly<Record<string, string>> = {
  'audio/mpeg': 'mp3',
  'audio/mp4': 'm4a',
  'audio/x-wav': 'wav',
  'image/jpeg': 'jpg',
  'image/svg+xml': 'svg',
  'video/quicktime': 'mov',
  'application/font-woff2': 'woff2',
}

/**
 * Write `page` into `dir` as `index.html`, with every base64 `data:` URL moved into its own file under `assets/` and
 * named there by relative path.
 * @param page - the bundled film.
 * @param dir - an empty folder to write into.
 */
export async function unpackPage(page: string, dir: string): Promise<void> {
  const files = new Map<string, Buffer>()
  const html = page.replace(DATA_URL, (_match, mediaType: string, payload: string) => {
    const data = Buffer.from(payload, 'base64')
    const type = mediaType.toLowerCase()
    const extension = EXTENSIONS[type] ?? type.split('/')[1]?.replace(/^x-/, '').replace(/[^a-z0-9]/g, '') ?? 'bin'
    const name = `assets/${createHash('sha256').update(data).digest('hex').slice(0, 32)}.${extension}`
    files.set(name, data)
    return name
  })
  await mkdir(join(dir, 'assets'), { recursive: true })
  for (const [name, data] of files) await writeFile(join(dir, name), data)
  await writeFile(join(dir, 'index.html'), html)
}

/**
 * Give an unpacked page the media it names by relative path: when `compositionDir` is a composition folder, the
 * files of its `assets/` that the page did not carry inline are copied beside the unpacked ones. A page bundled
 * before bundles inlined audio and video names its music this way.
 * @param compositionDir - the folder the render was asked to run in.
 * @param dir - the folder {@link unpackPage} wrote.
 */
export async function fillAssets(compositionDir: string, dir: string): Promise<void> {
  const [index, assets] = await Promise.all([
    stat(join(compositionDir, 'index.html')).catch(() => undefined),
    stat(join(compositionDir, 'assets')).catch(() => undefined),
  ])
  if (index?.isFile() !== true || assets?.isDirectory() !== true) return
  await cp(join(compositionDir, 'assets'), join(dir, 'assets'), { recursive: true, force: false })
}
