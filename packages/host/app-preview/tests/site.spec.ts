/**
 * The preview plugin on a hand-built context: the app's index page carries the reader's published site folders, the
 * settings refuse dev servers together with served builds, and with served builds a Vite project's site opens as an
 * app and serves its last build, whose index page answers every page address that names no file. The browser keeps a
 * build's content-named files and the versioned page script, and asks again for every other answer.
 */
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createServer, request as httpRequest, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { FsTargetKey, FsVersion, type FsDirEntry, type FsInfo, type FsTarget } from '@aeven/fs'
import type { IndexInjection, IndexRequest, WebHostRoute } from '@aeven/host-webserver'
import type { User } from '@aeven/identity-user'
import { Config, PUBLISHED_SITES_GLOBAL, apply, type AppPreviewOpened, type Config as ConfigValue } from '@aeven/host-app-preview'
import { CREDENTIAL_HEADER, GRANT_PATH, PAGE_SCRIPT_PATH, PAGE_SCRIPT_VERSION } from '../src/pages.ts'

const dirs: string[] = []
const servers: Server[] = []
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>((resolve) => {
    server.closeAllConnections()
    server.close(() => { resolve() })
  })))
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})
async function scratch(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'app-preview-site-'))
  dirs.push(dir)
  return dir
}

const SESSION = 'session-a'

/** The identity service of a Host that authenticates, with the reader each request resolves to. */
function identity(reader: User | undefined): Record<string, unknown> {
  return {
    enforcing: true,
    resolve: (_request: unknown) => reader,
    actingUser: () => reader,
    runAs: <T>(_user: User | undefined, run: () => T): T => run(),
    mayAccess: () => true,
  }
}

/** A filesystem service over the local disk, where a target's display path is its absolute path. */
function localFs() {
  const targetOf = (path: string): FsTarget => ({ targetKey: FsTargetKey(path), displayPath: path })
  const infoOf = async (path: string): Promise<FsInfo | undefined> => {
    const entry = await stat(path).catch(() => undefined)
    if (entry === undefined) return undefined
    return {
      version: FsVersion(`${String(entry.mtimeMs)}:${String(entry.size)}`),
      type: entry.isFile() ? 'file' : entry.isDirectory() ? 'directory' : 'other',
      ...entry.isFile() ? { size: entry.size } : {},
    }
  }
  return {
    targetOf,
    infoOf,
    service: {
      stat: async (target: FsTarget) => await infoOf(target.displayPath),
      readBytes: async (target: FsTarget) => new Uint8Array(await readFile(target.displayPath)),
      streamText: async (target: FsTarget) => {
        const text = await readFile(target.displayPath, 'utf8')
        return (async function* () { yield text })()
      },
      listDir: async (target: FsTarget): Promise<FsDirEntry[]> => {
        const entries = await readdir(target.displayPath, { withFileTypes: true })
        return entries.map(entry => ({
          name: entry.name,
          type: entry.isFile() ? 'file' : entry.isDirectory() ? 'directory' : 'other',
          target: targetOf(join(target.displayPath, entry.name)),
        }))
      },
      resolve: async (path: string) => targetOf(path),
      processPath: (target: FsTarget) => target.displayPath,
      contains: (base: FsTarget, target: FsTarget) => {
        const inside = relative(base.displayPath, target.displayPath)
        return !inside.startsWith('..') && !isAbsolute(inside)
      },
    },
  }
}

/** Write files below a folder, creating their parent folders. */
async function files(root: string, contents: Record<string, string>): Promise<void> {
  for (const [path, text] of Object.entries(contents)) {
    await mkdir(dirname(join(root, path)), { recursive: true })
    await writeFile(join(root, path), text)
  }
}

/**
 * The plugin mounted on the services it reads: one conversation whose workspace is a scratch folder, the given
 * identity service, and whatever it listens for, provides and registers.
 */
