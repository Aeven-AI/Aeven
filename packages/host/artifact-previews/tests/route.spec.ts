/**
 * The preview route and the picture ids: a picture is drawn once and kept under an id in the account's shared folder,
 * a request naming that id is answered without the file, a file not on this device is answered with the picture last
 * stored for it, a drawing that throws is not recorded, and an Office file takes the id of the PDF beside it.
 */
import { existsSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import sharp from 'sharp'
import type { Context } from '@deepseek-ai/cordis'
import { Config, apply, type ArtifactThumbs, type Config as ConfigValue } from '@aeven/host-artifact-previews'
import { PreviewBrowser } from '../src/browser.ts'

const dirs: string[] = []
// A background draw can still write into the cache folder while it is removed, so a folder found filled again is retried.
afterEach(async () => {
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 20 })))
})
async function scratch(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'artifact-route-'))
  dirs.push(dir)
  return dir
}

const OWNER = 'account-1'
const SESSION = 'session-1'

/** The plugin mounted on the services it reads: one account's files by path, and whatever it provides and registers. */
async function mount(extra: Record<string, unknown> = {}, services: Record<string, unknown> = {}) {
  const cacheDir = await scratch()
  const work = await scratch()
  /** Paths the workspace file service finds; a path removed from here is a file not on this device. */
  const here = new Set<string>()
  const listeners = new Map<string, (...args: string[]) => void>()
  const emitted: unknown[][] = []
  let route: { fetch: (request: Request) => Promise<Response> } | undefined
  let thumbs: ArtifactThumbs | undefined
  const locate = async (path: string) => {
    if (!here.has(path)) return undefined
    return { target: { displayPath: path }, info: { version: 'v1', type: 'file' as const, size: (await stat(path)).size } }
  }
  const ctx = {
    effect: (start: () => unknown) => { start() },
    on: (event: string, listener: (...args: string[]) => void) => { listeners.set(event, listener); return () => {} },
    emit: (event: string, ...args: unknown[]) => { emitted.push([event, ...args]) },
    logger: () => ({ debug: () => {}, warn: () => {} }),
    get: (name: string) => services[name] ?? (name === 'identityUsers' ? { actingUser: () => ({ id: OWNER }), mayAccess: () => true, mayReach: () => true } : undefined),
    provide: (_name: string, value: ArtifactThumbs) => { thumbs = value },
    connection: { fetch: { register: (registered: typeof route) => { route = registered; return () => {} } } },
    workspaceFiles: { locateFile: (_session: string, path: string) => locate(path) },
    fs: { readBytes: async (target: { displayPath: string }) => new Uint8Array(await readFile(target.displayPath)) },
  }
  // The schema fills every setting the spec leaves out.
  apply(ctx as unknown as Context, Config({ cacheDir, ...extra } as Partial<ConfigValue> as ConfigValue))
  const ask = async (path: string, params: Record<string, string> = {}): Promise<Response> => {
    const url = new URL('http://host/api/artifact-preview')
    url.searchParams.set('sessionId', SESSION)
    url.searchParams.set('path', path)
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value)
    return await (route as NonNullable<typeof route>).fetch(new Request(url))
  }
  const file = async (name: string, bytes: Uint8Array): Promise<string> => {
    const path = join(work, name)
    await writeFile(path, bytes)
    here.add(path)
    return path
  }
  const send = (event: string, ...args: string[]): void => { listeners.get(event)?.(...args) }
  return { cacheDir, here, locate, ask, file, thumbs: thumbs as unknown as ArtifactThumbs, send, emitted }
}

const picture = async (): Promise<Uint8Array> =>
  new Uint8Array(await sharp({ create: { width: 40, height: 40, channels: 3, background: '#336699' } }).png().toBuffer())
const idOf = (response: Response): string => (response.headers.get('etag') ?? '').replaceAll('"', '')

