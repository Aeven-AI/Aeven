/**
 * @aeven/host-frontend-static — SPA dist server over the webserver
 * fallback seat: serves the built frontend directory plus extensionless SPA
 * routes. A readable index renders at the dist root, configured index path,
 * and missing extensionless paths; missing asset paths return 404, traversal
 * outside the dist root is 403, unknown extensions ship as octet-stream, and
 * non-GET/HEAD is 405. Content-hashed files under `assets/` are immutable for a
 * year, index responses always revalidate and carry a `Link` header naming the
 * shell's hashed files for Early Hints, and a single `Range` request is
 * answered with 206 so media elements can seek. File responses state their
 * `Content-Length`, which a CDN needs to answer ranges from its cache. Every
 * index response first passes Connection's browser authentication, then the
 * webserver's index render (structured injection rows, then raw taps).
 * Non-index assets stay public. The dist location is workspace knowledge of
 * the composing application, so `distIndex` is typically supplied through a
 * `!!js` expression, never hardcoded by a deployment.
 * @module @aeven/host-frontend-static
 */

import type { ServerResponse } from 'node:http'
import { createReadStream } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { dirname, extname, join, normalize, resolve, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'
import type { Context } from '@deepseek-ai/cordis'
import { requestOrigin } from '@aeven/host-webserver'
import z from '@deepseek-ai/schemastery'
import type {} from '@aeven/client-connection'
import type { IndexRequest } from '@aeven/host-webserver'
import { shellPreloadLink } from './early-hints.ts'

/** Stable Cordis plugin name. */
export const name = 'frontend-static'

/** Services required before the authenticated fallback seat can be claimed. */
export const inject = ['webServer', 'connection']

/** Plugin config: the dist anchor. */
export interface Config {
  /** Absolute path of index.html inside the dist root. */
  distIndex: string
}

export const Config: z<Config> = z.object({
  distIndex: z.string().required(),
})

const HTML_MIME = 'text/html; charset=utf-8'

const MIME: Record<string, string> = {
  '.html': HTML_MIME,
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  // The packed VFS image. Served as its own bytes, never as a Content-Encoding:
  // the worker inflates the body itself, and a transport-level encoding would
  // leave it inflating an already-decoded archive.
  '.gz': 'application/gzip',
}

const STATIC_MISS_CODES: ReadonlySet<string | undefined> = new Set([
  'ENOENT',
  'EISDIR',
  'ENOTDIR',
])

/** Vite writes content-hashed file names under this dist directory, so a URL there never changes bytes. */
const HASHED_ASSET_PREFIX = '/assets/'

/** The web client's service worker script, built to a fixed name at the dist root. */
const SERVICE_WORKER_PATH = '/sw.js'

/** Cache policy for content-hashed dist files. */
const IMMUTABLE_CACHE = 'public, max-age=31536000, immutable'

/**
 * Index responses are rendered per request behind authentication, so every use revalidates. `no-cache` rather
 * than `no-store` keeps the page eligible for the back/forward cache.
 */
const INDEX_CACHE = 'no-cache'

/**
 * Write an index response: no-cache, plus a `Link` header naming the shell's hashed files for Early Hints.
 * @param res - the node:http response to write.
 * @param body - the rendered index document.
 */
function writeIndex(res: ServerResponse, body: string): void {
  const link = shellPreloadLink(body)
  res.writeHead(200, { 'content-type': HTML_MIME, 'cache-control': INDEX_CACHE, ...link === undefined ? {} : { link } })
  res.end(body)
}

/**
 * Resolve a single-range `Range` header against a file size.
 * @param header - the request's `Range` header, when present.
 * @param size - byte length of the file.
 * @returns the inclusive byte span, `'unsatisfiable'`, or undefined to send the whole file.
 */
function byteRange(header: string | undefined, size: number): { start: number; end: number } | 'unsatisfiable' | undefined {
  if (header === undefined) return undefined
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  // Multi-range and other units are answered with the whole file, which RFC 9110 permits.
  if (match === null) return undefined
  const [, from = '', to = ''] = match
  if (from === '' && to === '') return undefined
  let start: number
  let end: number
  if (from === '') {
    start = Math.max(0, size - Number(to))
    end = size - 1
  } else {
    start = Number(from)
    end = to === '' ? size - 1 : Math.min(Number(to), size - 1)
  }
  if (start >= size || start > end) return 'unsatisfiable'
  return { start, end }
}

/**
 * Client-owned route roots that resolve to the SPA index: the root itself, as
 * in `/c` or `/inspiration`, and every path beneath it, as in `/c/<session>`.
 */
const SPA_ROUTE_ROOTS = ['/c', '/inspiration', '/bots', '/created', '/sign-in', '/sign-up', '/oauth-result', '/invite', '/apps/authorize'] as const

/**
 * Whether a pathname is one of the client's own routes.
 * @param pathname - decoded URL pathname of the request.
 * @returns true when a route root owns it.
 */
function isSpaRoute(pathname: string): boolean {
  return SPA_ROUTE_ROOTS.some(root => pathname === root || pathname.startsWith(`${root}/`))
}

/**
 * Serve one GET/HEAD static request from the dist root.
 * @param pathname - decoded URL pathname of the request.
 * @param res - the node:http response to write.
 * @param distRoot - absolute dist root directory (resolved by the caller).
 * @param distIndex - absolute path of index.html inside distRoot.
 * @param authorizeIndex - authenticates an index response before its bytes are read.
 * @param renderIndex - produces the index.html body (structured injection
 * rendering) for the dist root and configured index path; the origin is the one
 * the request was addressed to, absent when it stated no host.
 * @param origin - the origin the request was addressed to, or undefined when it
 * stated no host; handed to `renderIndex`.
 * @param range - the request's `Range` header, when it sent one.
 * @param headOnly - answer a HEAD request: a file's status and headers, no body.
 */
export async function serveStatic(
  pathname: string, res: ServerResponse, distRoot: string, distIndex: string,
  authorizeIndex: () => boolean,
  renderIndex: (origin?: string) => Promise<string>,
  origin?: string,
  range?: string,
  headOnly = false,
): Promise<void> {
  const target = resolve(normalize(join(distRoot, pathname)))
  // Traversal rejection: the target must be distRoot itself (`/`) or stay under
  // it. `sep`, not '/': resolve() emits backslash paths on Windows, where a '/'
  // suffix would reject every legitimate subpath as traversal.
  if (target !== distRoot && !target.startsWith(distRoot + sep)) {
    res.writeHead(403)
    res.end()
    return
  }
  let indexBody: string | undefined
  let fileSize = 0
  let type: string
  try {
    if (target === distRoot || target === distIndex) {
      if (!authorizeIndex()) return
      indexBody = await renderIndex(origin)
      type = HTML_MIME
    } else {
      const info = await stat(target)
      if (!info.isFile()) {
        const err = new Error('not a file') as NodeJS.ErrnoException
        err.code = 'EISDIR'
        throw err
      }
      fileSize = info.size
      type = MIME[extname(target)] ?? 'application/octet-stream'
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    // A missing extensionless path is a client-side route. Existing
    // directories and asset-like misses remain real 404s.
    const spaRoute = isSpaRoute(pathname)
    if (code === 'ENOENT' && spaRoute && extname(target) === '') {
      if (!authorizeIndex()) return
      writeIndex(res, await renderIndex(origin))
      return
    }
    // Only absent or non-file targets are 404; other filesystem failures reach
    // the webserver's request-failure handling.
    if (!STATIC_MISS_CODES.has(code)) throw error
    res.writeHead(404)
    res.end()
    return
  }
  if (indexBody !== undefined) {
    writeIndex(res, indexBody)
    return
  }
  const headers: Record<string, string> = { 'content-type': type, 'accept-ranges': 'bytes' }
  if (pathname.startsWith(HASHED_ASSET_PREFIX)) headers['cache-control'] = IMMUTABLE_CACHE
  // The service worker keeps one address across builds, so no cache on the way may hold an old one.
  else if (pathname === SERVICE_WORKER_PATH) headers['cache-control'] = INDEX_CACHE
  const span = byteRange(range, fileSize)
  if (span === 'unsatisfiable') {
    res.writeHead(416, { ...headers, 'content-range': `bytes */${String(fileSize)}` })
    res.end()
    return
  }
  if (span !== undefined) {
    res.writeHead(206, {
      ...headers,
      'content-range': `bytes ${String(span.start)}-${String(span.end)}/${String(fileSize)}`,
      'content-length': String(span.end - span.start + 1),
    })
    if (headOnly) {
      res.end()
      return
    }
    await pipeline(createReadStream(target, { start: span.start, end: span.end }), res).catch(() => {
      // Client disconnect or read error after headers were sent; pipeline destroyed both streams.
    })
    return
  }
  // A stated length, not a chunked body: Cloudflare answers a reader's `Range` from its cache only for a
  // response whose length it knows, and iOS plays a video only from `206` answers.
  res.writeHead(200, { ...headers, 'content-length': String(fileSize) })
  if (headOnly) {
    res.end()
    return
  }
  await pipeline(createReadStream(target), res).catch(() => {
    // Client disconnect or read error after headers were sent; pipeline destroyed both streams.
  })
}

/**
 * Claim the webserver fallback seat and serve the dist.
 * @param ctx - plugin context carrying the webServer service.
 * @param config - validated {@link Config}.
 */
export function apply(ctx: Context, config: Config): void {
  const distIndex = config.distIndex
  const distRoot = dirname(distIndex)
  // Cache the raw index.html template keyed on (mtimeMs, size) so SPA requests avoid repeated disk reads
  // while still picking up live rebuilds immediately.
  let cachedIndex: { mtimeMs: number; size: number; html: string } | undefined
  const readIndexTemplate = async (): Promise<string> => {
    const info = await stat(distIndex)
    if (cachedIndex !== undefined && cachedIndex.mtimeMs === info.mtimeMs && cachedIndex.size === info.size) {
      return cachedIndex.html
    }
    const html = await readFile(distIndex, 'utf8')
    cachedIndex = { mtimeMs: info.mtimeMs, size: info.size, html }
    return html
  }
  // The dist is built with a relative base so the same files mount under any
  // static directory; served pages also answer deep SPA-fallback paths, where
  // relative asset URLs would resolve under the request directory, so the
  // served form anchors them at the site root ahead of every URL-bearing tag.
  const renderIndex = async (origin?: string, request?: IndexRequest): Promise<string> => {
    const body = ctx.webServer.renderIndex(await readIndexTemplate(), origin, request)
    return body.replace(/<head(?:\s[^>]*)?>/i, open => `${open}<base href="/">`)
  }
  ctx.effect(() => ctx.webServer.registerFallback(async (req, res) => {
    // Non-GET/HEAD without a matching named route is 405 (fallback-only
    // semantics: named routes own their method handling).
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405)
      res.end()
      return
    }
    /* v8 ignore next -- node:http always sets url on server requests */
    const rawPath = new URL(req.url ?? '/', 'http://x').pathname
    await serveStatic(
      decodeURIComponent(rawPath),
      res,
      distRoot,
      distIndex,
      () => ctx.connection.authorizeIndex(req, res),
      // The page request rides along so a subscriber can render the reader's own preferences.
      origin => renderIndex(origin, { headers: req.headers }),
      // The Host knows which spelling the page arrived on; handing it to the
      // injection table is what lets a subscriber state deployment URLs under
      // that spelling instead of the client repairing them afterwards.
      requestOrigin(req),
      req.headers.range,
      req.method === 'HEAD',
    )
  }), 'frontend-static: fallback seat')
}