async function mount(options: { config?: Partial<ConfigValue>; services?: Record<string, unknown>; registry?: unknown } = {}) {
  const state = await scratch()
  const workspace = await scratch()
  const registryFile = join(state, 'sites.json')
  if (options.registry !== undefined) await writeFile(registryFile, `${JSON.stringify(options.registry)}\n`)
  const fs = localFs()
  const listeners = new Map<string, (...args: never[]) => unknown>()
  const routes = new Map<string, { fetch: (request: Request) => Promise<Response> }>()
  let host: WebHostRoute | undefined
  const services = options.services ?? {}
  const ctx = {
    effect: (start: () => unknown) => { start() },
    on: (name: string, listener: (...args: never[]) => unknown) => {
      listeners.set(name, listener)
      return () => { listeners.delete(name) }
    },
    provide: () => {},
    logger: { debug: () => {}, info: () => {}, warn: () => {} },
    get: (name: string) => services[name],
    connection: {
      fetch: {
        register: (route: { path: string; fetch: (request: Request) => Promise<Response> }) => {
          routes.set(route.path, route)
          return () => { routes.delete(route.path) }
        },
      },
    },
    webServer: {
      registerHost: (route: WebHostRoute) => {
        host = route
        return () => { host = undefined }
      },
    },
    // The stub reads only the conversation's own workspace; an absolute path names nothing.
    workspaceFiles: {
      locateFile: async (sessionId: string, path: string) => {
        if (sessionId !== SESSION) throw Object.assign(new Error('no such conversation'), { code: 'session/not-found' })
        if (path.startsWith('/')) return undefined
        const absolute = join(workspace, path)
        const info = await fs.infoOf(absolute)
        return info === undefined ? undefined : { target: fs.targetOf(absolute), info }
      },
    },
    fs: fs.service,
  }
  // The schema fills every setting the spec leaves out.
  const config = Config({
    origin: 'http://{name}.preview.test', registryFile, publishDir: join(state, 'published'), ...options.config,
  } as Partial<ConfigValue> as ConfigValue)
  await apply(ctx as unknown as Context, config)
  return { workspace, listeners, routes, host: () => host as WebHostRoute }
}

/** Ask the index page's injections for a page request. */
function injected(listeners: Map<string, (...args: never[]) => unknown>, request: IndexRequest | undefined): IndexInjection[] {
  const listener = listeners.get('webserver/index-inject') as ((table: IndexInjection[], origin?: string, request?: IndexRequest) => void)
  const table: IndexInjection[] = []
  listener(table, undefined, request)
  return table
}

const registered = (sessionId: string, name: string, folder: string, owner: string, published: boolean): Record<string, unknown> => ({
  name, id: `id-${name}`, sessionId, folder, owner, createdAt: 1,
  ...published ? { published: { page: 'index.html', at: 2 } } : {},
})

const REGISTRY = {
  format: 2,
  sites: [
    registered(SESSION, 'alpha-live', 'site', 'owner-a', true),
    registered(SESSION, 'alpha-draft', 'draft', 'owner-a', false),
    registered('session-b', 'bravo-live', 'site', 'owner-b', true),
  ],
}

const PAGE_REQUEST: IndexRequest = { headers: { authorization: 'Bearer reader' } }

describe('index page injection', () => {
  it("states the reader's published site folders, keyed by conversation", async () => {
    const host = await mount({ registry: REGISTRY, services: { identityUsers: identity({ id: 'owner-a' }) } })
    expect(injected(host.listeners, PAGE_REQUEST)).toEqual([
      { kind: 'global', name: PUBLISHED_SITES_GLOBAL, value: { [SESSION]: ['site'] } },
    ])
  })

  it('states nothing when a Host that authenticates cannot tell who reads the page', async () => {
    const host = await mount({ registry: REGISTRY, services: { identityUsers: identity(undefined) } })
    expect(injected(host.listeners, PAGE_REQUEST)).toEqual([])
    expect(injected(host.listeners, undefined)).toEqual([])
  })

  it('states every published site on a Host that authenticates nobody', async () => {
    const host = await mount({ registry: REGISTRY })
    expect(injected(host.listeners, PAGE_REQUEST)).toEqual([
      { kind: 'global', name: PUBLISHED_SITES_GLOBAL, value: { [SESSION]: ['site'], 'session-b': ['site'] } },
    ])
  })
})

describe('settings', () => {
  it('refuses dev servers together with served builds', async () => {
    await expect(mount({ config: { devServers: true, serveBuilds: true } })).rejects.toThrow('devServers and serveBuilds exclude each other')
  })

  it('forms a site address with a prefix before the name, and claims only hosts that carry it', async () => {
    const host = await mount({ config: { origin: 'https://p--{name}.sites.test', publicOrigin: 'https://{name}.sites.test' }, registry: REGISTRY })
    expect(host.host().claims('p--alpha-live.sites.test')).toBe(true)
    // A site's public host, another prefix, and a name that itself holds `--` belong to no private site.
    expect(host.host().claims('alpha-live.sites.test')).toBe(false)
    expect(host.host().claims('q--alpha-live.sites.test')).toBe(false)
    expect(host.host().claims('p--alpha--live.sites.test')).toBe(false)
    expect(host.host().claims('p--alpha-live.other.test')).toBe(false)

    await files(host.workspace, { 'site/index.html': '<p>page</p>' })
    const route = host.routes.get('/api/app-preview') as { fetch: (request: Request) => Promise<Response> }
    const opened = await (await route.fetch(new Request('http://host/api/app-preview', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId: SESSION, path: 'site/index.html' }),
    }))).json() as AppPreviewOpened
    expect(opened.origin).toBe('https://p--alpha-live.sites.test')
    expect(opened.address).toBe('https://alpha-live.sites.test/')
  })

  it.each([
    'https://p-{name}.sites.test', 'https://--{name}.sites.test', 'https://P--{name}.sites.test/x', 'https://sites.test', 'https://a.{name}.sites.test',
  ])('refuses the site address %s', async (origin) => {
    await expect(mount({ config: { origin } })).rejects.toThrow('must be an http(s) origin')
  })
})

