/** Content-addressed, owner-private local attachment storage. */

import { createHash, randomUUID } from 'node:crypto'
import { constants, createReadStream } from 'node:fs'
import { chmod, link, mkdir, open, readFile, unlink } from 'node:fs/promises'
import type { FileHandle } from 'node:fs/promises'
import { dirname, join, parse, resolve } from 'node:path'
import {
  AttachmentError,
  AttachmentId,
} from '@aeven/attachment'
import type {
  ImageAttachmentLimits,
  ImageAttachmentRef,
  SaveImageAttachment,
  StoredImageAttachment,
} from '@aeven/attachment'
import { normalizeImage } from './normalization.ts'
import type { NormalizationPolicy } from './normalization.ts'
import { detectImage, probeImage } from './image.ts'
import type { DetectedImage } from './image.ts'

const ID_PATTERN = /^sha256:([a-f0-9]{64})$/
const durableHomes = new Set<string>()

function digest(data: Uint8Array): string {
  return createHash('sha256').update(data).digest('hex')
}

function displayName(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  // Strip both separator styles by hand: a POSIX host treats `\` as an
  // ordinary character, so path.basename would keep a Windows client's full
  // local path and leak it into the reference and the session log.
  const leaf = value.slice(Math.max(value.lastIndexOf('/'), value.lastIndexOf('\\')) + 1)
  const clean = leaf.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 255)
  return clean === '' ? undefined : clean
}

function ensureReference(ref: ImageAttachmentRef): string {
  const match = ID_PATTERN.exec(String(ref.attachmentId))
  if (match?.[1] === undefined) throw new AttachmentError('Attachment reference is invalid.', 'INVALID_ATTACHMENT_REF')
  return match[1]
}

/**
 * Derive the absolute immutable-object path for one normalized attachment.
 * @param root - absolute `AVN_HOME/attachments/v1` root.
 * @param ref - durable normalized attachment reference.
 * @returns provider-local path without reading the object.
 */
export function normalizedImagePath(root: string, ref: ImageAttachmentRef): string {
  return objectPath(root, ensureReference(ref))
}

async function inspectMetadata(
  data: Uint8Array,
  declaredMediaType: ImageAttachmentRef['mediaType'],
  limits: ImageAttachmentLimits,
): Promise<DetectedImage> {
  if (data.byteLength === 0) throw new AttachmentError('Image is empty.', 'INVALID_IMAGE')
  const detected = await detectImage(data, { maxPixels: limits.maxImagePixels, maxDimension: limits.maxImageDimension })
  if (detected.mediaType !== declaredMediaType) throw new AttachmentError('Declared image type does not match its bytes.', 'IMAGE_TYPE_MISMATCH')
  return detected
}

/**
 * Run the full admission policy for one image without touching storage,
 * including normalization: a batch whose members all validate cannot later
 * be refused by the normalized image byte cap during publication.
 * @param input - encoded bytes and declared metadata.
 * @param limits - resolved source admission policy.
 * @param policy - resolved normalization policy.
 * @returns completion after the raster has been decoded and its normalized version proven to fit.
 */
export async function validateImageFile(
  input: SaveImageAttachment,
  limits: ImageAttachmentLimits,
  policy: NormalizationPolicy,
): Promise<void> {
  await prepareImageFile(input, limits, policy)
}

/** Fully prepared normalized object, verified before any batch member is persisted. */
export interface PreparedImageFile {
  /** Deterministic normalized bytes whose digest is {@link ref.attachmentId}. */
  data: Uint8Array
  /** Durable reference describing {@link data}. */
  ref: ImageAttachmentRef
}

/**
 * Decode, normalize, and verify one submitted image without touching storage.
 * @param input - submitted encoded bytes and declared media type.
 * @param limits - source admission policy.
 * @param policy - independent normalization policy.
 * @returns immutable reference facts beside bytes ready for atomic publication.
 */
export async function prepareImageFile(
  input: SaveImageAttachment,
  limits: ImageAttachmentLimits,
  policy: NormalizationPolicy,
): Promise<PreparedImageFile> {
  if (input.data.byteLength > limits.maxImageBytes) {
    throw new AttachmentError('Image exceeds the configured byte limit.', 'IMAGE_TOO_LARGE')
  }
  const detected = await inspectMetadata(input.data, input.mediaType, limits)
  const normalized = await normalizeImage(input.data, detected, policy)
  const sha256 = digest(normalized.data)
  const name = displayName(input.name)
  const downscaled = detected.width !== normalized.width || detected.height !== normalized.height
  return {
    data: normalized.data,
    ref: {
      attachmentId: AttachmentId(`sha256:${sha256}`),
      mediaType: normalized.mediaType,
      width: normalized.width,
      height: normalized.height,
      bytes: normalized.data.byteLength,
      ...(name !== undefined ? { name } : {}),
      ...downscaled ? { originalDimensions: { width: detected.width, height: detected.height } } : {},
    },
  }
}

