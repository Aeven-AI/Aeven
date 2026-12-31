/**
 * Artifact previews: which renderer a file gets, the thumbnail an Office or iWork file carries, the cache that draws
 * each version once, the queue that bounds drawings, and a PDF's first page drawn in the worker.
 */
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import sharp from 'sharp'
import { zipSync } from 'fflate'
import type { Context } from '@deepseek-ai/cordis'
import {
  Config, DrawingQueue, PreviewCache, apply, embeddedThumbnail, previewKey, previewKind, siblingPdf,
  type Config as ConfigValue,
} from '@aeven/host-artifact-previews'
import { drawPdf } from '@aeven/host-artifact-previews/src/pdf.ts'
import { drawingCard } from '@aeven/host-artifact-previews/src/drawing.ts'
import { serveFolder } from '@aeven/host-artifact-previews/src/folder-server.ts'
import { mkdir, symlink, writeFile } from 'node:fs/promises'

const dirs: string[] = []
const disposers: Array<() => unknown> = []
afterEach(async () => {
  for (const dispose of disposers.splice(0).reverse()) await dispose()
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})
async function scratch(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'artifact-previews-'))
  dirs.push(dir)
  return dir
}

describe('renderer choice', () => {
  it('picks a renderer by extension and none for source files', () => {
    expect(previewKind('/a/Site/INDEX.HTML')).toBe('page')
    expect(previewKind('deck.pdf')).toBe('pdf')
    expect(previewKind('notes.md')).toBe('text')
    expect(previewKind('readme.txt')).toBe('text')
    expect(previewKind('deck.key')).toBe('office')
    expect(previewKind('photo.jpeg')).toBe('image')
    expect(previewKind('logo.svg')).toBe('image')
    expect(previewKind('src/main.ts')).toBeUndefined()
    expect(previewKind('clip.mp4')).toBe('video')
    expect(previewKind('take.MOV')).toBe('video')
    expect(previewKind('song.mp3')).toBeUndefined()
  })

  it('names the PDF exported beside a deck', () => {
    expect(siblingPdf('/p/series-a/deck.pptx')).toBe('/p/series-a/deck.pdf')
    expect(siblingPdf('C:\\cv\\cv.docx')).toBe('C:\\cv\\cv.pdf')
  })
})

describe('vector drawings', () => {
  const card = { width: 120, height: 150, quality: 90 }
  const draw = async (body: string): Promise<(x: number, y: number) => number[]> => {
    const image = await drawingCard(new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">${body}</svg>`), card)
    const { data, info } = await sharp(image).removeAlpha().raw().toBuffer({ resolveWithObject: true })
    expect([info.width, info.height]).toEqual([120, 150])
    return (x, y) => [...data.subarray((y * info.width + x) * 3, (y * info.width + x) * 3 + 3)]
  }

  it('shows a dark logo whole on white and a light one on near-black', async () => {
    const dark = await draw('<rect x="0" y="0" width="64" height="64" rx="32" fill="#102030"/>')
    expect(Math.min(...dark(2, 75))).toBeGreaterThan(245)
    expect(Math.max(...dark(60, 60))).toBeLessThan(70)
    const light = await draw('<circle cx="32" cy="32" r="32" fill="#fff"/>')
    expect(Math.max(...light(2, 75))).toBeLessThan(40)
    expect(Math.min(...light(60, 60))).toBeGreaterThan(245)
  })

  it('fills the card with a drawing that paints its whole area', async () => {
    const full = await draw('<rect x="-10" y="-10" width="84" height="84" fill="#c03020"/>')
    for (const [x, y] of [[1, 1], [118, 148], [60, 75]] as const) expect(full(x, y)[0]).toBeGreaterThan(150)
  })
})

describe('embedded thumbnails', () => {
  it('reads the preview an iWork or Office file carries, best entry first', () => {
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 1])
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47])
    expect(embeddedThumbnail(zipSync({ 'Index/Document.iwa': new Uint8Array([1]), 'preview.jpg': jpeg }))).toEqual(jpeg)
    expect(embeddedThumbnail(zipSync({ 'docProps/thumbnail.png': png, 'preview.jpg': jpeg }))).toEqual(jpeg)
    expect(embeddedThumbnail(zipSync({ 'docProps/thumbnail.png': png }))).toEqual(png)
  })

  it('finds none in a container without one or in a file that is no zip', () => {
    expect(embeddedThumbnail(zipSync({ 'word/document.xml': new Uint8Array([1]) }))).toBeUndefined()
    expect(embeddedThumbnail(new TextEncoder().encode('not a zip'))).toBeUndefined()
  })
})

