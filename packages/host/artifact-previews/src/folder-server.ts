/**
 * A read-only web server for one folder, bound to the loopback address on a free port; the preview browser keeps
 * one per page folder running while it runs. A page that loads JavaScript modules cannot run from a `file:` address, so a page on disk is
 * opened through this server instead. It serves files inside the folder only: no listings, no path outside it
 * through `..` or a symbolic link, and nothing but GET and HEAD. A file of an npm package missing from the folder's
 * `node_modules`, which file sync does not carry, is redirected to the npm CDN at the version the folder's
 * `package-lock.json` names.
 * @module @aeven/host-artifact-previews/folder-server
 */
import { createReadStream } from 'node:fs'
import { readFile, realpath, stat } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { extname, join, sep } from 'node:path'
import { pipeline } from 'node:stream/promises'

/** Content types of what web pages load; anything else is served as bytes. */
const TYPES: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.avif': 'image/avif', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2',
  '.ttf': 'font/ttf', '.otf': 'font/otf', '.wasm': 'application/wasm', '.mp4': 'video/mp4', '.webm': 'video/webm',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json',
}

/** An npm package name with an optional scope, then the path inside it. */
const PACKAGE_PATH = /^((?:@[\w.-]+\/)?[\w.-]+)\/(.+)$/u

/** Parsed `packages` map from a folder's `package-lock.json`. */
type LockPackages = Readonly<Record<string, { readonly version?: unknown }>>

/**
 * The npm CDN address of a file of an npm package that is absent from the folder's `node_modules`, at the exact
 * version the folder's `package-lock.json` names.
 * @param root - the served folder.
 * @param inside - the path below `node_modules/`.
 * @param lockPackages - returns the cached `packages` map of the folder's `package-lock.json`.
 * @returns the address, or undefined when the file is present, or the lockfile is absent or names no version.
 */
async function packageOnCdn(
  root: string, inside: string, lockPackages: () => Promise<LockPackages | undefined>,
): Promise<string | undefined> {
  const match = PACKAGE_PATH.exec(inside)
  if (match === null) return undefined
  const [, name, rest] = match as unknown as [string, string, string]
  if (await stat(join(root, 'node_modules', name)).then(() => true, () => false)) return undefined
  const version = (await lockPackages())?.[`node_modules/${name}`]?.version
  return typeof version === 'string' && /^[\w.+-]+$/u.test(version) ? `https://cdn.jsdelivr.net/npm/${name}@${version}/${rest}` : undefined
}

/** A running folder server. */
export interface FolderServer {
  /** The server's origin, such as `http://127.0.0.1:53211`. */
  readonly origin: string
  /** Stop the server. */
  close(): Promise<void>
}

/**
 * Serve one folder until closed, with its `index.html` at `/`.
 * @param folder - absolute folder path.
 * @returns the running server.
 */
export async function serveFolder(folder: string): Promise<FolderServer> {
  const root = await realpath(folder)
  const lockfile = join(root, 'package-lock.json')
  let lockCache: { readonly stamp: string | undefined; readonly packages: LockPackages | undefined } | undefined
  const lockPackages = async (): Promise<LockPackages | undefined> => {
    const info = await stat(lockfile).catch(() => undefined)
    const stamp = info?.isFile() === true ? `${String(info.mtimeMs)}:${String(info.size)}` : undefined
    if (lockCache !== undefined && lockCache.stamp === stamp) return lockCache.packages
    if (stamp === undefined) {
      lockCache = { stamp: undefined, packages: undefined }
      return undefined
    }
    let packages: LockPackages | undefined
    try {
      const lock = JSON.parse(await readFile(lockfile, 'utf8')) as { packages?: LockPackages }
      packages = lock.packages
    } catch {
      // A folder without a readable lockfile pins no version, so nothing is fetched.
      packages = undefined
    }
    lockCache = { stamp, packages }
    return packages
  }
  const server: Server = createServer((request, response) => {
    void (async () => {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        response.writeHead(405).end()
        return
      }
      let relative: string
      try {
        relative = decodeURIComponent(new URL(request.url ?? '/', 'http://local').pathname)
      } catch {
        // A path that does not decode names no file.
        response.writeHead(400).end()
        return
      }
      // A page's npm packages that file sync left out are loaded from the npm CDN at the version its lockfile names.
      if (relative.startsWith('/node_modules/')) {
        const cdn = await packageOnCdn(root, relative.slice('/node_modules/'.length), lockPackages)
        if (cdn !== undefined) {
          response.writeHead(302, { Location: cdn, 'Cache-Control': 'no-store' }).end()
          return
        }
      }
      try {
        const file = await realpath(join(root, relative === '/' ? 'index.html' : relative))
        if (file !== root && !file.startsWith(`${root}${sep}`)) throw new Error('outside the folder')
        const info = await stat(file)
        if (!info.isFile()) throw new Error('not a file')
        response.writeHead(200, {
          'Content-Type': TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream',
          'Content-Length': String(info.size),
          'Cache-Control': 'no-store',
        })
        if (request.method === 'HEAD') {
          response.end()
        } else {
          await pipeline(createReadStream(file), response).catch(() => {
            // Client disconnect or read error after headers were sent; pipeline already destroyed both streams.
          })
        }
      } catch {
        // Absent, outside the folder, or not a regular file: all read as absent.
        if (!response.headersSent) response.writeHead(404).end()
        else response.destroy()
      }
    })().catch(() => {
      if (!response.headersSent) response.writeHead(500).end()
      else response.destroy()
    })
  })
  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => { reject(error) }
    server.once('error', onError)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', onError)
      server.on('error', () => { /* keep listener attached so late socket/server errors cannot crash the process */ })
      resolve()
    })
  })
  const { port } = server.address() as AddressInfo
  return {
    origin: `http://127.0.0.1:${String(port)}`,
    close: () => new Promise<void>((resolve) => {
      server.closeAllConnections()
      server.close(() => { resolve() })
    }),
  }
}