/**
 * Make a directory's entries durable (fsync on a read-only directory handle).
 * A synced file alone does not survive a crash when its directory entry never
 * reached storage, so the publication directory is synced before a durable
 * reference is reported.
 */
async function syncDirectory(path: string): Promise<void> {
  /* v8 ignore next -- Windows cannot open directory handles; NTFS metadata journaling owns entry durability there. */
  if (process.platform === 'win32') return
  /* v8 ignore start -- Windows cannot exercise directory fsync; POSIX behavior tests enforce this peer. */
  const handle = await open(path, constants.O_RDONLY)
  try {
    await handle.sync()
  } finally {
    await handle.close()
  }
  /* v8 ignore stop */
}

/**
 * Create one private directory tree and persist every ancestor entry up to a
 * caller-vouched durable boundary. The walk deliberately ignores what mkdir
 * reports as newly created: a concurrent first save can create a level this
 * process then merely observes, so "already existed" is not "already durable"
 * — the entry may still be unsynced in the creator, and a crash would drop a
 * directory the session checkpoint already references. Re-syncing a durable
 * entry is harmless; skipping an unsynced one is not.
 * @param path - absolute directory to create.
 * @param boundary - absolute ancestor the caller vouches is already durable.
 */
async function ensureDurableDirectory(path: string, boundary: string): Promise<void> {
  const target = resolve(path)
  const stop = resolve(boundary)
  await mkdir(target, { recursive: true, mode: 0o700 })
  await chmod(target, 0o700)
  let level = target
  while (level !== stop) {
    const parent = dirname(level)
    await syncDirectory(parent)
    /* v8 ignore next -- filesystem-root guard: callers pass a boundary that is an ancestor of path, so the walk reaches it first. */
    if (parent === level) return
    level = parent
  }
}

/**
 * Establish this process's proof that one AVN_HOME entry and every ancestor
 * below the filesystem root are durable. Mere existence is insufficient: a
 * concurrent process may have created the directory but not synced its parent.
 */
async function ensureDurableHome(path: string): Promise<string> {
  const home = resolve(path)
  if (!durableHomes.has(home)) {
    await ensureDurableDirectory(home, parse(home).root)
    durableHomes.add(home)
  }
  return home
}

/**
 * Publish one already verified normalized image below a versioned attachment root.
 * @param root - absolute `AVN_HOME/attachments/v1` root.
 * @param prepared - deterministic normalized bytes and reference.
 * @returns durable content-addressed normalized image reference.
 */
export async function commitPreparedImageFile(
  root: string,
  prepared: PreparedImageFile,
): Promise<ImageAttachmentRef> {
  const normalized = prepared.data
  const sha256 = ensureReference(prepared.ref)
  if (digest(normalized) !== sha256 || normalized.byteLength !== prepared.ref.bytes) {
    throw new AttachmentError('Prepared attachment bytes do not match their reference.', 'ATTACHMENT_CORRUPT')
  }
  await publishObject(root, sha256, normalized)
  return prepared.ref
}

/**
 * The lowercase hex SHA-256 of one file, read as a stream.
 * @param path - the file.
 * @returns its digest.
 */
async function digestFile(path: string): Promise<string> {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path)) hash.update(chunk as Uint8Array)
  return hash.digest('hex')
}

/**
 * Durably publish one immutable content-addressed object whose bytes `write` puts into a private staging file. An
 * existing object with the same address is verified instead of rewritten.
 * @param root - absolute `AVN_HOME/attachments/v1` root.
 * @param write - writes the object's bytes to the open staging file and returns their lowercase hex digest.
 * @returns the digest `write` returned, once the object is durable under it.
 */