describe('preview cache', () => {
  it('keeps "no picture" markers in their own directory when given one, apart from the pictures', async () => {
    const pictures = await scratch()
    const markers = await scratch()
    const cache = new PreviewCache(pictures, markers)
    const drawn = new Uint8Array([1, 2, 3])
    const shown = previewKey(['shown'])
    const blank = previewKey(['blank'])
    expect(await cache.get(shown, async () => drawn)).toEqual(drawn)
    expect(await cache.get(blank, async () => 'none')).toBe('none')
    expect(await cache.has(shown)).toBe(true)
    expect(await cache.picture(shown)).toEqual(drawn)
    expect(await cache.has(blank)).toBe(false)
    expect(await cache.picture(blank)).toBeUndefined()
    expect(await readdir(join(pictures, blank.slice(0, 2))).catch(() => [])).toEqual([])
    expect(await readdir(join(markers, blank.slice(0, 2)))).toEqual([`${blank}.none`])
  })

  it('draws a version once, for every concurrent and later request', async () => {
    const cache = new PreviewCache(await scratch())
    let draws = 0
    const draw = async (): Promise<Uint8Array> => {
      draws += 1
      await new Promise(resolve => setTimeout(resolve, 5))
      return new Uint8Array([1, 2, 3])
    }
    const key = previewKey(['v', 1])
    const [a, b] = await Promise.all([cache.get(key, draw), cache.get(key, draw)])
    expect(a).toEqual(new Uint8Array([1, 2, 3]))
    expect(b).toEqual(a)
    expect(await new PreviewCache((cache as unknown as { root: string }).root).get(key, draw)).toEqual(a)
    expect(draws).toBe(1)
  })

  it('records that a version has no picture, and does not record a drawing that failed', async () => {
    const root = await scratch()
    const cache = new PreviewCache(root)
    let draws = 0
    expect(await cache.get('aa-none', async () => { draws += 1; return 'none' })).toBe('none')
    expect(await cache.get('aa-none', async () => { draws += 1; return new Uint8Array([9]) })).toBe('none')
    expect(draws).toBe(1)

    await expect(cache.get('bb-fail', () => Promise.reject(new Error('no browser')))).rejects.toThrow('no browser')
    expect(await cache.get('bb-fail', async () => new Uint8Array([7]))).toEqual(new Uint8Array([7]))
    // Only finished files remain; no temporary write is left behind.
    expect((await readdir(join(root, 'bb'))).every(name => !name.endsWith('.tmp'))).toBe(true)
  })

  it('keys a version by everything that changes its picture', () => {
    expect(previewKey(['page', '/a.html', 'v1', 10])).not.toBe(previewKey(['page', '/a.html', 'v2', 10]))
    expect(previewKey(['page', '/a.html', 'v1', 10])).toBe(previewKey(['page', '/a.html', 'v1', 10]))
  })
})

describe('drawing queue', () => {
  it('runs at most its limit at once', async () => {
    const queue = new DrawingQueue(2)
    let running = 0
    let most = 0
    await Promise.all(Array.from({ length: 6 }, () => queue.run(async () => {
      running += 1
      most = Math.max(most, running)
      await new Promise(resolve => setTimeout(resolve, 5))
      running -= 1
    })))
    expect(most).toBe(2)
  })
})

