/**
 * The preview plugin on a hand-built context: the app's index page carries the reader's published site folders, the
 * settings refuse dev servers together with served builds, and with served builds a Vite project's site opens as an
 * app and serves its last build, whose index page answers every page address that names no file. The browser keeps a
 * build's content-named files and the versioned page script, and asks again for every other answer. A Host that
 * holds a page's folder keeps a copy of it, and a Host that does not serves the page, and the package files it
 * loads, from that copy; there its owner also publishes, updates, renames and unpublishes the page's site. A shared
 * app goes online under a site of its own.
 */
import { rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from 'node:fs/promises'
import { createServer, request as httpRequest, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, relative } from 'node:path'
import { unzipSync } from 'fflate'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { FsTargetKey, FsVersion, type FsDirEntry, type FsInfo, type FsTarget } from '@aeven/fs'
import type { IndexInjection, IndexRequest, WebHostRoute } from '@aeven/host-webserver'
import type { User } from '@aeven/identity-user'
import type { Session } from '@aeven/session'
import type { SubprocessHandle, SubprocessSpawnSpec } from '@aeven/subprocess'
import type { ToolDefinition, ToolRunContext } from '@aeven/tools'
import { Config, PUBLISHED_SITES_GLOBAL, apply, type AppPreviewOpened, type AppProjects, type Config as ConfigValue } from '@aeven/host-app-preview'
import { SiteNames, type SiteRecord } from '../src/names.ts'
import { MemorySyncNetwork } from '../../../sync/sync/tests/memory.ts'
import { PageCopies } from '../src/page-copies.ts'
import { CREDENTIAL_HEADER, GRANT_HEADER, GRANT_PATH, NAVIGATION_HEADER, PAGE_SCRIPT_PATH, PAGE_SCRIPT_VERSION, PAGE_TAG_HEADER, entryDocument } from '../src/pages.ts'

const dirs: string[] = []
const servers: Server[] = []
/** What the mounted plugins' effects return, run at teardown as a plugin's disposal runs them. */
const disposers: Array<() => unknown> = []
afterEach(async () => {
  for (const dispose of disposers.splice(0).reverse()) await dispose()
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

/** A filesystem service over the local disk, where a target's display path is its absolute path; `reads` logs each file read. */
function localFs() {
  const reads: string[] = []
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
    reads,
    service: {
      stat: async (target: FsTarget) => await infoOf(target.displayPath),
      readBytes: async (target: FsTarget, signal?: AbortSignal, maxBytes = Infinity) => {
        if (signal?.aborted === true) throw Object.assign(new Error('the read was aborted'), { code: 'FS_ABORTED' })
        if ((await stat(target.displayPath)).size > maxBytes) throw Object.assign(new Error('the file is too large'), { code: 'FS_TOO_LARGE' })
        reads.push(target.displayPath)
        return new Uint8Array(await readFile(target.displayPath))
      },
      streamText: async (target: FsTarget) => {
        const text = await readFile(target.displayPath, 'utf8')
        return (async function* () { yield text })()
      },
      listDir: async (target: FsTarget): Promise<FsDirEntry[]> => {
        const entries = await readdir(target.displayPath, { withFileTypes: true })
        return await Promise.all(entries.map(async (entry) => {
          const info = await infoOf(join(target.displayPath, entry.name))
          return {
            name: entry.name,
            type: entry.isFile() ? 'file' : entry.isDirectory() ? 'directory' : 'other',
            target: targetOf(join(target.displayPath, entry.name)),
            ...info === undefined ? {} : { version: info.version },
          }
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
async function mount(options: {
  config?: Partial<ConfigValue>
  services?: Record<string, unknown>
  registry?: unknown
  workspace?: string
  /** The folder the Host keeps its own files in; a second Host given the first one's is that Host after a restart. */
  state?: string
  /** Runs before a file of the workspace is looked up, with the lookup's signal. */
  locating?: (signal: AbortSignal | undefined) => Promise<void>
  /** Runs as the plugin starts listening to an event, with the event's name and the listener. */
  listening?: (name: string, listener: (...args: never[]) => unknown) => void
} = {}) {
  const state = options.state ?? await scratch()
  const workspace = options.workspace ?? await scratch()
  const registryFile = join(state, 'sites.json')
  if (options.registry !== undefined) await writeFile(registryFile, `${JSON.stringify(options.registry)}\n`)
  const fs = localFs()
  const listeners = new Map<string, (...args: never[]) => unknown>()
  // Waterfall listeners of one event run in registration order, each delegating through `next`, as Cordis runs them.
  const chains = new Map<string, Array<(...args: never[]) => unknown>>()
  type Waterfall = (arg: unknown, next: () => Promise<unknown>) => Promise<unknown>
  const waterfall = (chain: ReadonlyArray<(...args: never[]) => unknown>) => (arg: unknown, next: () => Promise<unknown>) =>
    chain.reduceRight<() => Promise<unknown>>((rest, listener) => () => (listener as Waterfall)(arg, rest), next)()
  const routes = new Map<string, { fetch: (request: Request) => Promise<Response> }>()
  let host: WebHostRoute | undefined
  const services = options.services ?? {}
  const tools = new Map<string, ToolDefinition>()
  const restores: Array<{ folder: string; written: Array<[string, boolean]>; removed: Array<[string, boolean]> }> = []
  const provided = new Map<string, unknown>()
  const emitted: unknown[][] = []
  const lookups: string[] = []
  const ctx = {
    effect: (start: () => unknown) => {
      const dispose = start()
      if (typeof dispose === 'function') disposers.push(dispose as () => unknown)
    },
    on: (name: string, listener: (...args: never[]) => unknown) => {
      options.listening?.(name, listener)
      if (name !== 'tools/pre-execute') {
        listeners.set(name, listener)
        return () => { listeners.delete(name) }
      }
      const chain = [...chains.get(name) ?? [], listener]
      chains.set(name, chain)
      listeners.set(name, waterfall(chain))
      return () => {
        const rest = (chains.get(name) ?? []).filter(other => other !== listener)
        chains.set(name, rest)
        if (rest.length === 0) listeners.delete(name)
        else listeners.set(name, waterfall(rest))
      }
    },
    provide: (name: string, value: unknown) => { provided.set(name, value) },
    emit: (name: string, ...args: unknown[]) => { emitted.push([name, ...args]) },
    serial: async (name: string, ...args: unknown[]) => {
      const listener = listeners.get(name) ?? services[name]
      return await (listener as ((...args: unknown[]) => unknown) | undefined)?.(...args)
    },
    logger: { debug: () => {}, info: () => {}, warn: () => {} },
    get: (name: string) => services[name],
    // Every injected service is ready at once; the tool registry keeps what the plugin registers.
    inject: (_names: string[], start: (scope: unknown) => void) => {
      start({
        ...ctx,
        tools: { register: (tool: ToolDefinition) => { tools.set(tool.name, tool); return () => { tools.delete(tool.name) } } },
        approval: {},
      })
    },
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
    // The stub reads only the conversation's own workspace; an absolute path names nothing outside it.
    workspaceFiles: {
      workspacePath: (sessionId: string, path: string) => {
        if (sessionId !== SESSION) throw Object.assign(new Error('no such conversation'), { code: 'session/not-found' })
        return Promise.resolve(path.startsWith(`${workspace}/`) ? path.slice(workspace.length + 1) : undefined)
      },
      locateFile: async (sessionId: string, path: string, signal?: AbortSignal) => {
        await options.locating?.(signal)
        if (sessionId !== SESSION) throw Object.assign(new Error('no such conversation'), { code: 'session/not-found' })
        if (path.startsWith('/') && !path.startsWith(`${workspace}/`)) return undefined
        lookups.push(path)
        const absolute = path.startsWith('/') ? path : join(workspace, path)
        const info = await fs.infoOf(absolute)
        return info === undefined ? undefined : { target: fs.targetOf(absolute), info }
      },
      restoreFiles: async (
        _sessionId: string, folder: string, written: Array<{ place: string; bytes: Uint8Array; reported: boolean }>,
        removed: Array<{ place: string; reported: boolean }>,
      ) => {
        restores.push({
          folder, written: written.map(file => [file.place, file.reported]), removed: removed.map(file => [file.place, file.reported]),
        })
        for (const file of written) {
          await mkdir(dirname(join(workspace, folder, file.place)), { recursive: true })
          await writeFile(join(workspace, folder, file.place), file.bytes)
        }
        for (const file of removed) await rm(join(workspace, folder, file.place), { force: true })
      },
    },
    fs: fs.service,
  }
  // The schema fills every setting the spec leaves out.
  const config = Config({
    origin: 'http://{name}.preview.test', registryFile, publishDir: join(state, 'published'), ...options.config,
  } as Partial<ConfigValue> as ConfigValue)
  await apply(ctx as unknown as Context, config)
  return {
    workspace, state, listeners, chains, routes, registryFile, tools, restores, provided, emitted, lookups, reads: fs.reads,
    host: () => host as WebHostRoute,
  }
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

/** Run a tool the plugin registered, for a conversation of `owner` whose working folder is the workspace. */
async function runTool(
  mounted: { tools: Map<string, ToolDefinition>; workspace: string }, name: string, args: unknown, owner: string,
): Promise<unknown> {
  const tool = mounted.tools.get(name)
  if (tool === undefined) throw new Error(`${name} was not registered`)
  const session = { id: SESSION, header: { id: SESSION, cwd: mounted.workspace, owner } } as unknown as Session
  return await tool.execute(args, { agent: { session }, signal: new AbortController().signal } as unknown as ToolRunContext)
}

describe('publish_app', () => {
  it('replaces the published copy of an app the person published with the folder as it is now', async () => {
    const mounted = await mount({ registry: REGISTRY })
    await files(mounted.workspace, { 'site/index.html': '<h1>Second version</h1>', 'site/.env': 'SECRET=1' })

    expect(await runTool(mounted, 'publish_app', { app: 'site' }, 'owner-a')).toMatch(/^The app is updated: visitors see its current version at http:\/\/alpha-live\./)
    const live = join(mounted.state, 'published', 'alpha-live', 'current')
    expect(await readFile(join(live, 'index.html'), 'utf8')).toBe('<h1>Second version</h1>')
    expect(await stat(join(live, '.env')).catch(() => undefined)).toBeUndefined()
  })

  it('refuses a page that holds a secret key, keeps the copy visitors see, and never repeats the key', async () => {
    const mounted = await mount({ registry: REGISTRY })
    await files(mounted.workspace, { 'site/index.html': '<h1>First version</h1>' })
    await runTool(mounted, 'publish_app', { app: 'site' }, 'owner-a')
    const key = ['sk', 'live', 'a1B2'.repeat(6)].join('_')
    await files(mounted.workspace, { 'site/index.html': '<h1>Second version</h1>', 'site/pay.js': `pay("${key}")` })

    const answer = await runTool(mounted, 'publish_app', { app: 'site' }, 'owner-a').then(String, String)
    expect(answer).toContain('pay.js holds a Stripe secret key')
    expect(answer).not.toContain(key)
    expect(await readFile(join(mounted.state, 'published', 'alpha-live', 'current', 'index.html'), 'utf8')).toBe('<h1>First version</h1>')
  })

  it('publishes nothing for an app the person never published', async () => {
    const mounted = await mount({ registry: REGISTRY })
    await files(mounted.workspace, { 'draft/index.html': '<h1>Draft</h1>' })

    expect(await runTool(mounted, 'publish_app', { app: 'draft' }, 'owner-a')).toMatch(/^The app is not published, so nothing changed\./)
    expect(await stat(join(mounted.state, 'published', 'alpha-draft')).catch(() => undefined)).toBeUndefined()
  })

  it('serves published files with ETag 304, HEAD, and Range 206/416 via stat and streaming', async () => {
    const mounted = await mount({ registry: REGISTRY })
    const scriptBody = 'console.log("published")\n'
    await files(mounted.workspace, { 'site/index.html': '<h1>Live</h1>', 'site/app.js': scriptBody })
    await runTool(mounted, 'publish_app', { app: 'site' }, 'owner-a')

    const port = await listen(mounted.host())
    const hostname = 'alpha-live.preview.test'

    const full = await call(port, hostname, '/app.js')
    expect(full.status).toBe(200)
    expect(full.body).toBe(scriptBody)
    expect(full.headers['accept-ranges']).toBe('bytes')
    expect(full.headers['content-length']).toBe(String(Buffer.byteLength(scriptBody)))
    const etag = full.headers.etag as string
    expect(etag).toBeTruthy()

    const notModified = await call(port, hostname, '/app.js', { headers: { 'if-none-match': etag } })
    expect(notModified.status).toBe(304)
    expect(notModified.body).toBe('')
    expect(notModified.headers.etag).toBe(etag)

    const head = await call(port, hostname, '/app.js', { method: 'HEAD' })
    expect(head.status).toBe(200)
    expect(head.body).toBe('')
    expect(head.headers['content-length']).toBe(String(Buffer.byteLength(scriptBody)))
    expect(head.headers.etag).toBe(etag)

    const partial = await call(port, hostname, '/app.js', { headers: { range: 'bytes=0-6' } })
    expect(partial.status).toBe(206)
    expect(partial.body).toBe(scriptBody.slice(0, 7))
    expect(partial.headers['content-length']).toBe('7')
    expect(partial.headers['content-range']).toBe(`bytes 0-6/${String(Buffer.byteLength(scriptBody))}`)

    const invalid = await call(port, hostname, '/app.js', { headers: { range: 'bytes=9999-' } })
    expect(invalid.status).toBe(416)
    expect(invalid.body).toBe('')
    expect(invalid.headers['content-length']).toBe('0')
    expect(invalid.headers['content-range']).toBe(`bytes */${String(Buffer.byteLength(scriptBody))}`)
  })
})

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

describe('a deleted conversation', () => {
  const HEADER = { id: SESSION, owner: 'owner-a' }
  const listener = (host: Awaited<ReturnType<typeof mount>>, name: string) =>
    host.listeners.get(name) as unknown as (...args: unknown[]) => readonly string[] | undefined

  it('names the published apps that keep a conversation, and none for a conversation without one', async () => {
    const host = await mount({ registry: REGISTRY })
    const published = listener(host, 'api-session/published-apps')
    expect(published(HEADER)).toEqual([expect.stringContaining('alpha-live')])
    expect(published({ id: 'session-none' })).toBeUndefined()
  })

  it('hands over the folders of its unpublished sites only, and not one another conversation has a site for', async () => {
    const shared = [registered('session-c', 'charlie', 'shared', 'owner-a', false), registered(SESSION, 'alpha-shared', 'shared', 'owner-a', false)]
    const registry = { ...REGISTRY, sites: [...REGISTRY.sites, ...shared] }
    const host = await mount({ registry })
    expect(listener(host, 'working-directory/erased-folders')(HEADER)).toEqual(['draft'])
  })

  it('forgets its unpublished sites, holds their names, and keeps a published site', async () => {
    const state = await mount({ registry: REGISTRY })
    listener(state, 'session-persistence/erased')(HEADER, [], 'local')
    await vi.waitFor(async () => {
      const stored = JSON.parse(await readFile(state.registryFile, 'utf8')) as { sites: { name: string }[]; released: string[] }
      expect(stored.sites.map(site => site.name).sort()).toEqual(['alpha-live', 'bravo-live'])
      expect(stored.released).toContain('alpha-draft')
    })
    // The published site still keeps the conversation from being deleted.
    expect(listener(state, 'api-session/published-apps')(HEADER)).toEqual([expect.stringContaining('alpha-live')])
  })

  it('gives every site of a moved conversation to the conversation that holds its log under a new id', async () => {
    // The new conversation opened the preview of the folder before this device heard of the move.
    const registry = { ...REGISTRY, sites: [...REGISTRY.sites, registered('session-moved', 'fresh-site', 'site', 'owner-a', false)] }
    const state = await mount({ registry, services: { identityUsers: identity({ id: 'owner-a' }) } })
    listener(state, 'session-persistence/erased')(HEADER, [], 'local', 'session-moved')
    await vi.waitFor(async () => {
      const stored = JSON.parse(await readFile(state.registryFile, 'utf8')) as {
        sites: Array<{ name: string; sessionId: string }>
        released: string[]
      }
      expect(stored.sites.map(site => [site.name, site.sessionId]).sort()).toEqual([
        ['alpha-draft', 'session-moved'], ['alpha-live', 'session-moved'], ['bravo-live', 'session-b'],
      ])
      expect(stored.released).toEqual(['fresh-site'])
    })
    // The new conversation shows its app as published, and keeps the conversation from being deleted.
    expect(injected(state.listeners, PAGE_REQUEST)).toEqual([
      { kind: 'global', name: PUBLISHED_SITES_GLOBAL, value: { 'session-moved': ['site'] } },
    ])
    expect(listener(state, 'api-session/published-apps')({ id: 'session-moved' })).toEqual([expect.stringContaining('alpha-live')])
    expect(listener(state, 'api-session/published-apps')(HEADER)).toBeUndefined()
  })

  it('keeps both published sites of a folder that each conversation published, with their databases', async () => {
    const api = await siteApi()
    const registry = { ...REGISTRY, sites: [...REGISTRY.sites, registered('session-moved', 'moved-live', 'site', 'owner-a', true)] }
    const state = await mount({
      registry, config: { apiUrl: api.url }, services: { identityUsers: identity({ id: 'owner-a' }), credentials: { resolve: async () => ({ value: 'token-a' }) } },
    })
    listener(state, 'session-persistence/erased')(HEADER, [], 'local', 'session-moved')
    await vi.waitFor(async () => {
      const stored = JSON.parse(await readFile(state.registryFile, 'utf8')) as { sites: Array<{ name: string; sessionId: string }> }
      expect(stored.sites.map(site => [site.name, site.sessionId]).sort()).toEqual([
        ['alpha-draft', 'session-moved'], ['alpha-live', SESSION], ['bravo-live', 'session-b'], ['moved-live', 'session-moved'],
      ])
    })
    expect(api.calls.filter(call => call.startsWith('DELETE'))).toEqual([])
  })

  it('has forgotten its unpublished sites once the plugin ended, also while the account directory answers', async () => {
    const api = await siteApi()
    const state = await mount({
      registry: REGISTRY, config: { apiUrl: api.url }, services: { credentials: { resolve: async () => ({ value: 'token-a' }) } },
    })
    listener(state, 'session-persistence/erased')(HEADER, [], 'local')
    for (const dispose of disposers.splice(0).reverse()) await dispose()
    const stored = JSON.parse(await readFile(state.registryFile, 'utf8')) as { sites: Array<{ name: string }> }
    expect(stored.sites.map(site => site.name)).not.toContain('alpha-draft')
  })

  it('keeps a published site the new conversation has for a folder, and forgets the unpublished one moved onto it', async () => {
    const registry = { ...REGISTRY, sites: [...REGISTRY.sites, registered('session-moved', 'moved-live', 'draft', 'owner-a', true)] }
    const state = await mount({ registry, services: { identityUsers: identity({ id: 'owner-a' }) } })
    listener(state, 'session-persistence/erased')(HEADER, [], 'local', 'session-moved')
    await vi.waitFor(async () => {
      const stored = JSON.parse(await readFile(state.registryFile, 'utf8')) as {
        sites: Array<{ name: string; sessionId: string; folder: string }>
        released: string[]
      }
      expect(stored.sites.map(site => [site.name, site.sessionId, site.folder]).sort()).toEqual([
        ['alpha-live', 'session-moved', 'site'], ['bravo-live', 'session-b', 'site'], ['moved-live', 'session-moved', 'draft'],
      ])
      expect(stored.released).toEqual(['alpha-draft'])
    })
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
  readonly headers: Record<string, string | string[] | undefined>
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
        resolve({ status: res.statusCode ?? 0, type, cache, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') })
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

/** Ask a Host for a page's site, as the app does. */
async function open(host: Awaited<ReturnType<typeof mount>>, path: string): Promise<Response> {
  const route = host.routes.get('/api/app-preview') as { fetch: (request: Request) => Promise<Response> }
  return await route.fetch(new Request('http://host/api/app-preview', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId: SESSION, path }),
  }))
}

/** Post a page request to one of a Host's app-preview routes, as the app does. */
async function post(host: Awaited<ReturnType<typeof mount>>, route: string, fields: Record<string, string>): Promise<Response> {
  const found = host.routes.get(route) as { fetch: (request: Request) => Promise<Response> }
  return await found.fetch(new Request(`http://host${route}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId: SESSION, ...fields }),
  }))
}

/**
 * The Aeven API's account directory on a loopback port this spec owns: it holds the files it was sent, answers a
 * publish at `https://desk-live.sites.test/`, keeps the invitations it was sent until one is withdrawn, admits `owner-a`
 * and every invited reader to any site as `owner-a`'s, and records every call.
 */
async function siteApi(): Promise<{ url: string; calls: string[]; held: Set<string>; invited: Array<{ email: string; url: string }> }> {
  const calls: string[] = []
  const held = new Set<string>()
  const invited: Array<{ email: string; url: string }> = []
  const server = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => { chunks.push(chunk) })
    req.on('end', () => {
      const path = req.url ?? ''
      calls.push(`${req.method ?? ''} ${path}`)
      const json = (value: unknown): void => {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify(value))
      }
      if (req.method === 'POST' && path.endsWith('/publish/prepare')) {
        const { files: listed } = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { files: Array<{ hash: string }> }
        json({ missing: listed.map(file => file.hash).filter(hash => !held.has(hash)) })
      } else if (req.method === 'PUT' && path.includes('/publish/files/')) {
        held.add(decodeURIComponent(path.slice(path.lastIndexOf('/') + 1)))
        json({})
      } else if (req.method === 'POST' && path.endsWith('/publish')) {
        json({ url: 'https://desk-live.sites.test/', at: 50 })
      } else if (req.method === 'POST' && path.endsWith('/invites')) {
        invited.push(JSON.parse(Buffer.concat(chunks).toString('utf8')) as { email: string; url: string })
        json({ invites: invited.map(({ email }) => ({ email, member: true })) })
      } else if (req.method === 'DELETE' && path.includes('/invites/')) {
        invited.length = 0
        json({ invites: [] })
      } else if (req.method === 'GET' && path.startsWith('/api/sites/access/')) {
        json({ allowed: true, owner: false, siteOwner: 'owner-a' })
      } else {
        json({})
      }
    })
  })
  servers.push(server)
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve) })
  return { url: `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`, calls, held, invited }
}

/** Ask a Host for the source of a page's folder, as the Files pane's Download source does. */
async function source(host: Awaited<ReturnType<typeof mount>>, path: string, sessionId = SESSION): Promise<Response> {
  const route = host.routes.get('/api/app-preview/source') as { fetch: (request: Request) => Promise<Response> }
  return await route.fetch(new Request('http://host/api/app-preview/source', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId, path }),
  }))
}

describe('a shared app', () => {
  const OWNER: User = { id: 'owner-a' }

  it('puts the app online under a site of its own, the same one each time, and leaves the page\'s own site unpublished', async () => {
    const api = await siteApi()
    const host = await mount({
      config: { apiUrl: api.url },
      services: { identityUsers: identity(OWNER), credentials: { resolve: async () => ({ value: 'token-a' }) } },
    })
    await files(host.workspace, { 'site/index.html': '<h1>App</h1>', 'site/app.js': 'go()' })
    const apps = host.provided.get('appProjects') as AppProjects
    const signal = new AbortController().signal

    await expect(apps.shareSite(SESSION as never, 'site/index.html', 'owner-a', signal)).resolves.toEqual({ url: 'https://desk-live.sites.test/' })
    await expect(apps.shareSite(SESSION as never, `${host.workspace}/site/index.html`, 'owner-a', signal)).resolves.toEqual({ url: 'https://desk-live.sites.test/' })

    const claims = api.calls.filter(call => /^PUT \/api\/sites\/[0-9a-f]{32}$/.test(call))
    expect(claims).toHaveLength(2)
    expect(claims[1]).toBe(claims[0])
    expect(api.calls).toContain(`POST ${claims[0]?.slice(4) ?? ''}/publish`)
    expect(apps.published(SESSION as never, ['site/index.html'])).toBe(false)
  })

  it('sends nothing of an app that holds a secret key, whether it is shared or published', async () => {
    const api = await siteApi()
    const host = await mount({
      config: { apiUrl: api.url },
      services: { identityUsers: identity(OWNER), credentials: { resolve: async () => ({ value: 'token-a' }) } },
    })
    await files(host.workspace, { 'site/index.html': '<h1>App</h1>', 'site/pay.js': `pay("${['sk', 'live', 'a1B2'.repeat(6)].join('_')}")` })
    const apps = host.provided.get('appProjects') as AppProjects

    await expect(apps.shareSite(SESSION as never, 'site/index.html', 'owner-a', new AbortController().signal)).resolves.toEqual({ refused: 'holds-credential' })
    await open(host, 'site/index.html')
    const refused = await post(host, '/api/app-preview/publish', { path: 'site/index.html' })
    expect(refused.status).toBe(422)
    expect(await refused.json()).toMatchObject({ error: 'holds-credential' })
    expect(api.held.size).toBe(0)
    expect(api.calls.some(call => call.endsWith('/publish'))).toBe(false)
  })

  it('answers not-found for a page the workspace does not hold, and asks the directory nothing', async () => {
    const api = await siteApi()
    const host = await mount({
      config: { apiUrl: api.url },
      services: { identityUsers: identity(OWNER), credentials: { resolve: async () => ({ value: 'token-a' }) } },
    })
    const apps = host.provided.get('appProjects') as AppProjects

    await expect(apps.shareSite(SESSION as never, 'gone/index.html', 'owner-a', new AbortController().signal)).resolves.toEqual({ refused: 'not-found' })
    expect(api.calls).toEqual([])
  })
})

describe('download source', () => {
  it("zips an app's folder under its name, leaving out dot files, node_modules and the build", async () => {
    const host = await mount({ config: { serveBuilds: true }, services: { identityUsers: identity({ id: 'owner-a' }) } })
    await files(host.workspace, {
      ...PROJECT,
      'app/src/main.tsx': 'export const answer = 42\n',
      'app/.env': 'VITE_KEY=secret\n',
      'app/.git/HEAD': 'ref: refs/heads/main\n',
      'app/node_modules/vite/index.js': 'module.exports = {}\n',
    })

    const response = await source(host, 'app/index.html')

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/zip')
    expect(response.headers.get('content-disposition')).toContain('filename="app.zip"')
    const zipped = unzipSync(new Uint8Array(await response.arrayBuffer()))
    expect(Object.keys(zipped).sort()).toEqual(['app/index.html', 'app/package.json', 'app/pnpm-lock.yaml', 'app/src/main.tsx'])
    expect(new TextDecoder().decode(zipped['app/src/main.tsx'])).toBe('export const answer = 42\n')
  })

  it('refuses a folder past the publish limits, and the folder of another conversation', async () => {
    const host = await mount({ config: { maxPublishFiles: 2 }, services: { identityUsers: identity({ id: 'owner-a' }) } })
    await files(host.workspace, { 'site/index.html': 'a', 'site/a.js': 'b', 'site/b.js': 'c' })

    expect((await source(host, 'site/index.html')).status).toBe(413)
    expect((await source(host, 'site/index.html', 'session-other')).status).toBe(404)
  })
})

/** Ask a Host about the earlier versions of a page's folder, as the Earlier versions dialog does. */
async function versionsCall(
  host: Awaited<ReturnType<typeof mount>>, route: '' | '/changes' | '/restore', path: string, fields: Record<string, string> = {},
): Promise<Response> {
  const handler = host.routes.get(`/api/app-preview/versions${route}`) as { fetch: (request: Request) => Promise<Response> }
  return await handler.fetch(new Request(`http://host/api/app-preview/versions${route}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ sessionId: SESSION, path, ...fields }),
  }))
}

/** The earlier versions a Host lists for a page's folder. */
async function versionsOf(host: Awaited<ReturnType<typeof mount>>, path: string): Promise<Array<{ version: string; by: string }>> {
  return (await (await versionsCall(host, '', path)).json() as { entries: Array<{ version: string; by: string }> }).entries
}

/** Begin a turn of the conversation as the agent loop does: its first step, then its first tool call, which runs `tool`. */
async function turn(host: Awaited<ReturnType<typeof mount>>, number: number, tool: () => void = () => {}): Promise<void> {
  const session = { id: SESSION, header: { id: SESSION, cwd: host.workspace, owner: 'owner-a' } }
  const signal = new AbortController().signal
  const preStep = host.listeners.get('agent/pre-step') as unknown as (payload: unknown, next: () => Promise<unknown>) => Promise<unknown>
  const preExecute = host.listeners.get('tools/pre-execute') as unknown as (exec: unknown, next: () => Promise<unknown>) => Promise<unknown>
  await preStep({ agent: { session }, turn: number, step: 1, signal, messages: [] }, () => Promise.resolve({ kind: 'continue' }))
  await preExecute({ agent: { session }, signal }, () => {
    tool()
    return Promise.resolve({ kind: 'allow' })
  })
}

describe('earlier versions', () => {
  it("keeps a site as each turn finds it before the turn's first tool runs, and lists the versions other than the site now", async () => {
    const host = await mount({ config: { versionsDir: await scratch() }, services: { identityUsers: identity({ id: 'owner-a' }) } })
    await files(host.workspace, { 'site/index.html': '<h1>One</h1>' })
    expect(await versionsOf(host, 'site/index.html')).toEqual([])

    await turn(host, 1, () => { writeFileSync(join(host.workspace, 'site/index.html'), '<h1>Two, longer</h1>') })
    await turn(host, 2)

    const listed = await versionsOf(host, 'site/index.html')
    expect(listed).toMatchObject([{ by: 'agent' }])
    const changes = await versionsCall(host, '/changes', 'site/index.html', { version: listed[0]!.version })
    expect(await changes.json()).toEqual({ files: [{ place: 'index.html', before: '<h1>One</h1>', now: '<h1>Two, longer</h1>' }] })
  })

  it('puts the site back as a version holds it, and keeps the site as the restore found it', async () => {
    const host = await mount({ config: { versionsDir: await scratch() }, services: { identityUsers: identity({ id: 'owner-a' }) } })
    await files(host.workspace, { 'site/index.html': '<h1>One</h1>', 'site/old.js': 'a' })
    await versionsOf(host, 'site/index.html')
    await turn(host, 1, () => {
      writeFileSync(join(host.workspace, 'site/index.html'), '<h1>Two, longer</h1>')
      rmSync(join(host.workspace, 'site/old.js'))
      writeFileSync(join(host.workspace, 'site/new.js'), 'bb')
    })
    const [kept] = await versionsOf(host, 'site/index.html')

    expect((await versionsCall(host, '/restore', 'site/index.html', { version: kept!.version })).status).toBe(200)

    expect(await readFile(join(host.workspace, 'site/index.html'), 'utf8')).toBe('<h1>One</h1>')
    expect(await readFile(join(host.workspace, 'site/old.js'), 'utf8')).toBe('a')
    expect(await stat(join(host.workspace, 'site/new.js')).catch(() => undefined)).toBeUndefined()
    expect(host.restores).toEqual([{ folder: 'site', written: [['index.html', true], ['old.js', true]], removed: [['new.js', true]] }])
    expect(await versionsOf(host, 'site/index.html')).toMatchObject([{ by: 'editor' }])
  })

  it("keeps a served app's build with its source, comparing and reporting only the source", async () => {
    const host = await mount({ config: { serveBuilds: true, versionsDir: await scratch() }, services: { identityUsers: identity({ id: 'owner-a' }) } })
    await files(host.workspace, { ...PROJECT, 'app/src/main.tsx': 'export const answer = 42\n' })
    await versionsOf(host, 'app/index.html')
    await turn(host, 1, () => {
      writeFileSync(join(host.workspace, 'app/src/main.tsx'), 'export const answer = 4242\n')
      writeFileSync(join(host.workspace, 'app/dist/assets/app.js'), 'console.log("rebuilt")\n')
    })
    const [kept] = await versionsOf(host, 'app/index.html')

    const changes = await versionsCall(host, '/changes', 'app/index.html', { version: kept!.version })
    expect(await changes.json()).toEqual({ files: [{ place: 'src/main.tsx', before: 'export const answer = 42\n', now: 'export const answer = 4242\n' }] })
    expect((await versionsCall(host, '/restore', 'app/index.html', { version: kept!.version })).status).toBe(200)
    expect(host.restores[0]?.written.sort()).toEqual([['dist/assets/app.js', false], ['src/main.tsx', true]])
    expect(await readFile(join(host.workspace, 'app/dist/assets/app.js'), 'utf8')).toBe('console.log("built")\n')
  })

  it('puts back the source of a version a computer kept, and leaves the build this Host serves', async () => {
    const versionsDir = await scratch()
    const registry = { format: 2, sites: [registered(SESSION, 'app-site', 'app', 'owner-a', false)] }
    const identityUsers = identity({ id: 'owner-a' })
    // The computer keeps the app's source alone, since its dev server shows it without a build.
    const computer = await mount({ config: { versionsDir }, services: { identityUsers }, registry })
    await files(computer.workspace, { 'app/package.json': PROJECT['app/package.json'], 'app/index.html': 'first' })
    await turn(computer, 1)
    const cloud = await mount({ config: { serveBuilds: true, versionsDir }, services: { identityUsers }, registry })
    await files(cloud.workspace, { ...PROJECT, 'app/index.html': 'second, longer' })

    const [kept] = await versionsOf(cloud, 'app/index.html')
    expect((await versionsCall(cloud, '/restore', 'app/index.html', { version: kept!.version })).status).toBe(200)

    expect(await readFile(join(cloud.workspace, 'app/index.html'), 'utf8')).toBe('first')
    expect(await readFile(join(cloud.workspace, 'app/dist/index.html'), 'utf8')).toBe(PROJECT['app/dist/index.html'])
  })

  it('lists no earlier version whose source is the source now, whichever build it was kept with', async () => {
    const versionsDir = await scratch()
    const host = await mount({
      config: { serveBuilds: true, versionsDir }, services: { identityUsers: identity({ id: 'owner-a' }) },
      registry: { format: 2, sites: [registered(SESSION, 'app-site', 'app', 'owner-a', false)] },
    })
    await files(host.workspace, PROJECT)
    await turn(host, 1, () => { writeFileSync(join(host.workspace, 'app/dist/assets/app.js'), 'console.log("built again")\n') })
    expect(await versionsOf(host, 'app/index.html')).toEqual([])
  })

  it('keeps no version on a Host without a versions folder', async () => {
    const host = await mount({ services: { identityUsers: identity({ id: 'owner-a' }) } })
    await files(host.workspace, { 'site/index.html': '<h1>One</h1>' })

    expect(await (await versionsCall(host, '', 'site/index.html')).json()).toEqual({ available: false, entries: [] })
    // The gates of publish_app and phone_app wait on tool calls; none keeps versions.
    expect(host.chains.get('tools/pre-execute')).toHaveLength(2)
  })
})

describe('an app on its dev server', () => {
  const mountWith = async (contents: Record<string, string>, services: Record<string, unknown> = {}, config: Partial<ConfigValue> = {}) => {
    const ran: string[][] = []
    const ended = Promise.resolve({ exitCode: 1, signal: null })
    const host = await mount({
      config: { devServers: true, ...config },
      services: {
        identityUsers: identity({ id: 'owner-a' }),
        subprocess: {
          resolveExecutable: (command: string) => Promise.resolve(command),
          spawn: (spec: SubprocessSpawnSpec) => {
            ran.push([...spec.argv].slice(0, 3))
            return { done: ended, collected: {}, terminate: () => {}, waitForExit: () => ended } as unknown as SubprocessHandle
          },
        },
        ...services,
      },
    })
    await files(host.workspace, contents)
    return { host, ran }
  }
  const packages = { 'app/node_modules/vite/package.json': '{}' }
  /** Write files into a mounted workspace as an hour older than now, so whatever is written next is newer. */
  const earlier = async (workspace: string, contents: Record<string, string>): Promise<void> => {
    await files(workspace, contents)
    const at = new Date(Date.now() - 3_600_000)
    for (const path of Object.keys(contents)) await utimes(join(workspace, path), at, at)
  }
  /** An app whose build is newer than its source, read as its owner. */
  const built = async (config: Partial<ConfigValue> = {}) => {
    const { 'app/dist/index.html': page, 'app/dist/assets/app.js': asset, ...source } = PROJECT
    const mounted = await mountWith({}, {}, config)
    await earlier(mounted.host.workspace, { ...source, ...packages })
    await files(mounted.host.workspace, { 'app/dist/index.html': page, 'app/dist/assets/app.js': asset })
    return mounted
  }

  it('shows a build newer than the source without starting the dev server', async () => {
    const { host, ran } = await built()
    const opened = await (await open(host, 'app/index.html')).json() as AppPreviewOpened
    // The pane treats the page as the dev server's: the page itself loads again once its source changes.
    expect([opened.app, opened.builds]).toEqual([true, undefined])
    const port = await listen(host.host())
    const hostname = new URL(opened.origin).hostname
    const exchanged = await call(port, hostname, GRANT_PATH, { method: 'POST', body: JSON.stringify({ grant: opened.grant }) })
    const { credential } = JSON.parse(exchanged.body) as { credential: string }
    const headers = (dest: string): Record<string, string> => ({ [CREDENTIAL_HEADER]: credential, 'sec-fetch-dest': dest })
    const page = await call(port, hostname, '/prices', { headers: headers('iframe') })
    expect([page.status, page.body.includes('built page'), page.body.includes('/__aeven/follow?build=')]).toEqual([200, true, true])
    expect((await call(port, hostname, '/', { headers: { ...headers('iframe'), 'if-none-match': page.headers.etag as string } })).status).toBe(304)
    expect((await call(port, hostname, '/assets/app.js', { headers: headers('script') })).body).toBe('console.log("built")\n')
    expect((await call(port, hostname, '/assets/none.js', { headers: headers('script') })).status).toBe(404)
    expect(ran).toEqual([])
  })

  it('starts the dev server for a build older than an edit, and where builds are not compared', async () => {
    const edited = await built()
    await files(edited.host.workspace, { 'app/index.html': 'edited after the build' })
    await utimes(join(edited.host.workspace, 'app/index.html'), new Date(Date.now() + 5_000), new Date(Date.now() + 5_000))
    await open(edited.host, 'app/index.html')
    const off = await built({ currentBuildFiles: 0 })
    await open(off.host, 'app/index.html')
    await vi.waitFor(() => { expect([edited.ran.length, off.ran.length]).toEqual([1, 1]) })
  })

  it('starts the dev server as the app opens, before its page is asked for', async () => {
    const { host, ran } = await mountWith({ 'app/package.json': PROJECT['app/package.json'], 'app/pnpm-lock.yaml': '', 'app/index.html': 'page', ...packages })
    expect((await open(host, 'app/index.html')).status).toBe(200)
    await vi.waitFor(() => { expect(ran).toEqual([['pnpm', 'run', 'dev']]) })
  })

  it('starts the dev server of an app whose conversation opens, and none for a page the workspace lacks', async () => {
    const { host, ran } = await mountWith({ 'app/package.json': PROJECT['app/package.json'], 'app/pnpm-lock.yaml': '', 'app/index.html': 'page', ...packages })
    expect((await post(host, '/api/app-preview/ahead', { path: 'other/index.html' })).status).toBe(404)
    expect(ran).toEqual([])
    expect((await post(host, '/api/app-preview/ahead', { path: 'app/index.html' })).status).toBe(200)
    await vi.waitFor(() => { expect(ran).toEqual([['pnpm', 'run', 'dev']]) })
  })

  it("starts a phone app's dev server while its device starts", async () => {
    let refuse = (_error: Error): void => {}
    const devices = { open: () => new Promise((_resolve, reject) => { refuse = reject }), snapshot: () => ({ devices: [] }) }
    const manifest = { scripts: { dev: 'expo start' }, dependencies: { expo: '1', 'react-native-web': '1' } }
    const { host, ran } = await mountWith({ 'app/package.json': JSON.stringify(manifest), ...packages }, { devices })
    const opening = post(host, '/api/app-preview/device', { path: 'app/index.html', hostId: 'mac', deviceId: 'phone', platform: 'ios' })
    await vi.waitFor(() => { expect(ran).toEqual([['npm', 'run', 'dev']]) })
    refuse(new Error('no such device'))
    expect((await opening).status).toBe(409)
  })

  it('starts none for the Publish dialog, which shows no page', async () => {
    const { host, ran } = await mountWith({ ...PROJECT, ...packages })
    expect((await post(host, '/api/app-preview/routes', { path: 'app/index.html' })).status).toBe(200)
    expect(ran).toEqual([])
  })

  it('looks for what makes the folder an app once per opening', async () => {
    const { host } = await mountWith({ 'app/package.json': PROJECT['app/package.json'], ...packages })
    expect((await open(host, 'app/index.html')).status).toBe(200)
    expect(host.lookups.filter(path => path === 'app/package.json')).toHaveLength(1)
    expect(host.lookups.filter(path => path === 'app/node_modules')).toHaveLength(1)
  })
})

describe('an app made on another device', () => {
  const OWNER: User = { id: 'owner-a' }
  /** A subprocess service whose installs write `node_modules`, and whose builds write the page as its source is. */
  const processes = (workspace: () => string, installs = true) => {
    const ran: string[] = []
    const run = async (argv: readonly string[]): Promise<{ exitCode: number; signal: null }> => {
      const step = argv.includes('install') ? 'install' : 'build'
      ran.push(step)
      const app = join(workspace(), 'app')
      if (step === 'install') {
        if (!installs) return { exitCode: 1, signal: null }
        await files(app, { 'node_modules/vite/package.json': '{}' })
      } else {
        if (await stat(join(app, 'node_modules')).catch(() => undefined) === undefined) return { exitCode: 127, signal: null }
        await files(app, { 'dist/index.html': `built from ${await readFile(join(app, 'index.html'), 'utf8')}` })
      }
      return { exitCode: 0, signal: null }
    }
    return {
      ran,
      service: {
        resolveExecutable: (command: string) => Promise.resolve(command),
        spawn: (spec: SubprocessSpawnSpec) => {
          const done = run(spec.argv)
          return { done, collected: {}, terminate: () => {}, waitForExit: () => done } as unknown as SubprocessHandle
        },
      },
    }
  }
  const computer = async (installs = true) => {
    let workspace = ''
    const { ran, service } = processes(() => workspace, installs)
    const host = await mount({ config: { devServers: true }, services: { identityUsers: identity(OWNER), subprocess: service } })
    workspace = host.workspace
    // File sync brings the app's source and its last build, and leaves its packages out.
    await files(host.workspace, { ...PROJECT, 'app/index.html': 'the edited page' })
    return { host, ran }
  }

  it('installs its packages before it is built for a publish, which then puts the source as it is now online', async () => {
    const { host, ran } = await computer()
    expect((await post(host, '/api/app-preview/publish', { path: 'app/index.html' })).status).toBe(200)
    expect(ran).toEqual(['install', 'build'])
    const { sites } = JSON.parse(await readFile(host.registryFile, 'utf8')) as { sites: Array<{ name: string }> }
    expect(await readFile(join(host.state, 'published', sites[0]!.name, 'current/index.html'), 'utf8')).toBe('built from the edited page')
  })

  it('shows its last build while its packages are installed, then says so and runs its dev server', async () => {
    const { host, ran } = await computer()
    const opened = await (await open(host, 'app/index.html')).json() as AppPreviewOpened
    expect(opened.builds).toContain('dist/index.html')
    await vi.waitFor(() => { expect(host.emitted.some(([name]) => name === 'app-preview/published')).toBe(true) })
    expect(ran).toEqual(['install'])
    expect((await (await open(host, 'app/index.html')).json() as AppPreviewOpened).builds).toBeUndefined()
  })

  it('keeps showing its last build when the packages cannot be installed, and tries again only once the app changes', async () => {
    const { host, ran } = await computer(false)
    expect((await (await open(host, 'app/index.html')).json() as AppPreviewOpened).builds).toBeDefined()
    await vi.waitFor(() => { expect(ran).toEqual(['install']) })
    // Two more openings: the first waits out the install that failed, the second finds nothing changed.
    await open(host, 'app/index.html')
    expect((await (await open(host, 'app/index.html')).json() as AppPreviewOpened).builds).toBeDefined()
    expect(ran).toEqual(['install'])
  })

  it('leaves conflict copies out of what is published and downloaded', async () => {
    const host = await mount({ services: { identityUsers: identity(OWNER) } })
    await files(host.workspace, { 'site/index.html': 'kept', 'site/index.sync-conflict-20261219-101112-ABCDEFG.html': 'other' })
    expect((await post(host, '/api/app-preview/publish', { path: 'site/index.html' })).status).toBe(200)
    const { sites } = JSON.parse(await readFile(host.registryFile, 'utf8')) as { sites: Array<{ name: string }> }
    expect(await readdir(join(host.state, 'published', sites[0]!.name, 'current'))).toEqual(['index.html'])
    const zipped = unzipSync(new Uint8Array(await (await source(host, 'site/index.html')).arrayBuffer()))
    expect(Object.keys(zipped)).toEqual(['site/index.html'])
  })
})

describe('served builds', () => {
  it("opens a Vite project's page as an app, naming the pages a build writes", async () => {
    const host = await mount({ config: { serveBuilds: true }, services: { identityUsers: identity({ id: 'owner-a' }) } })
    await files(host.workspace, PROJECT)
    const response = await open(host, 'app/index.html')
    expect(response.status).toBe(200)
    const opened = await response.json() as AppPreviewOpened
    expect(opened.app).toBe(true)
    expect(opened.builds).toEqual(['dist/index.html', 'dist/client/index.html', '.output/public/index.html', 'build/index.html'])
  })

  it('opens a page named by its absolute path as the site of its folder in the workspace', async () => {
    const host = await mount({ services: { identityUsers: identity({ id: 'owner-a' }) } })
    await files(host.workspace, PROJECT)
    const relative = await (await open(host, 'app/index.html')).json() as AppPreviewOpened
    const absolute = await open(host, join(host.workspace, 'app/index.html'))
    expect(absolute.status).toBe(200)
    expect((await absolute.json() as AppPreviewOpened).name).toBe(relative.name)
  })

  it('opens the published site of a folder that was published by its absolute path, and the app\'s card agrees', async () => {
    const registry = { format: 2, sites: [] as unknown[] }
    const host = await mount({ services: { identityUsers: identity({ id: 'owner-a' }) } })
    await files(host.workspace, { 'shop/index.html': '<h1>Shop</h1>', 'other/shop/index.html': '<h1>Another shop</h1>' })
    const folder = join(host.workspace, 'shop')
    registry.sites = [
      registered(SESSION, 'shop-live', folder.replace(/^\//u, ''), 'owner-a', true),
      registered(SESSION, 'shop-draft', 'shop', 'owner-a', false),
    ]
    const again = await mount({ workspace: host.workspace, registry, services: { identityUsers: identity({ id: 'owner-a' }) } })
    const apps = again.provided.get('appProjects') as AppProjects
    for (const path of ['shop/index.html', join(folder, 'index.html')]) {
      const opened = await (await open(again, path)).json() as AppPreviewOpened
      expect([opened.name, opened.published !== undefined]).toEqual(['shop-live', true])
      expect(apps.published(SESSION as never, [path])).toBe(true)
    }
    // A folder of the same name elsewhere in the workspace is another app.
    expect((await (await open(again, 'other/shop/index.html')).json() as AppPreviewOpened).name).not.toBe('shop-live')
  })

  it('opens a project build page (dist/index.html) as the same site and published state as the project root', async () => {
    const host = await mount({ config: { serveBuilds: true }, services: { identityUsers: identity({ id: 'owner-a' }) } })
    await files(host.workspace, PROJECT)
    const rootSite = await (await open(host, 'app/index.html')).json() as AppPreviewOpened
    const buildResponse = await open(host, 'app/dist/index.html')
    expect(buildResponse.status).toBe(200)
    const buildSite = await buildResponse.json() as AppPreviewOpened
    expect(buildSite.name).toBe(rootSite.name)
    expect(buildSite.app).toBe(true)
  })

  it('knows the built page of a phone app as the app, so its picture stands in the phone', async () => {
    const host = await mount({ config: { serveBuilds: true }, services: { identityUsers: identity({ id: 'owner-a' }) } })
    const manifest = JSON.stringify({ scripts: { dev: 'expo start' }, dependencies: { expo: '~58.1.4', 'react-native-web': '~0.21.4' } })
    await files(host.workspace, { 'tap/package.json': manifest, 'tap/dist/index.html': '<h1>0</h1>', 'plain/dist/index.html': '<h1>1</h1>' })
    const apps = host.provided.get('appProjects') as AppProjects
    const app = await apps.projectAt(join(host.workspace, 'tap/dist/index.html'))
    expect(app?.phone).toBeDefined()
    expect(app).toEqual(await apps.projectAt(join(host.workspace, 'tap/index.html')))
    expect(await apps.projectAt(join(host.workspace, 'plain/dist/index.html'))).toBeUndefined()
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

  it('sends a page request that states a credential the Host no longer holds to the entry document, however it is marked', async () => {
    const host = await mount({ config: { serveBuilds: true }, services: { identityUsers: identity({ id: 'owner-a' }) } })
    await files(host.workspace, PROJECT)
    const opened = await (await open(host, 'app/index.html')).json() as AppPreviewOpened
    const port = await listen(host.host())
    const hostname = `${opened.name}${opened.hostSuffix}`
    // A credential from before the Host restarted, forwarded by the service worker as a plain same-origin fetch.
    const forwarded = { [CREDENTIAL_HEADER]: 'held-before-a-restart', 'sec-fetch-dest': 'empty' }

    for (const path of ['/', '/index.html', '/settings/profile']) {
      const page = await call(port, hostname, path, { headers: forwarded })
      expect(page.status).toBe(404)
      expect(page.type).toContain('text/html')
      expect(page.body).toBe(entryDocument())
    }
    const asset = await call(port, hostname, '/assets/app.js', { headers: forwarded })
    expect(asset.status).toBe(404)
    expect(asset.body).toBe('not found')
  })

  it('answers a page load that states a grant with the page and the credential it bought, once, and leaves the grant of a redirected load unspent', async () => {
    const host = await mount({ services: { identityUsers: identity({ id: 'owner-a' }) } })
    await files(host.workspace, {
      'site/index.html': '<!doctype html><title>home</title>home page', 'site/app.js': 'console.log(1)\n',
      'site/docs/index.html': '<!doctype html><title>docs</title>',
    })
    const opened = await (await open(host, 'site/index.html')).json() as AppPreviewOpened
    const port = await listen(host.host())
    const hostname = `${opened.name}${opened.hostSuffix}`
    const load = { [GRANT_HEADER]: opened.grant, [NAVIGATION_HEADER]: '1' }

    const redirected = await call(port, hostname, '/docs', { headers: load })
    expect(redirected.status).toBe(302)
    const page = await call(port, hostname, '/', { headers: load })
    expect(page.status).toBe(200)
    expect(page.body).toContain('home page')
    const credential = page.headers[CREDENTIAL_HEADER] as string
    expect(credential).toEqual(expect.any(String))
    expect((await call(port, hostname, '/app.js', { headers: { [CREDENTIAL_HEADER]: credential } })).status).toBe(200)

    const again = await call(port, hostname, '/', { headers: load })
    expect(again.status).toBe(404)
    expect(again.body).toBe(entryDocument())
    expect(again.headers[CREDENTIAL_HEADER]).toBeUndefined()
    // The credential the redirected answer named opens nothing.
    const named = redirected.headers[CREDENTIAL_HEADER] as string
    expect((await call(port, hostname, '/app.js', { headers: { [CREDENTIAL_HEADER]: named } })).status).toBe(404)
  })

  it('lets a reader in after a restart with the credential issued before it, where the Host is given a file to keep credentials in', async () => {
    const state = await scratch()
    const workspace = await scratch()
    const site = { 'site/index.html': '<!doctype html><title>home</title>home page' }
    const enter = async (kept: boolean): Promise<{ before: number; after: number; file: string | undefined }> => {
      const folder = join(state, kept ? 'kept' : 'memory')
      const credentialsFile = kept ? join(folder, 'credentials.json') : undefined
      const config = credentialsFile === undefined ? {} : { credentialsFile }
      const started = disposers.length
      const first = await mount({ config, state: folder, workspace, services: { identityUsers: identity({ id: 'owner-a' }) } })
      await files(workspace, site)
      const opened = await (await open(first, 'site/index.html')).json() as AppPreviewOpened
      const hostname = `${opened.name}${opened.hostSuffix}`
      const load = { [GRANT_HEADER]: opened.grant, [NAVIGATION_HEADER]: '1' }
      const credential = (await call(await listen(first.host()), hostname, '/', { headers: load })).headers[CREDENTIAL_HEADER] as string
      const stated = { [CREDENTIAL_HEADER]: credential, [NAVIGATION_HEADER]: '1' }
      const before = (await call(await listen(first.host()), hostname, '/', { headers: stated })).status
      // The Host stops, which waits for the file to hold what it issued.
      for (const dispose of disposers.splice(started).reverse()) await dispose()
      const second = await mount({ config, state: folder, workspace, services: { identityUsers: identity({ id: 'owner-a' }) } })
      const after = (await call(await listen(second.host()), hostname, '/', { headers: stated })).status
      const text = credentialsFile === undefined ? undefined : await readFile(credentialsFile, 'utf8')
      return { before, after, file: text === undefined ? undefined : text.includes(credential) ? 'holds the token' : 'holds no token' }
    }
    expect(await enter(false)).toEqual({ before: 200, after: 404, file: undefined })
    expect(await enter(true)).toEqual({ before: 200, after: 200, file: 'holds no token' })
  })

  it('sends a page request without a credential or a navigation mark to the entry document, and a file request to a plain 404', async () => {
    const host = await mount({ config: { serveBuilds: true }, services: { identityUsers: identity({ id: 'owner-a' }) } })
    await files(host.workspace, PROJECT)
    const opened = await (await open(host, 'app/index.html')).json() as AppPreviewOpened
    const port = await listen(host.host())
    const hostname = `${opened.name}${opened.hostSuffix}`
    // A service worker that holds no credential passes a page load on as a plain same-origin fetch.
    const passed = { 'sec-fetch-dest': 'empty' }

    for (const path of ['/', '/index.html', '/settings/profile']) {
      const page = await call(port, hostname, path, { headers: passed })
      expect(page.status).toBe(404)
      expect(page.type).toContain('text/html')
      expect(page.body).toBe(entryDocument())
    }
    const asset = await call(port, hostname, '/assets/app.js', { headers: passed })
    expect(asset.status).toBe(404)
    expect(asset.body).toBe('not found')
  })

  it("reads and changes a phone app's store listing through the workspace's own file service", async () => {
    const host = await mount({ config: { serveBuilds: true }, services: { identityUsers: identity({ id: 'owner-a' }) } })
    await files(host.workspace, {
      'bites/package.json': JSON.stringify({ scripts: { dev: 'expo start' }, dependencies: { expo: '~58.1.4', 'react-native-web': '~0.21.4' } }),
      'bites/app.json': JSON.stringify({ expo: { name: 'BiteCount', icon: '../other/icon.png' } }),
      'other/icon.png': 'PNG',
    })
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1])
    const listing = async (fields: Record<string, string>): Promise<unknown> => {
      const response = await post(host, '/api/app-preview/phone-listing', { path: 'bites/index.html', ...fields })
      expect(response.status).toBe(200)
      return await response.json()
    }
    // An icon outside the app's folder is none of its own.
    expect(await listing({})).toEqual({ name: 'BiteCount', description: '', screenshots: [], missing: ['icon', 'description', 'screenshots'] })
    expect(host.reads).not.toContain(join(host.workspace, 'other/icon.png'))
    await listing({ name: 'Bites', description: 'Count bites.' })
    await listing({ icon: png.toString('base64') })
    await listing({ addScreenshot: png.toString('base64') })
    expect(await listing({ addScreenshot: png.toString('base64') })).toMatchObject({
      name: 'Bites', description: 'Count bites.', missing: [],
      icon: { path: join(host.workspace, 'bites/assets/icon.png') }, screenshots: [{ file: '1.png' }, { file: '2.png' }],
    })
    expect(await listing({ removeScreenshot: '1.png' })).toMatchObject({ screenshots: [{ file: '2.png' }] })
    // Every change went through the service that keeps an account inside its own workspace.
    const changed = host.restores.map(({ folder, written, removed }) => [folder, ...[...written, ...removed].map(([place]) => place)])
    expect(changed).toEqual([
      ['bites', 'store.config.json'], ['bites', 'assets/icon.png'], ['bites', 'app.json'],
      ['bites', 'store/screenshots/1.png'], ['bites', 'store/screenshots/2.png'], ['bites', 'store/screenshots/1.png'],
    ])
    // Nothing builds here, so the stores' own steps go on elsewhere.
    expect((await post(host, '/api/app-preview/phone-build', { path: 'bites/index.html' })).status).toBe(409)
  })

  it("makes a phone app's Android file in the account's jail and hands it out at an address that ends", async () => {
    const runs: Array<{ argv: string[]; policy: unknown; cwd: string }> = []
    let exit = { exitCode: 0, printed: '' }
    let policy: unknown
    const state = await scratch()
    const config = { serveBuilds: true, phoneFileCommand: ['aeven-build', '--android'], phoneFilesDir: join(state, 'files'), phoneDownloadMs: 400 }
    const host = await mount({
      config,
      services: {
        identityUsers: identity({ id: 'owner-a' }),
        sandbox: { confine: (argv: string[], given: unknown) => { policy = given; return { argv: ['jail', ...argv] } } },
        subprocess: {
          spawn: ({ argv, cwd }: { argv: string[]; cwd: string }) => {
            runs.push({ argv, cwd, policy })
            const made = mkdir(join(cwd, '.cache/android'), { recursive: true }).then(() => writeFile(join(cwd, '.cache/android/app.apk'), 'PK app'))
            return {
              done: made.then(() => ({ exitCode: exit.exitCode })),
              collected: { stdout: { readFrom: () => ({ text: exit.printed }) } },
            }
          },
        },
      },
    })
    await files(host.workspace, {
      'bites/package.json': JSON.stringify({ scripts: { dev: 'expo start' }, dependencies: { expo: '~58.1.4', 'react-native-web': '~0.21.4' } }),
    })
    const build = async (fields: Record<string, unknown> = {}): Promise<[number, { state?: string; url?: string; detail?: string }]> => {
      const response = await post(host, '/api/app-preview/phone-build', { path: 'bites/index.html', target: 'android', ...fields })
      return [response.status, await response.json() as { state?: string }]
    }
    const settled = async (): Promise<Awaited<ReturnType<typeof build>>> =>
      await vi.waitFor(async () => { const told = await build(); expect(told[1].state).not.toBe('building'); return told }, { interval: 5 })

    expect(await build()).toEqual([200, { state: 'none', cloud: true }])
    expect(await build({ start: true })).toEqual([200, { state: 'building', cloud: true }])
    const [, ready] = await settled()
    expect(ready.state).toBe('ready')
    const root = join(host.workspace, 'bites')
    expect(runs).toEqual([{
      argv: ['jail', 'aeven-build', '--android', '.cache/android/app.apk'], cwd: root,
      policy: { mode: 'workspace-write', workspaceRoot: root, sessionId: SESSION, account: 'owner-a' },
    }])

    // A phone that scanned the address is signed in nowhere; any other address of the kind answers nothing.
    const url = new URL(ready.url ?? '')
    const port = await listen(host.host())
    const file = await call(port, url.hostname, url.pathname)
    expect([file.status, file.type, file.body]).toEqual([200, 'application/vnd.android.package-archive', 'PK app'])
    expect((await call(port, url.hostname, url.pathname.replace(/[0-9a-f]{32}/, '0'.repeat(32)))).status).toBe(404)
    await vi.waitFor(async () => { expect((await call(port, url.hostname, url.pathname)).status).toBe(404) }, { interval: 20 })
    expect(await build()).toEqual([200, { state: 'none', cloud: true }])

    exit = { exitCode: 1, printed: `Bundling\nSyntaxError: SyntaxError: ${root}/src/app/index.tsx: Unexpected token\n    at parse` }
    await build({ start: true })
    expect(await settled()).toEqual([200, { state: 'failed', detail: 'SyntaxError: src/app/index.tsx: Unexpected token', cloud: true }])
    // Packages that are not the template's are built on the person's own computer.
    exit = { exitCode: 3, printed: '' }
    await build({ start: true })
    expect((await settled())[0]).toBe(409)
    // Google Play's file is signed with a key that stays on the computer it was made on.
    expect((await build({ target: 'play' }))[0]).toBe(409)
    await expect(mount({ config: { ...config, serveBuilds: false } })).rejects.toThrow('phoneFileCommand needs serveBuilds')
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

  it('admits a browser without service workers by a cookie, on requests of its own pages alone', async () => {
    const host = await mount({ config: { serveBuilds: true }, services: { identityUsers: identity({ id: 'owner-a' }) } })
    await files(host.workspace, PROJECT)
    const opened = await (await open(host, 'app/index.html')).json() as AppPreviewOpened
    const port = await listen(host.host())
    const hostname = `${opened.name}${opened.hostSuffix}`
    const exchanged = await call(port, hostname, GRANT_PATH, { method: 'POST', body: JSON.stringify({ grant: opened.grant, cookie: true }) })
    expect(exchanged.status).toBe(200)
    // The credential is in the cookie alone, where no script reads it.
    expect(exchanged.body).toBe('{}')
    const [set = ''] = exchanged.headers['set-cookie'] ?? []
    expect(set).toMatch(/^aeven-preview=[\w-]+; Path=\/; Max-Age=\d+; HttpOnly; SameSite=Lax/)
    const cookie = `theme=dark; ${set.split(';')[0] ?? ''}`
    const ask = (from: string | undefined, path = '/assets/app.js') =>
      call(port, hostname, path, { headers: { cookie, ...from === undefined ? {} : { 'sec-fetch-site': from } } })

    expect((await ask('same-origin', '/')).body).toContain('<body>built page</body>')
    expect((await ask('same-origin')).status).toBe(200)
    expect((await ask('none')).status).toBe(200)
    expect((await ask('same-site')).status).toBe(404)
    expect((await ask('cross-site')).status).toBe(404)
    expect((await ask(undefined)).status).toBe(404)
  })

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

  it('states a page\'s version beside its ETag, and answers 304 for it, also in the weak form a proxy gives it', async () => {
    const { port, hostname, credential } = await enter(PROJECT)
    const page = { [CREDENTIAL_HEADER]: credential, 'sec-fetch-dest': 'document' }
    const root = await call(port, hostname, '/', { headers: page })
    const tag = root.headers[PAGE_TAG_HEADER] as string
    expect(tag).toBe(root.headers.etag)
    for (const held of [tag, `W/${tag}`]) {
      const unchanged = await call(port, hostname, '/', { headers: { ...page, 'if-none-match': held } })
      expect(unchanged.status).toBe(304)
      expect(unchanged.body).toBe('')
    }
    expect((await call(port, hostname, '/', { headers: { ...page, 'if-none-match': '"other"' } })).status).toBe(200)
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

describe('kept page copies', () => {
  /** A page that loads a script of its folder and, through an import map, a package from `node_modules`. */
  const WATER = {
    'water/index.html': '<!doctype html><html><head><script type="importmap">{"imports":{"three":"./node_modules/three/build/three.module.js"}}</script></head>'
      + '<body>water world<script type="module" src="./src/main.js"></script></body></html>',
    'water/src/main.js': "import * as THREE from 'three'\nconsole.log(THREE)\n",
    'water/styles.css': 'body { margin: 0 }\n',
    'water/node_modules/three/build/three.module.js': "export * from './three.core.js'\n",
    'water/node_modules/three/build/three.core.js': 'export const REVISION = "1"\n',
    'water/node_modules/unused/index.js': 'export default 0\n',
    'water/.shots/one.png': 'not part of the page',
  }
  const OWNER: User = { id: 'owner-a' }

  /**
   * A device that holds the page opens it, which keeps the copy; the copies directory then stands for the folder
   * file sync carries to the account's other devices.
   * @returns the copies directory once the copy's list is written.
   */
  const keptBy = async (
    contents: Record<string, string>, shared: unknown[] = [], registry?: unknown, page = 'water/index.html',
  ): Promise<string> => {
    const copiesDir = await scratch()
    const fileSync = { share: async (folder: unknown) => { shared.push(folder) }, scan: async () => {} }
    const services = { identityUsers: identity(OWNER), fileSync }
    const desktop = await mount({ config: { copiesDir, keepCopies: true }, services, registry })
    await files(desktop.workspace, contents)
    expect((await open(desktop, page)).status).toBe(200)
    await vi.waitFor(async () => {
      expect(await readdir(join(copiesDir, OWNER.id, 'pages'))).toHaveLength(1)
      expect(await readdir(join(copiesDir, OWNER.id, 'sites'))).toHaveLength(1)
    })
    return copiesDir
  }

  /** Open the page on a Host and exchange its grant, as the reader's browser does. */
  const enter = async (
    host: Awaited<ReturnType<typeof mount>>,
  ): Promise<{ port: number; hostname: string; headers: (dest: string) => Record<string, string> }> => {
    const response = await open(host, 'water/index.html')
    expect(response.status).toBe(200)
    const opened = await response.json() as AppPreviewOpened
    const port = await listen(host.host())
    const hostname = `${opened.name}${opened.hostSuffix}`
    const exchanged = await call(port, hostname, GRANT_PATH, { method: 'POST', body: JSON.stringify({ grant: opened.grant }) })
    const credential = (JSON.parse(exchanged.body) as { credential: string }).credential
    return { port, hostname, headers: dest => ({ [CREDENTIAL_HEADER]: credential, 'sec-fetch-dest': dest }) }
  }

  it('refuses to keep copies without a directory for them', async () => {
    await expect(mount({ config: { keepCopies: true } })).rejects.toThrow('keepCopies needs copiesDir')
  })

  it('shares the account\'s copies through file sync, and stores no file under a name file sync leaves out', async () => {
    const shared: Array<{ id: string; owner: string; path: string }> = []
    const copiesDir = await keptBy(WATER, shared)
    expect(shared).toHaveLength(1)
    expect(shared[0]).toMatchObject({ owner: OWNER.id, path: join(copiesDir, OWNER.id) })
    const names = await readdir(join(copiesDir, OWNER.id), { recursive: true })
    expect(names.some(name => name.split(/[\\/]/).includes('node_modules'))).toBe(false)
  })

  it("keeps a moved conversation's copy under the conversation its log moved to", async () => {
    const copiesDir = await keptBy(WATER)
    const keyOf = (sessionId: string): string => createHash('sha256').update(`${sessionId}\0water`).digest('hex').slice(0, 40)
    const account = join(copiesDir, OWNER.id)
    // Another device of the account takes the site over from what the desktop stored, then the conversation moves.
    const cloud = await mount({ config: { copiesDir }, services: { identityUsers: identity(OWNER) } })
    injected(cloud.listeners, PAGE_REQUEST)
    await vi.waitFor(async () => {
      const stored = JSON.parse(await readFile(cloud.registryFile, 'utf8')) as { sites: unknown[] }
      expect(stored.sites).toHaveLength(1)
    })
    const erased = cloud.listeners.get('session-persistence/erased') as unknown as (...args: unknown[]) => void
    erased({ id: SESSION, owner: OWNER.id }, [], 'synced', 'session-moved')
    await vi.waitFor(async () => {
      expect(await readdir(join(account, 'pages'))).toEqual([`${keyOf('session-moved')}.json`])
      expect(await readdir(join(account, 'sites'))).toEqual([`${keyOf('session-moved')}.json`])
    })
    const stored = JSON.parse(await readFile(cloud.registryFile, 'utf8')) as { sites: Array<{ sessionId: string; folder: string }> }
    expect(stored.sites).toEqual([expect.objectContaining({ sessionId: 'session-moved', folder: 'water' })])
  })

  it('opens a page whose folder never reached this Host, with the desktop that made it off', async () => {
    const copiesDir = await keptBy(WATER)
    // The cloud: the same conversation, whose workspace here holds none of the page's files.
    const cloud = await mount({ config: { copiesDir }, services: { identityUsers: identity(OWNER) } })
    const { port, hostname, headers } = await enter(cloud)

    const page = await call(port, hostname, '/', { headers: headers('document') })
    expect(page.status).toBe(200)
    expect(page.type).toContain('text/html')
    expect(page.body).toContain('water world')
    expect(page.body).toContain(`<script src="${PAGE_SCRIPT_PATH}?v=${PAGE_SCRIPT_VERSION}"></script>`)

    const script = await call(port, hostname, '/src/main.js', { headers: headers('script') })
    expect(script.status).toBe(200)
    expect(script.type).toContain('javascript')
    expect(script.body).toBe(WATER['water/src/main.js'])
    expect((await call(port, hostname, '/styles.css', { headers: headers('style') })).body).toBe(WATER['water/styles.css'])

    // The package files the page loads came with the copy, also the one only another package file names.
    const three = await call(port, hostname, '/node_modules/three/build/three.module.js', { headers: headers('script') })
    expect(three.status).toBe(200)
    expect(three.body).toBe(WATER['water/node_modules/three/build/three.module.js'])
    expect((await call(port, hostname, '/node_modules/three/build/three.core.js', { headers: headers('script') })).status).toBe(200)

    // What the page never loads, and what a folder listing hides, is not in the copy.
    expect((await call(port, hostname, '/node_modules/unused/index.js', { headers: headers('script') })).status).toBe(404)
    expect((await call(port, hostname, '/.shots/one.png', { headers: headers('image') })).status).toBe(404)
    expect((await call(port, hostname, '/src', { headers: headers('document') })).status).toBe(302)
  })

  it('serves kept-copy files with ETag 304, HEAD, and Range 206/416 via stat and streaming', async () => {
    const copiesDir = await keptBy(WATER)
    const cloud = await mount({ config: { copiesDir }, services: { identityUsers: identity(OWNER) } })
    const { port, hostname, headers } = await enter(cloud)
    const css = WATER['water/styles.css']

    const full = await call(port, hostname, '/styles.css', { headers: headers('style') })
    expect(full.status).toBe(200)
    expect(full.body).toBe(css)
    expect(full.headers['accept-ranges']).toBe('bytes')
    expect(full.headers['content-length']).toBe(String(Buffer.byteLength(css)))
    const etag = full.headers.etag as string
    expect(etag).toBeTruthy()

    const notModified = await call(port, hostname, '/styles.css', { headers: { ...headers('style'), 'if-none-match': etag } })
    expect(notModified.status).toBe(304)
    expect(notModified.body).toBe('')
    expect(notModified.headers.etag).toBe(etag)

    const head = await call(port, hostname, '/styles.css', { method: 'HEAD', headers: headers('style') })
    expect(head.status).toBe(200)
    expect(head.body).toBe('')
    expect(head.headers['content-length']).toBe(String(Buffer.byteLength(css)))
    expect(head.headers.etag).toBe(etag)

    const partial = await call(port, hostname, '/styles.css', { headers: { ...headers('style'), range: 'bytes=0-3' } })
    expect(partial.status).toBe(206)
    expect(partial.body).toBe('body')
    expect(partial.headers['content-length']).toBe('4')
    expect(partial.headers['content-range']).toBe(`bytes 0-3/${String(Buffer.byteLength(css))}`)

    const invalid = await call(port, hostname, '/styles.css', { headers: { ...headers('style'), range: 'bytes=9999-' } })
    expect(invalid.status).toBe(416)
    expect(invalid.body).toBe('')
    expect(invalid.headers['content-length']).toBe('0')
    expect(invalid.headers['content-range']).toBe(`bytes */${String(Buffer.byteLength(css))}`)
  })

  it('serves the package files of a page whose folder is here without its node_modules', async () => {
    const copiesDir = await keptBy(WATER)
    const cloud = await mount({ config: { copiesDir }, services: { identityUsers: identity(OWNER) } })
    // File sync carried the folder and left `node_modules` out; the page was changed here since.
    await files(cloud.workspace, {
      'water/index.html': WATER['water/index.html'].replace('water world', 'water world, edited'),
      'water/src/main.js': WATER['water/src/main.js'],
    })
    const { port, hostname, headers } = await enter(cloud)
    expect((await call(port, hostname, '/', { headers: headers('document') })).body).toContain('water world, edited')
    const three = await call(port, hostname, '/node_modules/three/build/three.module.js', { headers: headers('script') })
    expect(three.status).toBe(200)
    expect(three.body).toBe(WATER['water/node_modules/three/build/three.module.js'])
  })

  it('opens nothing from the copy of another account', async () => {
    const copiesDir = await keptBy(WATER)
    const cloud = await mount({ config: { copiesDir }, services: { identityUsers: identity({ id: 'owner-b' }) } })
    expect((await open(cloud, 'water/index.html')).status).toBe(404)
  })

  it('opens nothing from a copy on a Host with no directory for copies', async () => {
    await keptBy(WATER)
    const cloud = await mount({ services: { identityUsers: identity(OWNER) } })
    expect((await open(cloud, 'water/index.html')).status).toBe(404)
  })

  it('follows a change to the page the next time the device that holds it opens it', async () => {
    const copiesDir = await scratch()
    const desktop = await mount({ config: { copiesDir, keepCopies: true }, services: { identityUsers: identity(OWNER) } })
    await files(desktop.workspace, WATER)
    await open(desktop, 'water/index.html')
    const list = async (): Promise<string> => {
      const [name] = await readdir(join(copiesDir, OWNER.id, 'pages'))
      return await readFile(join(copiesDir, OWNER.id, 'pages', name as string), 'utf8')
    }
    await vi.waitFor(list)
    const before = await list()
    await files(desktop.workspace, { 'water/styles.css': 'body { margin: 8px }\n' })
    await open(desktop, 'water/index.html')
    await vi.waitFor(async () => { expect(await list()).not.toBe(before) })

    const cloud = await mount({ config: { copiesDir }, services: { identityUsers: identity(OWNER) } })
    const { port, hostname, headers } = await enter(cloud)
    expect((await call(port, hostname, '/styles.css', { headers: headers('style') })).body).toBe('body { margin: 8px }\n')
  })

  /** A registry holding one site for the page's folder. */
  const site = (name: string, fields: Record<string, unknown>): unknown => ({
    format: 2, sites: [{ name, id: `id-${name}`, sessionId: SESSION, folder: 'water', owner: OWNER.id, createdAt: 10, ...fields }],
  })
  const PUBLISHED = { published: { page: 'index.html', at: 20, url: 'https://desk-live.sites.test/' } }

  it('shows a page the desktop published as published, under the same name, on a Host that never opened it', async () => {
    const copiesDir = await keptBy(WATER, [], site('desk-live', PUBLISHED))
    const cloud = await mount({ config: { copiesDir }, services: { identityUsers: identity(OWNER) } })
    const opened = await (await open(cloud, 'water/index.html')).json() as AppPreviewOpened
    expect(opened.name).toBe('desk-live')
    expect(opened.published).toEqual({ url: 'https://desk-live.sites.test/', at: 20 })
  })

  it('opens the copy a build wrote as its published app, whose page has a name of its own', async () => {
    const RIVER = { 'water/river.html': '<!doctype html><html><body>river</body></html>' }
    const PUBLISHED_RIVER = { published: { page: 'river.html', at: 20, url: 'https://desk-live.sites.test/' } }
    const published = { url: 'https://desk-live.sites.test/', at: 20 }
    // The cloud holds no file of the app, as the phone's /created page met it.
    const copiesDir = await keptBy(RIVER, [], site('desk-live', PUBLISHED_RIVER), 'water/river.html')
    const cloud = await mount({ config: { copiesDir }, services: { identityUsers: identity(OWNER) } })
    const away = await open(cloud, 'water/dist/index.html')
    expect(away.status).toBe(200)
    expect(await away.json()).toMatchObject({ name: 'desk-live', published })

    // The computer holds both the page and the copy its build wrote.
    const desktop = await mount({ services: { identityUsers: identity(OWNER) }, registry: site('desk-live', PUBLISHED_RIVER) })
    await files(desktop.workspace, { ...RIVER, 'water/dist/index.html': '<!doctype html><html><body>copy</body></html>' })
    expect(await (await open(desktop, 'water/dist/index.html')).json()).toMatchObject({ name: 'desk-live', published })
  })

  it('opens a build copy itself while its app has no page of its own there', async () => {
    const host = await mount({ services: { identityUsers: identity(OWNER) }, registry: site('draft', {}) })
    await files(host.workspace, { 'water/dist/index.html': '<!doctype html><html><body>copy</body></html>' })
    expect((await open(host, 'water/dist/index.html')).status).toBe(200)
  })

  it('replaces the unpublished site a Host made for the folder with the one the desktop published', async () => {
    const copiesDir = await keptBy(WATER, [], site('desk-live', PUBLISHED))
    // The cloud opened the page before and gave the folder a site of its own, older than the desktop's.
    const registry = site('cloud-draft', { createdAt: 1 })
    const cloud = await mount({ config: { copiesDir }, services: { identityUsers: identity(OWNER) }, registry })
    const opened = await (await open(cloud, 'water/index.html')).json() as AppPreviewOpened
    expect(opened.name).toBe('desk-live')
    expect(opened.published).toEqual({ url: 'https://desk-live.sites.test/', at: 20 })
    // The name the cloud's own site had leads nowhere.
    expect(cloud.host().claims('cloud-draft.preview.test')).toBe(true)
    const port = await listen(cloud.host())
    expect((await call(port, 'cloud-draft.preview.test', '/', { headers: { 'sec-fetch-dest': 'script' } })).status).toBe(404)
  })

  it("lists the desktop's published page among the reader's published folders once their app has loaded", async () => {
    const copiesDir = await keptBy(WATER, [], site('desk-live', PUBLISHED))
    const cloud = await mount({ config: { copiesDir }, services: { identityUsers: identity(OWNER) } })
    injected(cloud.listeners, PAGE_REQUEST)
    await vi.waitFor(() => {
      expect(injected(cloud.listeners, PAGE_REQUEST)).toEqual([
        { kind: 'global', name: PUBLISHED_SITES_GLOBAL, value: { [SESSION]: ['water'] } },
      ])
    })
  })

  it('follows the later change of two records of one site, such as an unpublish on the other device', async () => {
    // The desktop unpublished after the cloud last heard of the site.
    const copiesDir = await keptBy(WATER, [], site('desk-live', { changedAt: 30 }))
    const stale = site('desk-live', { ...PUBLISHED, changedAt: 20 })
    const cloud = await mount({ config: { copiesDir }, services: { identityUsers: identity(OWNER) }, registry: stale })
    const opened = await (await open(cloud, 'water/index.html')).json() as AppPreviewOpened
    expect(opened.name).toBe('desk-live')
    expect(opened.published).toBeUndefined()
  })

  it('keeps its own published site over an unpublished one another device made, and stores it for that device', async () => {
    const copiesDir = await keptBy(WATER, [], site('other-draft', { createdAt: 1 }))
    const registry = site('desk-live', PUBLISHED)
    const cloud = await mount({ config: { copiesDir }, services: { identityUsers: identity(OWNER) }, registry })
    const opened = await (await open(cloud, 'water/index.html')).json() as AppPreviewOpened
    expect(opened.name).toBe('desk-live')
    const [stored] = await readdir(join(copiesDir, OWNER.id, 'sites'))
    await vi.waitFor(async () => {
      const kept = JSON.parse(await readFile(join(copiesDir, OWNER.id, 'sites', stored as string), 'utf8')) as unknown
      expect(kept).toMatchObject({ name: 'desk-live', id: 'id-desk-live' })
    })
  })

  /** A Host that holds none of the page's files, signed in as the owner, with the account directory at `apiUrl`. */
  const cloudOf = (copiesDir: string, apiUrl: string): ReturnType<typeof mount> => mount({
    config: { copiesDir, apiUrl },
    services: { identityUsers: identity(OWNER), credentials: { resolve: async () => ({ value: 'token-a' }) } },
  })

  it('lets a reader invited to a file on the desktop open it from the cloud through the app, with the desktop off', async () => {
    const copiesDir = await scratch()
    const api = await siteApi()
    const credentials = { resolve: async () => ({ value: 'token-a' }) }
    const fileSync = { share: async () => {}, scan: async () => {} }
    const desktop = await mount({
      config: { copiesDir, keepCopies: true, apiUrl: api.url, appUrl: 'https://chat.test' },
      services: { identityUsers: identity(OWNER), credentials, fileSync },
    })
    await files(desktop.workspace, { 'notes/report.pdf': '%PDF-1.7 report' })

    // The desktop Host is reached on loopback, so the invitation leads to the app's public address instead.
    const invited = await post(desktop, '/api/app-preview/invite', { path: 'notes/report.pdf', email: 'friend@example.test' })
    expect(invited.status).toBe(200)
    const { link } = await invited.json() as { link: string }
    expect(link).toMatch(/^https:\/\/chat\.test\/#!site=[a-z0-9-]+&to=%2Freport\.pdf$/)
    expect(api.invited).toEqual([{ email: 'friend@example.test', url: expect.stringMatching(/^https:\/\/chat\.test\//) as unknown }])
    await vi.waitFor(async () => {
      expect(await readdir(join(copiesDir, OWNER.id, 'pages'))).toHaveLength(1)
      expect(await readdir(join(copiesDir, OWNER.id, 'sites'))).toHaveLength(1)
    })

    // The cloud has never read the owner's sites; the invited reader is the first to ask for this one.
    const cloud = await mount({ config: { copiesDir, apiUrl: api.url }, services: { identityUsers: identity({ id: 'friend' }), credentials } })
    const site = /#!site=([a-z0-9-]+)&/.exec(link)?.[1] as string
    const entered = await post(cloud, '/api/app-preview/enter', { site, to: '/report.pdf' })
    expect(entered.status).toBe(200)
    const { url, grant } = await entered.json() as { url: string; grant: string }
    const port = await listen(cloud.host())
    const hostname = new URL(url).host.replace(/:\d+$/, '')
    const exchanged = await call(port, hostname, GRANT_PATH, { method: 'POST', body: JSON.stringify({ grant }) })
    const credential = (JSON.parse(exchanged.body) as { credential: string }).credential
    const file = await call(port, hostname, '/report.pdf', { headers: { [CREDENTIAL_HEADER]: credential, 'sec-fetch-dest': 'document' } })
    expect(file.status).toBe(200)
    expect(file.body).toBe('%PDF-1.7 report')
  })

  it('unpublishes the site the desktop published, on a Host that holds none of its files', async () => {
    const copiesDir = await keptBy(WATER, [], site('desk-live', PUBLISHED))
    const api = await siteApi()
    const cloud = await cloudOf(copiesDir, api.url)
    const removed = await post(cloud, '/api/app-preview/unpublish', { path: 'water/index.html' })
    expect(removed.status).toBe(200)
    expect(await removed.json()).toEqual({ published: false })
    expect(api.calls).toContain('DELETE /api/sites/id-desk-live/publish')
    expect((await (await open(cloud, 'water/index.html')).json() as AppPreviewOpened).published).toBeUndefined()
  })

  it('renames the site of a page the desktop holds, on a Host that holds none of its files', async () => {
    const copiesDir = await keptBy(WATER, [], site('desk-live', PUBLISHED))
    const api = await siteApi()
    const cloud = await cloudOf(copiesDir, api.url)
    expect((await open(cloud, 'water/index.html')).status).toBe(200)
    const renamed = await post(cloud, '/api/app-preview/rename', { path: 'water/index.html', name: 'calm-sea' })
    expect(renamed.status).toBe(200)
    expect((await (await open(cloud, 'water/index.html')).json() as AppPreviewOpened).name).toBe('calm-sea')
  })

  it('shows a renamed published site at its new address, since the old one stops answering', async () => {
    const copiesDir = await keptBy(WATER, [], site('desk-live', PUBLISHED))
    const api = await siteApi()
    const cloud = await mount({
      config: { copiesDir, apiUrl: api.url, publicOrigin: 'https://{name}.sites.test' },
      services: { identityUsers: identity(OWNER), credentials: { resolve: async () => ({ value: 'token-a' }) } },
    })
    expect((await (await open(cloud, 'water/index.html')).json() as AppPreviewOpened).published?.url).toBe('https://desk-live.sites.test/')
    const renamed = await (await post(cloud, '/api/app-preview/rename', { path: 'water/index.html', name: 'calm-sea' })).json() as AppPreviewOpened
    expect(renamed.published).toEqual({ url: 'https://calm-sea.sites.test/', at: 20 })
  })

  it('publishes the copy the desktop kept, then finds it unchanged, on a Host that holds none of its files', async () => {
    const copiesDir = await keptBy(WATER, [], site('desk-live', PUBLISHED))
    const api = await siteApi()
    const cloud = await cloudOf(copiesDir, api.url)
    expect((await open(cloud, 'water/index.html')).status).toBe(200)
    const published = await post(cloud, '/api/app-preview/publish', { path: 'water/index.html' })
    expect(published.status).toBe(200)
    expect(await published.json()).toEqual({ url: 'https://desk-live.sites.test/', at: 50 })
    // Every file the page loads reached the directory, the package files with them.
    expect(api.held.size).toBe(5)
    expect(api.calls).toContain('POST /api/sites/id-desk-live/publish')
    const staged = await post(cloud, '/api/app-preview/stage', { path: 'water/index.html' })
    expect(staged.status).toBe(202)
    expect(await staged.json()).toEqual({ staged: true, changed: false })
  })

  it('shares an unpublished page from the copy the desktop kept, on a Host that holds none of its files', async () => {
    const copiesDir = await keptBy(WATER)
    const api = await siteApi()
    const cloud = await cloudOf(copiesDir, api.url)
    const apps = cloud.provided.get('appProjects') as AppProjects
    const signal = new AbortController().signal

    await expect(apps.shareSite(SESSION as never, 'water/index.html', OWNER.id, signal)).resolves.toEqual({ url: 'https://desk-live.sites.test/' })
    // The page, its script and stylesheet, and the two package files it loads.
    expect(api.held.size).toBe(5)
    expect(apps.published(SESSION as never, ['water/index.html'])).toBe(false)
    const page = await apps.keptPage(SESSION as never, 'water/index.html', OWNER.id, signal)
    expect(new TextDecoder().decode(await page?.read())).toBe(WATER['water/index.html'])
    expect(page?.size).toBe(Buffer.byteLength(WATER['water/index.html']))

    await expect(apps.shareSite(SESSION as never, 'water/other.html', OWNER.id, signal)).resolves.toEqual({ refused: 'not-found' })
    await expect(apps.shareSite(SESSION as never, 'water/index.html', 'owner-b', signal)).resolves.toEqual({ refused: 'not-found' })
    await expect(apps.keptPage(SESSION as never, 'water/index.html', 'owner-b', signal)).resolves.toBeUndefined()
  })

  it('shares nothing from the kept copy of a conversation the caller may not reach', async () => {
    const copiesDir = await keptBy(WATER)
    const api = await siteApi()
    const cloud = await mount({
      config: { copiesDir, apiUrl: api.url },
      services: {
        identityUsers: { ...identity(OWNER), mayReach: () => false },
        credentials: { resolve: async () => ({ value: 'token-a' }) },
        sessions: { get: () => ({ header: { id: SESSION, owner: 'owner-b' } }) },
      },
    })
    const apps = cloud.provided.get('appProjects') as AppProjects
    const signal = new AbortController().signal
    await expect(apps.shareSite(SESSION as never, 'water/index.html', OWNER.id, signal)).resolves.toEqual({ refused: 'not-found' })
    await expect(apps.keptPage(SESSION as never, 'water/index.html', OWNER.id, signal)).resolves.toBeUndefined()
  })

  it('shares and publishes a folder that is here without its node_modules together with the package files its copy holds', async () => {
    const copiesDir = await keptBy(WATER)
    const synced = {
      'water/index.html': WATER['water/index.html'].replace('water world', 'water world, edited'),
      'water/src/main.js': WATER['water/src/main.js'],
    }
    const hashOf = (text: string): string => createHash('sha256').update(text).digest('hex')
    const sent = [
      ...Object.values(synced), WATER['water/node_modules/three/build/three.module.js'], WATER['water/node_modules/three/build/three.core.js'],
    ].map(hashOf).sort()

    const shareApi = await siteApi()
    const sharing = await cloudOf(copiesDir, shareApi.url)
    await files(sharing.workspace, synced)
    const apps = sharing.provided.get('appProjects') as AppProjects
    await expect(apps.shareSite(SESSION as never, 'water/index.html', OWNER.id, new AbortController().signal))
      .resolves.toEqual({ url: 'https://desk-live.sites.test/' })
    expect([...shareApi.held].sort()).toEqual(sent)

    const publishApi = await siteApi()
    const publishing = await cloudOf(copiesDir, publishApi.url)
    await files(publishing.workspace, synced)
    expect((await open(publishing, 'water/index.html')).status).toBe(200)
    expect((await post(publishing, '/api/app-preview/publish', { path: 'water/index.html' })).status).toBe(200)
    expect([...publishApi.held].sort()).toEqual(sent)
    expect(await (await post(publishing, '/api/app-preview/stage', { path: 'water/index.html' })).json()).toEqual({ staged: true, changed: false })
  })

  it('shares a project only the desktop holds as the build its copy keeps, and refuses one that was never built', async () => {
    const source = {
      'water/index.html': '<!doctype html><html><body>source</body></html>',
      'water/package.json': JSON.stringify({ scripts: { dev: 'vite', build: 'vite build' }, devDependencies: { vite: '^7.0.0' } }),
    }
    const built = { 'water/dist/index.html': '<!doctype html><html><body>built</body></html>', 'water/dist/app.js': 'go()\n' }
    const signal = new AbortController().signal
    const share = async (contents: Record<string, string>) => {
      const api = await siteApi()
      const cloud = await cloudOf(await keptBy(contents), api.url)
      const apps = cloud.provided.get('appProjects') as AppProjects
      return { answer: await apps.shareSite(SESSION as never, 'water/index.html', OWNER.id, signal), held: [...api.held].sort() }
    }
    expect(await share({ ...source, ...built })).toEqual({
      answer: { url: 'https://desk-live.sites.test/' },
      held: Object.values(built).map(text => createHash('sha256').update(text).digest('hex')).sort(),
    })
    expect((await share(source)).answer).toEqual({ refused: 'build-failed' })
  })

  it('publishes no project from the copy the desktop kept, which lacks its build, while no desktop is known to hold it', async () => {
    const copiesDir = await scratch()
    const desktop = await mount({ config: { copiesDir, keepCopies: true }, services: { identityUsers: identity(OWNER) } })
    await files(desktop.workspace, {
      'water/index.html': '<!doctype html><html><body>source</body></html>',
      'water/package.json': JSON.stringify({ scripts: { dev: 'vite', build: 'vite build' }, devDependencies: { vite: '^7.0.0' } }),
    })
    expect((await open(desktop, 'water/index.html')).status).toBe(200)
    await vi.waitFor(async () => { expect(await readdir(join(copiesDir, OWNER.id, 'pages'))).toHaveLength(1) })
    const api = await siteApi()
    const cloud = await cloudOf(copiesDir, api.url)
    const refused = await post(cloud, '/api/app-preview/publish', { path: 'water/index.html' })
    expect(refused.status).toBe(409)
    expect(await refused.json()).toEqual({ error: 'desktop-offline' })
    expect(api.calls.some(call => call.includes('/publish'))).toBe(false)
  })

  /** The session handoff service of a device: its own id and the account's desktops as it sees them. */
  const handoff = (device: string, desktops: unknown[] = []): Record<string, unknown> => ({
    devicesOf: () => ({ device, name: '', alwaysOnHere: false, desktops }),
  })
  /** A desktop seen from the cloud: the device that wrote the copies, present or not. */
  const STUDIO = (present: boolean): unknown => ({ device: 'desk-1', name: 'Studio Mac', present })
  /**
   * The desktop that holds the page, with the account directory: it keeps the copy under its device id and serves the
   * publish requests of the folders it holds.
   * @returns the desktop, with `stop` to end its effects as quitting the app would.
   */
  const desktopWith = async (contents: Record<string, string>, copiesDir: string, apiUrl: string, registry?: unknown) => {
    const before = disposers.length
    const fileSync = { share: async () => {}, scan: async () => {} }
    const desktop = await mount({
      config: { copiesDir, keepCopies: true, apiUrl, requestPollMs: 20 },
      services: {
        identityUsers: identity(OWNER), credentials: { resolve: async () => ({ value: 'token-a' }) }, fileSync, sessionHandoff: handoff('desk-1'),
      },
      registry,
    })
    const own = disposers.splice(before)
    disposers.push(...own)
    await files(desktop.workspace, contents)
    expect((await open(desktop, 'water/index.html')).status).toBe(200)
    await vi.waitFor(async () => {
      expect(await readFile(join(copiesDir, OWNER.id, 'pages', (await readdir(join(copiesDir, OWNER.id, 'pages')))[0] as string), 'utf8'))
        .toContain('"device":"desk-1"')
    })
    return { ...desktop, stop: async () => { for (const dispose of own.reverse()) await dispose() } }
  }
  /** A Host that holds none of the page's files and sees the desktop `desk-1` as given. */
  const cloudSeeing = (copiesDir: string, apiUrl: string, desktop: unknown): ReturnType<typeof mount> => mount({
    config: { copiesDir, apiUrl, forwardPollMs: 10, forwardAckMs: 300 },
    services: {
      identityUsers: identity(OWNER), credentials: { resolve: async () => ({ value: 'token-a' }) }, sessionHandoff: handoff('cloud', [desktop]),
    },
  })
  /** How a forwarded publish ended, as the publish dialog reads it from the progress route. */
  type Mounted = Awaited<ReturnType<typeof mount>>
  const forwardedOutcome = async (host: Mounted): Promise<Record<string, unknown>> => await vi.waitFor(async () => {
    const answer = await (await post(host, '/api/app-preview/progress', { path: 'water/index.html' })).json() as { forwarded?: Record<string, unknown> }
    if (answer.forwarded === undefined || answer.forwarded.state === 'running') throw new Error('still running')
    return answer.forwarded
  }, { timeout: 5000, interval: 20 })
  /** The hex SHA-256 of a text, as a publish names the file holding it. */
  const sha = (text: string): string => createHash('sha256').update(text).digest('hex')
  /** The kept list of the page's folder. */
  const keptList = async (copiesDir: string): Promise<string> => {
    const [name] = await readdir(join(copiesDir, OWNER.id, 'pages'))
    return await readFile(join(copiesDir, OWNER.id, 'pages', name as string), 'utf8')
  }
  /** Announce that a turn of the conversation ended, as the agent loop does. */
  const turnEnded = (host: Awaited<ReturnType<typeof mount>>): void => {
    const listener = host.listeners.get('agent/status') as (payload: unknown) => void
    listener({ agent: { session: { id: SESSION, header: { id: SESSION, owner: OWNER.id } } }, status: 'idle' })
  }

  it('keeps the copy again when a turn ends, with the files its commands changed', async () => {
    const copiesDir = await scratch()
    const api = await siteApi()
    const desktop = await desktopWith(WATER, copiesDir, api.url)
    await files(desktop.workspace, { 'water/styles.css': 'body { margin: 4px }\n' })
    turnEnded(desktop)
    await vi.waitFor(async () => { expect(await keptList(copiesDir)).toContain(sha('body { margin: 4px }\n')) })
  })

  it('keeps the copy again when the Files pane saves a file in its folder', async () => {
    const copiesDir = await scratch()
    const api = await siteApi()
    const desktop = await desktopWith(WATER, copiesDir, api.url)
    await files(desktop.workspace, { 'water/styles.css': 'body { margin: 6px }\n' })
    const changed = desktop.listeners.get('workspace-files/changed') as (sessionId: string, path: string) => void
    changed(SESSION, 'water/styles.css')
    await vi.waitFor(async () => { expect(await keptList(copiesDir)).toContain(sha('body { margin: 6px }\n')) })
  })

  it('reads no file again that is unchanged since the copy was last kept', async () => {
    const copiesDir = await scratch()
    const api = await siteApi()
    const desktop = await desktopWith({ ...WATER, 'water/sky.png': 'sky' }, copiesDir, api.url)
    await files(desktop.workspace, { 'water/styles.css': 'body { margin: 2px }\n' })
    const before = desktop.reads.length
    turnEnded(desktop)
    await vi.waitFor(async () => { expect(await keptList(copiesDir)).toContain(sha('body { margin: 2px }\n')) })
    expect(desktop.reads.slice(before).filter(path => path.endsWith('/water/sky.png'))).toEqual([])
  })

  it('has the desktop that holds the page publish it, from its files as they are now', async () => {
    const copiesDir = await scratch()
    const api = await siteApi()
    const desktop = await desktopWith(WATER, copiesDir, api.url, site('desk-live', PUBLISHED))
    // A change the copy has not caught up with yet.
    await files(desktop.workspace, { 'water/styles.css': 'body { margin: 9px }\n' })
    const cloud = await cloudSeeing(copiesDir, api.url, STUDIO(true))
    expect((await open(cloud, 'water/index.html')).status).toBe(200)
    const asked = await post(cloud, '/api/app-preview/publish', { path: 'water/index.html' })
    expect(asked.status).toBe(202)
    expect(await asked.json()).toEqual({ forwarded: true, device: 'Studio Mac' })
    expect(await forwardedOutcome(cloud)).toEqual({ state: 'published', published: { url: 'https://desk-live.sites.test/', at: 50 } })
    expect(api.held.has(sha('body { margin: 9px }\n'))).toBe(true)
    expect((await (await open(cloud, 'water/index.html')).json() as AppPreviewOpened).published).toEqual({ url: 'https://desk-live.sites.test/', at: 50 })
    // The request is answered and gone, so no device publishes it again.
    await vi.waitFor(async () => { expect(await readdir(join(copiesDir, OWNER.id, 'requests'))).toEqual([]) })
  })

  it('publishes a page from its copy when the desktop that holds it does not answer', async () => {
    const copiesDir = await scratch()
    const api = await siteApi()
    const desktop = await desktopWith(WATER, copiesDir, api.url, site('desk-live', PUBLISHED))
    await desktop.stop()
    const cloud = await cloudSeeing(copiesDir, api.url, STUDIO(true))
    expect((await post(cloud, '/api/app-preview/publish', { path: 'water/index.html' })).status).toBe(202)
    expect(await forwardedOutcome(cloud)).toEqual({ state: 'published', published: { url: 'https://desk-live.sites.test/', at: 50 } })
    expect(api.held.has(sha(WATER['water/styles.css']))).toBe(true)
    expect(await readdir(join(copiesDir, OWNER.id, 'requests'))).toEqual([])
  })

  /** A Vite project in the page's folder. */
  const PROJECT_PAGE = {
    'water/index.html': '<!doctype html><html><body>source</body></html>',
    'water/package.json': JSON.stringify({ scripts: { dev: 'vite', build: 'vite build' }, devDependencies: { vite: '^7.0.0' } }),
  }

  it('names the desktop to turn on for a project it holds while it is off', async () => {
    const copiesDir = await scratch()
    const api = await siteApi()
    await desktopWith(PROJECT_PAGE, copiesDir, api.url)
    const cloud = await cloudSeeing(copiesDir, api.url, STUDIO(false))
    const refused = await post(cloud, '/api/app-preview/publish', { path: 'water/index.html' })
    expect(refused.status).toBe(409)
    expect(await refused.json()).toEqual({ error: 'desktop-offline', device: 'Studio Mac' })
  })

  it('publishes nothing while files another device just changed are missing here', async () => {
    const api = await siteApi()
    let missing: { device?: string; connected: boolean } | undefined = { device: 'Studio Mac', connected: true }
    const desktop = await mount({
      config: { apiUrl: api.url },
      services: {
        identityUsers: identity(OWNER), credentials: { resolve: async () => ({ value: 'token-a' }) },
        'workspace/session-files-missing': () => missing,
      },
      registry: site('desk-live', PUBLISHED),
    })
    await files(desktop.workspace, WATER)
    const publish = () => post(desktop, '/api/app-preview/publish', { path: 'water/index.html' })
    const late = await publish()
    expect(late.status).toBe(504)
    expect(await late.json()).toEqual({ error: 'timeout' })
    missing = { device: 'Studio Mac', connected: false }
    const off = await publish()
    expect(off.status).toBe(409)
    expect(await off.json()).toEqual({ error: 'desktop-offline', device: 'Studio Mac' })
    expect(api.calls.some(call => call.endsWith('/publish'))).toBe(false)
    missing = undefined
    expect((await publish()).status).toBe(200)
  })

  /** Sync of an account whose other device sent, a moment ago, that it changed the page. */
  const syncThat = (receive: (scope: string) => Promise<void>) => ({
    receive,
    status: () => ({ state: 'ready', protection: { locked: false } }),
    openDocument: () => Promise.reject(new Error('no documents in this test')),
  })

  it('takes what other devices sent before it decides that no file is missing', async () => {
    const api = await siteApi()
    let missing: { device: string; connected: boolean } | undefined
    const asked: string[] = []
    const desktop = await mount({
      config: { apiUrl: api.url },
      services: {
        identityUsers: identity(OWNER), credentials: { resolve: async () => ({ value: 'token-a' }) },
        sync: syncThat(async (scope) => {
          asked.push(scope)
          await Promise.resolve()
          missing = { device: 'Studio Mac', connected: true }
        }),
        'workspace/session-files-missing': () => missing,
      },
      registry: site('desk-live', PUBLISHED),
    })
    await files(desktop.workspace, WATER)
    expect((await post(desktop, '/api/app-preview/publish', { path: 'water/index.html' })).status).toBe(504)
    expect(asked).toEqual([OWNER.id])
    expect(api.calls.some(call => call.endsWith('/publish'))).toBe(false)
  })

  it('publishes what is here when the other devices cannot be asked, or not in time', async () => {
    for (const receive of [() => Promise.reject(new Error('the connection ended')), () => new Promise<void>(() => {})]) {
      const api = await siteApi()
      const desktop = await mount({
        config: { apiUrl: api.url, receiveMs: 30 },
        services: {
          identityUsers: identity(OWNER), credentials: { resolve: async () => ({ value: 'token-a' }) }, sync: syncThat(receive),
        },
        registry: site('desk-live', PUBLISHED),
      })
      await files(desktop.workspace, WATER)
      expect((await post(desktop, '/api/app-preview/publish', { path: 'water/index.html' })).status).toBe(200)
    }
  })

  it("fails a project's publish that the present desktop does not start, naming it", async () => {
    const copiesDir = await scratch()
    const api = await siteApi()
    const desktop = await desktopWith(PROJECT_PAGE, copiesDir, api.url)
    await desktop.stop()
    const cloud = await cloudSeeing(copiesDir, api.url, STUDIO(true))
    expect((await post(cloud, '/api/app-preview/publish', { path: 'water/index.html' })).status).toBe(202)
    expect(await forwardedOutcome(cloud)).toEqual({ state: 'failed', error: 'desktop-unreachable', device: 'Studio Mac' })
    expect(api.calls.some(call => call.endsWith('/publish'))).toBe(false)
  })

  /** The page's project with a build, on a Host that serves builds and holds the folder as file sync brought it. */
  const BUILT = { ...PROJECT_PAGE, 'water/dist/index.html': '<!doctype html><html><body>last build</body></html>' }
  const serving = async (copiesDir: string, apiUrl: string, present: boolean, sourceAt: number, buildAt: number) => {
    const cloud = await mount({
      config: { copiesDir, apiUrl, serveBuilds: true, forwardPollMs: 10, forwardAckMs: 300 },
      services: {
        identityUsers: identity(OWNER), credentials: { resolve: async () => ({ value: 'token-a' }) },
        sessionHandoff: handoff('cloud', [STUDIO(present)]),
      },
    })
    await files(cloud.workspace, BUILT)
    for (const path of Object.keys(BUILT)) {
      const at = path.includes('/dist/') ? buildAt : sourceAt
      await utimes(join(cloud.workspace, path), at, at)
    }
    expect((await open(cloud, 'water/index.html')).status).toBe(200)
    return cloud
  }

  it('has the computer publish an app whose source is newer than the build that reached this Host', async () => {
    const copiesDir = await scratch()
    const api = await siteApi()
    await (await desktopWith(BUILT, copiesDir, api.url)).stop()
    const cloud = await serving(copiesDir, api.url, true, 2_000, 1_000)
    const asked = await post(cloud, '/api/app-preview/publish', { path: 'water/index.html' })
    expect(asked.status).toBe(202)
    expect(await asked.json()).toEqual({ forwarded: true, device: 'Studio Mac' })
  })

  it('publishes the last build while that computer is off, and still shows the app as changed', async () => {
    const copiesDir = await scratch()
    const api = await siteApi()
    await (await desktopWith(BUILT, copiesDir, api.url)).stop()
    const cloud = await serving(copiesDir, api.url, false, 2_000, 1_000)
    expect((await post(cloud, '/api/app-preview/publish', { path: 'water/index.html' })).status).toBe(200)
    expect(api.held.has(sha(BUILT['water/dist/index.html']))).toBe(true)
    expect(await (await post(cloud, '/api/app-preview/stage', { path: 'water/index.html' })).json()).toEqual({ staged: false, changed: null })
  })

  it('publishes a build newer than its source here, and finds the app unchanged however another device builds it', async () => {
    const copiesDir = await scratch()
    const api = await siteApi()
    await (await desktopWith(BUILT, copiesDir, api.url)).stop()
    const cloud = await serving(copiesDir, api.url, true, 1_000, 2_000)
    expect((await post(cloud, '/api/app-preview/publish', { path: 'water/index.html' })).status).toBe(200)
    await files(cloud.workspace, { 'water/dist/index.html': 'the same source, built on the computer' })
    expect(await (await post(cloud, '/api/app-preview/stage', { path: 'water/index.html' })).json()).toEqual({ staged: false, changed: false })
    await files(cloud.workspace, { 'water/index.html': 'an edit' })
    expect(await (await post(cloud, '/api/app-preview/stage', { path: 'water/index.html' })).json()).toEqual({ staged: false, changed: true })
  })

  it('leaves a publish request to the device that kept the copy, even where another device holds the same files', async () => {
    const copiesDir = await scratch()
    const api = await siteApi()
    const desktop = await desktopWith(PROJECT_PAGE, copiesDir, api.url)
    await desktop.stop()
    const other = await mount({
      config: { copiesDir, keepCopies: true, apiUrl: api.url, requestPollMs: 20 },
      services: {
        identityUsers: identity(OWNER), credentials: { resolve: async () => ({ value: 'token-a' }) },
        fileSync: { share: async () => {}, scan: async () => {} }, sessionHandoff: handoff('desk-2'),
      },
    })
    // The other device shares the account's copies through a page of its own, so it reads the requests too.
    await files(other.workspace, { ...PROJECT_PAGE, 'notes/index.html': '<h1>Notes</h1>' })
    expect((await open(other, 'notes/index.html')).status).toBe(200)
    const cloud = await cloudSeeing(copiesDir, api.url, STUDIO(true))
    expect((await post(cloud, '/api/app-preview/publish', { path: 'water/index.html' })).status).toBe(202)
    expect(await forwardedOutcome(cloud)).toEqual({ state: 'failed', error: 'desktop-unreachable', device: 'Studio Mac' })
    expect(api.calls.some(call => call.endsWith('/publish'))).toBe(false)
  })

  it('withdraws a forwarded publish that its owner unpublished before the desktop started it', async () => {
    const copiesDir = await scratch()
    const api = await siteApi()
    const desktop = await desktopWith(WATER, copiesDir, api.url, site('desk-live', PUBLISHED))
    await desktop.stop()
    const cloud = await cloudSeeing(copiesDir, api.url, STUDIO(true))
    expect((await post(cloud, '/api/app-preview/publish', { path: 'water/index.html' })).status).toBe(202)
    expect(await readdir(join(copiesDir, OWNER.id, 'requests'))).toHaveLength(1)
    expect((await post(cloud, '/api/app-preview/unpublish', { path: 'water/index.html' })).status).toBe(200)
    expect(await readdir(join(copiesDir, OWNER.id, 'requests'))).toEqual([])
    expect(await (await post(cloud, '/api/app-preview/progress', { path: 'water/index.html' })).json()).toEqual({ progress: null })
    expect(api.calls.filter(call => call === 'POST /api/sites/id-desk-live/publish')).toEqual([])
    // The record the unpublish stored reaches the account's other devices before the test ends.
    await vi.waitFor(async () => {
      const [name] = await readdir(join(copiesDir, OWNER.id, 'sites'))
      expect(await readFile(join(copiesDir, OWNER.id, 'sites', name as string), 'utf8')).not.toContain('"published"')
    })
  })

  it('tells nothing more of a publish the desktop ended once the site was unpublished here', async () => {
    const copiesDir = await scratch()
    const api = await siteApi()
    await desktopWith(WATER, copiesDir, api.url, site('desk-live', PUBLISHED))
    const cloud = await cloudSeeing(copiesDir, api.url, STUDIO(true))
    expect((await post(cloud, '/api/app-preview/publish', { path: 'water/index.html' })).status).toBe(202)
    expect(await forwardedOutcome(cloud)).toMatchObject({ state: 'published' })
    expect((await post(cloud, '/api/app-preview/unpublish', { path: 'water/index.html' })).status).toBe(200)
    expect(await (await post(cloud, '/api/app-preview/progress', { path: 'water/index.html' })).json()).toEqual({ progress: null })
  })

  it('shows the desktop the unpublish made on Aeven Web the next time it opens the page', async () => {
    const copiesDir = await scratch()
    const api = await siteApi()
    const desktop = await desktopWith(WATER, copiesDir, api.url, site('desk-live', PUBLISHED))
    const cloud = await cloudSeeing(copiesDir, api.url, STUDIO(true))
    expect((await post(cloud, '/api/app-preview/unpublish', { path: 'water/index.html' })).status).toBe(200)
    await vi.waitFor(async () => {
      expect((await (await open(desktop, 'water/index.html')).json() as AppPreviewOpened).published).toBeUndefined()
    })
  })

  it('shows the desktop the update Aeven Web published from the copy, with its time, the next time it opens the page', async () => {
    const copiesDir = await scratch()
    const api = await siteApi()
    const desktop = await desktopWith(WATER, copiesDir, api.url, site('desk-live', PUBLISHED))
    const cloud = await cloudSeeing(copiesDir, api.url, STUDIO(false))
    expect(await (await post(cloud, '/api/app-preview/publish', { path: 'water/index.html' })).json())
      .toEqual({ url: 'https://desk-live.sites.test/', at: 50 })
    await vi.waitFor(async () => {
      expect((await (await open(desktop, 'water/index.html')).json() as AppPreviewOpened).published)
        .toEqual({ url: 'https://desk-live.sites.test/', at: 50 })
    })
  })

  it('shows the desktop the name Aeven Web gave the site, and its address, the next time it opens the page', async () => {
    const copiesDir = await scratch()
    const api = await siteApi()
    const desktop = await desktopWith(WATER, copiesDir, api.url, site('desk-live', PUBLISHED))
    const cloud = await cloudSeeing(copiesDir, api.url, STUDIO(true))
    expect((await open(cloud, 'water/index.html')).status).toBe(200)
    expect((await post(cloud, '/api/app-preview/rename', { path: 'water/index.html', name: 'calm-sea' })).status).toBe(200)
    await vi.waitFor(async () => {
      const opened = await (await open(desktop, 'water/index.html')).json() as AppPreviewOpened
      expect(opened.name).toBe('calm-sea')
      expect(opened.origin).toContain('calm-sea')
    })
  })

  it('takes over no site of another account', async () => {
    const copiesDir = await keptBy(WATER, [], site('desk-live', PUBLISHED))
    const cloud = await mount({ config: { copiesDir }, services: { identityUsers: identity({ id: 'owner-b' }) } })
    injected(cloud.listeners, PAGE_REQUEST)
    expect((await open(cloud, 'water/index.html')).status).toBe(404)
    expect(injected(cloud.listeners, PAGE_REQUEST)).toEqual([{ kind: 'global', name: PUBLISHED_SITES_GLOBAL, value: {} }])
  })

  it("keeps a shared project's published site when a member's device made an unpublished one for the folder", async () => {
    const member: User = { id: 'owner-b' }
    const copiesDir = await scratch()
    const copies = new PageCopies(copiesDir)
    // The creator published the site; a member's device, which never heard of it, gave the folder a site of its own.
    await copies.keepSite(OWNER.id, { name: 'desk-live', id: 'id-desk-live', sessionId: SESSION as SiteRecord['sessionId'], folder: 'water', createdAt: 10, ...PUBLISHED })
    const draft: SiteRecord = { name: 'member-draft', id: 'id-member-draft', sessionId: SESSION as SiteRecord['sessionId'], folder: 'water', createdAt: 20, owner: member.id }
    await copies.keepSite(member.id, draft)
    let reader: User = OWNER
    const host = await mount({
      config: { copiesDir },
      // This Host already took the member's site over, as a Host both accounts use did.
      registry: { format: 2, sites: [draft], released: ['desk-live'] },
      services: {
        identityUsers: { ...identity(undefined), resolve: () => reader, actingUser: () => reader, mayReach: () => true },
        sessions: { get: () => ({ header: { id: SESSION, owner: OWNER.id, project: 'shared' } }) },
      },
    })
    await files(host.workspace, WATER)
    const registered = async (): Promise<unknown> => (JSON.parse(await readFile(host.registryFile, 'utf8')) as { sites: unknown[] }).sites
    for (const opener of [OWNER, member, OWNER]) {
      reader = opener
      const opened = await (await open(host, 'water/index.html')).json() as AppPreviewOpened
      expect(opened.name).toBe('desk-live')
      expect(opened.published).toEqual({ url: PUBLISHED.published.url, at: PUBLISHED.published.at })
      expect(await registered()).toEqual([expect.objectContaining({ name: 'desk-live', owner: OWNER.id })])
    }
    // The member's devices take the published site over from the record this Host stored for them.
    await vi.waitFor(async () => {
      expect((await copies.sites(member.id)).get(PageCopies.keyOf(SESSION, 'water'))).toMatchObject({ name: 'desk-live', published: PUBLISHED.published })
    })
  })

  it("gives a shared project's published site to the conversation's creator, not to the member whose draft it replaces", async () => {
    const member: User = { id: 'owner-b' }
    const copiesDir = await scratch()
    // Only the shared project's records hold the published site, as when the creator published from another device.
    await new PageCopies(copiesDir).keepSite('project-shared', {
      name: 'desk-live', id: 'id-desk-live', sessionId: SESSION as SiteRecord['sessionId'], folder: 'water', createdAt: 10, claimed: true, ...PUBLISHED,
    })
    const draft: SiteRecord = { name: 'member-draft', id: 'id-member-draft', sessionId: SESSION as SiteRecord['sessionId'], folder: 'water', createdAt: 20, owner: member.id }
    const host = await mount({
      config: { copiesDir },
      registry: { format: 2, sites: [draft] },
      services: {
        identityUsers: { ...identity(member), mayReach: () => true },
        sessions: { get: () => ({ header: { id: SESSION, owner: OWNER.id, project: 'shared' } }) },
      },
    })
    await files(host.workspace, WATER)
    const opened = await (await open(host, 'water/index.html')).json() as AppPreviewOpened
    expect(opened.name).toBe('desk-live')
    expect(opened.published).toEqual({ url: PUBLISHED.published.url, at: PUBLISHED.published.at })
    const stored = JSON.parse(await readFile(host.registryFile, 'utf8')) as { sites: unknown[] }
    expect(stored.sites).toEqual([expect.objectContaining({ name: 'desk-live', owner: OWNER.id })])
  })
})

/** An app of a shared project, opened and published by the project's members, each on devices of their own. */
describe("a shared project's app", () => {
  const OWNER: User = { id: 'owner-a' }
  const MEMBER: User = { id: 'owner-b' }
  const SCOPE = 'project-shared'
  const KEY = PageCopies.keyOf(SESSION, 'water')
  const PAGE = { 'water/index.html': '<!doctype html><html><body>water<script src="app.js"></script></body></html>', 'water/app.js': 'go()\n' }
  const HEADER = { id: SESSION, owner: OWNER.id, project: 'shared' }
  const published = { page: 'index.html', at: 20, url: 'https://desk-live.sites.test/' }
  const record = (fields: Partial<SiteRecord> = {}): SiteRecord => ({
    name: 'desk-live', id: 'id-desk-live', sessionId: SESSION as SiteRecord['sessionId'], folder: 'water', createdAt: 10, owner: OWNER.id, ...fields,
  })
  const registryOf = (...sites: SiteRecord[]): unknown => ({ format: 2, sites })
  const stored = async (host: Awaited<ReturnType<typeof mount>>): Promise<SiteRecord[]> =>
    (JSON.parse(await readFile(host.registryFile, 'utf8')) as { sites: SiteRecord[] }).sites
  /** File sync that records what is shared and what ends being shared. */
  const transport = () => ({
    share: vi.fn((_folder: { id: string; owner: string }) => Promise.resolve()), unshare: vi.fn((_id: string) => Promise.resolve()),
    scan: () => Promise.resolve(),
  })
  /** A Host `reader` uses, with the project's conversation. */
  const host = (
    reader: User, config: Partial<ConfigValue>, services: Record<string, unknown> = {}, registry?: unknown,
  ): ReturnType<typeof mount> => mount({
    config,
    services: {
      identityUsers: { ...identity(reader), mayReach: () => true }, sessions: { get: () => ({ header: HEADER }) },
      credentials: { resolve: async () => ({ value: 'token' }) }, ...services,
    },
    registry,
  })
  const devices = (device: string, desktops: unknown[] = []): Record<string, unknown> => ({
    devicesOf: (owner: string) => owner.startsWith('project-') ? undefined : { device, name: '', alwaysOnHere: false, desktops },
  })
  const listed = async (copiesDir: string, scope: string): Promise<string> =>
    await readFile(join(copiesDir, scope, 'pages', `${KEY}.json`), 'utf8').catch(() => '')
  /** Keep the page for the project alone, as a member's desktop does. */
  const keptForProject = async (copiesDir: string): Promise<void> => {
    await new PageCopies(copiesDir).keep(SCOPE, KEY, Object.entries(PAGE).map(([path, text]) => ({
      path: path.slice('water/'.length), hash: createHash('sha256').update(text).digest('hex'), size: Buffer.byteLength(text),
    })), async file => Buffer.from(PAGE[`water/${file.path}` as keyof typeof PAGE]))
  }

  it("serves every file of a page another member's device kept", async () => {
    const copiesDir = await scratch()
    await keptForProject(copiesDir)
    const member = await host(MEMBER, { copiesDir })
    const opened = await (await open(member, 'water/index.html')).json() as AppPreviewOpened
    const port = await listen(member.host())
    const hostname = new URL(opened.origin).hostname
    const exchanged = await call(port, hostname, GRANT_PATH, { method: 'POST', body: JSON.stringify({ grant: opened.grant }) })
    const { credential } = JSON.parse(exchanged.body) as { credential: string }
    const asset = await call(port, hostname, '/app.js', { headers: { [CREDENTIAL_HEADER]: credential, 'sec-fetch-dest': 'empty' } })
    expect([asset.status, asset.body]).toEqual([200, 'go()\n'])
  })

  it("updates the project's copy when a turn ends, and the creator's for devices of an earlier version", async () => {
    const copiesDir = await scratch()
    const desktop = await host(OWNER, { copiesDir, keepCopies: true }, { sessionHandoff: devices('desk-1') })
    await files(desktop.workspace, PAGE)
    expect((await open(desktop, 'water/index.html')).status).toBe(200)
    const changed = 'changed()\n'
    await files(desktop.workspace, { 'water/app.js': changed })
    ;(desktop.listeners.get('agent/status') as (payload: unknown) => void)({ agent: { session: { id: SESSION, header: HEADER } }, status: 'idle' })
    await vi.waitFor(async () => {
      for (const scope of [SCOPE, OWNER.id]) {
        expect(await listed(copiesDir, scope)).toContain(createHash('sha256').update(changed).digest('hex'))
        expect(await listed(copiesDir, scope)).toContain('"device":"desk-1"')
      }
    })
  })

  it("asks a member's own desktop to publish the app it keeps for the project", async () => {
    const copiesDir = await scratch()
    const api = await siteApi()
    const desktop = await host(
      MEMBER, { copiesDir, keepCopies: true, apiUrl: api.url, requestPollMs: 20 }, { sessionHandoff: devices('desk-b'), fileSync: transport() },
    )
    await files(desktop.workspace, PAGE)
    expect((await open(desktop, 'water/index.html')).status).toBe(200)
    await vi.waitFor(async () => { expect(await listed(copiesDir, SCOPE)).toContain('"device":"desk-b"') })
    await files(desktop.workspace, { 'water/app.js': 'newer()\n' })
    const cloud = await host(MEMBER, { copiesDir, apiUrl: api.url, forwardPollMs: 10, forwardAckMs: 2000 }, {
      sessionHandoff: devices('cloud', [{ device: 'desk-b', name: 'Studio Mac', present: true }]),
    })
    const asked = await post(cloud, '/api/app-preview/publish', { path: 'water/index.html' })
    expect([asked.status, await asked.json()]).toEqual([202, { forwarded: true, device: 'Studio Mac' }])
    await vi.waitFor(() => { expect(api.held.has(createHash('sha256').update('newer()\n').digest('hex'))).toBe(true) })
  })

  it("removes a deleted conversation's site from the project, and leaves it to the others when a member leaves", async () => {
    const copiesDir = await scratch()
    await keptForProject(copiesDir)
    await new PageCopies(copiesDir).keepSite(SCOPE, record())
    const erase = (mounted: Awaited<ReturnType<typeof mount>>, origin: string): void => {
      (mounted.listeners.get('session-persistence/erased') as (...args: unknown[]) => void)(HEADER, [], origin)
    }
    const leaving = await host(MEMBER, { copiesDir }, { fileSync: transport() }, registryOf(record()))
    const left = (leaving.listeners.get('sync/project-left') as (scope: string) => Promise<void>)(SCOPE)
    erase(leaving, 'synced')
    await left
    await vi.waitFor(async () => { expect(await stored(leaving)).toEqual([]) })
    expect((await new PageCopies(copiesDir).sites(SCOPE)).has(KEY)).toBe(true)

    const deleting = await host(OWNER, { copiesDir }, {}, registryOf(record()))
    erase(deleting, 'local')
    await vi.waitFor(async () => { expect((await new PageCopies(copiesDir).sites(SCOPE)).has(KEY)).toBe(false) })
    expect(await listed(copiesDir, SCOPE)).toBe('')
  })

  it('stops sharing the folders of a project the last member here left', async () => {
    const fileSync = transport()
    const sync = {
      status: () => ({ state: 'ready', protection: { locked: false } }),
      openDocument: async () => { throw new Error('not here') },
      projectMembers: () => new Set(),
    }
    const member = await host(MEMBER, { copiesDir: await scratch(), versionsDir: await scratch() }, { fileSync, sync })
    ;(member.listeners.get('sync/project-status') as (scope: string) => void)(SCOPE)
    const shared = (): string[] =>
      fileSync.share.mock.calls.filter(([folder]) => folder.owner === SCOPE).map(([folder]) => folder.id).sort()
    await vi.waitFor(() => { expect(shared()).toHaveLength(2) })
    await (member.listeners.get('sync/project-left') as (scope: string) => Promise<void>)(SCOPE)
    expect(fileSync.unshare.mock.calls.map(([id]) => id).sort()).toEqual(shared())
  })

  describe('a site another device changed', () => {
    /** Store what another device recorded of the site for the project, after this Host last settled it. */
    const elsewhere = async (copiesDir: string, fields: Partial<SiteRecord>): Promise<void> => {
      await new PageCopies(copiesDir).keepSite(SCOPE, record({ changedAt: 30, ...fields }))
    }

    it('keeps its published copy through a rename here', async () => {
      const copiesDir = await scratch()
      const here = await host(OWNER, { copiesDir }, {}, registryOf(record()))
      await files(here.workspace, PAGE)
      await elsewhere(copiesDir, { published })
      expect((await post(here, '/api/app-preview/rename', { path: 'water/index.html', name: 'calm-sea' })).status).toBe(200)
      expect(await stored(here)).toEqual([expect.objectContaining({ name: 'calm-sea', published })])
    })

    it('is the site a publish here replaces, under the name it was given there', async () => {
      const copiesDir = await scratch()
      const here = await host(OWNER, { copiesDir }, {})
      await files(here.workspace, PAGE)
      await elsewhere(copiesDir, { name: 'calm-sea' })
      expect((await post(here, '/api/app-preview/publish', { path: 'water/index.html' })).status).toBe(200)
      expect(await stored(here)).toEqual([expect.objectContaining({ name: 'calm-sea', id: 'id-desk-live' })])
    })

    it('is updated by publish_app', async () => {
      const copiesDir = await scratch()
      const here = await host(OWNER, { copiesDir }, {})
      await files(here.workspace, PAGE)
      await elsewhere(copiesDir, { published: { page: 'index.html', at: 20 } })
      expect(await runTool(here, 'publish_app', { app: 'water' }, OWNER.id)).toMatch(/^The app is updated/)
    })

    it('is taken down by Unpublish, for the page and for the conversation', async () => {
      for (const [route, fields] of [['/api/app-preview/unpublish', { path: 'water/index.html' }], ['/api/app-preview/unpublish-session', {}]] as const) {
        const copiesDir = await scratch()
        const api = await siteApi()
        const here = await host(OWNER, { copiesDir, apiUrl: api.url }, {}, registryOf(record({ claimed: true })))
        await files(here.workspace, PAGE)
        await elsewhere(copiesDir, { claimed: true, published })
        expect((await post(here, route, fields)).status).toBe(200)
        expect(api.calls.filter(one => one.startsWith('DELETE'))).toHaveLength(1)
        expect((await stored(here))[0]?.published).toBeUndefined()
      }
    })
  })

  it('records a forwarded publish under the name the site was given meanwhile', async () => {
    const copiesDir = await scratch()
    const api = await siteApi()
    await new PageCopies(copiesDir).keep(OWNER.id, KEY, [{ path: 'index.html', hash: createHash('sha256').update('x').digest('hex'), size: 1 }], async () => Buffer.from('x'), 'desk-1')
    const cloud = await host(OWNER, { copiesDir, apiUrl: api.url, forwardPollMs: 10, forwardAckMs: 5000 }, {
      sessionHandoff: devices('cloud', [{ device: 'desk-1', name: 'Studio Mac', present: true }]),
    }, registryOf(record({ claimed: true })))
    expect((await post(cloud, '/api/app-preview/publish', { path: 'water/index.html' })).status).toBe(202)
    const copies = new PageCopies(copiesDir)
    const [asked] = await copies.requests(OWNER.id)
    await copies.keepSite(OWNER.id, record({ name: 'calm-sea', claimed: true, changedAt: Date.now() + 1000 }))
    ;(cloud.listeners.get('webserver/index-inject') as (...args: unknown[]) => void)([], undefined, PAGE_REQUEST)
    await vi.waitFor(async () => { expect((await stored(cloud))[0]?.name).toBe('calm-sea') })
    await copies.answer(OWNER.id, KEY, { id: asked!.request.id, state: 'published', published: { url: 'https://calm-sea.sites.test/', at: 60 } })
    await vi.waitFor(async () => {
      expect(await stored(cloud)).toEqual([expect.objectContaining({ name: 'calm-sea', published: expect.objectContaining({ at: 60 }) as unknown })])
    })
  })

  it('gives up the name in the account directory when another device than the one that claimed it deletes the conversation', async () => {
    const api = await siteApi()
    const network = new MemorySyncNetwork()
    // Only account sync joins the two devices, as where file sync does not run.
    const device = async () => {
      const config = { copiesDir: await scratch(), apiUrl: api.url }
      const mounted = await host(OWNER, config, { sync: network.device().asSync() }, registryOf(record()))
      await files(mounted.workspace, PAGE)
      ;(mounted.listeners.get('sync/project-status') as (scope: string) => void)(SCOPE)
      return mounted
    }
    const [first, second] = [await device(), await device()]
    expect((await open(first, 'water/index.html')).status).toBe(200)
    await vi.waitFor(async () => { expect(await stored(second)).toEqual([expect.objectContaining({ claimed: true })]) })
    expect((await stored(second))[0]?.changedAt).toBeUndefined()
    ;(second.listeners.get('session-persistence/erased') as (...args: unknown[]) => void)(HEADER, [], 'local')
    await vi.waitFor(() => { expect(api.calls).toContain('DELETE /api/sites/id-desk-live') })
  })

  it('joins a scope whose status arrives while the Host is still starting', async () => {
    const network = new MemorySyncNetwork()
    const state = await scratch()
    let joined: Promise<unknown> | undefined
    await mount({
      config: { copiesDir: await scratch(), credentialsFile: join(state, 'credentials.json') },
      state,
      services: {
        identityUsers: { ...identity(OWNER), mayReach: () => true }, sessions: { get: () => ({ header: HEADER }) },
        sync: network.device().asSync(),
      },
      registry: registryOf(record()),
      listening: (name, listener) => {
        if (name !== 'sync/status') return
        // The status is announced from a timer of account sync, whenever that falls during the start.
        const announce = async (): Promise<void> => { (listener as (scope: string) => void)(OWNER.id) }
        joined = new Promise((resolve) => { setImmediate(() => { resolve(announce()) }) })
      },
    })
    await expect(joined).resolves.toBeUndefined()
  })

  describe('once its sites are settled', () => {
    /** Two members' devices that only account sync joins, where the first has settled everything it holds. */
    const settledDevice = async (services: Record<string, unknown> = {}, registry: unknown = registryOf(record())) => {
      const network = new MemorySyncNetwork()
      const copiesDir = await scratch()
      const join = async (dir: string, own: Record<string, unknown>, sites: unknown) => {
        const mounted = await host(OWNER, { copiesDir: dir }, { sync: network.device().asSync(), ...own }, sites)
        await files(mounted.workspace, PAGE)
        return mounted
      }
      const here = await join(copiesDir, services, registry)
      const opening = async (): Promise<string> => (await (await open(here, 'water/index.html')).json() as AppPreviewOpened).name
      await opening()
      // The site files were written long ago, as on a device that was not just set up.
      for (const scope of [SCOPE, OWNER.id]) await utimes(`${copiesDir}/${scope}/sites`, 1, 1)
      await opening()
      return { here, opening, copiesDir, other: () => scratch().then(dir => join(dir, {}, registryOf(record()))) }
    }

    it('opens without reading them again', async () => {
      const { opening } = await settledDevice()
      const reading = vi.spyOn(PageCopies.prototype, 'sites')
      expect(await opening()).toBe('desk-live')
      expect(reading).not.toHaveBeenCalled()
      reading.mockRestore()
    })

    it('still opens under the name another device gave it, sent as a file or through account sync', async () => {
      const { here, opening, copiesDir, other } = await settledDevice()
      await new PageCopies(copiesDir).keepSite(SCOPE, record({ name: 'from-a-file', changedAt: 30 }))
      expect(await opening()).toBe('from-a-file')
      const second = await other()
      expect((await post(second, '/api/app-preview/rename', { path: 'water/index.html', name: 'through-sync' })).status).toBe(200)
      await vi.waitFor(async () => { expect((await stored(here))[0]?.name).toBe('through-sync') })
      expect(await opening()).toBe('through-sync')
    })

    it('shares the site of a conversation that arrives on this device later', async () => {
      const late = record({ name: 'late-site', id: 'id-late', sessionId: 'late' as SiteRecord['sessionId'] })
      let arrived = false
      const { opening, copiesDir } = await settledDevice({
        sessions: { get: (id: string) => id === SESSION ? { header: HEADER } : undefined },
        sessionPersistence: { snapshot: async () => arrived ? { header: { ...HEADER, id: 'late' } } : undefined },
      }, registryOf(record(), late))
      const shared = async (): Promise<boolean> => (await new PageCopies(copiesDir).sites(SCOPE)).has(PageCopies.keyOf('late', 'water'))
      expect(await shared()).toBe(false)
      arrived = true
      await opening()
      expect(await shared()).toBe(true)
    })
  })

  it('takes over every site another device stored with one write of the registry', async () => {
    const copiesDir = await scratch()
    for (let n = 0; n < 20; n += 1) {
      await new PageCopies(copiesDir).keepSite(OWNER.id, record({ name: `site-${String(n)}-x`, id: `id-${String(n)}`, folder: `folder-${String(n)}` }))
    }
    const own = { id: SESSION, owner: OWNER.id }
    const writing = vi.spyOn(SiteNames.prototype as unknown as { save: () => Promise<void> }, 'save')
    const here = await host(OWNER, { copiesDir }, { sessions: { get: () => ({ header: own }) } })
    await files(here.workspace, PAGE)
    expect((await open(here, 'water/index.html')).status).toBe(200)
    expect((await stored(here)).length).toBe(21)
    // The second write is the opened folder's own site.
    expect(writing).toHaveBeenCalledTimes(2)
    writing.mockRestore()
  })

  it("keeps a page's new package files without reading the page's unchanged files again", async () => {
    const copiesDir = await scratch()
    const desktop = await host(OWNER, { copiesDir, keepCopies: true }, { sessionHandoff: devices('desk-1') })
    await files(desktop.workspace, {
      ...PAGE, 'water/app.js': "import './node_modules/one/index.js'", 'water/node_modules/one/index.js': '1', 'water/node_modules/two/index.js': '2',
    })
    const idle = (): void => {
      (desktop.listeners.get('agent/status') as (payload: unknown) => void)({ agent: { session: { id: SESSION, header: HEADER } }, status: 'idle' })
    }
    expect((await open(desktop, 'water/index.html')).status).toBe(200)
    await vi.waitFor(async () => { expect(await listed(copiesDir, SCOPE)).toContain('node_modules/one/index.js') })
    await files(desktop.workspace, { 'water/app.js': "import './node_modules/two/index.js'" })
    idle()
    await vi.waitFor(async () => { expect(await listed(copiesDir, SCOPE)).toContain('node_modules/two/index.js') })
    expect(await listed(copiesDir, SCOPE)).not.toContain('node_modules/one/index.js')
    // Once to find what it names, and once to keep its bytes for each of the project and the creator.
    expect(desktop.reads.filter(path => path.endsWith('water/index.html'))).toHaveLength(3)
  })

  it('keeps a publish that ends while the sites are settled with an earlier record', async () => {
    const copiesDir = await scratch()
    const api = await siteApi()
    const copies = new PageCopies(copiesDir)
    const own = { id: SESSION, owner: OWNER.id }
    const other = record({ name: 'other-site', id: 'id-other', sessionId: 'other' as SiteRecord['sessionId'], claimed: true })
    const gate = () => {
      let open = (): void => {}
      const opened = new Promise<void>((resolve) => { open = resolve })
      return { open, opened }
    }
    const [publishing, settling] = [gate(), gate()]
    let held = false
    const reading = vi.fn()
    const here = await host(OWNER, { copiesDir, apiUrl: api.url }, {
      sessions: { get: (id: string) => id === SESSION ? { header: own } : undefined },
      sessionPersistence: {
        snapshot: async () => {
          if (held) {
            reading()
            await settling.opened
          }
          return { header: { id: 'other', owner: OWNER.id } }
        },
      },
      credentials: {
        resolve: async () => {
          await publishing.opened
          return { value: 'token' }
        },
      },
    }, registryOf(other, record({ claimed: true })))
    await files(here.workspace, PAGE)
    const publish = post(here, '/api/app-preview/publish', { path: 'water/index.html' })
    await vi.waitFor(async () => { expect((await copies.sites(OWNER.id)).size).toBe(2) })
    // Another device's records: an older site for the other folder, and an earlier change of this one.
    await copies.keepSite(OWNER.id, { ...other, name: 'older-site', id: 'id-older', createdAt: 1 })
    await copies.keepSite(OWNER.id, record({ claimed: true, changedAt: 30 }))
    held = true
    injected(here.listeners, PAGE_REQUEST)
    await vi.waitFor(() => { expect(reading).toHaveBeenCalled() })
    publishing.open()
    expect((await publish).status).toBe(200)
    settling.open()
    await vi.waitFor(async () => { expect((await copies.sites(OWNER.id)).get(KEY)?.published?.at).toBe(50) })
    expect((await stored(here)).find(one => one.id === 'id-desk-live')?.published?.at).toBe(50)
  })

  it('records that the account directory holds the name a rename gave', async () => {
    const api = await siteApi()
    const here = await host(OWNER, { apiUrl: api.url }, {}, registryOf(record()))
    await files(here.workspace, PAGE)
    expect((await post(here, '/api/app-preview/rename', { path: 'water/index.html', name: 'calm-sea' })).status).toBe(200)
    expect(await stored(here)).toEqual([expect.objectContaining({ name: 'calm-sea', claimed: true })])
  })

  describe('while files another device changed are on their way', () => {
    const missing = { 'workspace/session-files-missing': vi.fn(() => ({ device: 'Studio Mac', connected: true })) }
    const cloudFor = async (held: Record<string, string>) => {
      const copiesDir = await scratch()
      const api = await siteApi()
      const bytes = Buffer.from('<h1>older</h1>')
      await new PageCopies(copiesDir).keep(OWNER.id, KEY, [{ path: 'index.html', hash: createHash('sha256').update(bytes).digest('hex'), size: bytes.length }], async () => bytes, 'desk-1')
      const cloud = await host(OWNER, { copiesDir, apiUrl: api.url, forwardPollMs: 10, forwardAckMs: 50 }, {
        ...missing, sessionHandoff: devices('cloud', [{ device: 'desk-1', name: 'Studio Mac', present: true }]),
      })
      await files(cloud.workspace, held)
      return { cloud, api }
    }

    it('asks the device that has them to publish, whether or not the folder is here', async () => {
      for (const held of [{}, PAGE]) {
        missing['workspace/session-files-missing'].mockClear()
        const { cloud } = await cloudFor(held)
        const asked = await post(cloud, '/api/app-preview/publish', { path: 'water/index.html' })
        expect([asked.status, await asked.json()]).toEqual([202, { forwarded: true, device: 'Studio Mac' }])
      }
    })

    it('publishes no older copy when that device does not answer', async () => {
      const { cloud, api } = await cloudFor({})
      expect((await post(cloud, '/api/app-preview/publish', { path: 'water/index.html' })).status).toBe(202)
      await vi.waitFor(async () => {
        expect(await (await post(cloud, '/api/app-preview/progress', { path: 'water/index.html' })).json())
          .toEqual({ progress: null, forwarded: { state: 'failed', error: 'timeout' } })
      })
      expect(api.calls.some(one => one.endsWith('/publish'))).toBe(false)
    })
  })

  describe('restoring an earlier version', () => {
    const versionsOf = async (here: Awaited<ReturnType<typeof mount>>): Promise<Array<{ version: string }>> =>
      (await (await post(here, '/api/app-preview/versions', { path: 'water/index.html' })).json() as { entries: Array<{ version: string }> }).entries
    /** A conversation whose app has one earlier version, the only one the store keeps room for. */
    const withVersion = async () => {
      const versionsDir = await scratch()
      const here = await host(OWNER, { versionsDir, maxVersions: 1 }, {}, registryOf(record()))
      await files(here.workspace, PAGE)
      const step = here.listeners.get('agent/pre-step') as (payload: unknown, next: () => Promise<unknown>) => Promise<unknown>
      const turn = { agent: { session: { id: SESSION, header: HEADER } }, turn: 1, signal: new AbortController().signal }
      await step(turn, () => Promise.resolve(undefined))
      await vi.waitFor(async () => { expect((await readdir(versionsDir, { recursive: true })).some(name => name.endsWith('.json'))).toBe(true) })
      await files(here.workspace, { 'water/app.js': 'changed again()\n' })
      const [kept] = await versionsOf(here)
      return { here, versionsDir, version: kept!.version }
    }

    it('restores the oldest version although keeping the folder as it is drops that one', async () => {
      const { here, version } = await withVersion()
      expect((await post(here, '/api/app-preview/versions/restore', { path: 'water/index.html', version })).status).toBe(200)
      expect(await readFile(join(here.workspace, 'water/app.js'), 'utf8')).toBe('go()\n')
    })

    it('changes nothing while a file of the version has yet to arrive', async () => {
      const { here, versionsDir, version } = await withVersion()
      const places = await readdir(versionsDir, { recursive: true })
      const content = places.find(name => name.endsWith(createHash('sha256').update('go()\n').digest('hex')))!
      await rm(join(versionsDir, content))
      expect((await post(here, '/api/app-preview/versions/restore', { path: 'water/index.html', version })).status).toBe(404)
      expect((await post(here, '/api/app-preview/versions/changes', { path: 'water/index.html', version })).status).toBe(404)
      expect((await versionsOf(here)).map(entry => entry.version)).toEqual([version])
      expect(here.restores).toEqual([])
    })
  })
})

describe('what a site answers', () => {
  const OWNER: User = { id: 'owner-a' }
  const TOKEN = { resolve: async () => ({ value: 'token-a' }) }
  type Host = Awaited<ReturnType<typeof mount>>

  /** Exchange a grant for the credential a site's requests carry. */
  const exchange = (port: number, hostname: string, grant: string): Promise<SiteResponse> =>
    call(port, hostname, GRANT_PATH, { method: 'POST', body: JSON.stringify({ grant }) })
  /** Open a page as the app does, and ask its site for files as the reader's browser then does. */
  const browse = async (host: Host, page: string) => {
    const opened = await (await open(host, page)).json() as AppPreviewOpened
    const port = await listen(host.host())
    const hostname = `${opened.name}${opened.hostSuffix}`
    const { credential } = JSON.parse((await exchange(port, hostname, opened.grant)).body) as { credential: string }
    const headers = (dest: string): Record<string, string> => ({ [CREDENTIAL_HEADER]: credential, 'sec-fetch-dest': dest })
    return {
      port, hostname, headers,
      ask: (path: string, dest: string, more: Record<string, string> = {}) =>
        call(port, hostname, path, { headers: { ...headers(dest), ...more } }),
    }
  }

  it('lets nobody into a folder through a name another account holds by now', async () => {
    const api = await siteApi()
    const registry = { format: 2, sites: [registered(SESSION, 'calm-sea', 'site', 'owner-before', false)] }
    const host = await mount({ registry, config: { apiUrl: api.url }, services: { identityUsers: identity({ id: 'friend' }), credentials: TOKEN } })
    await files(host.workspace, { 'site/index.html': 'private' })
    expect((await post(host, '/api/app-preview/enter', { site: 'calm-sea', to: '/' })).status).toBe(404)
  })

  it('lets an invited reader into a site a shared project\'s member holds in the directory', async () => {
    const api = await siteApi()
    const registry = { format: 2, sites: [registered(SESSION, 'calm-sea', 'site', 'owner-b', false)] }
    const reached: unknown[] = []
    const host = await mount({
      registry, config: { apiUrl: api.url },
      services: {
        identityUsers: { ...identity({ id: 'friend' }), mayReach: (header: unknown, user: unknown) => { reached.push([header, user]); return true } },
        sessions: { get: () => ({ header: { id: SESSION, owner: 'owner-b', project: 'shared' } }) }, credentials: TOKEN,
      },
    })
    await files(host.workspace, { 'site/index.html': 'shared' })
    expect((await post(host, '/api/app-preview/enter', { site: 'calm-sea', to: '/' })).status).toBe(200)
    expect(reached).toContainEqual([{ owner: 'owner-b', project: 'shared' }, { id: 'owner-a' }])
  })

  it('refuses the grant a reader got before their invitation was withdrawn', async () => {
    const api = await siteApi()
    let reader = OWNER
    const users = { ...identity(undefined), resolve: () => reader, actingUser: () => reader }
    const host = await mount({ config: { apiUrl: api.url, appUrl: 'https://chat.test' }, services: { identityUsers: users, credentials: TOKEN } })
    await files(host.workspace, { 'site/index.html': 'shared' })
    const invitation = { path: 'site/index.html', email: 'friend@example.test' }
    const { link } = await (await post(host, '/api/app-preview/invite', invitation)).json() as { link: string }
    const site = /#!site=([a-z0-9-]+)/.exec(link)?.[1] as string
    reader = { id: 'friend' }
    const { url, grant } = await (await post(host, '/api/app-preview/enter', { site, to: '/' })).json() as { url: string; grant: string }
    reader = OWNER
    expect((await post(host, '/api/app-preview/uninvite', invitation)).status).toBe(200)
    const port = await listen(host.host())
    const refused = await exchange(port, new URL(url).hostname, grant)
    expect(refused.status).toBeGreaterThanOrEqual(400)
    expect(refused.body).not.toContain('credential')
  })

  it('serves a build whose first request closed before its folder was read', async () => {
    let lookedUp = (): void => {}
    let holding = false
    const locating = async (signal: AbortSignal | undefined): Promise<void> => {
      if (!holding || signal === undefined) return
      lookedUp()
      await new Promise<void>((resolve) => {
        if (signal.aborted) resolve()
        else signal.addEventListener('abort', () => { resolve() }, { once: true })
      })
      throw Object.assign(new Error('the lookup was aborted'), { code: 'FS_ABORTED' })
    }
    const host = await mount({ config: { serveBuilds: true }, services: { identityUsers: identity(OWNER) }, locating })
    await files(host.workspace, PROJECT)
    const site = await browse(host, 'app/index.html')
    const looking = new Promise<void>((resolve) => { lookedUp = resolve })
    holding = true
    const closed = httpRequest({ host: '127.0.0.1', port: site.port, path: '/', agent: false, headers: { host: site.hostname, ...site.headers('document') } })
    closed.on('error', () => {})
    closed.end()
    await looking
    closed.destroy()
    holding = false
    // The closed request is over for the Host, too, before the browser asks for a file of the build.
    await vi.waitFor(async () => {
      const script = await site.ask('/assets/app.js', 'script')
      expect([script.status, script.body]).toEqual([200, PROJECT['app/dist/assets/app.js']])
    })
  })

  it('answers a client route with the index page of a build only the kept copy holds', async () => {
    const copiesDir = await scratch()
    const built = PROJECT['app/dist/index.html']
    await new PageCopies(copiesDir).keep(OWNER.id, PageCopies.keyOf(SESSION, 'app'), [{
      path: 'dist/index.html', hash: createHash('sha256').update(built).digest('hex'), size: Buffer.byteLength(built),
    }], () => Promise.resolve(Buffer.from(built)))
    const host = await mount({ config: { copiesDir, serveBuilds: true }, services: { identityUsers: identity(OWNER) } })
    // The project's source is here, its build is not.
    await files(host.workspace, { 'app/package.json': PROJECT['app/package.json'], 'app/index.html': PROJECT['app/index.html'] })
    const site = await browse(host, 'app/index.html')
    for (const route of ['/', '/about', '/goals/today']) {
      const page = await site.ask(route, 'document')
      expect([page.status, page.type]).toEqual([200, 'text/html; charset=utf-8'])
      expect(page.body).toContain('built page')
    }
    expect((await site.ask('/missing.js', 'script')).status).toBe(404)
  })

  it('states the same headers for a page past the size it reads whole', async () => {
    const host = await mount({ config: { maxFileBytes: 200, frameAncestors: ['https://chat.test'] }, services: { identityUsers: identity(OWNER) } })
    await files(host.workspace, { 'site/index.html': `<html><head></head><body>${'long '.repeat(100)}</body></html>`, 'site/small.html': '<html><head></head></html>' })
    const site = await browse(host, 'site/index.html')
    const stated = ({ headers }: SiteResponse): unknown[] =>
      ['content-security-policy', 'x-content-type-options', 'referrer-policy', 'x-robots-tag'].map(name => headers[name])
    const large = await site.ask('/', 'document')
    expect(large.body).toContain('long long')
    expect(stated(large)).toEqual(["frame-ancestors 'self' https://chat.test", 'nosniff', 'no-referrer', 'noindex, nofollow'])
    expect(stated(await site.ask('/small.html', 'document'))).toEqual(stated(large))
  })

  it('answers an empty file whole where a part of it is asked for', async () => {
    const host = await mount({ services: { identityUsers: identity(OWNER) } })
    await files(host.workspace, { 'site/index.html': 'page', 'site/empty.txt': '' })
    const site = await browse(host, 'site/index.html')
    for (const range of ['bytes=-5', 'bytes=0-', 'bytes=0-9']) {
      const empty = await site.ask('/empty.txt', 'empty', { range })
      expect([empty.status, empty.headers['content-length'], empty.headers['content-range']]).toEqual([200, '0', undefined])
    }
  })
})

describe('a publish from this Host', () => {
  const OWNER: User = { id: 'owner-a' }

  it('says that a file is too large, and not that the page is gone', async () => {
    const host = await mount({ config: { maxFileBytes: 20 }, services: { identityUsers: identity(OWNER) } })
    await files(host.workspace, { 'site/index.html': 'page', 'site/film.js': 'x'.repeat(40) })
    const refused = await post(host, '/api/app-preview/publish', { path: 'site/index.html' })
    expect([refused.status, await refused.json()]).toEqual([413, { error: 'file-too-large' }])
  })

  it('copies no packages but those its page loads', async () => {
    const host = await mount({ registry: REGISTRY, services: { identityUsers: identity(OWNER) } })
    await files(host.workspace, {
      'site/index.html': '<script type="module" src="./node_modules/used/index.js"></script>',
      'site/node_modules/used/index.js': 'go()', 'site/node_modules/unused/index.js': 'export default 0',
    })
    expect((await post(host, '/api/app-preview/publish', { path: 'site/index.html' })).status).toBe(200)
    const live = join(host.state, 'published', 'alpha-live', 'current', 'node_modules')
    expect(await readdir(live)).toEqual(['used'])
  })

  it('is taken down by a member of the shared project while its owner is signed in nowhere here', async () => {
    const api = await siteApi()
    const registry = { format: 2, sites: [{ ...registered(SESSION, 'desk-live', 'site', 'owner-a', true), claimed: true }] }
    for (const route of ['/api/app-preview/unpublish', '/api/app-preview/unpublish-session']) {
      const host = await mount({
        registry, config: { apiUrl: api.url },
        services: {
          identityUsers: { ...identity({ id: 'owner-b' }), mayReach: () => true },
          sessions: { get: () => ({ header: { id: SESSION, owner: 'owner-a', project: 'shared' } }) },
          credentials: { resolve: async (_ref: unknown, account: string) => account === 'owner-b' ? { value: 'token-b' } : undefined },
        },
      })
      await files(host.workspace, { 'site/index.html': 'page' })
      const removed = await post(host, route, { path: 'site/index.html' })
      expect([removed.status, await removed.json()]).toEqual([200, { published: false }])
      expect(api.calls.splice(0)).toContain('DELETE /api/sites/id-desk-live/publish')
    }
  })
})

describe('a build for Google Play', () => {
  it('is refused for an app that is no phone app before anything of it changes', async () => {
    const devices = { androidBuildTools: () => ({ sdkRoot: '/sdk', javaHome: '/java' }), snapshot: () => ({ devices: [] }) }
    const spawned: Array<readonly string[]> = []
    const subprocess = {
      resolveExecutable: (command: string) => Promise.resolve(command),
      spawn: (spec: { argv: readonly string[] }) => {
        spawned.push(spec.argv)
        throw new Error('nothing runs here')
      },
    }
    const host = await mount({
      config: { devServers: true, phoneBuildsDir: await scratch() }, services: { identityUsers: identity({ id: 'owner-a' }), devices, subprocess },
    })
    await files(host.workspace, PROJECT)
    const response = await host.routes.get('/api/app-preview/phone-build')!.fetch(new Request('http://host/api/app-preview/phone-build', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: SESSION, path: 'app/index.html', target: 'play', start: true }),
    }))
    expect([response.status, await response.json()]).toEqual([409, { error: 'not-phone-app' }])
    expect(await stat(join(host.workspace, 'app/app.json')).catch(() => undefined)).toBeUndefined()
    expect(host.restores).toEqual([])
    // No signing key was made for it either.
    expect(spawned.filter(argv => argv.includes('-genkeypair'))).toEqual([])
  })
})
