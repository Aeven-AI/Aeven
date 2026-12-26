/**
 * A project folder as an offer carries it: every file split into chunks, each chunk and the file list encrypted with
 * the offer's content key, and the result as blobs named by the SHA-256 of their ciphertext.
 *
 * Building writes the blobs to a scratch folder so a large project never sits in memory at once; importing writes each
 * file chunk by chunk as its blobs arrive. The file list names relative paths only, and import refuses any path that
 * would leave the target folder.
 * @module @aeven/host-project-offer/bundle
 */

import { createHash } from 'node:crypto'
import { mkdir, open as openFile, readdir, stat, writeFile, chmod } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { z } from 'zod'
import { conflictOriginal } from '@aeven/file-sync'
import { openInside } from '@aeven/home-paths'
import { open, seal } from '@aeven/sync-vault'
import { WORKSPACE_MARKER } from '@aeven/workspace'

/** Associated data of every blob, so a blob of an offer never opens as anything else sealed under the same key. */
const BLOB_AAD = new TextEncoder().encode('aeven-offer/blob')

/** One relative path segment a file list may name. */
const SEGMENT = /^(?!\.{1,2}$)[^/\\\0]{1,255}$/

const manifestSchema = z.object({
  version: z.literal(1),
  files: z.array(z.object({
    path: z.string().min(1).max(4096).refine(path => path.split('/').every(segment => SEGMENT.test(segment)), 'unsafe path'),
    size: z.number().int().nonnegative(),
    executable: z.boolean(),
    chunks: z.array(z.string().regex(/^[0-9a-f]{64}$/)),
  })),
})

/** The decrypted file list of an offer. */
export type BundleManifest = z.infer<typeof manifestSchema>

/** One blob of a built bundle. */
export interface BuiltBlob {
  /** SHA-256 of its ciphertext. */
  readonly hash: string
  /** Its size, in bytes. */
  readonly size: number
  /** Where the ciphertext was written. */
  readonly path: string
}

/** A built bundle. */
export interface BuiltBundle {
  /** The hash of the blob holding the encrypted file list. */
  readonly manifest: string
  /** Every blob, the file list's included. */
  readonly blobs: readonly BuiltBlob[]
}

/** How a bundle is built. */
export interface BuildOptions {
  /** File and folder names left out wherever they appear, such as `node_modules`. */
  readonly excludes: readonly string[]
  /** Largest plaintext chunk, in bytes. */
  readonly chunkBytes: number
  /** Largest total plaintext, in bytes. */
  readonly maxBytes: number
  /** The offer's 32-byte content key. */
  readonly contentKey: Uint8Array
  /** An empty folder the blobs are written to. */
  readonly scratch: string
  /**
   * Files whose bytes the bundle carries instead of what the folder holds at that path, or in addition to the
   * folder's files when the path holds none; relative paths with `/`.
   */
  readonly replaced: ReadonlyMap<string, Uint8Array>
  /** Folders left out with everything in them, by relative path with `/`, such as one app's build output. */
  readonly leftOut: ReadonlySet<string>
}

/** The project holds more than one offer may carry. */
export class BundleTooLargeError extends Error {
  override name = 'BundleTooLargeError'
}

/**
 * The regular files under a folder, relative paths with `/`, leaving out excluded names, every symbolic link, and the
 * other versions of files the sender's devices changed apart.
 * @param root - the folder.
 * @param excludes - names left out wherever they appear.
 * @param leftOut - folders left out with everything in them, by relative path with `/`.
 * @returns the files, in a stable order.
 */
export async function filesUnder(root: string, excludes: ReadonlySet<string>, leftOut: ReadonlySet<string> = new Set()): Promise<string[]> {
  const found: string[] = []
  const walk = async (dir: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true })
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (excludes.has(entry.name)) continue
      const full = join(dir, entry.name)
      if (leftOut.has(relative(root, full).split(sep).join('/'))) continue
      if (entry.isDirectory()) await walk(full)
      else if (entry.isFile() && conflictOriginal(entry.name) === undefined) found.push(relative(root, full).split(sep).join('/'))
    }
  }
  await walk(root)
  return found
}

/**
 * Encrypt one plaintext into a blob in the scratch folder.
 * @param plaintext - the bytes.
 * @param options - the content key and scratch folder.
 * @returns the blob.
 */
async function writeBlob(plaintext: Uint8Array, options: BuildOptions): Promise<BuiltBlob> {
  const ciphertext = seal(options.contentKey, plaintext, BLOB_AAD)
  const hash = createHash('sha256').update(ciphertext).digest('hex')
  const path = join(options.scratch, hash)
  await writeFile(path, ciphertext)
  return { hash, size: ciphertext.length, path }
}

/**
 * Build the bundle of a project folder. The workspace marker never travels: it names the sender's workspace, and the
 * recipient's folder belongs to a workspace of its own.
 * @param root - the folder.
 * @param options - what to leave out, the chunk and size limits, the content key, and the scratch folder.
 * @returns the bundle.
 * @throws {BundleTooLargeError} when the folder's files exceed `maxBytes`.
 */