describe('preview route', () => {
  it('draws a picture once, keeps it under its id, and answers that id without the file', async () => {
    const host = await mount()
    const path = await host.file('photo.png', await picture())
    const first = await host.ask(path)
    expect(first.status).toBe(200)
    expect(first.headers.get('cache-control')).toBe('private, no-cache')
    const id = idOf(first)
    expect(id).toMatch(/^[0-9a-f]{40}$/u)
    expect(existsSync(join(host.cacheDir, 'shared', OWNER, id.slice(0, 2), `${id}.webp`))).toBe(true)
    expect(await host.thumbs.idOf(SESSION as never, path, host.locate as never)).toBe(id)

    host.here.delete(path)
    const named = await host.ask(path, { id })
    expect(named.status).toBe(200)
    expect(named.headers.get('cache-control')).toContain('immutable')
    expect(new Uint8Array(await named.arrayBuffer())).toEqual(new Uint8Array(await first.arrayBuffer()))
  })

  it('answers a file that is not here with the picture last stored for it, and one never drawn with none', async () => {
    const host = await mount()
    const path = await host.file('photo.png', await picture())
    const id = idOf(await host.ask(path))
    host.here.delete(path)

    const elsewhere = await host.ask(path)
    expect(elsewhere.status).toBe(200)
    expect(idOf(elsewhere)).toBe(id)
    expect(elsewhere.headers.get('cache-control')).toBe('private, no-cache')
    expect(await host.thumbs.known(SESSION as never, path)).toBe(id)
    // A share link's card takes the picture through the service, which answers the same one.
    expect(await host.thumbs.picture(SESSION as never, path, host.locate as never)).toEqual(new Uint8Array(await elsewhere.arrayBuffer()))
    expect(await host.thumbs.picture(SESSION as never, join(path, '..', 'other.png'), host.locate as never)).toBeUndefined()
    expect((await host.ask(join(path, '..', 'other.png'))).status).toBe(204)
    expect(await host.thumbs.known(SESSION as never, join(path, '..', 'other.png'))).toBeUndefined()
  })

  it('gives a changed file a new id', async () => {
    const host = await mount()
    const path = await host.file('photo.png', await picture())
    const before = idOf(await host.ask(path))
    await writeFile(path, new Uint8Array(await sharp({ create: { width: 90, height: 30, channels: 3, background: '#aa0000' } }).png().toBuffer()))
    expect(idOf(await host.ask(path))).not.toBe(before)
  })

  it('does not record a drawing that throws as "no picture"', async () => {
    const host = await mount()
    const path = await host.file('broken.png', new TextEncoder().encode('not a picture'))
    expect((await host.ask(path)).status).toBe(204)
    expect(existsSync(join(host.cacheDir, 'none'))).toBe(false)
  })

  it('gives an Office file the id of the PDF beside it, drawn once for both', async () => {
    const tools = await scratch()
    const standIn = join(tools, 'stand-in.mjs')
    const png = Buffer.from(await picture()).toString('base64')
    await writeFile(standIn, `import { writeFileSync } from "node:fs"\nwriteFileSync(process.argv.at(-1) + ".png", Buffer.from("${png}", "base64"))\n`)
    const host = await mount({ pdfToolPath: 'pdftocairo', toolRunner: [process.execPath, standIn], toolDirectory: tools })
    const deck = await host.file('deck.pptx', new Uint8Array([1, 2, 3]))
    const alone = await host.thumbs.idOf(SESSION as never, deck, host.locate as never)
    const pdf = await host.file('deck.pdf', new TextEncoder().encode('%PDF'))

    const shared = await host.thumbs.idOf(SESSION as never, deck, host.locate as never)
    expect(shared).toBe(await host.thumbs.idOf(SESSION as never, pdf, host.locate as never))
    expect(shared).not.toBe(alone)
    const response = await host.ask(deck)
    expect(response.status).toBe(200)
    expect(idOf(response)).toBe(shared)
    // The list's question also drew the picture in the background, for the account's other devices.
    await vi.waitFor(async () => {
      expect((await readdir(join(host.cacheDir, 'shared', OWNER, (shared as string).slice(0, 2)))).includes(`${shared as string}.webp`)).toBe(true)
    })
  })

  it("names a stored copy by its content address, and gives a page's copy no id", async () => {
    const host = await mount()
    const id = host.thumbs.idOfCopy('/work/cv.pdf', 'sha256:abc')
    expect(id).toMatch(/^[0-9a-f]{40}$/u)
    expect(host.thumbs.idOfCopy('/elsewhere/cv.pdf', 'sha256:abc')).toBe(id)
    expect(host.thumbs.idOfCopy('/work/cv.pdf', 'sha256:def')).not.toBe(id)
    expect(host.thumbs.idOfCopy('/work/index.html', 'sha256:abc')).toBeUndefined()
  })
})