async function publishStaged(root: string, write: (staging: FileHandle) => Promise<string>): Promise<string> {
  const staging = join(root, 'tmp')
  // Establish AVN_HOME itself against the filesystem root once per process.
  // Every process performs that proof independently, so observing a directory
  // another process created can never be mistaken for durable publication.
  const boundary = await ensureDurableHome(dirname(dirname(resolve(root))))
  await ensureDurableDirectory(staging, boundary)
  const temporary = join(staging, randomUUID())
  let handle
  try {
    handle = await open(temporary, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600)
    const sha256 = await write(handle)
    await handle.sync()
    await handle.close()
    handle = undefined
    const bucket = join(root, 'objects', sha256.slice(0, 2))
    await ensureDurableDirectory(bucket, boundary)
    const target = objectPath(root, sha256)
    try {
      await link(temporary, target)
    } catch (error) {
      /* v8 ignore next -- Private same-filesystem directories make EEXIST the only recoverable link race. */
      if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error
      if (await digestFile(target) !== sha256) throw new AttachmentError('Stored attachment failed integrity verification.', 'ATTACHMENT_CORRUPT')
    }
    // Windows shares the read-only attribute across hard links and refuses to
    // unlink either name once it is set, so discard the staging name first.
    await unlink(temporary)
    // The target remains the sole link for a new object; this also restores
    // read-only mode when the deduplication path observes an existing object.
    await chmod(target, 0o400)
    // Persist the target entry and close a concurrent bucket-creation window
    // before the reference can reach a session checkpoint. The dedup path
    // repeats both syncs because it may observe another writer's link before
    // that writer reaches its own durability boundary.
    await syncDirectory(bucket)
    await syncDirectory(join(root, 'objects'))
    return sha256
  } catch (error) {
    /* v8 ignore next -- A descriptor can remain open only when the underlying write/sync/close operation fails. */
    if (handle !== undefined) await handle.close().catch(
      /* v8 ignore next -- Close failure is superseded by the storage operation that entered cleanup. */
      () => {},
    )
    await unlink(temporary).catch(
      /* v8 ignore next -- The callback requires a second independent staging-unlink failure. */
      (cleanupError: unknown) => {
        /* v8 ignore next -- Cleanup is best-effort only for a staging file already removed by a failed operation. */
        if (!(cleanupError instanceof Error && 'code' in cleanupError && cleanupError.code === 'ENOENT')) throw cleanupError
      },
    )
    if (error instanceof AttachmentError) throw error
    throw new AttachmentError('Unable to persist attachment.', 'ATTACHMENT_WRITE_FAILED', { cause: error })
  }
}

/**
 * Durably publish one immutable content-addressed object. An existing object
 * with the same address is verified instead of rewritten.
 * @param root - absolute `AVN_HOME/attachments/v1` root.
 * @param sha256 - lowercase hex digest of `data`, verified by the caller.
 * @param data - object bytes.
 */
export async function publishObject(root: string, sha256: string, data: Uint8Array): Promise<void> {
  await publishStaged(root, async (staging) => {
    await staging.writeFile(data)
    return sha256
  })
}

/** One object published from a stream of bytes. */
export interface PublishedStream {
  /** Lowercase hex digest the object is stored under. */
  readonly sha256: string
  /** The object's length in bytes. */
  readonly bytes: number
}

/**
 * Durably publish the bytes of a stream as one immutable content-addressed object, digesting them as they are
 * copied, so the object is never held in memory.
 * @param root - absolute `AVN_HOME/attachments/v1` root.
 * @param chunks - the object's bytes in order.
 * @param maxBytes - most bytes the object may hold.
 * @param expected - the digest the bytes must have, for an object stored under a known address.
 * @returns the object's digest and length.
 * @throws {AttachmentError} `FILE_TOO_LARGE` past `maxBytes`, and `ATTACHMENT_CORRUPT` for bytes whose digest differs
 * from `expected`; nothing is published.
 */
export async function publishStream(
  root: string, chunks: AsyncIterable<Uint8Array>, maxBytes: number, expected?: string,
): Promise<PublishedStream> {
  let bytes = 0
  const sha256 = await publishStaged(root, async (staging) => {
    const hash = createHash('sha256')
    for await (const chunk of chunks) {
      bytes += chunk.byteLength
      if (bytes > maxBytes) throw new AttachmentError('File exceeds the configured byte limit.', 'FILE_TOO_LARGE')
      hash.update(chunk)
      await staging.write(chunk)
    }
    const sha256 = hash.digest('hex')
    if (expected !== undefined && sha256 !== expected) {
      throw new AttachmentError('Imported attachment does not match its address.', 'ATTACHMENT_CORRUPT')
    }
    return sha256
  })
  return { sha256, bytes }
}

/**
 * Read part of one content-addressed object without verifying its digest: the bytes were verified when the object
 * was published or imported.
 * @param root - absolute `AVN_HOME/attachments/v1` root.
 * @param sha256 - lowercase hex digest.
 * @param start - first byte to read.
 * @param end - last byte to read, inclusive.
 * @returns the bytes in order; reading fails with `ATTACHMENT_NOT_FOUND` when the object is missing.
 */
export async function* readObjectRange(root: string, sha256: string, start: number, end: number): AsyncGenerator<Uint8Array> {
  try {
    for await (const chunk of createReadStream(objectPath(root, sha256), { start, end })) yield chunk as Uint8Array
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') throw new AttachmentError('Attachment object is missing.', 'ATTACHMENT_NOT_FOUND')
    throw new AttachmentError('Unable to read attachment.', 'ATTACHMENT_READ_FAILED', { cause: error })
  }
}