export async function buildBundle(root: string, options: BuildOptions): Promise<BuiltBundle> {
  const blobs: BuiltBlob[] = []
  const files: BundleManifest['files'] = []
  let total = 0
  const count = (size: number): void => {
    total += size
    if (total > options.maxBytes) throw new BundleTooLargeError(`the project holds more than ${options.maxBytes} bytes`)
  }
  const onDisk = await filesUnder(root, new Set([...options.excludes, WORKSPACE_MARKER]), options.leftOut)
  for (const path of onDisk) {
    const replacement = options.replaced.get(path)
    if (replacement !== undefined) {
      count(replacement.length)
      files.push({ path, size: replacement.length, executable: false, chunks: await writeChunks(replacement, options, blobs) })
      continue
    }
    const file = join(root, ...path.split('/'))
    // A file past the limit refuses the copy before any of it is read.
    const listed = (await stat(file)).size
    if (total + listed > options.maxBytes) count(listed)
    let read: ReadFile | undefined
    for (let attempt = 0; read === undefined && attempt < READ_ATTEMPTS; attempt++) read = await readWhole(root, file, options)
    if (read === undefined) throw new Error(`project file ${path} kept changing while the copy read it`)
    count(read.size)
    blobs.push(...read.blobs)
    files.push({ path, size: read.size, executable: read.executable, chunks: read.blobs.map(blob => blob.hash) })
  }
  const present = new Set(onDisk)
  for (const [path, bytes] of [...options.replaced].sort(([a], [b]) => a.localeCompare(b))) {
    if (present.has(path)) continue
    count(bytes.length)
    files.push({ path, size: bytes.length, executable: false, chunks: await writeChunks(bytes, options, blobs) })
  }
  const manifest: BundleManifest = { version: 1, files }
  const listed = await writeBlob(new TextEncoder().encode(JSON.stringify(manifest)), options)
  blobs.push(listed)
  return { manifest: listed.hash, blobs }
}

/** Reads of one file a copy makes before it refuses the send: a file written meanwhile is read again. */
const READ_ATTEMPTS = 3

/** One file read whole into chunk blobs. */
interface ReadFile {
  readonly size: number
  readonly executable: boolean
  readonly blobs: readonly BuiltBlob[]
}

/**
 * Read one file into chunk blobs while its size and modification time stay the same.
 * @param root - the project folder, which the opened file must lie in.
 * @param file - the file's path.
 * @param options - the chunk size, content key and scratch folder.
 * @returns the file's chunks, or undefined when it changed while it was read; that read's blobs are dropped.
 * @throws when the file is gone, or was replaced by a link that leads out of the folder since the folder was listed.
 */
async function readWhole(root: string, file: string, options: BuildOptions): Promise<ReadFile | undefined> {
  const handle = await openInside(root, file)
  if (handle === undefined) throw new Error(`project file ${file} is no file inside the project folder`)
  try {
    const before = await handle.stat()
    const blobs: BuiltBlob[] = []
    const buffer = Buffer.alloc(Math.min(options.chunkBytes, Math.max(before.size, 1)))
    let position = 0
    while (position < before.size) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, position)
      if (bytesRead === 0) break
      blobs.push(await writeBlob(buffer.subarray(0, bytesRead), options))
      position += bytesRead
    }
    const after = await handle.stat()
    if (position !== before.size || after.size !== before.size || after.mtimeMs !== before.mtimeMs) return undefined
    return { size: position, executable: (before.mode & 0o100) !== 0, blobs }
  } finally {
    await handle.close()
  }
}

/**
 * Encrypt bytes held in memory as chunk blobs.
 * @param bytes - the file's bytes.
 * @param options - the chunk size, content key and scratch folder.
 * @param blobs - the bundle's blobs, which the new ones join.
 * @returns the chunks' hashes, in order.
 */
async function writeChunks(bytes: Uint8Array, options: BuildOptions, blobs: BuiltBlob[]): Promise<string[]> {
  const chunks: string[] = []
  for (let at = 0; at < bytes.length; at += options.chunkBytes) {
    const blob = await writeBlob(bytes.subarray(at, at + options.chunkBytes), options)
    blobs.push(blob)
    chunks.push(blob.hash)
  }
  return chunks
}

/**
 * Decrypt one downloaded blob after checking it is the blob its hash names.
 * @param hash - the blob's SHA-256.
 * @param ciphertext - the downloaded bytes.
 * @param contentKey - the offer's content key.
 * @returns the plaintext.
 * @throws {Error} when the bytes do not have the hash, or fail authentication.
 */
export function openBlob(hash: string, ciphertext: Uint8Array, contentKey: Uint8Array): Uint8Array {
  if (createHash('sha256').update(ciphertext).digest('hex') !== hash) throw new Error('project offer: a blob does not match its hash')
  return open(contentKey, ciphertext, BLOB_AAD)
}

/**
 * Read an offer's file list.
 * @param plaintext - the decrypted manifest blob.
 * @returns the file list.
 * @throws {Error} when it is malformed or names a path outside the project.
 */
export function readManifest(plaintext: Uint8Array): BundleManifest {
  return manifestSchema.parse(JSON.parse(new TextDecoder().decode(plaintext)))
}

/**
 * Write an offer's files into a folder.
 * @param target - the folder, created when missing.
 * @param manifest - the file list.
 * @param blob - downloads and decrypts one chunk.
 * @throws {Error} when a file exists already, or its chunks do not add up to the size the list names.
 */
export async function importBundle(target: string, manifest: BundleManifest, blob: (hash: string) => Promise<Uint8Array>): Promise<void> {
  await mkdir(target, { recursive: true })
  for (const file of manifest.files) {
    const segments = file.path.split('/')
    const path = join(target, ...segments)
    await mkdir(join(target, ...segments.slice(0, -1)), { recursive: true })
    const handle = await openFile(path, 'wx')
    try {
      let written = 0
      for (const hash of file.chunks) {
        const chunk = await blob(hash)
        await handle.writeFile(chunk)
        written += chunk.length
      }
      if (written !== file.size) throw new Error(`project offer: ${file.path} holds ${written} bytes, not the ${file.size} its list names`)
    } finally {
      await handle.close()
    }
    if (file.executable) await chmod(path, 0o755)
  }
}
