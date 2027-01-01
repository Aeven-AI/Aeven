/** Which builds are shown in place of a dev server, and what an open page of one is told when its source changes. */
import { mkdir, mkdtemp, rename, rm, utimes, writeFile } from 'node:fs/promises'
import type { IncomingMessage } from 'node:http'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { Duplex } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BuildPages, currentBuild } from '../src/current-build.ts'
import { trimCache } from '../src/dev-cache.ts'
import type { DevProject } from '../src/dev-server.ts'

const LIMIT = 100
let root: string
let project: DevProject

/** Write a file, with every folder it needs, as last changed so many seconds from now. */
const put = async (path: string, text: string, seconds = -3600): Promise<void> => {
  await mkdir(dirname(join(root, path)), { recursive: true })
  await writeFile(join(root, path), text)
  await at(path, seconds)
}
const at = async (path: string, seconds: number): Promise<void> => {
  const time = new Date(Date.now() + seconds * 1000)
  await utimes(join(root, path), time, time)
}
/**
 * Save a file in one step, as last changed so many seconds from now. {@link put} writes it and then sets its time,
 * which a watcher on a busy computer sees as two changes.
 */
const save = async (path: string, text: string, seconds: number): Promise<void> => {
  const aside = await mkdtemp(join(tmpdir(), 'avn-current-build-aside-'))
  const time = new Date(Date.now() + seconds * 1000)
  await writeFile(join(aside, 'file'), text)
  await utimes(join(aside, 'file'), time, time)
  await rename(join(aside, 'file'), join(root, path))
  await rm(aside, { recursive: true })
}
const manifest = (dev: string, packages: Record<string, string> = {}): string =>
  JSON.stringify({ scripts: { dev }, devDependencies: { vite: '^8.0.0', ...packages } })

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'avn-current-build-'))
  project = { root, manager: 'npm', kind: 'vite', script: 'dev', builds: true }
  await put('package.json', manifest('vite'))
  await put('src/main.ts', 'one')
  await at('src', -3600)
  await put('dist/index.html', 'built', -30)
})
afterEach(async () => { await rm(root, { recursive: true, force: true }) })

describe('a build shown in place of the dev server', () => {
  it('is newer than every source file, whatever an install or a build wrote since', async () => {
    await put('package-lock.json', '{}', 0)
    await put('expo-env.d.ts', '', 0)
    await put('node_modules/vite/index.js', '', 0)
    await put('dist/assets/app.js', '', 0)
    expect((await currentBuild(project, LIMIT))?.folder).toBe(join(root, 'dist'))
  })

  it('is one whose folder times are only when file sync brought the app here', async () => {
    await at('dist/index.html', -1800)
    await at('src', 1)
    expect(await currentBuild(project, LIMIT)).toBeDefined()
  })

  it.each([
    ['an edited file', async () => { await at('src/main.ts', 0) }],
    ['a removed file', async () => { await put('src/old.ts', ''); await rm(join(root, 'src/old.ts')); await at('src', 1) }],
    ['packages it loads from the internet', async () => { await put('dist/index.html', '<script type="importmap">{}</script>', -30) }],
    ['a changed environment file', async () => { await put('.env', 'VITE_KEY=1', 0) }],
    ['no build', async () => { await rm(join(root, 'dist'), { recursive: true }) }],
    ['a script that starts another server', async () => { await put('package.json', manifest('vite & node api.js')) }],
    ['a proxy in its configuration', async () => { await put('vite.config.ts', 'export default { server: { proxy: {} } }') }],
    ['a package beside its folder', async () => { await put('package.json', manifest('vite', { shared: 'file:../shared' })) }],
    ['a server route', async () => { await put('src/hello+api.ts', ''); await at('src', -3600) }],
    ['a service worker of its own', async () => { await put('dist/sw.js', '') }],
  ])('is not one with %s', async (_, change) => {
    await change()
    expect(await currentBuild(project, LIMIT)).toBeUndefined()
  })

  it('is not one of an app with more files than are read, and none is found with the limit at 0', async () => {
    expect(await currentBuild(project, 1)).toBeUndefined()
    expect(await currentBuild(project, 0)).toBeUndefined()
  })
})