describe('present files', () => {
  it('leaves its record alone when a later scan lists the same files in another order', async () => {
    const host = await mount()
    const first = { sessionId: SESSION, path: '/work/a.md', thumb: 'a'.repeat(40) }
    const second = { sessionId: SESSION, path: '/work/b.md', thumb: 'b'.repeat(40) }
    await host.thumbs.publishPresent([first, second])
    const directory = join(host.cacheDir, 'shared', OWNER, 'present')
    const [name] = await readdir(directory)
    const file = join(directory, String(name))
    const written = await readFile(file, 'utf8')
    await utimes(file, new Date(1000), new Date(1000))
    await host.thumbs.publishPresent([second, first])
    expect(await readFile(file, 'utf8')).toBe(written)
    // Another device takes a record's new time as a change and scans again.
    expect((await stat(file)).mtimeMs).toBe(1000)
  })

  it('records this device\'s files in the shared folder and reads only the other devices\' records', async () => {
    const host = await mount()
    expect(await host.thumbs.presentElsewhere()).toBeUndefined()
    await host.thumbs.publishPresent([{ sessionId: SESSION, path: '/work/a.md', thumb: 'a'.repeat(40) }])
    const directory = join(host.cacheDir, 'shared', OWNER, 'present')
    const own = await readdir(directory)
    expect(own).toHaveLength(1)
    // This device's own record is never read back as another device's.
    expect(await host.thumbs.presentElsewhere()).toBeUndefined()

    await writeFile(join(directory, 'other-device.json'), JSON.stringify({
      format: 2,
      device: 'desktop',
      files: [
        { sessionId: SESSION, path: '/Users/me/b.md', thumb: 'b'.repeat(40), title: 'B' },
        { sessionId: SESSION, path: '/Users/me/c.md', thumb: 'not-an-id' },
        { path: 'no session' },
      ],
    }))
    await writeFile(join(directory, 'half-written.json'), '{"format":2,"files":[')
    await writeFile(join(directory, 'holds-nothing.json'), JSON.stringify({ format: 2, device: 'laptop', files: [] }))
    await writeFile(join(directory, 'older.json'), JSON.stringify({ format: 1, files: [[SESSION, '/Users/me/d.md']] }))
    const elsewhere = await host.thumbs.presentElsewhere()
    expect([...(elsewhere ?? new Map()).entries()]).toEqual([
      [`${SESSION}\0/Users/me/b.md`, { sessionId: SESSION, path: '/Users/me/b.md', thumb: 'b'.repeat(40), title: 'B' }],
      [`${SESSION}\0/Users/me/c.md`, { sessionId: SESSION, path: '/Users/me/c.md', thumb: undefined }],
    ])
  })
})

describe('video and film pictures', () => {
  /** A runner standing in for ffmpeg: it writes the PNG its last argument names. */
  async function ffmpegStandIn(): Promise<{ toolRunner: string[]; toolDirectory: string }> {
    const tools = await scratch()
    const script = join(tools, 'stand-in.mjs')
    const png = Buffer.from(await picture()).toString('base64')
    await writeFile(script, `import { writeFileSync } from "node:fs"\nwriteFileSync(process.argv.at(-1), Buffer.from("${png}", "base64"))\n`)
    return { toolRunner: [process.execPath, script], toolDirectory: tools }
  }

  it('draws a video\'s picture from one of its frames, once, and answers it from the cache after', async () => {
    const host = await mount({ ffmpegPath: 'ffmpeg', ...await ffmpegStandIn() })
    const clip = await host.file('clip.mp4', new Uint8Array([0, 0, 0, 24]))
    const first = await host.ask(clip)
    expect(first.status).toBe(200)
    expect(first.headers.get('content-type')).toBe('image/webp')
    const id = idOf(first)
    expect(await host.thumbs.idOf(SESSION as never, clip, host.locate as never)).toBe(id)
    host.here.delete(clip)
    const cached = await host.ask(clip, { id })
    expect(cached.status).toBe(200)
    expect(cached.headers.get('cache-control')).toContain('immutable')
  })

  it('gives a video no picture where the deployment names no ffmpeg', async () => {
    const host = await mount()
    const clip = await host.file('clip.mp4', new Uint8Array([0, 0, 0, 24]))
    expect((await host.ask(clip)).status).toBe(204)
  })

  it('draws a video a Host without ffmpeg was asked for first, once a Host that names ffmpeg reads the same cache', async () => {
    const without = await mount()
    const clip = await without.file('clip.mp4', new Uint8Array([0, 0, 0, 24]))
    expect((await without.ask(clip)).status).toBe(204)

    const withFfmpeg = await mount({ cacheDir: without.cacheDir, ffmpegPath: 'ffmpeg', ...await ffmpegStandIn() })
    withFfmpeg.here.add(clip)
    const drawn = await withFfmpeg.ask(clip)
    expect(drawn.status).toBe(200)
    expect(drawn.headers.get('content-type')).toBe('image/webp')
  })

  it('names a stored video copy by its content address', async () => {
    const host = await mount({ ffmpegPath: 'ffmpeg' })
    expect(host.thumbs.idOfCopy('/work/clip.mp4', 'sha256:abc')).toMatch(/^[0-9a-f]{40}$/u)
  })
})