/** A response of the site server, with its body as text. */
interface SiteResponse {
  readonly status: number
  readonly type: string | undefined
  readonly cache: string | undefined
  readonly body: string
}

/** Send one request to a site, naming the site in the `Host` header. */
function call(
  port: number, hostname: string, path: string, options: { method?: string; headers?: Record<string, string>; body?: string } = {},
): Promise<SiteResponse> {
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest({
      host: '127.0.0.1', port, path, method: options.method ?? 'GET', agent: false,
      headers: { host: hostname, ...options.headers },
    }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer) => { chunks.push(chunk) })
      res.on('end', () => {
        const type = res.headers['content-type']
        const cache = res.headers['cache-control']
        resolve({ status: res.statusCode ?? 0, type, cache, body: Buffer.concat(chunks).toString('utf8') })
      })
      res.on('error', reject)
    })
    outgoing.on('error', reject)
    outgoing.end(options.body)
  })
}

/** Serve the site host route on a loopback port this spec owns until its teardown. */
async function listen(route: WebHostRoute): Promise<number> {
  const server = createServer((req, res) => {
    Promise.resolve(route.handler(req, res)).catch((error: unknown) => {
      res.writeHead(500)
      res.end(String(error))
    })
  })
  servers.push(server)
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  return (server.address() as AddressInfo).port
}

/** A Vite project with a source page and a build in `dist`. */
const PROJECT = {
  'app/package.json': JSON.stringify({ scripts: { dev: 'vite', build: 'vite build' }, devDependencies: { vite: '^7.0.0' } }),
  'app/pnpm-lock.yaml': "lockfileVersion: '9.0'\n",
  'app/index.html': '<!doctype html><html><head><title>source</title></head><body>source page</body></html>',
  'app/dist/index.html': '<!doctype html><html><head><title>built</title></head><body>built page</body></html>',
  'app/dist/assets/app.js': 'console.log("built")\n',
}

