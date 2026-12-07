/** Durable attachment storage seam (`ctx.attachments`). @module @aeven/attachment */

import { randomUUID } from 'node:crypto'
import { Context, Service } from '@deepseek-ai/cordis'
import { UploadId, type AttachmentId } from './brand.ts'
import { AttachmentError } from './error.ts'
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
} from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * Retrieve a missing durable object before its read is retried.
     * @param id - content address verified by the attachment store.
     * @param signal - cancellation of the read.
     * @param next - delegate to another retriever; the default returns false.
     * @returns whether the object was retrieved.
     * @mode waterfall
     */
    'attachment/missing'(id: AttachmentId, signal: AbortSignal | undefined, next: () => Promise<boolean>): Promise<boolean>
  }
}

export { AttachmentId, ImageVariantId, UploadId } from './brand.ts'
export { AttachmentError, isImageAdmissionError } from './error.ts'
export type { AttachmentErrorCode, ImageAdmissionErrorCode } from './error.ts'
export { admitEncodedImages, admitPromptContent } from './admission.ts'
export { requestImageDimensions } from './request-projection.ts'
export { collectAttachmentPaths, referencedAttachmentPaths, REFERENCING_EVENT_TYPES } from './references.ts'
export type { UploadId as UploadIdType } from './brand.ts'
export type {
  AttachmentId as AttachmentIdType,
  AdmittedPromptContentPart,
  EncodedImageAttachment,
  FileAttachmentLimits,
  FileAttachmentRef,
  FileTextMethod,
  FileTextRef,
  SaveFileAttachment,
  SaveProducedFile,
  StoredFileAttachment,
  ImageAttachmentLimits,
  ImageAttachmentRef,
  ImageRequestPolicy,
  ImageMediaType,
  PromptContentPart,
  RequestImageAttachment,
  SaveImageAttachment,
  StoredImageAttachment,
} from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    attachments: AttachmentStore
  }
}

/** Immutable binary attachment service. Implementations validate bytes before publishing a reference. */
export abstract class AttachmentStore extends Service {
  constructor(ctx: Context) {
    super(ctx, 'attachments')
  }

  /** Deployment-resolved image policy used by authoritative and fast-path validation. */
  abstract readonly imageLimits: ImageAttachmentLimits

  /**
   * Validate one image without persisting it.
   * Batch callers validate every member before saving any member.
   * @param input - encoded bytes, declared media type, and optional display name.
   * @returns completion after the encoded raster has been fully decoded.
   */
  abstract validateImage(input: SaveImageAttachment): Promise<void>

  /**
   * Validate one ordered image batch before committing any member.
   * Validation failures start no writes; storage failures return no partial
   * references, although already published content-addressed objects may stay
   * unreachable until a future retention policy collects them.
   * @param inputs - encoded images in their owning message order.
   * @returns durable references in the exact input order.
   */
  protected validateImageBatch(inputs: readonly SaveImageAttachment[]): void {
    const { maxImagesPerMessage, maxMessageImageBytes, mediaTypes } = this.imageLimits
    if (inputs.length > maxImagesPerMessage) {
      throw new AttachmentError('Image batch exceeds the configured image-count limit.', 'TOO_MANY_IMAGES')
    }
    const totalBytes = inputs.reduce((sum, input) => sum + input.data.byteLength, 0)
    if (totalBytes > maxMessageImageBytes) {
      throw new AttachmentError('Image batch exceeds the configured aggregate image-byte limit.', 'IMAGES_TOO_LARGE')
    }
    for (const input of inputs) {
      if (!mediaTypes.includes(input.mediaType)) {
        throw new AttachmentError(`Image type ${input.mediaType} is not accepted by this deployment.`, 'UNSUPPORTED_IMAGE_TYPE')
      }
    }
  }

