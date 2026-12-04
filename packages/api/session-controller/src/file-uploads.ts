/**
 * Authenticated file-attachment routes: `POST /api/attachment-upload` extracts,
 * stores, and stages one file; `DELETE /api/attachment-upload` discards an
 * unsent upload; `GET /api/attachment-file` serves a stored original the
 * addressed Session log cites, and `GET /api/attachment-image` serves a stored
 * image the same way, under the name it was stored with or one derived from its
 * content digest. The connection service authenticates every request before
 * these handlers run.
 * @module @aeven/api-session-controller/file-uploads
 */

import type { Context } from '@deepseek-ai/cordis'
import { AttachmentError } from '@aeven/attachment'
import type { AttachmentId, ImageAttachmentRef, ImageMediaType, StoredImageAttachment } from '@aeven/attachment'
import { brandString } from '@aeven/brand'
import type {} from '@aeven/client-connection'
import type { SessionId } from '@aeven/session'
import { ApiSessionNotFound } from './agent.ts'
import type { FileUploadFailure, FileUploadValue } from './types.ts'

/** Upload and discard route path. */
export const FILE_UPLOAD_PATH = '/api/attachment-upload'
/** Stored-original read route path. */
export const FILE_READ_PATH = '/api/attachment-file'
/** Stored-image read route path. */
export const IMAGE_READ_PATH = '/api/attachment-image'

const BASE_HEADERS = {
  'Cache-Control': 'private, no-store',
  'X-Content-Type-Options': 'nosniff',
  // Stored HTML and SVG originals may be opened directly on the authenticated API origin.
  'Content-Security-Policy': "sandbox; default-src 'none'",
}

function failure(status: number, code: string, message: string): Response {
  const body: FileUploadFailure = { code, message }
  return Response.json(body, { status, headers: BASE_HEADERS })
}

async function upload(ctx: Context, request: Request): Promise<Response> {
  const limits = ctx.attachments.fileLimits
  if (limits === undefined) return failure(501, 'FILES_UNSUPPORTED', 'This deployment does not accept file attachments.')
  const url = new URL(request.url)
  const name = (url.searchParams.get('name') ?? '').trim()
  const mediaType = (url.searchParams.get('type') ?? request.headers.get('content-type') ?? '')
    .split(';', 1)[0]?.trim().toLowerCase() ?? ''
  if (name === '') return failure(400, 'FILE_UNREADABLE', 'A file name is required.')
  const declared = Number(request.headers.get('content-length') ?? Number.NaN)
  if (Number.isFinite(declared) && declared > limits.maxFileBytes) {
    return failure(413, 'FILE_TOO_LARGE', 'File exceeds the configured byte limit.')
  }
  if (!ctx.documentExtract.accepts(name, mediaType)) {
    return failure(415, 'UNSUPPORTED_FILE_TYPE', `Files of this type cannot be read: ${name}`)
  }
  const data = new Uint8Array(await request.arrayBuffer())
  if (data.byteLength === 0) return failure(400, 'FILE_EMPTY', 'File is empty.')
  if (data.byteLength > limits.maxFileBytes) return failure(413, 'FILE_TOO_LARGE', 'File exceeds the configured byte limit.')
  let extracted
  try {
    extracted = await ctx.documentExtract.extract({ data, name, mediaType }, request.signal)
  } catch (error) {
    if (request.signal.aborted) return failure(499, 'CANCELLED', 'Upload cancelled.')
    const { DocumentExtractError } = await import('@aeven/document-extract')
    if (error instanceof DocumentExtractError && error.code === 'UNSUPPORTED_FORMAT') {
      return failure(415, 'UNSUPPORTED_FILE_TYPE', error.message)
    }
    ctx.logger.warn(`attachment-upload: extraction failed for ${JSON.stringify(name)}: ${String(error)}`)
    return failure(422, 'FILE_UNREADABLE', 'The file could not be read.')
  }
  try {
    const ref = await ctx.attachments.saveFile({
      data,
      mediaType,
      name,
      text: {
        text: extracted.text,
        method: extracted.method,
        extractor: extracted.extractor,
        truncated: extracted.truncated,
        ...extracted.pages === undefined ? {} : { pages: extracted.pages },
      },
    })
    const value: FileUploadValue = {
      uploadId: String(ctx.attachments.stageUpload(ref)),
      name: ref.name,
      mediaType: ref.mediaType,
      bytes: ref.bytes,
      chars: ref.extraction.chars,
      truncated: ref.extraction.truncated,
      ...ref.extraction.pages === undefined ? {} : { pages: ref.extraction.pages },
    }
    return Response.json(value, { status: 201, headers: BASE_HEADERS })
  } catch (error) {
    if (error instanceof AttachmentError) return failure(error.code === 'FILE_TOO_LARGE' ? 413 : 400, error.code, error.message)
    throw error
  }
}

