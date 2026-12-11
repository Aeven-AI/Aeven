/** Local durable attachment backend rooted below `AVN_HOME`. @module @aeven/attachment-local */

import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { rm, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import { AttachmentError, AttachmentId, AttachmentStore } from '@aeven/attachment'
import type {
  FileAttachmentLimits,
  FileAttachmentRef,
  SaveFileAttachment,
  SaveProducedFile,
  StoredFileAttachment,
  ImageAttachmentLimits,
  ImageAttachmentRef,
  ImageRequestPolicy,
  RequestImageAttachment,
  SaveImageAttachment,
  StoredImageAttachment,
} from '@aeven/attachment'
import { resolveAvnHome } from '@aeven/home-paths'
import type {} from '@aeven/session'
import type {} from '@aeven/session-persistence'
import { AttachmentCollector, collectObjectIds } from './collector.ts'
import type { NormalizationPolicy } from './normalization.ts'
import { CompressionLimiter } from './compression-limiter.ts'
import { commitPreparedImageFile, normalizedImagePath, objectPath, prepareImageFile, publishObject, publishStream, readImageFile, readObject, readObjectRange, removeObject, validateImageFile } from './store.ts'
import { readRequestImageFile, requestImageDirectory, requestImageVariantId } from './request-image.ts'
import { addressOf, fileObjectPath, readFileObject, readFileTextObject, saveFileObjects, saveProducedFileObjects } from './files.ts'

export { canPassThroughNormalization, normalizeImage } from './normalization.ts'
export type { NormalizedImage, NormalizationPolicy } from './normalization.ts'
export { commitPreparedImageFile, prepareImageFile, readImageFile, saveImageFile, validateImageFile } from './store.ts'
export type { PreparedImageFile } from './store.ts'
export { readRequestImageFile, requestImageVariantId } from './request-image.ts'

/** Default maximum encoded bytes for one submitted image; oversized sources are refused, not shrunk. */
export const DEFAULT_MAX_IMAGE_BYTES = 20 * 1024 * 1024
/** Default maximum images in one prompt. */
export const DEFAULT_MAX_IMAGES_PER_MESSAGE = 20
/** Default maximum aggregate image bytes in one prompt. */
export const DEFAULT_MAX_MESSAGE_IMAGE_BYTES = 200 * 1024 * 1024
/** Default maximum intrinsic pixels for one submitted image. */
export const DEFAULT_MAX_IMAGE_PIXELS = 64_000_000
/**
 * Default per-side pixel cap for one submitted image: the largest side a JPEG
 * can carry. Normalization downscales a long side, so by default the
 * decoded-pixel limit alone bounds admission.
 */
export const DEFAULT_MAX_IMAGE_DIMENSION = 65_535
/**
 * Default total-pixel budget of the stored normalized image. A larger source
 * is admitted and downscaled proportionally, so admission bounds what rides
 * every later model request without refusing ordinary large sources; extreme
 * aspect ratios keep their short-edge resolution instead of collapsing under
 * a long-edge rule.
 */
export const DEFAULT_NORMALIZED_IMAGE_MAX_PIXELS = 2048 * 2048
/** Default long-edge cap of the stored normalized image, applied after the total-pixel budget. */
export const DEFAULT_NORMALIZED_IMAGE_MAX_DIMENSION = 8192
/** Default encoded-byte target for one stored normalized image. */
export const DEFAULT_NORMALIZED_IMAGE_MAX_BYTES = 4 * 1024 * 1024
/** Conservative default number of simultaneous native image transformations per store. */
export const DEFAULT_IMAGE_COMPRESSION_CONCURRENCY = 2
/** Maximum configurable native image transformations per store. */
export const MAX_IMAGE_COMPRESSION_CONCURRENCY = 8
/** Default maximum original bytes of one uploaded file. */
export const DEFAULT_MAX_FILE_BYTES = 50 * 1024 * 1024
/** Default maximum bytes of one file a tool produced on disk, such as a rendered film. */
export const DEFAULT_MAX_PRODUCED_FILE_BYTES = 4 * 1024 * 1024 * 1024
/** Default wait in milliseconds before replaced copies of produced files are checked and removed. */
export const DEFAULT_REPLACED_COPY_DELAY_MS = 10 * 60 * 1000
/** Default maximum files in one prompt. */
export const DEFAULT_MAX_FILES_PER_MESSAGE = 10
/** Default maximum aggregate file bytes in one prompt. */
export const DEFAULT_MAX_MESSAGE_FILE_BYTES = 200 * 1024 * 1024
/** Default lifetime of an unclaimed file upload. */
export const DEFAULT_UPLOAD_TTL_MS = 60 * 60 * 1000

/** Local attachment backend configuration. */
export interface Config {
  /** Explicit harness home; omitted follows `AVN_HOME`, then `~/.aeven`. */
  avnHome?: string
  /** Maximum encoded bytes accepted for one submitted image. Default: 20 MiB. */
  maxImageBytes?: number
  /** Maximum image count accepted in one submitted message. Default: 20. */
  maxImagesPerMessage?: number
  /** Maximum aggregate encoded image bytes accepted in one submitted message. Default: 200 MiB. */
  maxMessageImageBytes?: number
  /** Maximum intrinsic width multiplied by height accepted for one submitted image. Default: 64,000,000. */
  maxImagePixels?: number
  /** Maximum intrinsic width and maximum intrinsic height accepted for one submitted image. Default: 65535px. */
  maxImageDimension?: number
  /** Total-pixel budget of the stored provider-independent normalized image. */
  normalizedImageMaxPixels?: number
  /** Long-edge pixel cap of the stored provider-independent normalized image, applied after the total-pixel budget. */
  normalizedImageMaxDimension?: number
  /**
   * Encoded-byte target of the stored provider-independent normalized image;
   * the smallest quality-ladder output is kept when no quality fits.
   */
  normalizedImageMaxBytes?: number
  /** Maximum simultaneous normalization or request-image transformations in this service instance. */
  imageCompressionConcurrency?: number
  /** Maximum original bytes of one uploaded file. Default: 50 MiB. */
  maxFileBytes?: number
  /** Maximum bytes of one file a tool produced on disk; uploads keep `maxFileBytes`. Default: 4 GiB. */
  maxProducedFileBytes?: number
  /** Maximum files in one prompt. Default: 10. */
  maxFilesPerMessage?: number
  /** Maximum aggregate original file bytes in one prompt. Default: 200 MiB. */
  maxMessageFileBytes?: number
  /** Lifetime of an unclaimed file upload in milliseconds. Default: one hour. */
  uploadTtlMs?: number
  /**
   * How long the copies a newer copy of the same produced file replaced gather before one collection pass, which reads
   * every stored log, removes those no log still names. Default: ten minutes.
   */
  replacedCopyDelayMs?: number
}

function abortReason(signal: AbortSignal): Error {
  const reason: unknown = signal.reason
  return reason instanceof Error
    ? reason
    : new Error('Attachment request cancelled with a non-Error reason.', { cause: reason })
}

class SharedRequest<T> {
  readonly controller = new AbortController()
  readonly promise: Promise<T>
  private settled = false
  private waiters = 0

  constructor(start: (signal: AbortSignal) => Promise<T>) {
    this.promise = start(this.controller.signal).finally(() => {
      this.settled = true
    })
  }

  wait(signal?: AbortSignal): Promise<T> {
    signal?.throwIfAborted()
    this.waiters += 1
    if (signal === undefined) {
      return this.promise.finally(() => {
        this.release(false)
      })
    }
    let released = false
    const release = (cancelled: boolean): void => {
      if (released) return
      released = true
      this.release(cancelled, signal)
    }
    return new Promise<T>((resolve, reject) => {
      const abort = (): void => {
        release(true)
        reject(abortReason(signal))
      }
      signal.addEventListener('abort', abort, { once: true })
      void this.promise.then((value) => {
        signal.removeEventListener('abort', abort)
        release(false)
        resolve(value)
      }, (error: unknown) => {
        signal.removeEventListener('abort', abort)
        release(false)
        // CompressionLimiter normalizes task rejections before this handler.
        // oxlint-disable-next-line typescript/prefer-promise-reject-errors
        reject(error)
      })
    })
  }

  private release(cancelled: boolean, signal?: AbortSignal): void {
    this.waiters -= 1
    if (cancelled && this.waiters === 0 && !this.settled && signal !== undefined) {
      this.controller.abort(abortReason(signal))
    }
  }
}

/** Persistent content-addressed local attachment store. */
export class LocalAttachmentStore extends AttachmentStore {
  static Config: z<Config> = z.object({
    avnHome: z.string(),
    maxImageBytes: z.number().step(1).min(1).default(DEFAULT_MAX_IMAGE_BYTES),
    maxImagesPerMessage: z.number().step(1).min(1).default(DEFAULT_MAX_IMAGES_PER_MESSAGE),
    maxMessageImageBytes: z.number().step(1).min(1).default(DEFAULT_MAX_MESSAGE_IMAGE_BYTES),
    maxImagePixels: z.number().step(1).min(1).default(DEFAULT_MAX_IMAGE_PIXELS),
    maxImageDimension: z.number().step(1).min(1).default(DEFAULT_MAX_IMAGE_DIMENSION),
    normalizedImageMaxPixels: z.number().step(1).min(1).default(DEFAULT_NORMALIZED_IMAGE_MAX_PIXELS),
    normalizedImageMaxDimension: z.number().step(1).min(1).default(DEFAULT_NORMALIZED_IMAGE_MAX_DIMENSION),
    normalizedImageMaxBytes: z.number().step(1).min(1).default(DEFAULT_NORMALIZED_IMAGE_MAX_BYTES),
    imageCompressionConcurrency: z.number().step(1).min(1).max(MAX_IMAGE_COMPRESSION_CONCURRENCY)
      .default(DEFAULT_IMAGE_COMPRESSION_CONCURRENCY),
    maxFileBytes: z.number().step(1).min(1).default(DEFAULT_MAX_FILE_BYTES),
    maxProducedFileBytes: z.number().step(1).min(1).default(DEFAULT_MAX_PRODUCED_FILE_BYTES),
    maxFilesPerMessage: z.number().step(1).min(1).default(DEFAULT_MAX_FILES_PER_MESSAGE),
    maxMessageFileBytes: z.number().step(1).min(1).default(DEFAULT_MAX_MESSAGE_FILE_BYTES),
    uploadTtlMs: z.number().step(1).min(1000).default(DEFAULT_UPLOAD_TTL_MS),
    replacedCopyDelayMs: z.number().step(1).min(0).default(DEFAULT_REPLACED_COPY_DELAY_MS),
  })

  /** Absolute versioned storage root. */
  readonly root: string
  readonly imageLimits: ImageAttachmentLimits
  /** Resolved provider-independent normalization policy. */
  readonly normalizationPolicy: Readonly<NormalizationPolicy>
  /** Resolved instance-level compression limit. */
  readonly imageCompressionConcurrency: number
  private readonly compression: CompressionLimiter
  private readonly files: FileAttachmentLimits
  private readonly producedMaxBytes: number
  private readonly requestInflight = new Map<string, SharedRequest<RequestImageAttachment>>()
  private readonly collector: AttachmentCollector

  constructor(ctx: Context, config: Config) {
    super(ctx)
    this.root = resolve(join(resolveAvnHome(config.avnHome), 'attachments', 'v1'))
    this.imageLimits = Object.freeze({
      maxImageBytes: config.maxImageBytes ?? DEFAULT_MAX_IMAGE_BYTES,
      maxImagesPerMessage: config.maxImagesPerMessage ?? DEFAULT_MAX_IMAGES_PER_MESSAGE,
      maxMessageImageBytes: config.maxMessageImageBytes ?? DEFAULT_MAX_MESSAGE_IMAGE_BYTES,
      maxImagePixels: config.maxImagePixels ?? DEFAULT_MAX_IMAGE_PIXELS,
      maxImageDimension: config.maxImageDimension ?? DEFAULT_MAX_IMAGE_DIMENSION,
      mediaTypes: Object.freeze(['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const),
    })
    this.normalizationPolicy = Object.freeze({
      maxPixels: config.normalizedImageMaxPixels ?? DEFAULT_NORMALIZED_IMAGE_MAX_PIXELS,
      maxDimension: config.normalizedImageMaxDimension ?? DEFAULT_NORMALIZED_IMAGE_MAX_DIMENSION,
      maxBytes: config.normalizedImageMaxBytes ?? DEFAULT_NORMALIZED_IMAGE_MAX_BYTES,
    })
    const compressionConcurrency = config.imageCompressionConcurrency ?? DEFAULT_IMAGE_COMPRESSION_CONCURRENCY
    if (!Number.isSafeInteger(compressionConcurrency)
      || compressionConcurrency < 1
      || compressionConcurrency > MAX_IMAGE_COMPRESSION_CONCURRENCY) {
      throw new Error(
        `attachment-local: imageCompressionConcurrency must be an integer from 1 through ${MAX_IMAGE_COMPRESSION_CONCURRENCY}`,
      )
    }
    this.imageCompressionConcurrency = compressionConcurrency
    this.compression = new CompressionLimiter(compressionConcurrency)
    this.files = Object.freeze({
      maxFileBytes: config.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES,
      maxFilesPerMessage: config.maxFilesPerMessage ?? DEFAULT_MAX_FILES_PER_MESSAGE,
      maxMessageFileBytes: config.maxMessageFileBytes ?? DEFAULT_MAX_MESSAGE_FILE_BYTES,
      uploadTtlMs: config.uploadTtlMs ?? DEFAULT_UPLOAD_TTL_MS,
    })
    this.producedMaxBytes = config.maxProducedFileBytes ?? DEFAULT_MAX_PRODUCED_FILE_BYTES
    // An erased session's objects are removed once no remaining log, live session, or staged upload references them.
    const lifetime = new AbortController()
    ctx.effect(() => () => { lifetime.abort() }, 'attachment-local: collector lifetime')
    this.collector = new AttachmentCollector({
      liveLogs: () => ctx.get('sessions')?.list().map(session => session.snapshotEvents()) ?? [],
      storedLogs: this.storedLogs(),
      staged: id => this.isStagedObject(id),
      remove: id => this.deleteObject(id),
    }, lifetime.signal, (message) => { ctx.logger.warn(message) }, config.replacedCopyDelayMs ?? DEFAULT_REPLACED_COPY_DELAY_MS)
    // A moved session's replacement names the same uploads, so a move collects none and skips the scan.
    ctx.on('session-persistence/erased', (_header, events, _origin, replacedBy) => {
      if (replacedBy !== undefined) return
      const candidates = new Set<AttachmentId>()
      collectObjectIds(events, candidates)
      this.collector.collect(candidates)
    })
    // A copy that replaces an older copy of the same file, appended here or imported by sync, queues the older one.
    const replacements = (events: readonly unknown[]): void => {
      for (const event of events) {
        const replaced = replacedCopy(event)
        if (replaced !== undefined) this.collector.collectReplaced(replaced)
      }
    }
    ctx.on('session/event', (_session, event) => {
      this.collector.observe(event)
      replacements([event])
    })
    ctx.on('session-persistence/append', (_header, events) => {
      this.collector.observe(events)
      replacements(events)
    })
  }

  /**
   * The raw stored logs a collection pass reads; reading fails when no session persistence is mounted.
   * @returns a reader of every stored log's text, read when the pass reaches it.
   */
  private storedLogs(): (signal: AbortSignal) => AsyncIterable<string> {
    const ctx = this.ctx
    return async function* (signal) {
      const persistence = ctx.get('sessionPersistence')
      if (persistence === undefined) throw new Error('no session persistence is mounted to prove objects unreferenced')
      for (const { header } of await persistence.listSnapshots(signal)) {
        const raw = await persistence.readRaw(header.id, signal)
        // A log erased since the listing references nothing.
        if (raw !== undefined) yield raw.content
      }
    }
  }

  override get fileLimits(): FileAttachmentLimits {
    return this.files
  }

  override async saveFile(input: SaveFileAttachment): Promise<FileAttachmentRef> {
    const ref = await saveFileObjects(this.root, input, this.files)
    this.collector.written(ref.attachmentId)
    this.collector.written(ref.extraction.textId)
    return ref
  }

  override get producedFileMaxBytes(): number {
    return this.producedMaxBytes
  }

  override async saveProducedFile(input: SaveProducedFile): Promise<FileAttachmentRef> {
    const ref = await saveProducedFileObjects(this.root, input, this.producedMaxBytes)
    this.collector.written(ref.attachmentId)
    this.collector.written(ref.extraction.textId)
    return ref
  }

  override readFile(ref: FileAttachmentRef, signal?: AbortSignal): Promise<StoredFileAttachment> {
    return this.retrieveMissing(ref.attachmentId, signal, () => readFileObject(this.root, ref, signal))
  }

  override readFileText(ref: FileAttachmentRef, signal?: AbortSignal): Promise<string> {
    return this.retrieveMissing(ref.extraction.textId, signal, () => readFileTextObject(this.root, ref, signal))
  }

  override fileHostPath(ref: FileAttachmentRef): string {
    return fileObjectPath(this.root, ref)
  }

  async validateImage(input: SaveImageAttachment): Promise<void> {
    await this.compression.run(() => validateImageFile(input, this.imageLimits, this.normalizationPolicy))
  }

  override async saveImages(inputs: readonly SaveImageAttachment[]): Promise<readonly ImageAttachmentRef[]> {
    this.validateImageBatch(inputs)
    const prepared = await Promise.all(inputs.map(input => this.compression.run(
      () => prepareImageFile(input, this.imageLimits, this.normalizationPolicy),
    )))
    const refs: ImageAttachmentRef[] = []
    for (const image of prepared) {
      const ref = await commitPreparedImageFile(this.root, image)
      this.collector.written(ref.attachmentId)
      refs.push(ref)
    }
    return refs
  }

  async saveImage(input: SaveImageAttachment): Promise<ImageAttachmentRef> {
    const prepared = await this.compression.run(
      () => prepareImageFile(input, this.imageLimits, this.normalizationPolicy),
    )
    const ref = await commitPreparedImageFile(this.root, prepared)
    this.collector.written(ref.attachmentId)
    return ref
  }

  /** @inheritdoc */
  override readObject(id: AttachmentId, signal?: AbortSignal): Promise<Uint8Array> {
    return this.retrieveMissing(id, signal, () => readObject(this.root, addressOf(id), signal))
  }

  /** @inheritdoc */
  override async hasObject(id: AttachmentId): Promise<boolean> {
    return await Promise.resolve(existsSync(objectPath(this.root, addressOf(id))))
  }

  /** @inheritdoc */
  override async retrieveObject(id: AttachmentId, signal?: AbortSignal): Promise<boolean> {
    if (await this.hasObject(id)) return true
    signal?.throwIfAborted()
    return await this.ctx.waterfall('attachment/missing', id, signal, () => Promise.resolve(false))
  }

  /** @inheritdoc */
  override readObjectRange(id: AttachmentId, start: number, end: number): AsyncIterable<Uint8Array> {
    return readObjectRange(this.root, addressOf(id), start, end)
  }

  /** @inheritdoc */
  override async objectBytes(id: AttachmentId): Promise<number | undefined> {
    return await stat(objectPath(this.root, addressOf(id))).then(info => info.size, () => undefined)
  }

  /** @inheritdoc */
  override async importObjectStream(id: AttachmentId, chunks: AsyncIterable<Uint8Array>): Promise<void> {
    await publishStream(this.root, chunks, Number.MAX_SAFE_INTEGER, addressOf(id))
    this.collector.written(id)
  }

  /** @inheritdoc */
  override async importObject(id: AttachmentId, data: Uint8Array): Promise<void> {
    const sha256 = addressOf(id)
    if (createHash('sha256').update(data).digest('hex') !== sha256) {
      throw new AttachmentError('Imported attachment does not match its address.', 'ATTACHMENT_CORRUPT')
    }
    await publishObject(this.root, sha256, data)
    this.collector.written(id)
  }

  /**
   * Remove one stored object and its cached request versions. Collection passes call this for an erased session's
   * objects once they prove nothing else references them, and keep any object this store writes meanwhile.
   * @param id - the object's content address.
   * @returns whether the object existed and was removed.
   */
  override async deleteObject(id: AttachmentId): Promise<boolean> {
    const sha256 = addressOf(id)
    const removed = await removeObject(this.root, sha256)
    await rm(requestImageDirectory(this.root, sha256), { recursive: true, force: true })
    return removed
  }

  async readImage(ref: ImageAttachmentRef, signal?: AbortSignal): Promise<StoredImageAttachment> {
    return this.retrieveMissing(ref.attachmentId, signal, () => readImageFile(this.root, ref, signal))
  }

  private async retrieveMissing<T>(id: AttachmentId, signal: AbortSignal | undefined, read: () => Promise<T>): Promise<T> {
    try {
      return await read()
    } catch (error) {
      if (!(error instanceof AttachmentError) || error.code !== 'ATTACHMENT_NOT_FOUND') throw error
      signal?.throwIfAborted()
      if (!await this.ctx.waterfall('attachment/missing', id, signal, () => Promise.resolve(false))) throw error
      signal?.throwIfAborted()
      return await read()
    }
  }

  override imageHostPath(ref: ImageAttachmentRef): string {
    return normalizedImagePath(this.root, ref)
  }

  override async readImageRequest(
    ref: ImageAttachmentRef,
    policy: ImageRequestPolicy,
    signal?: AbortSignal,
  ): Promise<RequestImageAttachment> {
    return this.requestVersion(ref, policy, undefined, signal)
  }

  private requestVersion(
    ref: ImageAttachmentRef,
    policy: ImageRequestPolicy,
    stored: StoredImageAttachment | undefined,
    signal: AbortSignal | undefined,
  ): Promise<RequestImageAttachment> {
    signal?.throwIfAborted()
    const variantId = requestImageVariantId(ref, policy)
    const key = String(variantId)
    let operation = this.requestInflight.get(key)
    if (operation?.controller.signal.aborted) {
      this.requestInflight.delete(key)
      operation = undefined
    }
    if (operation === undefined) {
      const shared = new SharedRequest<RequestImageAttachment>(sharedSignal => this.compression.run(async () => {
        const request = await readRequestImageFile(
          this.root,
          stored ?? await this.readImage(ref, sharedSignal),
          policy,
          sharedSignal,
        )
        return request
      }))
      operation = shared
      this.requestInflight.set(key, shared)
      void shared.promise.finally(() => {
        if (this.requestInflight.get(key) === shared) this.requestInflight.delete(key)
      }).catch(() => {})
    }
    return operation.wait(signal)
  }

}

export default LocalAttachmentStore

/** The content address of the copy a `tool/result-file` event says it replaces, else undefined. */
function replacedCopy(event: unknown): AttachmentId | undefined {
  if (typeof event !== 'object' || event === null || !('type' in event) || event.type !== 'tool/result-file') return undefined
  const data = 'data' in event ? event.data : undefined
  if (typeof data !== 'object' || data === null || !('replaces' in data) || typeof data.replaces !== 'string') return undefined
  return /^sha256:[a-f0-9]{64}$/u.test(data.replaces) ? AttachmentId(data.replaces) : undefined
}