  /**
   * Validate and durably commit one ordered image batch.
   * @param inputs - encoded images in owning-message order.
   * @returns durable normalized attachment references in the same order after every member succeeds.
   */
  async saveImages(inputs: readonly SaveImageAttachment[]): Promise<readonly ImageAttachmentRef[]> {
    this.validateImageBatch(inputs)
    for (const input of inputs) await this.validateImage(input)

    const refs: ImageAttachmentRef[] = []
    for (const input of inputs) refs.push(await this.saveImage(input))
    return refs
  }

  /**
   * Validate and durably commit one image before its owning session event is appended.
   * The returned reference describes the persisted normalized image. When
   * normalization reduces the raster, its `originalDimensions` records the
   * orientation-applied input dimensions.
   * @param input - encoded bytes, declared media type, and optional display name.
   * @returns the durable content-addressed normalized image reference.
   */
  abstract saveImage(input: SaveImageAttachment): Promise<ImageAttachmentRef>

  /**
   * Read one image and verify that bytes still match the recorded reference.
   * @param ref - durable reference from the session log.
   * @param signal - optional cancellation for backend read and verification work.
   * @returns the verified bytes and normalized attachment reference.
   * @throws the signal reason when aborted, or a storage error when verification fails.
   */
  abstract readImage(ref: ImageAttachmentRef, signal?: AbortSignal): Promise<StoredImageAttachment>

  /**
   * Locate the provider-owned normalized object in the harness host filesystem.
   * @param ref - durable normalized attachment reference.
   * @returns an absolute host path, or undefined when this backend is not host-file-backed.
   * @throws an AttachmentError when the durable reference is invalid.
   */
  imageHostPath(ref: ImageAttachmentRef): string | undefined {
    void ref
    return undefined
  }

  /**
   * Generate or read one deterministic model-request version from the stored normalized image.
   * @param ref - durable provider-independent normalized attachment reference.
   * @param policy - exact route pixel budget and encoded-byte target; a target no ladder quality meets yields the smallest ladder output.
   * @param signal - optional cancellation.
   * @returns request bytes and the cache/upload identity covering every transform input.
   */
  readImageRequest(
    ref: ImageAttachmentRef,
    policy: ImageRequestPolicy,
    signal?: AbortSignal,
  ): Promise<RequestImageAttachment> {
    signal?.throwIfAborted()
    void ref
    void policy
    return Promise.reject(new AttachmentError(
      'The mounted attachment provider cannot derive model-request images.',
      'ATTACHMENT_PROJECTION_UNSUPPORTED',
    ))
  }

  /** Deployment file policy; undefined when this backend stores no files. */
  get fileLimits(): FileAttachmentLimits | undefined {
    return undefined
  }

  /**
   * Durably commit one file and its extracted text.
   * @param input - original bytes, display facts, and extraction output.
   * @returns the durable reference covering both objects.
   */
  saveFile(input: SaveFileAttachment): Promise<FileAttachmentRef> {
    void input
    return Promise.reject(new AttachmentError('The mounted attachment provider stores no files.', 'FILES_UNSUPPORTED'))
  }

  /** Most bytes of one file {@link saveProducedFile} stores; undefined when this backend stores no produced files. */
  get producedFileMaxBytes(): number | undefined {
    return undefined
  }

  /**
   * Durably commit one file a tool produced on disk and its extracted text, without holding the file in memory.
   * Uploads keep their own, smaller limit in {@link fileLimits}.
   * @param input - the file's path, display facts, and extraction output.
   * @returns the durable reference covering both objects.
   * @throws AttachmentError `FILE_TOO_LARGE` past {@link producedFileMaxBytes}, `FILE_EMPTY` for an empty file.
   */
  saveProducedFile(input: SaveProducedFile): Promise<FileAttachmentRef> {
    void input
    return Promise.reject(new AttachmentError('The mounted attachment provider stores no files.', 'FILES_UNSUPPORTED'))
  }

  /**
   * Read one file's original bytes and verify them against the reference.
   * @param ref - durable reference from the session log.
   * @param signal - optional cancellation.
   * @returns the verified bytes and reference.
   */
  readFile(ref: FileAttachmentRef, signal?: AbortSignal): Promise<StoredFileAttachment> {
    void ref
    return this.filesUnsupported(signal)
  }