function discard(ctx: Context, request: Request): Response {
  const id = new URL(request.url).searchParams.get('id')
  if (id === null || id === '') return failure(400, 'FILE_UPLOAD_UNKNOWN', 'An upload id is required.')
  ctx.attachments.discardUpload(id)
  return new Response(null, { status: 204, headers: BASE_HEADERS })
}

/**
 * The name a stored image is served under when it carries none: the first bytes
 * of its content digest and the extension its media type names, which is the
 * same name the conversation shows for the reference.
 * @param attachmentId - the stored reference's `sha256:<digest>` id.
 * @param mediaType - the stored media type, which picks the extension.
 * @returns the file name to serve.
 */
function derivedImageName(attachmentId: string, mediaType: string): string {
  const digest = attachmentId.replace(/^sha256:/, '').slice(0, 12)
  const extension = mediaType === 'image/jpeg' ? 'jpg' : (mediaType.split('/')[1] ?? 'img')
  return `${digest}.${extension}`
}

/** A stored image id: the content digest the reference is addressed by. */
const IMAGE_ID = /^sha256:[0-9a-f]{64}$/
/** Media types a stored image reference may declare. */
const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'] as const

/**
 * The image reference a request names directly, or undefined when the request
 * does not carry every fact a reference holds. The values are declarations: the
 * attachment store verifies each of them against the stored bytes before it
 * answers, so a request cannot describe an image it does not hold.
 * @param url - the request's URL, carrying `id`, `type`, `bytes`, `width`, `height`.
 * @returns the reference to read, or undefined when a fact is missing or malformed.
 */
function directImageRef(url: URL): ImageAttachmentRef | undefined {
  const id = url.searchParams.get('id') ?? ''
  const mediaType = url.searchParams.get('type') ?? ''
  const bytes = Number(url.searchParams.get('bytes') ?? Number.NaN)
  const width = Number(url.searchParams.get('width') ?? Number.NaN)
  const height = Number(url.searchParams.get('height') ?? Number.NaN)
  if (!IMAGE_ID.test(id)) return undefined
  if (!(IMAGE_TYPES as readonly string[]).includes(mediaType)) return undefined
  if (![bytes, width, height].every(value => Number.isInteger(value) && value > 0)) return undefined
  const name = url.searchParams.get('name') ?? undefined
  return {
    attachmentId: brandString<AttachmentId>(id),
    mediaType: mediaType as ImageMediaType,
    bytes,
    width,
    height,
    ...name === undefined || name === '' ? {} : { name },
  }
}

/** Cache directive of a stored copy: its id is the content digest, so one address always answers the same bytes. */
const CITED = 'private, max-age=31536000, immutable'

/** One stored original: its content address, length, and the type and name it is served with. */
interface StoredOriginal {
  id: AttachmentId
  bytes: number
  mediaType: string
  name: string
}

/**
 * The byte span one single-range `Range` header asks for.
 * @param header - the request's `Range` value.
 * @param size - the stored original's length.
 * @returns the inclusive span, `unsatisfiable` for a span past the end, or undefined to serve the whole original.
 */
function requestedRange(header: string | null, size: number): { start: number; end: number } | 'unsatisfiable' | undefined {
  const match = header === null ? null : /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (match === null || (match[1] === '' && match[2] === '')) return undefined
  const start = match[1] === '' ? Math.max(0, size - Number(match[2])) : Number(match[1])
  const end = match[1] === '' || match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1)
  if (start >= size || start > end) return 'unsatisfiable'
  return { start, end }
}

/**
 * A response body over an asynchronous sequence of chunks; a reader that cancels, such as a player that seeks away,
 * ends the sequence and closes its file.
 * @param chunks - the body's bytes in order.
 * @returns the body.
 */
function streamOf(chunks: AsyncIterable<Uint8Array>): ReadableStream<Uint8Array> {
  const iterator = chunks[Symbol.asyncIterator]()
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const next = await iterator.next()
      if (next.done === true) controller.close()
      else controller.enqueue(next.value)
    },
    async cancel() {
      await iterator.return?.()
    },
  })
}

/**
 * Answer one stored original: its type, its length, and the name a browser
 * saves it under, inline for viewing and as an attachment when the caller asks
 * for a download. A `HEAD` request carries the headers with no body. A single
 * byte range is answered with `206`, which is what lets a video player seek.
 * The body streams from the store, so a range of a large video costs only its own bytes.
 * @param ctx - context carrying the attachment store.
 * @param stored - the original and the name to serve it under.
 * @param request - the request being answered, for its method, `Range`, and `download`.
 * @returns the response the route returns.
 */