/**
 * Remove one content-addressed object. The read-only mode {@link publishObject} sets is lifted first, since Windows
 * refuses to unlink a read-only file.
 * @param root - absolute `AVN_HOME/attachments/v1` root.
 * @param sha256 - lowercase hex digest.
 * @returns whether the object existed and was removed.
 */
export async function removeObject(root: string, sha256: string): Promise<boolean> {
  const target = objectPath(root, sha256)
  try {
    await chmod(target, 0o600)
    await unlink(target)
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return false
    throw new AttachmentError('Unable to delete attachment.', 'ATTACHMENT_WRITE_FAILED', { cause: error })
  }
  await syncDirectory(dirname(target))
  return true
}

/**
 * Derive the absolute path of one content-addressed object.
 * @param root - absolute `AVN_HOME/attachments/v1` root.
 * @param sha256 - lowercase hex digest.
 * @returns provider-local path without reading the object.
 */
export function objectPath(root: string, sha256: string): string {
  return join(root, 'objects', sha256.slice(0, 2), sha256)
}

/**
 * Read one content-addressed object and verify its digest.
 * @param root - absolute `AVN_HOME/attachments/v1` root.
 * @param sha256 - lowercase hex digest recorded in the reference.
 * @param signal - optional cancellation.
 * @returns the verified bytes.
 */
export async function readObject(root: string, sha256: string, signal?: AbortSignal): Promise<Uint8Array> {
  signal?.throwIfAborted()
  let data: Uint8Array
  try {
    data = new Uint8Array(await readFile(objectPath(root, sha256), { signal }))
  } catch (error) {
    signal?.throwIfAborted()
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') throw new AttachmentError('Attachment object is missing.', 'ATTACHMENT_NOT_FOUND')
    throw new AttachmentError('Unable to read attachment.', 'ATTACHMENT_READ_FAILED', { cause: error })
  }
  signal?.throwIfAborted()
  if (digest(data) !== sha256) throw new AttachmentError('Stored attachment failed integrity verification.', 'ATTACHMENT_CORRUPT')
  return data
}

/**
 * Compute the content address of one object.
 * @param data - object bytes.
 * @returns lowercase hex SHA-256 digest.
 */
export function objectDigest(data: Uint8Array): string {
  return digest(data)
}

/**
 * Strip path information and control characters from a display name.
 * @param value - browser-supplied name.
 * @returns the cleaned leaf name, or undefined when nothing remains.
 */
export function cleanDisplayName(value: string | undefined): string | undefined {
  return displayName(value)
}

/**
 * Decode and normalize one image once, then publish the prepared object.
 * @param root - absolute `AVN_HOME/attachments/v1` root.
 * @param input - submitted encoded bytes and declared media type.
 * @param limits - resolved source admission policy.
 * @param policy - resolved normalization policy.
 * @returns durable content-addressed normalized image reference.
 */
export async function saveImageFile(
  root: string,
  input: SaveImageAttachment,
  limits: ImageAttachmentLimits,
  policy: NormalizationPolicy,
): Promise<ImageAttachmentRef> {
  return commitPreparedImageFile(root, await prepareImageFile(input, limits, policy))
}

/**
 * Read and verify one content-addressed image.
 * @param root - absolute `AVN_HOME/attachments/v1` root.
 * @param ref - reference recorded in the session log.
 * @param signal - optional cancellation for filesystem and verification work.
 * @returns verified bytes and reference.
 * @throws the signal reason when aborted, or an AttachmentError when verification fails.
 */
export async function readImageFile(
  root: string,
  ref: ImageAttachmentRef,
  signal?: AbortSignal,
): Promise<StoredImageAttachment> {
  signal?.throwIfAborted()
  const sha256 = ensureReference(ref)
  let data: Uint8Array
  try {
    data = new Uint8Array(await readFile(normalizedImagePath(root, ref), { signal }))
  } catch (error) {
    signal?.throwIfAborted()
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') throw new AttachmentError('Attachment object is missing.', 'ATTACHMENT_NOT_FOUND')
    throw new AttachmentError('Unable to read image attachment.', 'ATTACHMENT_READ_FAILED', { cause: error })
  }
  signal?.throwIfAborted()
  if (digest(data) !== sha256) throw new AttachmentError('Stored attachment failed integrity verification.', 'ATTACHMENT_CORRUPT')
  // The digest proves these are the exact bytes admission fully decoded, so
  // the read path only re-derives the header fields (no raster decode, no
  // per-request pixel amplification on history replay).
  const metadata = await probeImage(data)
  signal?.throwIfAborted()
  if (metadata.mediaType !== ref.mediaType || data.byteLength !== ref.bytes
    || metadata.width !== ref.width || metadata.height !== ref.height) {
    throw new AttachmentError('Stored attachment metadata does not match its reference.', 'ATTACHMENT_CORRUPT')
  }
  return { ref, data }
}