  /**
   * Read one file's extracted text and verify it against the reference.
   * @param ref - durable reference from the session log.
   * @param signal - optional cancellation.
   * @returns the stored text.
   */
  readFileText(ref: FileAttachmentRef, signal?: AbortSignal): Promise<string> {
    void ref
    return this.filesUnsupported(signal)
  }

  /**
   * Read the verified bytes of one stored content-addressed object (an image, a file, or a file's text), for
   * moving it to another store, such as another device of the account.
   * @param id - the object's content address.
   * @param signal - optional cancellation.
   * @returns the object's bytes.
   */
  readObject(id: AttachmentId, signal?: AbortSignal): Promise<Uint8Array> {
    void id
    return this.objectsUnsupported(signal)
  }

  /**
   * Read part of one stored content-addressed object as a stream, such as the range of a video a player asks for.
   * The bytes are not verified against the address again: the store verified them when it stored the object.
   * @param id - the object's content address.
   * @param start - first byte to read.
   * @param end - last byte to read, inclusive.
   * @returns the bytes in order; iterating fails with `ATTACHMENT_NOT_FOUND` when the store lacks the object.
   */
  readObjectRange(id: AttachmentId, start: number, end: number): AsyncIterable<Uint8Array> {
    void id
    void start
    void end
    throw new AttachmentError('The mounted attachment provider exposes no stored objects.', 'OBJECTS_UNSUPPORTED')
  }

  /**
   * The length of one stored content-addressed object.
   * @param id - the object's content address.
   * @returns its bytes, or undefined when the store lacks it.
   */
  objectBytes(id: AttachmentId): Promise<number | undefined> {
    void id
    return this.objectsUnsupported()
  }

  /**
   * Store a stream of bytes another store held under their content address, without holding the object in memory;
   * bytes whose digest differs from the address are refused and nothing is stored.
   * @param id - the object's content address.
   * @param chunks - the object's bytes in order.
   */
  importObjectStream(id: AttachmentId, chunks: AsyncIterable<Uint8Array>): Promise<void> {
    void id
    void chunks
    return this.objectsUnsupported()
  }

  /**
   * Whether this store holds one content-addressed object.
   * @param id - the object's content address.
   * @returns whether a read would find it.
   */
  hasObject(id: AttachmentId): Promise<boolean> {
    void id
    return this.objectsUnsupported()
  }

  /**
   * Make this store hold one content-addressed object, retrieving it through `attachment/missing` when it lacks it,
   * such as an original another device of the account stored, before a tool opens it by its host path.
   * @param id - the object's content address.
   * @param signal - optional cancellation of the retrieval.
   * @returns whether the store holds the object now.
   */
  retrieveObject(id: AttachmentId, signal?: AbortSignal): Promise<boolean> {
    void id
    return this.objectsUnsupported(signal)
  }

  /**
   * Store bytes another store held under their content address, byte for byte; bytes whose digest differs from
   * the address are refused.
   * @param id - the object's content address.
   * @param data - the object's bytes.
   */
  importObject(id: AttachmentId, data: Uint8Array): Promise<void> {
    void id
    void data
    return this.objectsUnsupported()
  }

  /**
   * Permanently remove one stored content-addressed object and everything this store derived from it, such as
   * request-sized image versions. Objects are shared: every reference to the same bytes, in any conversation and
   * any account of this store, names the same object, so the caller removes an object only after proving that no
   * remaining log, live session, or staged upload references it. A provider that implements this keeps any object
   * it writes or re-verifies while that proof runs, as `@aeven/attachment-local` documents for its collector.
   * @param id - the object's content address.
   * @returns whether the object existed and was removed; `false` for an object already gone.
   * @throws when this backend exposes no stored objects, or the removal fails.
   */
  deleteObject(id: AttachmentId): Promise<boolean> {
    void id
    return this.objectsUnsupported()
  }