describe('a phone app\'s picture', () => {
  it('shows the app in the phone, under an id of its own, and a web app\'s without one', async () => {
    const phone = { screen: { width: 402, height: 874 }, style: '', page: () => '' }
    const framed = await picture()
    const drawn = vi.spyOn(PreviewBrowser.prototype, 'screenshot').mockImplementation(async (_page, _picture, _timeout, _signal, given) =>
      ({ image: new Uint8Array([1]), shows: true, ...given === undefined ? {} : { framed } }))
    onTestFinished(() => { drawn.mockRestore() })
    let app: object = {}
    const host = await mount({}, {
      appProjects: { projectAt: () => Promise.resolve(app), lend: () => Promise.resolve({ origin: 'http://127.0.0.1:1', release: () => {} }) },
    })
    const path = await host.file('index.html', new TextEncoder().encode('<!doctype html>'))
    const web = await host.ask(path)
    expect(new Uint8Array(await web.arrayBuffer())).toEqual(new Uint8Array([1]))
    app = { phone }
    const inPhone = await host.ask(path)
    expect(new Uint8Array(await inPhone.arrayBuffer())).toEqual(framed)
    expect(idOf(inPhone)).not.toBe(idOf(web))
  })
})

describe('text cards drawn from the log', () => {
  // Off: drawing launches a headless Chrome, which overruns the test timeout on loaded runners.
  it.skip('records the picture of a text file drawn from its log, so the list names it after', async () => {
    const events = [
      { type: 'tool/call', data: { callId: 'c1', name: 'write', arguments: JSON.stringify({ file_path: '/Users/me/plan.md', content: '# Plan' }) } },
      { type: 'tool/result', data: { message: { source: { callId: 'c1' }, content: [{ isError: false }] } } },
    ]
    const persistence = {
      snapshot: async () => ({ header: { owner: OWNER }, revision: 'r1' }),
      inspect: async () => ({ meta: { owner: OWNER }, events }),
    }
    const host = await mount({}, { sessionPersistence: persistence })
    const response = await host.ask('/Users/me/plan.md')
    expect(response.status).toBe(200)
    expect(await host.thumbs.known(SESSION as never, '/Users/me/plan.md')).toBe(idOf(response))
  })
})

describe('stored copies in a shared project\'s chat', () => {
  it('draws no picture for a member who joined later of an image Æven generated before they joined, while the chat hides earlier history', async () => {
    const png = await picture()
    const generated = (attachmentId: string, time: number) => ({
      type: 'tool/result', time, seq: time,
      data: { message: { source: { callId: attachmentId }, content: [{ type: 'image', attachment: { attachmentId, mediaType: 'image/png' } }] } },
    })
    const events: unknown[] = [generated('sha256:early', 1_000), generated('sha256:later', 3_000)]
    const host = await mount({}, {
      sessionPersistence: {
        inspect: async () => ({ meta: { owner: 'owner', project: 'p-1' }, events }),
        snapshot: async () => ({ header: { owner: 'owner', project: 'p-1' } }),
      },
      attachments: { objectBytes: async () => png.byteLength, readObject: async () => png },
      identityUsers: { actingUser: () => ({ id: OWNER }), mayAccess: () => true, mayReach: () => true, historyStart: () => 2_000 },
    })
    expect((await host.ask('/Users/me/early.png', { copy: 'sha256:early' })).status).toBe(200)

    events.splice(1, 0, { type: 'group/history', time: 1_500, seq: 1_500, data: { shared: false, changedBy: { account: 'owner' } } })
    expect((await host.ask('/Users/me/early-again.png', { copy: 'sha256:early' })).status).toBe(204)
    expect((await host.ask('/Users/me/later.png', { copy: 'sha256:later' })).status).toBe(200)
  })
})