/** A one-page PDF with a filled rectangle, written out with its cross-reference table. */
function onePagePdf(): Uint8Array {
  const content = '0 0 1 rg 50 50 200 300 re f'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 400] /Contents 4 0 R >>',
    `<< /Length ${String(content.length)} >>\nstream\n${content}\nendstream`,
  ]
  let body = '%PDF-1.4\n'
  const offsets: number[] = []
  objects.forEach((object, index) => {
    offsets.push(body.length)
    body += `${String(index + 1)} 0 obj\n${object}\nendobj\n`
  })
  const xref = body.length
  body += `xref\n0 ${String(objects.length + 1)}\n0000000000 65535 f \n`
  for (const offset of offsets) body += `${String(offset).padStart(10, '0')} 00000 n \n`
  body += `trailer\n<< /Size ${String(objects.length + 1)} /Root 1 0 R >>\nstartxref\n${String(xref)}\n%%EOF\n`
  return new TextEncoder().encode(body)
}

describe('PDF first page', () => {
  it('draws the first page at card size as WebP in the worker', async () => {
    const limits = { timeoutMs: 20_000, maxHeapMb: 256 }
    const image = await drawPdf(onePagePdf(), { width: 120, height: 150, quality: 80 }, limits, new AbortController().signal)
    const text = new TextDecoder().decode(image.subarray(0, 16))
    expect(text.startsWith('RIFF')).toBe(true)
    expect(text.slice(8, 12)).toBe('WEBP')
  }, 30_000)

  it('rejects a file that is no PDF', async () => {
    await expect(drawPdf(new TextEncoder().encode('nope'), { width: 120, height: 150, quality: 80 }, { timeoutMs: 20_000, maxHeapMb: 256 }, new AbortController().signal))
      .rejects.toThrow()
  }, 30_000)
})

describe('folder server', () => {
  it('serves the folder\'s files and nothing outside it', async () => {
    const base = await scratch()
    const site = join(base, 'site')
    await mkdir(join(site, 'js'), { recursive: true })
    await writeFile(join(site, 'index.html'), '<p>hi</p>')
    await writeFile(join(site, 'js', 'app.js'), 'export {}')
    await writeFile(join(base, 'secret.txt'), 'secret')
    await symlink(join(base, 'secret.txt'), join(site, 'link.txt'))
    const server = await serveFolder(site)
    try {
      const page = await fetch(`${server.origin}/index.html`)
      expect(page.status).toBe(200)
      expect(page.headers.get('content-type')).toContain('text/html')
      expect((await fetch(`${server.origin}/js/app.js`)).headers.get('content-type')).toContain('text/javascript')
      for (const path of ['/../secret.txt', '/%2e%2e/secret.txt', '/link.txt', '/js', '/missing.html']) {
        expect((await fetch(`${server.origin}${path}`)).status).toBe(404)
      }
      expect((await fetch(`${server.origin}/index.html`, { method: 'POST' })).status).toBe(405)
    } finally {
      await server.close()
    }
  })

  it('sends a file of an npm package file sync left out to the npm CDN, at the version the lockfile names', async () => {
    const site = await scratch()
    await mkdir(join(site, 'node_modules', 'here'), { recursive: true })
    await writeFile(join(site, 'node_modules', 'here', 'index.js'), 'export {}')
    await writeFile(join(site, 'package-lock.json'), JSON.stringify({
      packages: { 'node_modules/three': { version: '0.169.0' }, 'node_modules/@scope/kit': { version: '1.2.3' } },
    }))
    const server = await serveFolder(site)
    try {
      const three = await fetch(`${server.origin}/node_modules/three/build/three.module.js`, { redirect: 'manual' })
      expect(three.status).toBe(302)
      expect(three.headers.get('location')).toBe('https://cdn.jsdelivr.net/npm/three@0.169.0/build/three.module.js')
      const scoped = await fetch(`${server.origin}/node_modules/@scope/kit/dist/a.js`, { redirect: 'manual' })
      expect(scoped.headers.get('location')).toBe('https://cdn.jsdelivr.net/npm/@scope/kit@1.2.3/dist/a.js')
      // A package that is present is served from the folder, and one the lockfile does not name is absent.
      expect((await fetch(`${server.origin}/node_modules/here/index.js`, { redirect: 'manual' })).status).toBe(200)
      expect((await fetch(`${server.origin}/node_modules/unknown/a.js`, { redirect: 'manual' })).status).toBe(404)
    } finally {
      await server.close()
    }
  })
})