describe('an open page of such a build', () => {
  /** A page's connection, with what the page received. */
  const connect = (pages: BuildPages, tag: string | null) => {
    const received: Buffer[] = []
    const socket = new Duplex({ read: () => {}, write: (chunk: Buffer, _encoding, done) => { received.push(chunk); done() } })
    pages.accept({ headers: { 'sec-websocket-key': 'dGhlIHNhbXBsZSBub25jZQ==' } } as unknown as IncomingMessage, socket, project, tag)
    return { socket, text: () => Buffer.concat(received).toString('latin1') }
  }
  const tagNow = async (): Promise<string> => (await currentBuild(project, LIMIT))!.tag

  it('loads again once the source changed and the dev server answers, and not for a new lockfile', async () => {
    let answer = (_started: boolean): void => {}
    const start = vi.fn(() => new Promise<boolean>((resolve) => { answer = resolve }))
    const page = connect(new BuildPages({ limit: LIMIT, start }), await tagNow())
    expect(page.text()).toContain('Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=')
    await put('package-lock.json', '{"new":true}', 0)
    await new Promise((resolve) => { setTimeout(resolve, 400) })
    expect(start).not.toHaveBeenCalled()
    await put('src/main.ts', 'two', 0)
    await vi.waitFor(() => { expect(start).toHaveBeenCalledOnce() }, 5000)
    expect(page.text()).not.toContain('reload')
    answer(true)
    await vi.waitFor(() => { expect(page.text()).toContain('reload') })
  })

  it('keeps the build where the dev server does not start, and tries again at the next change', async () => {
    const start = vi.fn(() => Promise.resolve(false))
    const page = connect(new BuildPages({ limit: LIMIT, start }), await tagNow())
    await save('src/main.ts', 'two', 0)
    await vi.waitFor(() => { expect(start).toHaveBeenCalledOnce() }, 5000)
    await new Promise((resolve) => { setTimeout(resolve, 400) })
    expect(start).toHaveBeenCalledOnce()
    await save('src/main.ts', 'three', 1)
    await vi.waitFor(() => { expect(start).toHaveBeenCalledTimes(2) }, 5000)
    expect(page.text()).not.toContain('reload')
    page.socket.destroy()
  })

  it('starts the dev server for a change made while the page connects', async () => {
    for (let wait = 0; wait < 12; wait += 1) {
      await at('src/main.ts', -3600)
      await at('src', -3600)
      const start = vi.fn(() => Promise.resolve(false))
      const page = connect(new BuildPages({ limit: LIMIT, start }), await tagNow())
      // Each round saves a little later, between the page's own reads of the source.
      await new Promise((resolve) => { setTimeout(resolve, wait / 4) })
      await save('src/main.ts', `round ${String(wait)}`, 0)
      await vi.waitFor(() => { expect(start).toHaveBeenCalled() }, 2000)
      page.socket.destroy()
    }
  }, 30_000)

  it('loads again at once when it shows another build than there is now, and starts nothing once it is closed', async () => {
    const start = vi.fn(() => Promise.resolve(true))
    const pages = new BuildPages({ limit: LIMIT, start })
    const old = connect(pages, 'another build')
    await vi.waitFor(() => { expect(old.text()).toContain('reload') })
    const closed = connect(pages, await tagNow())
    pages.closeAll()
    expect(closed.socket.destroyed).toBe(true)
    await put('src/main.ts', 'two', 0)
    await new Promise((resolve) => { setTimeout(resolve, 400) })
    expect(start).not.toHaveBeenCalled()
  })
})

describe('the cache of compiled files', () => {
  it('loses its least recently used files past its size, and nothing within it', async () => {
    for (const [name, age] of [['old', -300], ['used', -200], ['new', -100]] as const) await put(`cache/${name}/file`, '0123456789', age)
    await trimCache(join(root, 'cache'), 30)
    expect(await sizes()).toEqual(['new', 'old', 'used'])
    await trimCache(join(root, 'cache'), 20)
    expect(await sizes()).toEqual(['new', 'used'])
    await expect(trimCache(join(root, 'none'), 1)).resolves.toBeUndefined()
  })
  const sizes = async (): Promise<string[]> => {
    const { stat } = await import('node:fs/promises')
    const kept = await Promise.all(['new', 'old', 'used'].map(async name => await stat(join(root, 'cache', name, 'file')).then(() => name, () => undefined)))
    return kept.filter(name => name !== undefined)
  }
})