  /**
   * Reject object-level access on a backend that exposes no objects.
   * @param signal - optional cancellation; its reason is thrown before the rejection.
   * @returns a rejection carrying the unsupported-objects error.
   */
  private objectsUnsupported(signal?: AbortSignal): Promise<never> {
    signal?.throwIfAborted()
    return Promise.reject(new AttachmentError('The mounted attachment provider exposes no stored objects.', 'OBJECTS_UNSUPPORTED'))
  }

  /**
   * Reject a file read on a backend that stores no files.
   * @param signal - optional cancellation; its reason is thrown before the rejection.
   * @returns a rejection carrying the unsupported-files error.
   */
  private filesUnsupported(signal?: AbortSignal): Promise<never> {
    signal?.throwIfAborted()
    return Promise.reject(new AttachmentError('The mounted attachment provider stores no files.', 'FILES_UNSUPPORTED'))
  }

  /**
   * Locate the stored original in the harness host filesystem.
   * @param ref - durable file reference.
   * @returns an absolute host path, or undefined when this backend is not host-file-backed.
   */
  fileHostPath(ref: FileAttachmentRef): string | undefined {
    void ref
    return undefined
  }

  private readonly uploads = new Map<UploadId, { readonly ref: FileAttachmentRef; readonly expiresAt: number }>()

  private sweepUploads(now: number): void {
    for (const [id, upload] of this.uploads) if (upload.expiresAt <= now) this.uploads.delete(id)
  }

  /**
   * Stage one committed file for a later prompt. The returned id is an
   * unguessable single-use capability: only the authenticated uploader
   * receives it, and admission consumes it.
   * @param ref - durable reference already committed through {@link saveFile}.
   * @returns the staged-upload identifier.
   */
  stageUpload(ref: FileAttachmentRef): UploadId {
    const limits = this.fileLimits
    if (limits === undefined) throw new AttachmentError('The mounted attachment provider stores no files.', 'FILES_UNSUPPORTED')
    const now = Date.now()
    this.sweepUploads(now)
    const id = UploadId(`upload-${randomUUID()}`)
    this.uploads.set(id, { ref, expiresAt: now + limits.uploadTtlMs })
    return id
  }

  /**
   * Resolve staged uploads without consuming them.
   * @param ids - staged-upload identifiers in prompt order.
   * @returns durable references in the same order.
   * @throws AttachmentError when any id is unknown or expired.
   */
  peekUploads(ids: readonly string[]): readonly FileAttachmentRef[] {
    this.sweepUploads(Date.now())
    return ids.map((id) => {
      const upload = this.uploads.get(UploadId(id))
      if (upload === undefined) throw new AttachmentError('File upload is unknown or expired; attach the file again.', 'FILE_UPLOAD_UNKNOWN')
      return upload.ref
    })
  }

  /**
   * Consume staged uploads after their owning prompt is admitted.
   * @param ids - staged-upload identifiers.
   */
  claimUploads(ids: readonly string[]): void {
    for (const id of ids) this.uploads.delete(UploadId(id))
  }

  /**
   * Whether a staged, unclaimed upload names an object, as its original bytes or its extracted text. An upload the
   * user attached but has not sent yet references its objects without any session log naming them.
   * @param id - the object's content address.
   * @returns whether an unexpired staged upload references the object.
   */
  protected isStagedObject(id: AttachmentId): boolean {
    this.sweepUploads(Date.now())
    for (const { ref } of this.uploads.values()) {
      if (ref.attachmentId === id || ref.extraction.textId === id) return true
    }
    return false
  }

  /**
   * Drop one staged upload the user removed before sending. The committed
   * objects stay: they are content-addressed and may be shared.
   * @param id - staged-upload identifier.
   * @returns whether the id was staged.
   */
  discardUpload(id: string): boolean {
    return this.uploads.delete(UploadId(id))
  }

}

export default AttachmentStore