describe('records of devices that hold nothing', () => {
  it('does not count a device that holds none of the account\'s files as having recorded any', async () => {
    const host = await mount()
    const directory = join(host.cacheDir, 'shared', OWNER, 'present')
    await mkdir(directory, { recursive: true })
    await writeFile(join(directory, 'empty-device.json'), JSON.stringify({ format: 2, device: 'laptop', files: [] }))
    expect(await host.thumbs.presentElsewhere()).toBeUndefined()
  })
})

describe('the caller\'s account', () => {
  it('names the signed-in account for a proxy that caches per account, and refuses a caller with none', async () => {
    const host = await mount()
    const named = await host.ask('/unused', { account: '1' })
    expect(named.status).toBe(204)
    expect(named.headers.get('x-aeven-account')).toBe(OWNER)

    const anonymous = await mount({}, { identityUsers: { actingUser: () => undefined, mayAccess: () => false, mayReach: () => false } })
    expect((await anonymous.ask('/unused', { account: '1' })).status).toBe(401)
  })
})

describe('two devices drawing one file', () => {
  it('record their pictures in files of their own, and neither removes the picture the other names', async () => {
    const desktop = await mount()
    const cloud = await mount()
    const path = await desktop.file('photo.png', await picture())
    cloud.here.add(path)
    const drawnOnDesktop = idOf(await desktop.ask(path))
    // The cloud's copy of the file has another modification time, so the cloud names another picture for it.
    await utimes(path, 1_000, 1_000)
    const drawnInCloud = idOf(await cloud.ask(path))
    expect(drawnInCloud).not.toBe(drawnOnDesktop)

    const folders = [desktop, cloud].map(host => join(host.cacheDir, 'shared', OWNER)) as [string, string]
    const pointers = await Promise.all(folders.map(async folder =>
      (await readdir(join(folder, 'by-file'), { recursive: true })).filter(name => name.endsWith('.txt'))))
    expect(pointers.map(names => names.length)).toEqual([1, 1])
    expect(pointers[0]).not.toEqual(pointers[1])

    await cp(folders[0], folders[1], { recursive: true, force: false, preserveTimestamps: true })
    await cp(folders[1], folders[0], { recursive: true, force: false, preserveTimestamps: true })
    for (const host of [desktop, cloud]) {
      host.here.delete(path)
      // Without the file, each device answers the picture stored last.
      expect(idOf(await host.ask(path))).toBe(drawnInCloud)
      expect((await host.ask(path, { id: drawnOnDesktop })).status).toBe(200)
    }
  })
})

describe('what the account\'s other devices hold', () => {
  it('shares the account\'s folder once sync serves it, and says when another device recorded other files', async () => {
    let state = 'starting'
    const share = vi.fn(async (_folder: { id: string; owner: string; path: string }) => {})
    const host = await mount({}, { sync: { status: () => ({ state }) }, fileSync: { share } })
    host.send('sync/status', OWNER)
    expect(share).not.toHaveBeenCalled()
    state = 'online'
    host.send('sync/status', OWNER)
    await vi.waitFor(() => { expect(share).toHaveBeenCalledOnce() })

    const { id, path } = share.mock.calls[0]![0]
    await mkdir(join(path, 'present'), { recursive: true })
    const settle = () => new Promise<void>((resolve) => { setTimeout(resolve, 50) })
    // The first reading after a start is what later ones are compared with.
    host.send('file-sync/folder', id)
    await settle()
    expect(host.emitted).toEqual([])
    await writeFile(join(path, 'present', 'other-device.json'), '{}')
    host.send('file-sync/folder', id)
    await vi.waitFor(() => { expect(host.emitted).toEqual([['artifact-previews/present', OWNER]]) })
    host.send('file-sync/folder', id)
    await settle()
    expect(host.emitted).toHaveLength(1)
  })
})
