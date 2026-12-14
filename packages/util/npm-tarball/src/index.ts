/**
 * Download of one npm registry package version as its `.tgz` tarball, with the
 * registry's published SHA-512 `dist.integrity` verified over the bytes written.
 * Callers that fetch an optional native engine on first use share this instead
 * of shipping the engine in every installer.
 * @module @aeven/npm-tarball
 */

import { createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { rm } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as NodeReadableStream } from 'node:stream/web'

/** One npm package version to download into one file. */
export interface NpmTarballRequest {
  /** Registry base URL, such as `https://registry.npmjs.org`; trailing slashes are ignored. */
  readonly registryUrl: string
  /** Package name, scoped or unscoped. */
  readonly name: string
  /** Exact published version. */
  readonly version: string
  /** File the tarball is written to. It is removed when verification fails. */
  readonly destination: string
  /** What the package is, such as `Claude Code CLI`, used in error messages. */
  readonly label: string
  /** Aborts the metadata request and the download. */
  readonly signal?: AbortSignal
  /** Fetch implementation; defaults to the global `fetch`. */
  readonly fetchImpl?: typeof fetch
}

/**
 * Download one package version's tarball and verify it against the registry's
 * SHA-512 integrity. Rejects when the registry answers with an error status,
 * when the metadata lacks an HTTPS tarball URL or a `sha512-` integrity, or
 * when the downloaded bytes do not match it.
 * @param request - package, registry, and destination file.
 * @returns fulfillment once `destination` holds the verified tarball.
 */
export async function downloadNpmTarball(request: NpmTarballRequest): Promise<void> {
  const fetchImpl = request.fetchImpl ?? fetch
  const init = request.signal === undefined ? {} : { signal: request.signal }
  const registry = request.registryUrl.replace(/\/+$/u, '')
  const metadata = await fetchImpl(`${registry}/${encodeURIComponent(request.name)}/${encodeURIComponent(request.version)}`, init)
  if (!metadata.ok) throw new Error(`Failed to fetch ${request.label} package metadata (HTTP ${String(metadata.status)}).`)
  const { dist } = await metadata.json() as { dist?: { tarball?: unknown; integrity?: unknown } }
  const tarballUrl = dist?.tarball
  const integrity = dist?.integrity
  if (typeof tarballUrl !== 'string' || !tarballUrl.startsWith('https://')) {
    throw new Error(`${request.label} package metadata is missing an HTTPS tarball URL.`)
  }
  if (typeof integrity !== 'string' || !integrity.startsWith('sha512-')) {
    throw new Error(`${request.label} package metadata is missing a SHA-512 integrity digest.`)
  }
  const tarball = await fetchImpl(tarballUrl, init)
  if (!tarball.ok || tarball.body === null) throw new Error(`Failed to download ${request.label} (HTTP ${String(tarball.status)}).`)
  const hash = createHash('sha512')
  const body = Readable.fromWeb(tarball.body as unknown as NodeReadableStream<Uint8Array>)
  body.on('data', (chunk: Buffer) => { hash.update(chunk) })
  await pipeline(body, createWriteStream(request.destination))
  if (`sha512-${hash.digest('base64')}` !== integrity) {
    await rm(request.destination, { force: true })
    throw new Error(`${request.label} checksum verification failed (SHA-512 mismatch).`)
  }
}