function storedOriginal(ctx: Context, stored: StoredOriginal, request: Request): Response {
  const size = stored.bytes
  const headers: Record<string, string> = {
    ...BASE_HEADERS,
    'Cache-Control': CITED,
    'Content-Type': stored.mediaType,
    'Content-Length': String(size),
    'Accept-Ranges': 'bytes',
    'Content-Disposition': `${new URL(request.url).searchParams.get('download') === '1' ? 'attachment' : 'inline'}; ${dispositionName(stored.name)}`,
  }
  const range = requestedRange(request.headers.get('range'), size)
  if (range === 'unsatisfiable') {
    return new Response(null, { status: 416, headers: { ...headers, 'Content-Length': '0', 'Content-Range': `bytes */${String(size)}` } })
  }
  const span = range ?? { start: 0, end: size - 1 }
  // An empty original has no bytes to open a range over.
  const body = request.method === 'HEAD' || size === 0
    ? null
    : streamOf(ctx.attachments.readObjectRange(stored.id, span.start, span.end))
  if (range === undefined) return new Response(body, { headers })
  return new Response(body, {
    status: 206,
    headers: {
      ...headers,
      'Content-Length': String(span.end - span.start + 1),
      'Content-Range': `bytes ${String(span.start)}-${String(span.end)}/${String(size)}`,
    },
  })
}

/**
 * Answer one stored image whole, under the name a browser saves it with.
 * @param stored - the image's type, name, and bytes.
 * @param request - the request being answered, for its method and `download`.
 * @returns the response the route returns.
 */
function storedImage(stored: { mediaType: string; name: string; data: Uint8Array }, request: Request): Response {
  return new Response(request.method === 'HEAD' ? null : stored.data.slice(), {
    headers: {
      ...BASE_HEADERS,
      'Cache-Control': CITED,
      'Content-Type': stored.mediaType,
      'Content-Length': String(stored.data.byteLength),
      'Content-Disposition': `${new URL(request.url).searchParams.get('download') === '1' ? 'attachment' : 'inline'}; ${dispositionName(stored.name)}`,
    },
  })
}

/** Quote one display name for `Content-Disposition`. */
function dispositionName(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')
  return `filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`
}

function attachmentReadFailure(error: unknown): Response {
  if (error instanceof ApiSessionNotFound) return failure(404, 'SESSION_NOT_FOUND', error.message)
  if (error instanceof AttachmentError) return failure(error.code === 'ATTACHMENT_NOT_FOUND' ? 404 : 500, error.code, error.message)
  throw error
}

async function read(
  ctx: Context,
  request: Request,
  referenced: (sessionId: SessionId, attachmentId: string) => Promise<{ mediaType: string; name?: string } | undefined>,
): Promise<Response> {
  const url = new URL(request.url)
  const sessionId = url.searchParams.get('sessionId')
  const attachmentId = url.searchParams.get('id')
  if (sessionId === null || sessionId === '' || attachmentId === null || attachmentId === '') {
    return failure(400, 'INVALID_ATTACHMENT_REF', 'sessionId and id are required.')
  }
  try {
    const cited = await referenced(brandString<SessionId>(sessionId), attachmentId)
    if (cited === undefined) return failure(404, 'ATTACHMENT_NOT_REFERENCED', 'File is not referenced by this session.')
    const id = brandString<AttachmentId>(attachmentId)
    let bytes = await ctx.attachments.objectBytes(id)
    // An original another device of a synced conversation stored arrives from the account first.
    if (bytes === undefined && await ctx.get('sessionHandoff')?.fetchAttachment(attachmentId) === true) {
      bytes = await ctx.attachments.objectBytes(id)
    }
    if (bytes === undefined) return failure(404, 'ATTACHMENT_NOT_FOUND', 'Attachment object is missing.')
    const name = cited.name ?? derivedImageName(attachmentId, cited.mediaType)
    return storedOriginal(ctx, { id, bytes, mediaType: cited.mediaType, name }, request)
  } catch (error) {
    return attachmentReadFailure(error)
  }
}

/**
 * Answer the stored image one session log cites.
 *
 * The image is served under the name its reference carries, or — for the images
 * stored before references were named — under a name derived from its content
 * digest, so a browser never saves it as an unnamed file.
 * @param request - the `GET`/`HEAD` request naming the session and the image.
 * @param readReferenced - Session-authorized reader of one cited image.
 * @returns the image bytes with their type, length, and served name.
 */