describe('stored-copy thumbnail cache', () => {
  it('serves a stored-copy thumbnail disk-cache hit without calling attachments.readObject', async () => {
    const cacheDir = await scratch()
    const png = new Uint8Array(await sharp({ create: { width: 40, height: 40, channels: 3, background: '#336699' } }).png().toBuffer())
    const attachmentId = 'sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'

    const mountRoute = (readObject: ReturnType<typeof vi.fn>) => {
      let route: { fetch: (request: Request) => Promise<Response> } | undefined
      const services: Record<string, unknown> = {
        identityUsers: { actingUser: () => ({ id: 'account-1' }), mayReach: () => true, historyStart: () => undefined },
        sessionPersistence: {
          snapshot: async () => undefined,
          inspect: async () => ({
            meta: {},
            events: [{ type: 'tool/result-file', data: { file: { attachmentId } } }],
          }),
        },
        attachments: {
          objectBytes: vi.fn(async () => png.byteLength),
          readObject,
        },
      }
      const ctx = {
        effect: (start: () => unknown) => {
          const dispose = start()
          if (typeof dispose === 'function') disposers.push(dispose as () => unknown)
        },
        on: () => () => {},
        logger: () => ({ debug: () => {}, warn: () => {} }),
        get: (name: string) => services[name],
        provide: () => {},
        connection: { fetch: { register: (registered: typeof route) => { route = registered; return () => {} } } },
        workspaceFiles: { locateFile: async () => undefined },
        fs: { readBytes: async () => new Uint8Array() },
      }
      apply(ctx as unknown as Context, Config({ cacheDir } as Partial<ConfigValue> as ConfigValue))
      return (url: string) => (route as NonNullable<typeof route>).fetch(new Request(url))
    }

    const url = `http://host/api/artifact-preview?sessionId=s1&path=%2Fwork%2Fphoto.png&copy=${encodeURIComponent(attachmentId)}`
    const firstRead = vi.fn(async () => png)
    const fetchFirst = mountRoute(firstRead)

    const miss = await fetchFirst(url)
    expect(miss.status).toBe(200)
    expect(miss.headers.get('content-type')).toBe('image/webp')
    const missBytes = new Uint8Array(await miss.arrayBuffer())
    expect(firstRead).toHaveBeenCalledTimes(1)

    // Same-process cache hit: must serve from disk without calling attachments.readObject again.
    const warmHit = await fetchFirst(url)
    expect(warmHit.status).toBe(200)
    expect(warmHit.headers.get('etag')).toBe(miss.headers.get('etag'))
    expect(new Uint8Array(await warmHit.arrayBuffer())).toEqual(missBytes)
    expect(firstRead).toHaveBeenCalledTimes(1)

    // Fresh instance over the same cache directory: disk-cache hit must never call attachments.readObject.
    const secondRead = vi.fn(async () => png)
    const fetchSecond = mountRoute(secondRead)
    const coldHit = await fetchSecond(url)
    expect(coldHit.status).toBe(200)
    expect(coldHit.headers.get('etag')).toBe(miss.headers.get('etag'))
    expect(new Uint8Array(await coldHit.arrayBuffer())).toEqual(missBytes)
    expect(secondRead).not.toHaveBeenCalled()
  })
})