describe('served builds', () => {
  const open = async (host: Awaited<ReturnType<typeof mount>>, path: string): Promise<Response> => {
    const route = host.routes.get('/api/app-preview') as { fetch: (request: Request) => Promise<Response> }
    return await route.fetch(new Request('http://host/api/app-preview', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId: SESSION, path }),
    }))
  }

  it("opens a Vite project's page as an app, naming the pages a build writes", async () => {
    const host = await mount({ config: { serveBuilds: true }, services: { identityUsers: identity({ id: 'owner-a' }) } })
    await files(host.workspace, PROJECT)
    const response = await open(host, 'app/index.html')
    expect(response.status).toBe(200)
    const opened = await response.json() as AppPreviewOpened
    expect(opened.app).toBe(true)
    expect(opened.builds).toEqual(['dist/index.html', 'dist/client/index.html', '.output/public/index.html', 'build/index.html'])
  })

  it('opens the index page of a project that has no page file, such as a TanStack Start app', async () => {
    const host = await mount({ config: { serveBuilds: true }, services: { identityUsers: identity({ id: 'owner-a' }) } })
    await files(host.workspace, { 'start/package.json': PROJECT['app/package.json'], 'start/src/router.tsx': 'export {}\n' })
    const response = await open(host, 'start/index.html')
    expect(response.status).toBe(200)
    expect((await response.json() as AppPreviewOpened).app).toBe(true)

    expect((await open(host, 'start/about.html')).status).toBe(404)
  })

  it('refuses the missing index page of a folder that is no project', async () => {
    const host = await mount({ config: { serveBuilds: true }, services: { identityUsers: identity({ id: 'owner-a' }) } })
    await files(host.workspace, { 'site/package.json': '{"name":"site"}', 'site/notes.txt': 'x' })
    expect((await open(host, 'site/index.html')).status).toBe(404)
  })

  it('opens a folder without a project as files, naming no builds', async () => {
    const host = await mount({ config: { serveBuilds: true }, services: { identityUsers: identity({ id: 'owner-a' }) } })
    await files(host.workspace, { 'site/index.html': '<!doctype html><title>plain</title>' })
    const opened = await (await open(host, 'site/index.html')).json() as AppPreviewOpened
    expect(opened.app).toBe(false)
    expect(opened.builds).toBeUndefined()
  })

  it("serves the build's index page at the root and at every page address that names no file", async () => {
    const host = await mount({ config: { serveBuilds: true }, services: { identityUsers: identity({ id: 'owner-a' }) } })
    await files(host.workspace, PROJECT)
    const opened = await (await open(host, 'app/index.html')).json() as AppPreviewOpened
    const port = await listen(host.host())
    const hostname = `${opened.name}${opened.hostSuffix}`

    const exchanged = await call(port, hostname, GRANT_PATH, { method: 'POST', body: JSON.stringify({ grant: opened.grant }) })
    expect(exchanged.status).toBe(200)
    const { credential } = JSON.parse(exchanged.body) as { credential: string }
    const page = { [CREDENTIAL_HEADER]: credential, 'sec-fetch-dest': 'document' }

    const root = await call(port, hostname, '/', { headers: page })
    expect(root.status).toBe(200)
    expect(root.type).toContain('text/html')
    expect(root.body).toContain('<body>built page</body>')

    const route = await call(port, hostname, '/settings/profile', { headers: page })
    expect(route.status).toBe(200)
    expect(route.body).toContain('<body>built page</body>')

    const asset = await call(port, hostname, '/assets/app.js', { headers: { [CREDENTIAL_HEADER]: credential, 'sec-fetch-dest': 'script' } })
    expect(asset.status).toBe(200)
    expect(asset.body).toBe('console.log("built")\n')

    const missing = await call(port, hostname, '/assets/missing.js', { headers: { [CREDENTIAL_HEADER]: credential, 'sec-fetch-dest': 'script' } })
    expect(missing.status).toBe(404)
  })

  /** Open the project's site and exchange its grant: the site's host name, its port, and the reader's credential. */
  const enter = async (contents: Record<string, string>): Promise<{ port: number; hostname: string; credential: string }> => {
    const host = await mount({ config: { serveBuilds: true }, services: { identityUsers: identity({ id: 'owner-a' }) } })
    await files(host.workspace, contents)
    const opened = await (await open(host, 'app/index.html')).json() as AppPreviewOpened
    const port = await listen(host.host())
    const hostname = `${opened.name}${opened.hostSuffix}`
    const exchanged = await call(port, hostname, GRANT_PATH, { method: 'POST', body: JSON.stringify({ grant: opened.grant }) })
    return { port, hostname, credential: (JSON.parse(exchanged.body) as { credential: string }).credential }
  }

  it("lets the browser keep the build's content-named files, and asks again for every other answer", async () => {
    const { port, hostname, credential } = await enter({ ...PROJECT, 'app/dist/assets/index-D8qoXu0F.js': 'console.log("named")\n' })
    const script = { [CREDENTIAL_HEADER]: credential, 'sec-fetch-dest': 'script' }
    const page = { [CREDENTIAL_HEADER]: credential, 'sec-fetch-dest': 'document' }

    const named = await call(port, hostname, '/assets/index-D8qoXu0F.js', { headers: script })
    expect(named.status).toBe(200)
    expect(named.cache).toBe('private, max-age=31536000, immutable')

    expect((await call(port, hostname, '/assets/app.js', { headers: script })).cache).toBe('private, no-cache')
    expect((await call(port, hostname, '/', { headers: page })).cache).toBe('private, no-cache')
    // A page address that names no file answers the index page, which the browser asks for again.
    const routed = await call(port, hostname, '/assets/gone-D8qoXu0F.js', { headers: page })
    expect(routed.body).toContain('<body>built page</body>')
    expect(routed.cache).toBe('private, no-cache')
  })

  it('names the page script by its version, which the browser keeps', async () => {
    const { port, hostname, credential } = await enter(PROJECT)
    const root = await call(port, hostname, '/', { headers: { [CREDENTIAL_HEADER]: credential, 'sec-fetch-dest': 'document' } })
    expect(root.body).toContain(`<script src="${PAGE_SCRIPT_PATH}?v=${PAGE_SCRIPT_VERSION}"></script>`)

    const current = await call(port, hostname, `${PAGE_SCRIPT_PATH}?v=${PAGE_SCRIPT_VERSION}`)
    expect(current.status).toBe(200)
    expect(current.cache).toBe('public, max-age=31536000, immutable')
    // A page served before names the script without a version, or with another one: it is asked for again.
    expect((await call(port, hostname, PAGE_SCRIPT_PATH)).cache).toBe('no-cache')
    expect((await call(port, hostname, `${PAGE_SCRIPT_PATH}?v=other`)).cache).toBe('no-cache')
  })
})
