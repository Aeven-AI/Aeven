/**
 * REAL-composition coverage: a test-only cordis.yml booted through the
 * vendored Loader mounts the webserver and frontend-static rows, and every
 * assertion observes the served HTTP surface — asset serving, index and SPA
 * entry points with index taps, 404 misses, traversal rejection, 405 on non-
 * GET/HEAD, and seat release on fiber disposal (HMR safety).
 */

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import Include from '@deepseek-ai/cordis-plugin-include'
import * as Connection from '@aeven/client-connection'
import LocalCredentials from '@aeven/credentials-local'
import HttpServer from '@aeven/host-webserver'
import { ServerResponse } from 'node:http'
import * as FrontendStatic from '../src/index.ts'

let root: string | undefined
let context: Context | undefined

afterEach(async () => {
  await context?.fiber.dispose()
  context = undefined
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

/** Write a dist fixture and the authenticated Web rows, then boot them through the real Loader. */
async function loadComposition(): Promise<Context> {
  root = await mkdtemp(join(tmpdir(), 'avn-frontend-static-'))
  const dist = join(root, 'dist')
  await mkdir(dist)
  const distIndex = join(dist, 'index.html')
  await writeFile(distIndex, '<head></head><body>shell</body>')
  await writeFile(join(dist, 'app.js'), 'export {}')
  await writeFile(join(dist, 'blob.bin'), 'BLOB')
  await writeFile(join(dist, 'runtime.wasm'), 'WASM')
  await writeFile(join(dist, 'manifest.webmanifest'), '{}')
  await mkdir(join(dist, 'empty'))
  const configPath = join(root, 'cordis.yml')
  await writeFile(configPath, [
    "- name: '@aeven/credentials-local'",
    '  config:',
    `    path: '${join(root, '.credentials.yaml')}'`,
    '    watch: false',
    "- name: '@aeven/host-webserver'",
    '  config:',
    "    host: '127.0.0.1'",
    '    port: 0',
    "- name: '@aeven/client-connection'",
    '- id: frontend',
    "  name: '@aeven/host-frontend-static'",
    '  config:',
    `    distIndex: '${distIndex}'`,
    '',
  ].join('\n'))

  context = new Context()
  context.baseUrl = pathToFileURL(root).href + '/'
  await context.plugin(Loader)
  context.loader.builtins.include = Include
  const modules = new Map<string, unknown>([
    ['@aeven/credentials-local', LocalCredentials],
    ['@aeven/host-webserver', HttpServer],
    ['@aeven/client-connection', Connection],
    ['@aeven/host-frontend-static', FrontendStatic],
  ])
  context.loader.internal = {
    version: 'v2',
    async import(specifier: string) {
      if (!modules.has(specifier)) throw new Error(`unexpected Loader import: ${specifier}`)
      return modules.get(specifier)
    },
  } as unknown as NonNullable<typeof context.loader.internal>
  await context.loader.create({
    name: 'cordis:include',
    config: { path: pathToFileURL(configPath).href },
  })
  await context.loader.await()
  return context
}

/** GET (by default) one path against the running server; returns status, content-type, and a body prefix. */
async function request(port: number, path: string, init?: RequestInit): Promise<{ status: number; type: string | null; body: string }> {
  const response = await fetch(`http://127.0.0.1:${String(port)}${path}`, init)
  return {
    status: response.status,
    type: response.headers.get('content-type'),
    // Window wide enough to keep index body markers visible behind the
    // served prelude (base anchor + injection rows + boot-readiness tail).
    body: (await response.text()).slice(0, 200),
  }
}

describe('real Loader composition', () => {
  it('serves explicit index entries and files while preserving HTTP error semantics', { timeout: 15_000 }, async () => {
    const loaded = await loadComposition()
    const unloaded = [...loaded.loader.entries()]
      .filter(entry => entry.fiber === undefined && !entry.disabled)
      .map(entry => entry.options.name)
    expect(unloaded).toEqual([])
    const server = loaded.webServer
    const port = server.port
    const launchUrl = loaded.connection.authenticatedUrl(`http://127.0.0.1:${String(port)}`)
    const exchange = await fetch(launchUrl, { redirect: 'manual' })
    expect(exchange.status).toBe(303)
    expect(exchange.headers.get('location')).toBe('/')
    const setCookie = exchange.headers.get('set-cookie')
    if (setCookie === null) throw new Error('authenticated frontend did not set a cookie')
    const cookie = setCookie.split(';', 1)[0]!
    const authenticated = (init?: RequestInit): RequestInit => {
      const headers = new Headers(init?.headers)
      headers.set('cookie', cookie)
      return { ...init, headers }
    }

    expect(await request(port, '/')).toMatchObject({
      status: 401,
      type: 'text/plain; charset=utf-8',
      body: 'avn web authentication required; reopen the URL printed by avn web.\n',
    })

    // Real assets with their MIME types; a live rebuild is served on the next read.
    expect(await request(port, '/app.js')).toMatchObject({ status: 200, type: 'text/javascript; charset=utf-8', body: 'export {}' })
    expect(await request(port, '/manifest.webmanifest')).toMatchObject({
      status: 200,
      type: 'application/manifest+json',
      body: '{}',
    })
    expect(await request(port, '/app.js', { method: 'HEAD' })).toEqual({
      status: 200,
      type: 'text/javascript; charset=utf-8',
      body: '',
    })
    await writeFile(join(root!, 'dist', 'app.js'), 'export const rebuilt = true')
    expect(await request(port, '/app.js')).toMatchObject({ status: 200, body: 'export const rebuilt = true' })

    // Whole and partial answers state their length: Cloudflare answers a reader's byte range from its cache only
    // for a response whose length it knows, and iOS plays video only from partial answers.
    const whole = await fetch(`http://127.0.0.1:${String(port)}/app.js`)
    expect(whole.headers.get('content-length')).toBe('27')
    const part = await fetch(`http://127.0.0.1:${String(port)}/app.js`, { headers: { range: 'bytes=0-5' } })
    expect(part.status).toBe(206)
    expect(part.headers.get('content-range')).toBe('bytes 0-5/27')
    expect(part.headers.get('content-length')).toBe('6')
    expect(await part.text()).toBe('export')

    // WebAssembly ships under its own type, which streaming compilation requires.
    expect(await request(port, '/runtime.wasm')).toMatchObject({ status: 200, type: 'application/wasm', body: 'WASM' })

    // Unknown extension ships as octet-stream.
    expect(await request(port, '/blob.bin')).toMatchObject({ status: 200, type: 'application/octet-stream', body: 'BLOB' })

    // A client route is the shell too, so it answers the authentication
    // challenge rather than the shell's bytes: the miss that routes it there
    // must not become a way to read the app unauthenticated.
    expect(await request(port, '/c/session-1')).toMatchObject({
      status: 401,
      type: 'text/plain; charset=utf-8',
    })

    // Root, index, and extensionless client routes render the authenticated
    // app shell through registered taps.
    const untap = server.tapIndex(html => html.replace('<head>', '<head><script>window.__T__=1</script>'))
    for (const path of ['/', '/index.html', '/?fixture', '/c/session-1', '/inspiration', '/created', '/invite/0123456789abcdef0123456789abcdef']) {
      const got = await request(port, path, authenticated())
      expect(got.status).toBe(200)
      expect(got.type).toBe('text/html; charset=utf-8')
      expect(got.body).toContain('__T__')
      expect(got.body).toContain('shell')
    }
    expect(await request(port, '/', authenticated({ method: 'HEAD' }))).toEqual({
      status: 200,
      type: 'text/html; charset=utf-8',
      body: '',
    })
    untap()
    expect((await request(port, '/', authenticated())).body).not.toContain('__T__')

    // A missing configured index follows the same empty-404 contract for both
    // of its public entry paths and for both supported methods.
    await rm(join(root!, 'dist', 'index.html'))
    for (const path of ['/', '/index.html']) {
      const get = await request(port, path, authenticated())
      const head = await request(port, path, authenticated({ method: 'HEAD' }))
      expect(get).toEqual({ status: 404, type: null, body: '' })
      expect(head).toEqual(get)
    }

    // Existing directories, paths below files, and static-resource misses are
    // empty 404s for both GET and HEAD; none can be mistaken for the HTML shell.
    const ordinaryMisses = ['/no/such/route', '/empty', '/app.js/child']
    const assetMisses = [
      '/missing.js',
      '/missing.css',
      '/missing.mjs',
      '/missing.js.map',
      '/missing.webmanifest',
      '/missing.manifest',
    ]
    for (const path of [...ordinaryMisses, ...assetMisses]) {
      const get = await request(port, path)
      const head = await request(port, path, { method: 'HEAD' })
      expect(get).toEqual({ status: 404, type: null, body: '' })
      expect(head).toEqual(get)
    }
    expect(await request(port, '/api/no/such/route', authenticated())).toEqual({
      status: 404,
      type: 'text/plain;charset=UTF-8',
      body: 'not found',
    })

    // Traversal outside the dist root is 403, non-GET/HEAD is 405, and a
    // malformed filesystem target still reaches the webserver's 400 guard.
    expect((await request(port, '/..%2f..%2fetc%2fpasswd')).status).toBe(403)
    expect((await request(port, '/app.js', { method: 'POST' })).status).toBe(405)
    expect((await request(port, '/bad%00path')).status).toBe(400)

    // HMR safety: disposing the frontend row releases the fallback seat (the
    // unclaimed webserver answers 404) and the seat is claimable again.
    const frontendEntry = [...loaded.loader.entries()].find(e => e.options.id === 'frontend')
    expect(frontendEntry).toBeDefined()
    await frontendEntry!.fiber?.dispose()
    expect((await request(port, '/no/such/route')).status).toBe(404)
    expect(() => server.registerFallback(() => {})).not.toThrow()
  })
})

describe('index renders carry the request origin', () => {
  it('hands it to the injection table the composed server emits', async () => {
    const composed = await loadComposition()
    try {
      const seen: (string | undefined)[] = []
      composed.on('webserver/index-inject', (_table, origin) => { seen.push(origin) })
      composed.webServer.renderIndex('<html><head></head><body></body></html>', 'http://localhost:3060')

      expect(seen).toEqual(['http://localhost:3060'])
    } finally {
      await composed.fiber.dispose()
    }
  })

  it('forwards the origin into the renderer', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'avn-frontend-origin-'))
    try {
      const distIndex = join(dir, 'index.html')
      await writeFile(distIndex, '<html><head></head><body></body></html>')
      const seen: (string | undefined)[] = []
      const response = new ServerResponse({ method: 'GET', headers: {} } as never)
      response.writeHead = () => response
      response.end = () => response

      await FrontendStatic.serveStatic('/', response, dir, distIndex, () => true,
        async (origin) => { seen.push(origin); return '<html></html>' }, 'http://localhost:3060')

      expect(seen).toEqual(['http://localhost:3060'])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('serves the service worker uncached and a hashed asset as immutable', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'avn-frontend-worker-'))
    try {
      await mkdir(join(dir, 'assets'), { recursive: true })
      await writeFile(join(dir, 'sw.js'), 'self.addEventListener("fetch", () => {})')
      await writeFile(join(dir, 'assets', 'index-abc.js'), 'export {}')
      const cacheOf = async (pathname: string): Promise<string | undefined> => {
        let headers: Record<string, string> = {}
        const response = new ServerResponse({ method: 'GET', headers: {} } as never)
        response.writeHead = ((_status: number, sent?: Record<string, string>) => { headers = sent ?? {}; return response }) as never
        response.end = () => response
        // A HEAD answer carries the same headers without streaming a body into this socket-less response.
        await FrontendStatic.serveStatic(
          pathname, response, dir, join(dir, 'index.html'), () => true, async () => '<html></html>', undefined, undefined, true,
        )
        return headers['cache-control']
      }
      expect(await cacheOf('/sw.js')).toBe('no-cache')
      expect(await cacheOf('/assets/index-abc.js')).toContain('immutable')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