async function readImage(
  request: Request,
  readReferenced: (sessionId: SessionId, attachmentId: string) => Promise<StoredImageAttachment | undefined>,
  readDirect: (ref: ImageAttachmentRef) => Promise<StoredImageAttachment>,
  allowDirect: boolean,
): Promise<Response> {
  const url = new URL(request.url)
  const sessionId = url.searchParams.get('sessionId')
  const attachmentId = url.searchParams.get('id')
  if (attachmentId === null || attachmentId === '') {
    return failure(400, 'INVALID_ATTACHMENT_REF', 'id is required.')
  }
  // A named session authorizes the read from its own log. Desktop also permits
  // fingerprint-only reads; a shared hosted deployment requires the session.
  const ref = sessionId === null || sessionId === '' ? directImageRef(url) : undefined
  if (sessionId === null || sessionId === '') {
    if (!allowDirect) return failure(403, 'SESSION_REQUIRED', 'A session is required to read this image.')
    if (ref === undefined) {
      return failure(400, 'INVALID_ATTACHMENT_REF', 'id, type, bytes, width and height are required.')
    }
  }
  let stored: StoredImageAttachment | undefined
  try {
    stored = ref === undefined
      ? await readReferenced(brandString<SessionId>(sessionId ?? ''), attachmentId)
      : await readDirect(ref)
  } catch (error) {
    return attachmentReadFailure(error)
  }
  if (stored === undefined) return failure(404, 'ATTACHMENT_NOT_REFERENCED', 'Image is not referenced by this session.')
  const name = stored.ref.name ?? derivedImageName(String(stored.ref.attachmentId), stored.ref.mediaType)
  return storedImage({ mediaType: stored.ref.mediaType, name, data: stored.data }, request)
}

/**
 * Register the upload and discard route.
 * @param ctx - context carrying connection, attachments, and document extraction.
 */
export function registerFileUploadRoutes(ctx: Context): void {
  ctx.effect(() => ctx.connection.fetch.register({
    path: FILE_UPLOAD_PATH,
    methods: ['POST', 'DELETE'],
    fetch: request => request.method === 'DELETE' ? Promise.resolve(discard(ctx, request)) : upload(ctx, request),
  }), 'session-controller: /api/attachment-upload')
}

/**
 * Register the stored-image read route.
 * @param ctx - context carrying the connection service.
 * @param readReferenced - Session-authorized reader of one cited image.
 * @param readDirect - reader of one image the request describes by reference.
 * @param allowDirect - whether this deployment permits image reads without a session.
 */
export function registerImageReadRoute(
  ctx: Context,
  readReferenced: (sessionId: SessionId, attachmentId: string) => Promise<StoredImageAttachment | undefined>,
  readDirect: (ref: ImageAttachmentRef) => Promise<StoredImageAttachment>,
  allowDirect = true,
): void {
  ctx.effect(() => ctx.connection.fetch.register({
    path: IMAGE_READ_PATH,
    methods: ['GET', 'HEAD'],
    fetch: request => readImage(request, readReferenced, readDirect, allowDirect),
  }), 'session-controller: /api/attachment-image')
}

/**
 * Register the stored-original read route, which serves a stored copy the Session log cites as a file or as an image.
 * @param ctx - context carrying the connection service and the attachment store.
 * @param referenced - Session-authorized lookup of one cited original's type and name.
 */
export function registerFileReadRoute(
  ctx: Context,
  referenced: (sessionId: SessionId, attachmentId: string) => Promise<{ mediaType: string; name?: string } | undefined>,
): void {
  ctx.effect(() => ctx.connection.fetch.register({
    path: FILE_READ_PATH,
    methods: ['GET', 'HEAD'],
    fetch: request => read(ctx, request, referenced),
  }), 'session-controller: /api/attachment-file')
}

/**
 * Read a stored attachment, first fetching it from the account when another device of a synced conversation stored
 * it and this device does not hold it yet.
 * @param ctx - context whose optional `sessionHandoff` fetches attachments.
 * @param attachmentId - the attachment's content address.
 * @param read - the read to perform, and to retry once the attachment arrived.
 * @returns what the read returns.
 */
export async function readFetchedAttachment<T>(ctx: Context, attachmentId: string, read: () => Promise<T>): Promise<T> {
  try {
    return await read()
  } catch (error) {
    if (!(error instanceof AttachmentError) || error.code !== 'ATTACHMENT_NOT_FOUND') throw error
    if (!(await ctx.get('sessionHandoff')?.fetchAttachment(attachmentId) ?? false)) throw error
    return await read()
  }
}
