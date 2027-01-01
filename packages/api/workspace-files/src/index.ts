/**
 * Workspace file service: directory listings, text previews and a bounded name
 * search over a Session's workspace, exposed as the `workspaceFiles` Remote
 * namespace for the right sidebar's file explorer.
 *
 * The workspace root is this device's binding for the Session's workspace, with
 * the sandbox policy's root as the fallback for a Session that records no
 * directory. Listings and searches stay inside that root; a preview follows the
 * composed filesystem's read access, as the authenticated `/api/file` route
 * already does for bytes. Listings mark, and searches skip, the names in
 * `searchSkip`.
 *
 * The explorer's write actions (new file, new folder, rename, duplicate,
 * delete) and its change stream work on the Host's own filesystem, so they are
 * available only when the composed filesystem maps the workspace's paths
 * one-to-one onto the Host's, and the writes only while the Session's file
 * policy is wider than read-only. Each write resolves the entry's folder inside
 * the workspace exactly as a listing does and validates the new name, so
 * nothing is created, renamed or removed outside the root, through `..` or a
 * symbolic link alike; the entry itself is named, never followed. A delete
 * moves the entry to the platform's trash where one exists and removes it
 * otherwise, which {@link WorkspaceFilesAccess.trash} reports beforehand.
 *
 * A preview page is cut from `streamText`, which decodes as it goes, so a file
 * is read only up to the first character past the page and is never held whole
 * in memory; a page that would pass the byte cap, such as one of a file with
 * very long lines, ends at the last whole character within it.
 *
 * The authenticated `/api/workspace-file` route serves one file's bytes for the
 * explorer's image, video, and audio views and its downloads: the path resolves
 * against the Session's workspace root under the same read rule as a preview,
 * and the Session must belong to the caller. A single byte range is answered
 * with `206`, which is what lets a media player seek.
 *
 * The `sidebar_files` model tool reads and changes that explorer through the
 * `workspace-files/explorer` waterfall, which the window displaying the Session
 * answers: it reports the open Files tabs, opens a path it resolves and stats
 * here, closes a viewer, searches names, and changes how a file is shown. Each
 * turn's first step carries the open Files tabs as a logged context message.
 * @module @aeven/api-workspace-files
 */

import { copyFile, lstat, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { constants as fsConstants, createReadStream } from 'node:fs'
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { basename, dirname, extname, isAbsolute, join, resolve as resolvePath } from 'node:path'
import { Readable } from 'node:stream'
import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
import mime from 'mime-types'
import type {} from '@aeven/client-connection'
import type { Agent, PreStepDecision } from '@aeven/agent'
import type { FileAttachmentRef, ImageAttachmentRef } from '@aeven/attachment'
import type { FsError, FsInfo, FsTarget } from '@aeven/fs'
import type {} from '@aeven/sandbox-policy'
import type {} from '@aeven/aeven-folder-sync'
import type { Reachable } from '@aeven/identity-user'
import { readableEvents, SessionId, type SessionHeader } from '@aeven/session'
import type {} from '@aeven/session-query'
import { SessionPersistenceRevision } from '@aeven/session-persistence'
import type {} from '@aeven/session-projection'
import type {} from '@aeven/session-turn-outline'
import type {} from '@aeven/workspace'
import {
  observedSessionDirectory, sessionDirectory, sessionWorkspaceRoot, WorkingDirectoryUnavailableError, workingDirectoryProjectionDefinition,
  type WorkingDirectoryProjection,
} from '@aeven/working-directory'
import { Remote, RemoteError, TypertRemoteService } from '@aeven/typert-protocol'
import { brandString } from '@aeven/brand'
import { createUserMessage } from '@aeven/llm'
import { scopeTarget } from '@aeven/scope'
import { defineTool, jsonStringOutput } from '@aeven/tools'
import type {} from './types.ts'
import type {
  PhoneAppWindow, WorkspaceDirectoryEntry, WorkspaceDirectoryListing, WorkspaceEntryCount, WorkspaceEntryRef, WorkspaceExplorerAction,
  WorkspaceClippedLine, WorkspaceExplorerResult, WorkspaceFileHistory, WorkspaceExplorerWindowId, WorkspaceFileChanges,
  WorkspaceFileDocument, WorkspaceFileSaved, WorkspaceFileStamp,
  WorkspaceFilesAccess, WorkspaceFileText, WorkspaceFileVersion, WorkspaceRemovedFile, WorkspaceRestoredFile,
  WorkspaceSearchHit, WorkspaceSearchResult,
} from './types.ts'
import { EXPLORER_CONTEXT, explorerOutcome, renderExplorerContext, renderUserEdits } from './explorer.ts'
import { closeIdleRoots, hasTrash, invalidName, moveToTrash, nativeRecursiveWatch, watchRoot } from './host.ts'
import { FileHistory } from './history.ts'

export type * from './types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Host owner of the `workspaceFiles` Remote namespace. */
    workspaceFiles: WorkspaceFiles
  }

  interface Events {
    /**
     * The Files pane changed an entry a Session reaches, once the change is made: an editor save, a new, renamed,
     * copied or deleted entry, or a restore of earlier versions. Changes the agent or a command makes are not announced.
     * The change answers its caller once every listener settled, so what a listener states about it, such as to the
     * account's other devices, is stated by then; a listener starts longer work without returning its promise.
     * @param sessionId - the Session whose files changed.
     * @param path - the changed entry as {@link WorkspaceFiles.list} names entries: workspace-relative inside the
     * workspace, else absolute; for a rename, the entry's new path.
     * @mode parallel
     */
    'workspace-files/changed'(sessionId: SessionId, path: string): Promise<void> | void
  }
}

/** Deployment caps on one listing, one preview page and one search. */
export interface Config {
  /** Cap on returned directory entries; the rest is dropped and reported cut. */
  readonly maxEntries: number
  /** Lines in one preview page; a longer file is reported not at EOF. */
  readonly maxLines: number
  /** Inclusive byte cap on one preview page; a longer page is cut at the last whole character within it and reported not at EOF. */
  readonly maxBytes: number
  /** Cap on the hits one search returns. */
  readonly searchMaxHits: number
  /** Cap on the directories one search lists before it stops. */
  readonly searchMaxDirectories: number
  /** Directory names a search never descends into, which listings mark ignored and the change stream leaves out. */
  readonly searchSkip: string[]
  /**
   * Whether file previews stay inside the workspace like listings and
   * searches do (default false: a preview follows the file tools' read
   * access). A Host whose readers must not see its own files sets true.
   */
  readonly confineReads?: boolean
  /** Inclusive byte cap on one file `/api/workspace-file` serves; a larger file is refused with `413`. */
  readonly maxFileBytes: number
  /** Inclusive byte cap on one file `POST /api/workspace-file` receives; a larger body is refused with `413`. */
  readonly maxUploadBytes: number
  /** Inclusive byte cap on one file the editor opens or saves whole; a larger file opens as a read-only view. */
  readonly maxEditBytes: number
  /** The longest line, in characters, the source view shows whole; a file with a longer line opens read-only, its long lines shortened. */
  readonly maxLineChars: number
  /** Inclusive byte cap on the text of one read-only view; a view that reaches it stops and is reported incomplete. */
  readonly maxViewBytes: number
  /** The folder earlier file versions are kept in; empty (the default) keeps none. */
  readonly historyDir: string
  /**
   * The file that keeps, across restarts, where each idle conversation's stored log says it ran, by stored revision;
   * empty (the default) keeps them in memory only.
   */
  readonly placesFile: string
  /** Versions kept per file; the oldest go first. */
  readonly historyMaxVersions: number
  /** Inclusive byte cap on one kept version; a larger file keeps none. */
  readonly historyMaxBytes: number
  /** How long after a change by the same author another change counts as the same burst, which keeps one version. */
  readonly historyCoalesceMs: number
  /**
   * Most files a conversation produced, newest first, whose content each turn keeps before its first tool runs, so a
   * command that changes one leaves the version it replaced; 0 keeps none.
   */
  readonly historyTurnFiles: number
  /** How long `sidebar_files` waits for the window showing the Session to answer one action. */
  readonly showTimeoutMs: number
  /** How long a turn's first step waits for the window showing the Session to report its Files tabs before it proceeds without them. */
  readonly statusTimeoutMs: number
  /** Delay gathering a burst of filesystem changes into one change-stream batch. */
  readonly watchDelayMs: number
  /**
   * How long a workspace stays watched after its last change-stream reader left, so a reader who returns within that
   * time, as one who switches tabs or chats does, waits for no new watch. Where the platform has no recursive watch
   * of its own a new watch walks every folder of the workspace. 0 closes the watch with its last reader.
   */
  readonly watchKeepMs: number
  /** Cap on the entries one delete confirmation counts inside a folder. */
  readonly countMaxItems: number
  /**
   * Longest wait for the workspace syncs to bring a Session's workspace here when a reader opens its explorer or reads
   * a file this device does not hold yet; the transfer goes on after the wait ends.
   */
  readonly arrivalWaitMs: number
}

/** The byte text never carries: its presence marks a page as binary. */
const NUL = String.fromCharCode(0)

/** One page cut from a decoded text stream. */
interface Page {
  readonly text: string
  readonly eof: boolean
}

/**
 * The longest start of `text` whose UTF-8 encoding fits in `bytes`, ending on a whole character.
 * @param text - the text to cut.
 * @param bytes - the byte budget, zero or more.
 * @returns the start that fits.
 */
function utf8Prefix(text: string, bytes: number): string {
  const encoded = Buffer.from(text, 'utf8')
  if (encoded.length <= bytes) return text
  let end = bytes
  // A UTF-8 continuation byte (10xxxxxx) is never a character's first byte, so the cut backs off to one that is.
  while (end > 0 && ((encoded[end] ?? 0) & 0xC0) === 0x80) end -= 1
  return encoded.subarray(0, end).toString('utf8')
}

/**
 * Cut the first `limit` lines from decoded chunks, stopping at the first
 * character past the page so the rest of the file is never read. A page whose
 * bytes would pass `maxBytes`, such as one of a file with very long lines, ends
 * at the last whole character within the cap and is reported not at EOF.
 */
async function cutPage(chunks: AsyncIterable<string>, limit: number, maxBytes: number): Promise<Page> {
  const lines: string[] = []
  let current = ''
  let bytes = 0
  for await (const chunk of chunks) {
    let position = 0
    while (position < chunk.length) {
      if (lines.length >= limit) return { text: lines.join('\n'), eof: false }
      const newline = chunk.indexOf('\n', position)
      const segment = newline === -1 ? chunk.slice(position) : chunk.slice(position, newline)
      const size = Buffer.byteLength(segment, 'utf8')
      if (bytes + size > maxBytes) {
        lines.push(current + utf8Prefix(segment, maxBytes - bytes))
        return { text: lines.join('\n'), eof: false }
      }
      bytes += size
      current += segment
      if (newline === -1) break
      if (bytes + 1 > maxBytes) {
        lines.push(current)
        return { text: lines.join('\n'), eof: false }
      }
      bytes += 1
      lines.push(current)
      current = ''
      position = newline + 1
    }
  }
  if (current.length > 0) lines.push(current)
  return { text: lines.join('\n'), eof: true }
}

/**
 * The version of some content: the SHA-256 of its bytes.
 * @param bytes - the content.
 * @returns the lowercase hex digest.
 */
function versionOf(bytes: Uint8Array): WorkspaceFileVersion {
  return brandString<WorkspaceFileVersion>(createHash('sha256').update(bytes).digest('hex'))
}

/**
 * Strict UTF-8 decoder: a byte sequence that is not UTF-8 throws instead of turning into replacement characters, and a
 * leading byte-order mark stays in the text, so a save writes it back.
 */
const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

/**
 * Decode a file's bytes as text.
 * @param bytes - the file's bytes.
 * @returns the text, or undefined for bytes that are not UTF-8 or that hold a NUL, which marks a binary file.
 */
function decodeText(bytes: Uint8Array): string | undefined {
  if (bytes.includes(0)) return undefined
  try {
    return UTF8.decode(bytes)
  } catch {
    // A decode failure only means the bytes are not UTF-8 text, which the caller reports as such.
    return undefined
  }
}

/**
 * The length of a text's longest line, in characters.
 * @param text - the text.
 * @returns the longest line's length.
 */
function longestLine(text: string): number {
  let longest = 0
  let start = 0
  for (let end = text.indexOf('\n'); ; end = text.indexOf('\n', start)) {
    const stop = end === -1 ? text.length : end
    longest = Math.max(longest, stop - start)
    if (end === -1) return longest
    start = end + 1
  }
}

/** A read-only view of a file with its very long lines shortened. */
export interface ClippedView {
  readonly text: string
  readonly clipped: readonly WorkspaceClippedLine[]
  /** Whether the view reaches the end of the file. */
  readonly complete: boolean
  /** The SHA-256 of the bytes read, with `:` and their count appended when the view stopped before the end. */
  readonly version: WorkspaceFileVersion
}

/**
 * Read decoded chunks into a view of every line, each shortened to `maxLineChars` characters, stopping once the view's
 * text would pass `maxBytes`. A shortened line keeps whole characters: a surrogate pair is never split.
 * @param chunks - the file's text, decoded as it streams.
 * @param maxLineChars - the most characters shown of one line.
 * @param maxBytes - the inclusive byte cap on the view's text.
 * @returns the view.
 */
export async function clipLines(chunks: AsyncIterable<string>, maxLineChars: number, maxBytes: number): Promise<ClippedView> {
  const parts: string[] = []
  const clipped: WorkspaceClippedLine[] = []
  const hash = createHash('sha256')
  let read = 0
  let bytes = 0
  let line = 1
  let kept = 0
  let omitted = 0
  const finish = (complete: boolean): ClippedView => {
    if (omitted > 0) clipped.push({ line, omitted })
    const digest = hash.digest('hex')
    return {
      text: parts.join(''),
      clipped,
      complete,
      version: brandString<WorkspaceFileVersion>(complete ? digest : `${digest}:${String(read)}`),
    }
  }
  for await (const chunk of chunks) {
    const encoded = Buffer.from(chunk, 'utf8')
    hash.update(encoded)
    read += encoded.byteLength
    let position = 0
    while (position < chunk.length) {
      const newline = chunk.indexOf('\n', position)
      const end = newline === -1 ? chunk.length : newline
      let keep = chunk.slice(position, Math.min(end, position + Math.max(0, maxLineChars - kept)))
      // A cut between the two halves of a surrogate pair drops the lone first half.
      const last = keep.charCodeAt(keep.length - 1)
      if (keep.length > 0 && keep.length < end - position && last >= 0xD800 && last <= 0xDBFF) keep = keep.slice(0, -1)
      const size = Buffer.byteLength(keep, 'utf8') + (newline === -1 ? 0 : 1)
      if (bytes + size > maxBytes) return finish(false)
      parts.push(keep)
      bytes += size
      kept += keep.length
      omitted += end - position - keep.length
      if (newline === -1) break
      parts.push('\n')
      if (omitted > 0) clipped.push({ line, omitted })
      line += 1
      kept = 0
      omitted = 0
      position = newline + 1
    }
  }
  return finish(true)
}

/** The section name of the reader's saves in the Files context message. */
const USER_EDITS_CONTEXT = 'sidebar-files-edits'

/** Path of the route that serves one workspace file's bytes. */
const FILE_ROUTE = '/api/workspace-file'

/** Headers of every `/api/workspace-file` response; HTML and SVG files open on the authenticated origin without running. */
/**
 * Response header that repeats a file's entity tag. Cloudflare removes `ETag` from every HTML answer it passes on, so
 * Aeven Web's service worker reads the tag here to ask whether the copy it holds is still the file.
 */
export const ENTITY_TAG_HEADER = 'X-Aeven-Entity-Tag'

/** Cache policy of a served file: a cache may keep it but checks its entity tag with the Host before each use. */
const REVALIDATED = 'private, no-cache'

/** Cache policy of a file asked for by its current stamp: that URL names these bytes for good. */
const STAMPED = 'private, max-age=31536000, immutable'

/**
 * A file's stamp: its filesystem version and size, which change whenever its bytes do.
 * @param version - the filesystem's version of the file.
 * @param size - the file's byte size, when known.
 * @returns the stamp.
 */
function stampOf(version: string, size: number | undefined): WorkspaceFileStamp {
  return brandString<WorkspaceFileStamp>(`${version}:${String(size ?? '')}`)
}

/**
 * Whether an `If-None-Match` header names an entity tag, also in the weak form a proxy that compresses an answer
 * gives it.
 * @param header - the request's header.
 * @param etag - the file's current entity tag.
 * @returns true when the caller already holds this version.
 */
export function matchesEtag(header: string | null | undefined, etag: string): boolean {
  if (header === null || header === undefined) return false
  return header.split(',').some((part) => {
    const tag = part.trim()
    return tag === '*' || tag === etag || tag === `W/${etag}`
  })
}

/** The headers that state a file's entity tag. */
const entityTag = (etag: string): Record<string, string> => ({ ETag: etag, [ENTITY_TAG_HEADER]: etag })

/** A stored copy the Session log cites for a path: its attachment id, its file in this Host's store, and its size. */
interface StoredCopy {
  readonly id: string
  readonly source: string
  readonly size: number
}

const FILE_HEADERS = {
  'Cache-Control': 'private, no-store',
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "sandbox; default-src 'none'",
}

/**
 * The Session and path an `/api/workspace-file` request names.
 * @param request - the request.
 * @returns its address with both values, or the `400` answer for a request that names neither.
 */
function fileNamed(request: Request): { url: URL; sessionId: string; path: string } | Response {
  const url = new URL(request.url)
  const sessionId = url.searchParams.get('sessionId')
  const path = url.searchParams.get('path')
  if (sessionId === null || sessionId === '' || path === null || path === '' || path.includes('\0')) {
    return plain(400, 'sessionId and path are required')
  }
  return { url, sessionId, path }
}

/** A plain-text response with the route's headers. */
function plain(status: number, text: string): Response {
  return new Response(text, { status, headers: { ...FILE_HEADERS, 'Content-Type': 'text/plain; charset=utf-8' } })
}

/**
 * The one byte span a `Range` header asks for.
 * @param header - the request's `Range` header.
 * @param size - the file's length.
 * @returns the inclusive span, `unsatisfiable` for a span past the end, or undefined to serve the whole file.
 */
function byteRange(header: string | null, size: number): { start: number; end: number } | 'unsatisfiable' | undefined {
  const match = header === null ? null : /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (match === null || (match[1] === '' && match[2] === '')) return undefined
  const suffix = match[1] === ''
  const start = suffix ? Math.max(0, size - Number(match[2])) : Number(match[1])
  const end = suffix || match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1)
  return start >= size || start > end ? 'unsatisfiable' : { start, end }
}

/** `Content-Disposition` parameters naming the saved file, ASCII and UTF-8. */
function dispositionName(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')
  return `filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`
}

/** The response for a refused read: an absent or foreign Session and a path outside the workspace read as absent. */
function fileFailure(error: unknown): Response {
  if (error instanceof WorkingDirectoryUnavailableError) return plain(404, 'not found')
  if (error instanceof RemoteError) {
    return plain(error.code === 'session/not-found' || error.code === 'workspace-file/outside-workspace' ? 404 : 400, 'not found')
  }
  // Recognized by code, since the backend's error class may come from another package instance.
  const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined
  if (typeof code !== 'string' || !code.startsWith('FS_')) throw error
  const statuses: Partial<Record<FsError['code'], number>> = {
    FS_NOT_FOUND: 404,
    FS_NOT_REGULAR_FILE: 403,
    FS_PERMISSION_DENIED: 403,
    FS_SANDBOX_DENIED: 403,
    FS_TOO_LARGE: 413,
    FS_ABORTED: 499,
  }
  return plain(statuses[code as FsError['code']] ?? 500, code)
}

/** Workspace path of `target` relative to `root`, from their canonical `file:` URIs; empty for the root. */
function workspacePathOf(rootUrl: string, targetUrl: string): string {
  const root = new URL(rootUrl).pathname.replace(/\/+$/, '')
  const target = new URL(targetUrl).pathname
  if (target === root) return ''
  return target.slice(root.length + 1).split('/').map(decodeURIComponent).join('/')
}

/** One workspace entry named inside its folder on the Host's filesystem. */
interface HostEntry {
  /** Absolute Host path of the entry itself, never followed. */
  readonly host: string
  /** Absolute Host path of its folder. */
  readonly parentHost: string
  /** Workspace path of its folder; empty for the root. */
  readonly folder: string
  /** Its name in that folder. */
  readonly name: string
  /** Its workspace path. */
  readonly path: string
}

/** The `code` of a Node.js system error, or undefined for anything else. */
function errnoOf(error: unknown): string | undefined {
  return typeof error === 'object' && error !== null && 'code' in error && typeof error.code === 'string' ? error.code : undefined
}

/**
 * A Host filesystem write's failure in the explorer's codes.
 * @param path - the workspace path the write concerned.
 * @param error - the failure.
 * @returns the error to throw.
 */
function writeFailure(path: string, error: unknown): Error {
  switch (errnoOf(error)) {
    case 'EEXIST':
    case 'ENOTEMPTY':
      return new RemoteError('workspace-file/exists', `"${path}" already exists`, { path })
    case 'ENOENT':
      return new RemoteError('workspace-file/not-found', `no entry at "${path}"`, { path })
    case 'EACCES':
    case 'EPERM':
    case 'EBUSY':
      return new RemoteError('workspace-file/permission-denied', `the system refused to change "${path}"`, { path })
    case 'EROFS':
      return new RemoteError('workspace-file/read-only', `"${path}" is on a read-only filesystem`, { path })
    default:
      return error instanceof Error ? error : new Error(String(error))
  }
}

/** The backend's non-text refusal, recognized by its code across package instances. */
function isNotTextRefusal(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'FS_NOT_TEXT'
}

/** Host Remote listings, previews and name searches over the composed filesystem. */
export class WorkspaceFiles extends TypertRemoteService {
  static inject = ['fs', 'sandboxPolicy', 'typert']

  static Config: z<Config> = z.object({
    maxEntries: z.number().step(1).min(1).default(2000),
    maxLines: z.number().step(1).min(1).default(5000),
    maxBytes: z.number().step(1).min(1).default(2 * 1024 * 1024),
    searchMaxHits: z.number().step(1).min(1).default(200),
    searchMaxDirectories: z.number().step(1).min(1).default(5000),
    searchSkip: z.array(z.string()).default(['.git', 'node_modules']),
    showTimeoutMs: z.number().step(1).min(1).default(5_000),
    maxEditBytes: z.number().step(1).min(1).default(64 * 1024 * 1024),
    maxLineChars: z.number().step(1).min(1).default(10_000),
    maxViewBytes: z.number().step(1).min(1).default(16 * 1024 * 1024),
    historyDir: z.string().default(''),
    placesFile: z.string().default(''),
    historyMaxVersions: z.number().step(1).min(1).default(50),
    historyMaxBytes: z.number().step(1).min(1).default(8 * 1024 * 1024),
    historyCoalesceMs: z.number().step(1).min(0).default(5 * 60_000),
    historyTurnFiles: z.number().step(1).min(0).default(200),
    statusTimeoutMs: z.number().step(1).min(1).default(2_000),
    confineReads: z.boolean().default(false),
    maxFileBytes: z.number().step(1).min(1).default(512 * 1024 * 1024),
    maxUploadBytes: z.number().step(1).min(1).default(64 * 1024 * 1024),
    watchDelayMs: z.number().step(1).min(0).default(150),
    watchKeepMs: z.number().step(1).min(0).default(120_000),
    countMaxItems: z.number().step(1).min(1).default(10_000),
    arrivalWaitMs: z.number().step(1).min(0).default(10_000),
  })

  /**
   * @param ctx - Host context carrying the filesystem and the sandbox policy.
   * @param config - deployment caps on listings, previews and searches.
   */
  /**
   * The files each Session's reader saved in the editor since its agent's last turn began, workspace-relative, in the
   * order first saved. The next turn's first step reports and clears them; a Host restart forgets them.
   */
  private readonly userEdits = new Map<string, Set<string>>()

  /** The kept earlier versions of files, when the deployment names a folder for them. */
  private readonly history: FileHistory | undefined

  /** Each Session's turn that last kept its produced files, and that keeping, which the turn's tool calls wait for. */
  private readonly turnKeeps = new Map<string, { readonly turn: number; readonly done: Promise<void>; settled: boolean }>()

  /** The freshness token of each produced file when a turn last kept it, by Host path; an unchanged file is not read again. */
  private readonly keptTokens = new Map<string, string>()

  /**
   * The `workingDirectory` each stored Session's log folds to, by Session, with the stored revision it was read at; a
   * Session whose log is gone or changed is read again. The Created page's scans ask for one Session once per file it
   * names.
   */
  private readonly storedPlaces = new Map<SessionId, KeptPlace>()

  /** The settled entries of {@link storedPlaces} that `placesFile` holds, so a restarted Host starts with them. */
  private readonly savedPlaces = new Map<SessionId, SavedPlace>()

  /** The reading of `placesFile`, which every stored place waits for. */
  private placesLoaded: Promise<void> | undefined

  /** Whether {@link savedPlaces} changed since `placesFile` was last written. */
  private placesDirty = false

  /** The running write of `placesFile`; one at a time, each writing every change made before it starts. */
  private placesWriting: Promise<void> | undefined

  constructor(ctx: Context, private readonly config: Config) {
    super(ctx, 'workspaceFiles')
    // A watch kept past its last reader ends with the plugin.
    ctx.effect(() => closeIdleRoots)
    this.history = config.historyDir === ''
      ? undefined
      : new FileHistory(config.historyDir, {
        maxVersions: config.historyMaxVersions,
        maxBytes: config.historyMaxBytes,
        coalesceMs: config.historyCoalesceMs,
      })
    // The agent's file tools announce each write and edit before making it, which is the moment to keep the content
    // the change replaces. The listeners go first, because the observation policy decides without delegating, and
    // each hands the decision on unchanged.
    ctx.on('fs/write-intent', async (target, _actor, next) => {
      await this.keepBefore(target)
      return await next()
    }, { prepend: true })
    ctx.on('fs/edit-intent', async (target, _actor, next) => {
      await this.keepBefore(target)
      return await next()
    }, { prepend: true })
    if (this.history !== undefined && config.historyTurnFiles > 0) this.registerTurnKeeping(ctx)
    ctx.inject(['tools'], (scoped) => { this.registerTool(scoped) })
    this.registerContext(ctx)
    ctx.inject(['connection'], (scoped) => {
      scoped.effect(() => scoped.connection.fetch.register({
        path: FILE_ROUTE,
        methods: ['GET', 'HEAD', 'POST'],
        fetch: request => request.method === 'POST' ? this.receiveFile(request) : this.serveFile(request),
      }), 'workspace-files: /api/workspace-file')
    })
  }

  /**
   * Whether this deployment limits reads to what a Session may read ({@link Config.confineReads}). A reader of paths
   * that conversations name then resolves them only through {@link locateFile}, never against the Host's filesystem.
   * @returns true when reads are confined.
   */
  get confinesReads(): boolean {
    return this.config.confineReads === true
  }

  /**
   * Resolve one file of a Session's workspace for a reader acting for the caller, under the same rules as the
   * `/api/workspace-file` route: the caller must reach the Session and the path resolves under the read rule
   * of a preview. A file not here yet is waited for as long as the workspace syncs take, up to `arrivalWaitMs`,
   * unless `wait` is false.
   * @param sessionId - the Session whose workspace the path is in.
   * @param path - workspace-relative or absolute path.
   * @param signal - aborts the resolution.
   * @param wait - whether to wait for a file that has not arrived; false answers at once.
   * @returns the entry and its stat, or undefined when nothing exists at the path.
   * @throws RemoteError `session/not-found` for an absent or foreign Session, and the filesystem's error for a refused path.
   */
  async locateFile(
    sessionId: SessionId,
    path: string,
    signal: AbortSignal,
    wait: boolean = true,
  ): Promise<{ target: FsTarget; info: FsInfo } | undefined> {
    const target = await this.readTarget(await this.placeOf(sessionId), path, signal)
    const info = await this.ctx.fs.stat(target, signal)
    if (info !== undefined) return { target, info }
    if (!wait) return undefined
    const arrived = await this.afterArrival(sessionId, path, signal)
    return arrived.info === undefined ? undefined : { target: arrived.target, info: arrived.info }
  }

  /**
   * State a path of a Session's workspace as the workspace names it, for a caller that keys records by that path and
   * may be handed the same entry as an absolute path.
   * @param sessionId - the Session whose workspace the path is in.
   * @param path - workspace-relative or absolute path, under the read rule {@link locateFile} applies.
   * @param signal - aborts the resolution.
   * @returns the path relative to the workspace root, or undefined for a path outside the workspace.
   * @throws RemoteError `session/not-found` for an absent or foreign Session, and the filesystem's error for a refused path.
   */
  async workspacePath(sessionId: SessionId, path: string, signal: AbortSignal): Promise<string | undefined> {
    const place = await this.placeOf(sessionId)
    const root = await this.ctx.fs.resolve(place.root, { signal })
    const target = await this.readTarget(place, path, signal)
    return this.ctx.fs.contains(root, target)
      ? workspacePathOf(this.ctx.fs.fileUrl(root), this.ctx.fs.fileUrl(target))
      : undefined
  }

  /**
   * Answer one `POST /api/workspace-file` request: the body becomes the named Session's file, in a folder that exists,
   * replacing a file already there after its bytes are kept as an earlier version. The answer is the new version as JSON.
   */
  private async receiveFile(request: Request): Promise<Response> {
    const named = fileNamed(request)
    if (named instanceof Response) return named
    const { sessionId, path } = named
    const limit = this.config.maxUploadBytes
    if (Number(request.headers.get('content-length') ?? 0) > limit) return plain(413, 'file exceeds byte limit')
    const bytes = new Uint8Array(await request.arrayBuffer())
    if (bytes.byteLength > limit) return plain(413, 'file exceeds byte limit')
    try {
      const id = brandString<SessionId>(sessionId)
      const cut = path.lastIndexOf('/')
      const name = path.slice(cut + 1)
      const place = await this.writableFolder(id, path.slice(0, Math.max(cut, 0)), request.signal)
      const written = this.childPath(place.path, name)
      const host = join(place.host, name)
      const replaced = await this.keepReplaced(host, Date.now())
      const staging = join(place.host, `.${name}.${randomBytes(6).toString('hex')}.avn-save`)
      await this.hostWrite(id, written, async () => {
        try {
          await writeFile(staging, bytes, { flag: 'wx', signal: request.signal, ...replaced === undefined ? {} : { mode: replaced.mode } })
          await rename(staging, host)
        } catch (error: unknown) {
          await rm(staging, { force: true })
          throw error
        }
      })
      return new Response(JSON.stringify({ path: written, version: versionOf(bytes) }), {
        status: replaced === undefined ? 201 : 200,
        headers: { ...FILE_HEADERS, 'Content-Type': 'application/json; charset=utf-8' },
      })
    } catch (error: unknown) {
      const code = error instanceof RemoteError ? String(error.code) : undefined
      if (code === undefined) return fileFailure(error)
      const statuses: Record<string, number> = {
        'session/not-found': 404,
        'workspace-file/outside-workspace': 404,
        'workspace-file/not-found': 404,
        'workspace-file/read-only': 403,
        'workspace-file/permission-denied': 403,
        'workspace-file/exists': 409,
      }
      return plain(statuses[code] ?? 400, code)
    }
  }

  /** Answer one `/api/workspace-file` request: the named Session's file, whole or as one byte range. */
  private async serveFile(request: Request): Promise<Response> {
    const named = fileNamed(request)
    if (named instanceof Response) return named
    const { url, sessionId, path } = named
    let target: FsTarget
    let size: number
    let bytes: Uint8Array | undefined
    let etag: string
    let cache: string
    try {
      const id = brandString<SessionId>(sessionId)
      let located: Awaited<ReturnType<WorkspaceFiles['locateFile']>>
      try {
        located = await this.locateFile(id, path, request.signal, false)
      } catch (error: unknown) {
        // A workspace with no folder here, or a path outside it, still opens from a copy the conversation stored.
        if (!(error instanceof WorkingDirectoryUnavailableError) && !(error instanceof RemoteError && error.code === 'workspace-file/outside-workspace')) throw error
        const stored = await this.storedCopy(id, path, request.signal)
        if (stored === undefined) throw error
        return this.storedResponse(request, url, path, stored)
      }
      if (located === undefined) {
        // The copy the conversation stored answers at once; without one, the read waits for the workspace syncs.
        const stored = await this.storedCopy(id, path, request.signal)
        if (stored !== undefined) return this.storedResponse(request, url, path, stored)
        located = await this.locateFile(id, path, request.signal)
      }
      if (located === undefined) return plain(404, 'not found')
      target = located.target
      const { info } = located
      if (info.type !== 'file') return plain(403, 'not a regular file')
      if (info.size !== undefined && info.size > this.config.maxFileBytes) return plain(413, 'file exceeds byte limit')
      // The file's stamp is its entity tag, so a cache that holds this version is answered without the bytes.
      const stamp = stampOf(info.version, info.size)
      etag = JSON.stringify(stamp)
      cache = url.searchParams.get('v') === stamp ? STAMPED : REVALIDATED
      if (matchesEtag(request.headers.get('if-none-match'), etag)) {
        return new Response(null, { status: 304, headers: { ...FILE_HEADERS, 'Cache-Control': cache, ...entityTag(etag) } })
      }
      // A HEAD answer for a whole file needs only the size the stat gave, so whether a file is here costs no read.
      if (request.method === 'HEAD' && info.size !== undefined && request.headers.get('range') === null) {
        size = info.size
      } else {
        bytes = await this.ctx.fs.readBytes(target, request.signal, this.config.maxFileBytes)
        size = bytes.byteLength
      }
    } catch (error: unknown) {
      return fileFailure(error)
    }
    const name = target.displayPath.split('/').pop() ?? 'file'
    const headers: Record<string, string> = {
      ...FILE_HEADERS,
      'Cache-Control': cache,
      ...entityTag(etag),
      'Content-Type': mime.lookup(name) || 'application/octet-stream',
      'Content-Length': String(size),
      'Accept-Ranges': 'bytes',
      'Content-Disposition': `${url.searchParams.get('download') === '1' ? 'attachment' : 'inline'}; ${dispositionName(name)}`,
    }
    if (bytes === undefined) return new Response(null, { status: 200, headers })
    const range = byteRange(request.headers.get('range'), bytes.byteLength)
    if (range === 'unsatisfiable') {
      return new Response(null, { status: 416, headers: { ...headers, 'Content-Length': '0', 'Content-Range': `bytes */${String(bytes.byteLength)}` } })
    }
    const body = range === undefined ? bytes : bytes.subarray(range.start, range.end + 1)
    return new Response(request.method === 'HEAD' ? null : (body as BodyInit), {
      status: range === undefined ? 200 : 206,
      headers: range === undefined ? headers : {
        ...headers,
        'Content-Length': String(body.byteLength),
        'Content-Range': `bytes ${String(range.start)}-${String(range.end)}/${String(bytes.byteLength)}`,
      },
    })
  }

  /**
   * The newest copy the Session's log stored of a file it names by this path, read from this Host's attachment store,
   * for a Session the caller may open, among the events the caller may read of a shared chat that hides its earlier
   * history.
   * @param sessionId - the Session whose log cites the copy.
   * @param path - the path exactly as the log records it.
   * @param signal - caller cancellation.
   * @returns the copy's id, its file in the store, and its size, or undefined when the log stores none for the path or
   * this Host holds no bytes.
   * @throws RemoteError `session/not-found` for a Session the caller may not reach.
   */
  private async storedCopy(
    sessionId: SessionId, path: string, signal: AbortSignal,
  ): Promise<StoredCopy | undefined> {
    const persistence = this.ctx.get('sessionPersistence')
    const attachments = this.ctx.get('attachments')
    if (persistence === undefined || attachments === undefined) return undefined
    let inspection
    try {
      inspection = await persistence.inspect(sessionId, signal)
    } catch {
      // A Session this Host does not store has no copies here; whether it exists is already answered by the caller.
      return undefined
    }
    this.assertMayAccess(sessionId, inspection.meta)
    const cwd = inspection.meta.cwd
    const normalizePath = (value: string): string => value.replaceAll('\\', '/').replace(/^\.\//u, '').replace(/\/+$/u, '')
    const comparablePath = (value: string): string => {
      const forward = normalizePath(value)
      const absolute = forward.startsWith('/') || /^[A-Za-z]:\//u.test(forward)
      return absolute || cwd === undefined ? forward : `${normalizePath(cwd)}/${forward}`
    }
    const wanted = comparablePath(path)
    const wantedIsAbsolute = wanted.startsWith('/') || /^[A-Za-z]:\//u.test(wanted)
    const matches = (logged: string): boolean => {
      if (logged === path) return true
      if (comparablePath(logged) === wanted) return true
      const norm = normalizePath(logged)
      if (wantedIsAbsolute && !norm.startsWith('/') && !/^[A-Za-z]:\//u.test(norm) && norm.includes('/')) {
        return wanted.endsWith(`/${norm}`)
      }
      return false
    }
    let id: string | undefined
    // Only a copy logged where the caller may read the Session's history opens.
    for (const event of readableEvents(inspection.events, this.ctx.get('identityUsers')?.historyStart(inspection.meta))) {
      const type = event.type as string
      if (type === 'tool/result-file') {
        const data: unknown = event.data
        if (typeof data !== 'object' || data === null || !('path' in data) || typeof data.path !== 'string' || !matches(data.path) || !('file' in data)) continue
        const file = data.file
        if (typeof file === 'object' && file !== null && 'attachmentId' in file && typeof file.attachmentId === 'string') id = file.attachmentId
      } else if (type === 'tool/result') {
        const data: unknown = event.data
        if (typeof data !== 'object' || data === null || !('meta' in data)) continue
        const meta = data.meta
        const produced = typeof meta === 'object' && meta !== null && 'producedFiles' in meta ? meta.producedFiles : undefined
        if (!Array.isArray(produced)) continue
        for (const entry of produced as readonly unknown[]) {
          if (typeof entry !== 'object' || entry === null) continue
          const entryPath = 'path' in entry && typeof entry.path === 'string' ? entry.path : undefined
          const attachmentId = 'attachmentId' in entry && typeof entry.attachmentId === 'string' ? entry.attachmentId : undefined
          if (entryPath !== undefined && attachmentId !== undefined && matches(entryPath)) id = attachmentId
        }
      }
    }
    if (id === undefined) return undefined
    const source = attachments.fileHostPath({ attachmentId: id } as unknown as FileAttachmentRef)
    if (source === undefined) return undefined
    let size: number
    try {
      // The store lies outside every workspace; its files are this Host's own, read as `saveCopy` reads them.
      size = (await stat(source)).size
    } catch {
      // The copy has not reached this Host's store yet: the read goes on without it.
      return undefined
    }
    return size > this.config.maxFileBytes ? undefined : { id, source, size }
  }

  /**
   * Answer a file read with a stored copy. Its id is a hash of its bytes, so it is the entity tag and the copy never
   * changes under it. A HEAD answer reads none of its bytes.
   */
  private storedResponse(request: Request, url: URL, path: string, stored: StoredCopy): Response {
    const name = path.split(/[/\\]/u).pop() ?? 'file'
    const etag = JSON.stringify(stored.id)
    if (matchesEtag(request.headers.get('if-none-match'), etag)) {
      return new Response(null, { status: 304, headers: { ...FILE_HEADERS, 'Cache-Control': REVALIDATED, ...entityTag(etag) } })
    }
    const headers: Record<string, string> = {
      ...FILE_HEADERS,
      'Cache-Control': REVALIDATED,
      ...entityTag(etag),
      'Content-Type': mime.lookup(name) || 'application/octet-stream',
      'Content-Length': String(stored.size),
      'Content-Disposition': `${url.searchParams.get('download') === '1' ? 'attachment' : 'inline'}; ${dispositionName(name)}`,
    }
    if (request.method === 'HEAD') return new Response(null, { status: 200, headers })
    if (request.signal.aborted) throw request.signal.reason
    const stream = createReadStream(stored.source)
    const onAbort = (): void => { stream.destroy() }
    request.signal.addEventListener('abort', onAbort, { once: true })
    stream.once('close', () => { request.signal.removeEventListener('abort', onAbort) })
    return new Response(Readable.toWeb(stream) as unknown as ReadableStream<Uint8Array>, { status: 200, headers })
  }

  /**
   * Send one action to the windows showing the agent's Session, bounded by `timeoutMs` in all: a forwarded waterfall
   * stays pending until a connected window answers, so a Host without one would otherwise never settle. Every action
   * but `status` first asks for the status, which names the window the reader used last, and then goes to that window
   * alone.
   * @param ctx - context the waterfall runs on.
   * @param agent - the agent whose Session's windows answer.
   * @param action - what to read or change.
   * @param signal - the caller's cancellation.
   * @param timeoutMs - longest wait for the answer.
   * @returns the window's answer, or `no-window` when none answered in time.
   */
  private async askExplorer(
    ctx: Context, agent: Agent, action: WorkspaceExplorerAction, signal: AbortSignal, timeoutMs: number,
  ): Promise<WorkspaceExplorerResult> {
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
    const noWindow: WorkspaceExplorerResult = { kind: 'no-window' }
    const unanswered = new Promise<WorkspaceExplorerResult>((resolve) => {
      if (bounded.aborted) resolve(noWindow)
      else bounded.addEventListener('abort', () => { resolve(noWindow) }, { once: true })
    })
    const ask = (request: { action: WorkspaceExplorerAction; window?: WorkspaceExplorerWindowId }) => Promise.race([
      ctx.waterfall(scopeTarget(agent, agent), 'workspace-files/explorer', { ...request, agent, signal: bounded }, () => Promise.resolve(noWindow)),
      unanswered,
    ])
    const status = await ask({ action: { operation: 'status' } })
    if (action.operation === 'status' || status.kind !== 'status') return status
    return await ask({ action, window: status.window })
  }

  /**
   * Show a phone app's Install or Launch window beside the chat, in the window the reader used last.
   * @param agent - the agent whose Session's windows answer.
   * @param window - the app's page and the window to open.
   * @param signal - the caller's cancellation.
   * @returns whether a window showed it; false when none shows the chat.
   */
  async showPhoneApp(agent: Agent, window: PhoneAppWindow, signal: AbortSignal): Promise<boolean> {
    const answer = await this.askExplorer(this.ctx, agent, { operation: 'phone-app', ...window }, signal, this.config.showTimeoutMs)
    return answer.kind === 'done'
  }

  /**
   * Resolve the path `open` shows: a file as the model gave it, or a folder relative to the workspace root.
   * @param agent - the calling agent.
   * @param path - workspace-relative or absolute path; empty for the root.
   * @param signal - the call's cancellation.
   * @returns the action that opens it.
   * @throws Error when nothing exists there apart from the index page of a folder that holds a `package.json`, it is
   * neither file nor folder, or it lies outside what the explorer shows.
   */
  private async openAction(agent: Agent, path: string, signal: AbortSignal): Promise<Extract<WorkspaceExplorerAction, { operation: 'open' }>> {
    const place = await this.placeOf(agent.session.id)
    const root = await this.ctx.fs.resolve(place.root, { signal })
    const target = path.length === 0 ? root : await this.readTarget(place, path, signal)
    const info = await this.ctx.fs.stat(target, signal)
    // A project folder with no page file, such as a TanStack Start app, opens by the `index.html` its folder's
    // address stands for; the Files pane's preview decides whether the folder is an app it runs.
    if (info === undefined && /(?:^|[\\/])index\.html$/u.test(path)) {
      const manifest = await this.readTarget(place, `${path.slice(0, -'index.html'.length)}package.json`, signal)
      if ((await this.ctx.fs.stat(manifest, signal))?.type === 'file') return { operation: 'open', path, type: 'file' }
    }
    if (info === undefined) throw new Error(`No file or folder exists at "${path}"`)
    if (info.type === 'other') throw new Error(`"${path}" is neither a file nor a folder`)
    // The explorer lists only inside the workspace; a file preview follows read access, as `read` does.
    if ((info.type === 'directory' || this.config.confineReads === true) && !this.ctx.fs.contains(root, target)) {
      throw new Error(`"${path}" is outside the workspace, which the explorer shows`)
    }
    return info.type === 'directory'
      ? { operation: 'open', path: workspacePathOf(this.ctx.fs.fileUrl(root), this.ctx.fs.fileUrl(target)), type: 'directory' }
      : { operation: 'open', path, type: 'file' }
  }

  private registerTool(ctx: Context): void {
    ctx.effect(() => ctx.tools.register(defineTool({
      name: 'sidebar_files',
      description: 'Read and change the Files sidebar beside this chat in web or Electron: the file explorer and its viewer tabs, where the user sees workspace files, rendered HTML pages, Motion films, images, video, and audio. status reports each open Files tab: the file and how it is shown, a film\'s, video\'s, or audio file\'s playhead, the search text, and the expanded folders; use it whenever the user refers to something they see or have open in the sidebar. open shows a file in a viewer tab, or expands the tree to a folder. close closes the viewer of path, or of every file when path is omitted. search fills the explorer\'s name search with query. view changes the tab showing path (the tab on screen when omitted): html switches an HTML file between its rendered page and its source, tree shows or hides the folder tree beside the file, seconds moves a film\'s, video\'s, or audio file\'s playhead, and playing plays or pauses it.',
      parameters: {
        action: { type: 'string', required: true, enum: ['status', 'open', 'close', 'search', 'view'] },
        path: { type: 'string', description: 'Workspace-relative or absolute path. For open: the file or folder, empty for the workspace root. For close and view: the open file, omitted for every file (close) or the tab on screen (view).' },
        query: { type: 'string', description: 'Required for search: the name text to search for; empty clears the search.' },
        html: { type: 'string', enum: ['page', 'source'], description: 'For view: show an HTML file as its rendered page or as its source.' },
        tree: { type: 'boolean', description: 'For view: show (true) or hide (false) the folder tree beside the open file.' },
        seconds: { type: 'number', description: 'For view: move the playhead of a film, video, or audio file to this many seconds from its start.' },
        playing: { type: 'boolean', description: 'For view: play (true) or pause (false) a film, video, or audio file.' },
      },
      output: jsonStringOutput(),
      execute: async (args, exec) => {
        const agent = exec.agent
        if (agent === undefined) throw new Error('The Files sidebar requires a calling agent')
        const path = args.path === undefined || args.path === '' ? null : args.path
        let action: WorkspaceExplorerAction
        switch (args.action) {
          case 'status':
            action = { operation: 'status' }
            break
          case 'open':
            action = await this.openAction(agent, args.path ?? '', exec.signal)
            break
          case 'close':
            action = { operation: 'close', path }
            break
          case 'search':
            if (args.query === undefined) throw new Error('query is required for search')
            action = { operation: 'search', query: args.query }
            break
          case 'view': {
            if (args.html === undefined && args.tree === undefined && args.seconds === undefined && args.playing === undefined) {
              throw new Error('view needs at least one of html, tree, seconds, or playing')
            }
            if (args.seconds !== undefined && !(args.seconds >= 0)) throw new Error('seconds must be zero or more')
            // The request crosses the wire as lossless JSON, which has no `undefined`: unset fields are left out.
            action = {
              operation: 'view',
              path,
              ...args.html === undefined ? {} : { html: args.html },
              ...args.tree === undefined ? {} : { tree: args.tree },
              ...args.seconds === undefined ? {} : { seconds: args.seconds },
              ...args.playing === undefined ? {} : { playing: args.playing },
            }
            break
          }
          default:
            throw new Error(`Unknown action "${String(args.action)}"`)
        }
        const result = await this.askExplorer(ctx, agent, action, exec.signal, this.config.showTimeoutMs)
        exec.signal.throwIfAborted()
        return explorerOutcome(action, result)
      },
      presentCall: args => ({
        card: 'generic',
        title: args.action === 'status' ? 'Read Files' : 'Change Files',
        kind: args.action === 'status' ? 'read' : 'edit',
        rawInput: [args.action, args.path ?? args.query ?? ''].filter(part => part !== '').join(' '),
      }),
    })), 'workspace-files.model-tool')
  }

  /**
   * Give each turn's first step the Files tabs open beside its Session, so the model knows what the user is looking
   * at before deciding whether a request is about it. The context is an ordinary plugin user message, so it is
   * logged. The lookup runs while the later listeners do, and a window that does not answer costs the step at most
   * `statusTimeoutMs`.
   * @param ctx - context the listener is registered on.
   */
  private registerContext(ctx: Context): void {
    ctx.on('agent/pre-step', async ({ agent, step, signal }, next): Promise<PreStepDecision> => {
      const pending = step === 1 && !signal.aborted
        ? this.askExplorer(ctx, agent, { operation: 'status' }, signal, this.config.statusTimeoutMs)
        : undefined
      const decision = await next()
      if (pending === undefined || decision.kind === 'reject' || signal.aborted) return decision
      const result = await pending.catch((error: unknown) => {
        ctx.logger.warn(`Files sidebar status failed: ${error instanceof Error ? error.message : String(error)}; step ${String(step)} proceeds without it`)
        return undefined
      })
      // The reader's saves are reported once, by the first step that goes ahead, and then forgotten.
      const saved = this.userEdits.get(agent.session.id)
      this.userEdits.delete(agent.session.id)
      const sections = [
        { name: EXPLORER_CONTEXT, text: result?.kind === 'status' ? renderExplorerContext(result.panes) : null },
        { name: USER_EDITS_CONTEXT, text: renderUserEdits([...saved ?? []]) },
      ].flatMap(section => section.text === null ? [] : [{ name: section.name, text: section.text }])
      if (sections.length === 0) return decision
      const text = sections.map(section => section.text).join('\n\n')
      return {
        ...decision,
        messages: [
          ...decision.messages,
          createUserMessage({
            content: [{ type: 'text', text }],
            source: { kind: 'plugin', plugin: EXPLORER_CONTEXT, form: 'snapshot', sections },
          }),
        ],
      }
    }, { prepend: true })
  }

  /**
   * List the direct children of one directory: inside the Session's workspace, or outside it wherever a {@link read}
   * may reach, such as the folder of an app in the account's Aeven folder.
   * @param sessionId - the Session asking; this device's binding for its workspace names the root.
   * @param path - workspace-relative or absolute path; empty for the root.
   * @param signal - caller cancellation.
   * @returns the root, the listed path (workspace-relative inside the workspace, absolute outside it) and its
   * children, bounded by the entry cap.
   */
  @Remote
  async list(sessionId: SessionId, path: string, signal: AbortSignal): Promise<WorkspaceDirectoryListing> {
    // Opening the explorer brings the workspace here first, so the tree a reader sees is the one the Session works in.
    if (path.length === 0) await this.wantFiles(sessionId, signal)
    const { root, target, path: listed } = await this.browsable(await this.placeOf(sessionId), path, signal)
    const info = await this.ctx.fs.stat(target, signal)
    if (info === undefined) throw new RemoteError('workspace-file/not-found', `no entry at "${path}"`, { path })
    if (info.type !== 'directory') {
      throw new RemoteError('workspace-file/not-directory', `"${path}" is a ${info.type}`, { path, kind: info.type })
    }
    const children = await this.ctx.fs.listDir(target, signal)
    const ignored = new Set(this.config.searchSkip)
    return {
      root: this.ctx.fs.processPath(root),
      path: listed,
      entries: children.slice(0, this.config.maxEntries).map((child): WorkspaceDirectoryEntry => ({
        name: child.name,
        type: child.type,
        size: child.size ?? null,
        stamp: child.type === 'file' && child.version !== undefined ? stampOf(child.version, child.size) : null,
        ignored: ignored.has(child.name),
      })),
      truncated: children.length > this.config.maxEntries,
    }
  }

  /**
   * Read the leading page of one UTF-8 text file.
   * @param sessionId - the Session asking; relative paths resolve against its workspace root.
   * @param path - workspace-relative or absolute path.
   * @param signal - caller cancellation.
   * @returns the file's absolute path, size, first page and whether that page reaches EOF.
   */
  @Remote
  async read(sessionId: SessionId, path: string, signal: AbortSignal): Promise<WorkspaceFileText> {
    if (path.length === 0) throw new RemoteError('gateway/bad-request', 'path is required', {})
    let target = await this.readTarget(await this.placeOf(sessionId), path, signal)
    let info = await this.ctx.fs.stat(target, signal)
    if (info === undefined) ({ target, info } = await this.afterArrival(sessionId, path, signal))
    if (info === undefined) throw new RemoteError('workspace-file/not-found', `no entry at "${path}"`, { path })
    if (info.type !== 'file') {
      throw new RemoteError('workspace-file/not-regular-file', `"${path}" is a ${info.type}`, { path, kind: info.type })
    }
    let page: Page
    try {
      page = await cutPage(await this.ctx.fs.streamText(target, signal), this.config.maxLines, this.config.maxBytes)
    } catch (error: unknown) {
      if (isNotTextRefusal(error)) {
        throw new RemoteError('workspace-file/not-text', `"${path}" is not UTF-8 text`, { path }, { cause: error })
      }
      throw error
    }
    if (page.text.includes(NUL)) throw new RemoteError('workspace-file/not-text', `"${path}" contains NUL bytes`, { path })
    return {
      absolutePath: this.ctx.fs.processPath(target),
      bytes: info.size ?? null,
      text: page.text,
      eof: page.eof,
    }
  }

  /**
   * Open one whole UTF-8 text file to edit, under the same read rule as {@link read}.
   * @param sessionId - the Session asking; relative paths resolve against its workspace root.
   * @param path - workspace-relative or absolute path.
   * @param signal - caller cancellation.
   * @returns the file's whole text, its version, and whether a save may change it.
   * @throws {RemoteError} `workspace-file/not-found`, `workspace-file/not-regular-file`, `workspace-file/not-text`, or
   * `workspace-file/too-large` for a file above `maxEditBytes`.
   */
  @Remote
  async open(sessionId: SessionId, path: string, signal: AbortSignal): Promise<WorkspaceFileDocument> {
    if (path.length === 0) throw new RemoteError('gateway/bad-request', 'path is required', {})
    const located = await this.locateFile(sessionId, path, signal)
    if (located === undefined) throw new RemoteError('workspace-file/not-found', `no entry at "${path}"`, { path })
    const { target, info } = located
    if (info.type !== 'file') {
      throw new RemoteError('workspace-file/not-regular-file', `"${path}" is a ${info.type}`, { path, kind: info.type })
    }
    const absolutePath = this.ctx.fs.processPath(target)
    if (info.size === undefined || info.size <= this.config.maxEditBytes) {
      const bytes = await this.ctx.fs.readBytes(target, signal, this.config.maxEditBytes)
      const text = decodeText(bytes)
      if (text === undefined) throw new RemoteError('workspace-file/not-text', `"${path}" is not UTF-8 text`, { path })
      if (longestLine(text) <= this.config.maxLineChars) {
        const writable = await this.editable(sessionId, path, signal).then(() => true, () => false)
        return { absolutePath, text, version: versionOf(bytes), writable, clipped: [], complete: true }
      }
    }
    // A file too large to edit whole, or with a line too long to draw, opens as a read-only view of every line, each
    // shortened to `maxLineChars` characters.
    let view: ClippedView
    try {
      view = await clipLines(await this.ctx.fs.streamText(target, signal), this.config.maxLineChars, this.config.maxViewBytes)
    } catch (error: unknown) {
      if (isNotTextRefusal(error)) throw new RemoteError('workspace-file/not-text', `"${path}" is not UTF-8 text`, { path })
      throw error
    }
    return { absolutePath, text: view.text, version: view.version, writable: false, clipped: view.clipped, complete: view.complete }
  }

  /**
   * Save one text file the editor opened, when its content is still the version the edit started from. The new
   * content is written beside the file and renamed over it, so a reader never sees a half-written file, and the file
   * keeps its permissions.
   * @param sessionId - the Session whose workspace changes.
   * @param path - workspace-relative or absolute path, inside the workspace.
   * @param text - the whole new content.
   * @param base - the version the edit started from, as {@link open} or the previous save returned it.
   * @param signal - caller cancellation.
   * @returns the version just written.
   * @throws {RemoteError} `workspace-file/conflict` when the file changed or was removed since `base`,
   * `workspace-file/too-large` above `maxEditBytes`, and the write refusals of {@link createFile}.
   */
  @Remote
  async write(
    sessionId: SessionId, path: string, text: string, base: WorkspaceFileVersion, signal: AbortSignal,
  ): Promise<WorkspaceFileSaved> {
    const bytes = Buffer.from(text, 'utf8')
    const limit = this.config.maxEditBytes
    if (bytes.byteLength > limit) {
      throw new RemoteError('workspace-file/too-large', `the content is larger than the ${String(limit)} bytes the editor saves`, { path, limit })
    }
    const entry = await this.editable(sessionId, path, signal)
    let current: Buffer
    let mode: number
    try {
      ;[current, mode] = await Promise.all([readFile(entry.host, { signal }), lstat(entry.host).then(stats => stats.mode & 0o7777)])
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
        throw new RemoteError('workspace-file/conflict', `"${path}" was removed since it was opened`, { path, version: null })
      }
      throw writeFailure(path, error)
    }
    const now = versionOf(current)
    if (now !== base) throw new RemoteError('workspace-file/conflict', `"${path}" changed since it was opened`, { path, version: now })
    try {
      await this.history?.record(entry.host, current, 'editor', Date.now())
    } catch (error: unknown) {
      this.ctx.logger.warn(`keeping the earlier version of ${entry.host} failed: ${error instanceof Error ? error.message : String(error)}`)
    }
    const staging = join(entry.parentHost, `.${entry.name}.${randomBytes(6).toString('hex')}.avn-save`)
    await this.hostWrite(sessionId, entry.path, async () => {
      try {
        await writeFile(staging, bytes, { mode, flag: 'wx', signal })
        await rename(staging, entry.host)
      } catch (error: unknown) {
        await rm(staging, { force: true })
        throw error
      }
    })
    const edits = this.userEdits.get(sessionId) ?? new Set<string>()
    edits.add(entry.path)
    this.userEdits.set(sessionId, edits)
    return { version: versionOf(bytes) }
  }

  /**
   * Keep the content a file has before the agent's file tools change it. A failure to keep it is logged and never
   * stops the change.
   * @param target - the file about to change.
   */
  private async keepBefore(target: FsTarget): Promise<void> {
    const history = this.history
    const host = history === undefined ? undefined : this.hostPathOf(target)
    if (history === undefined || host === undefined) return
    try {
      const content = await readFile(host).catch((error: unknown) => {
        if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return undefined
        throw error
      })
      await history.record(host, content, 'agent', Date.now())
    } catch (error: unknown) {
      this.ctx.logger.warn(`keeping the earlier version of ${host} failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /**
   * Keep each Session's produced files as a turn finds them: a command changes files without the file tools'
   * intents, so this content is the version such a change replaces. The keeping starts with the turn's first step,
   * while the model answers, and every tool call of the turn waits for it to end or for its own cancellation.
   */
  private registerTurnKeeping(ctx: Context): void {
    ctx.on('agent/pre-step', async ({ agent, turn }, next): Promise<PreStepDecision> => {
      const id = agent.session.id
      if (this.turnKeeps.get(id)?.turn !== turn) {
        const keeping = { turn, done: this.keepProduced(agent), settled: false }
        void keeping.done.then(() => { keeping.settled = true })
        this.turnKeeps.set(id, keeping)
      }
      return await next()
    })
    ctx.on('tools/pre-execute', async (exec, next) => {
      const keeping = exec.agent === undefined ? undefined : this.turnKeeps.get(exec.agent.session.id)
      if (keeping !== undefined && !keeping.settled && !exec.signal.aborted) await Promise.race([keeping.done, once(exec.signal, 'abort')])
      return await next()
    })
    ctx.on('agent/disposed', ({ agent }) => { this.turnKeeps.delete(agent.session.id) })
  }

  /**
   * Keep the content of the newest {@link Config.historyTurnFiles} files inside the workspace that a Session produced,
   * reading only those whose freshness token changed since a turn last kept them. A failure is logged and never stops
   * the turn.
   * @param agent - the Agent whose turn begins.
   */
  private async keepProduced(agent: Agent): Promise<void> {
    const history = this.history
    const state = this.ctx.get('sessionProjections')?.stateOf(agent.session, 'turnDeliverables')
    if (history === undefined || state === undefined || state.turns.length === 0) return
    let root: string
    let cwd: string
    try {
      root = this.workspaceRootOf(agent)
      cwd = sessionDirectory(this.ctx, agent.session) ?? root
    } catch (error: unknown) {
      // A workspace with no folder on this device holds no file to keep.
      if (error instanceof WorkingDirectoryUnavailableError) return
      throw error
    }
    try {
      const workspace = await this.ctx.fs.resolve(root)
      const paths = new Set<string>()
      newest: for (const entry of [...state.turns].reverse()) {
        for (const file of [...entry.produced].reverse()) {
          if (file.opened === true || file.built === true) continue
          // A declared output is recorded relative to the workspace root; a file tool's path to the directory it ran in.
          paths.add(isAbsolute(file.path) ? file.path : resolvePath(file.declared === true ? root : cwd, file.path))
          if (paths.size >= this.config.historyTurnFiles) break newest
        }
      }
      const pathList = [...paths]
      const concurrency = Math.min(16, pathList.length)
      let nextIndex = 0
      await Promise.all(Array.from({ length: concurrency }, async () => {
        while (nextIndex < pathList.length) {
          const path = pathList[nextIndex++] as string
          await this.keepCurrent(history, workspace, path)
        }
      }))
    } catch (error: unknown) {
      this.ctx.logger.warn(`keeping the produced files of ${agent.session.id} failed: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  /**
   * Keep one produced file's content when its freshness token changed since it was last kept.
   * @param history - the store.
   * @param workspace - the Session's workspace root; a file outside it keeps nothing.
   * @param path - the file's absolute path.
   */
  private async keepCurrent(history: FileHistory, workspace: FsTarget, path: string): Promise<void> {
    let target: FsTarget
    try {
      target = await this.ctx.fs.resolve(path)
    } catch (error: unknown) {
      // A produced file since removed has nothing to keep.
      if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return
      throw error
    }
    const host = this.hostPathOf(target)
    if (host === undefined || !this.ctx.fs.contains(workspace, target)) return
    const info = await this.ctx.fs.stat(target)
    if (info?.type !== 'file' || (info.size !== undefined && info.size > this.config.historyMaxBytes)) return
    const token = String(info.version)
    if (this.keptTokens.get(host) === token) return
    await history.keep(host, await readFile(host), 'agent', Date.now())
    this.keptTokens.set(host, token)
  }

  /**
   * The version of a file's content now, when it is small enough to have kept versions.
   * @param host - the file's Host path.
   * @returns the version, or undefined for an absent file or one past the byte cap of a kept version.
   */
  private async currentVersion(host: string): Promise<WorkspaceFileVersion | undefined> {
    try {
      if ((await lstat(host)).size > this.config.historyMaxBytes) return undefined
      return versionOf(await readFile(host))
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return undefined
      throw error
    }
  }

  /**
   * The kept earlier versions of one file, newest first.
   * @param sessionId - the Session asking; relative paths resolve against its workspace root.
   * @param path - workspace-relative or absolute path.
   * @param signal - caller cancellation.
   * @returns whether this Host keeps versions, and the file's versions apart from those equal to its content now.
   */
  @Remote
  async fileHistory(sessionId: SessionId, path: string, signal: AbortSignal): Promise<WorkspaceFileHistory> {
    const host = this.hostPathOf(await this.readTarget(await this.placeOf(sessionId), path, signal))
    if (this.history === undefined || host === undefined) return { available: false, entries: [] }
    const [entries, now] = await Promise.all([this.history.list(host), this.currentVersion(host)])
    return { available: true, entries: entries.filter(entry => entry.version !== now) }
  }

  /**
   * The text of one kept version of a file.
   * @param sessionId - the Session asking; relative paths resolve against its workspace root.
   * @param path - workspace-relative or absolute path.
   * @param version - the version, as {@link fileHistory} lists it.
   * @param signal - caller cancellation.
   * @returns the version's text.
   * @throws {RemoteError} `workspace-file/not-found` for a version the Host does not keep, `workspace-file/not-text`.
   */
  @Remote
  async historyVersion(
    sessionId: SessionId, path: string, version: WorkspaceFileVersion, signal: AbortSignal,
  ): Promise<{ readonly text: string }> {
    const host = this.hostPathOf(await this.readTarget(await this.placeOf(sessionId), path, signal))
    const bytes = this.history === undefined || host === undefined ? undefined : await this.history.read(host, version)
    if (bytes === undefined) throw new RemoteError('workspace-file/not-found', `no kept version of "${path}"`, { path })
    const text = decodeText(bytes)
    if (text === undefined) throw new RemoteError('workspace-file/not-text', `"${path}" is not UTF-8 text`, { path })
    return { text }
  }

  /**
   * Put a folder's files back as an earlier version of it holds them, for a restore its reader asked for. Each file is
   * written beside its place and renamed over it, in folders created where missing, and each removed file goes;
   * a file replaced or removed keeps its content as an earlier version. The files marked `reported` are reported to the
   * agent's next turn as the reader's saves are.
   * @param sessionId - the Session whose workspace changes.
   * @param folder - workspace-relative folder the places are in; empty for the root.
   * @param files - the files to write.
   * @param removed - the files to remove; a place that holds no file is passed over.
   * @param signal - caller cancellation.
   * @throws {RemoteError} `workspace-file/invalid-name` for a place that is not a path inside the folder, and the
   * write refusals of {@link createFile}.
   */
  async restoreFiles(
    sessionId: SessionId, folder: string, files: readonly WorkspaceRestoredFile[], removed: readonly WorkspaceRemovedFile[],
    signal: AbortSignal,
  ): Promise<void> {
    const now = Date.now()
    const reported: string[] = []
    for (const file of files) {
      const path = this.placePath(folder, file.place)
      await this.ensureFolder(sessionId, path.slice(0, Math.max(0, path.lastIndexOf('/'))), signal)
      const entry = await this.writableEntry(sessionId, path, signal)
      const before = await this.keepReplaced(entry.host, now)
      const staging = join(entry.parentHost, `.${entry.name}.${randomBytes(6).toString('hex')}.avn-save`)
      await this.hostWrite(sessionId, entry.path, async () => {
        try {
          await writeFile(staging, file.bytes, { mode: before?.mode, flag: 'wx', signal })
          await rename(staging, entry.host)
        } catch (error: unknown) {
          await rm(staging, { force: true })
          throw error
        }
      })
      if (file.reported) reported.push(entry.path)
    }
    for (const file of removed) {
      const entry = await this.writableEntry(sessionId, this.placePath(folder, file.place), signal)
      if (await this.keepReplaced(entry.host, now) === undefined) continue
      await this.hostWrite(sessionId, entry.path, () => rm(entry.host, { force: true }))
      if (file.reported) reported.push(entry.path)
    }
    if (reported.length === 0) return
    const edits = this.userEdits.get(sessionId) ?? new Set<string>()
    for (const path of reported) edits.add(path)
    this.userEdits.set(sessionId, edits)
  }

  /**
   * The workspace path of a place inside a folder, refusing a place that is not a path of names inside it.
   * @throws {RemoteError} `workspace-file/invalid-name`.
   */
  private placePath(folder: string, place: string): string {
    return place.split('/').reduce((path, name) => this.childPath(path, name), folder)
  }

  /**
   * Create a workspace folder and the folders above it that are missing.
   * @throws {RemoteError} the write refusals of {@link createFolder}.
   */
  private async ensureFolder(sessionId: SessionId, path: string, signal: AbortSignal): Promise<void> {
    try {
      await this.writableFolder(sessionId, path, signal)
      return
    } catch (error: unknown) {
      if (!(error instanceof RemoteError) || error.code !== 'workspace-file/not-found' || path === '') throw error
    }
    const cut = path.lastIndexOf('/')
    const parent = cut < 0 ? '' : path.slice(0, cut)
    await this.ensureFolder(sessionId, parent, signal)
    const place = await this.writableFolder(sessionId, parent, signal)
    await this.hostWrite(sessionId, path, () => mkdir(join(place.host, path.slice(cut + 1))))
  }

  /**
   * Keep the content of a regular file a restore is about to replace or remove as an earlier version. A failure to keep
   * it is logged and never stops the restore.
   * @param host - the file's Host path.
   * @param now - the time of the restore.
   * @returns the file's permissions, or undefined when no regular file is there.
   */
  private async keepReplaced(host: string, now: number): Promise<{ readonly mode: number } | undefined> {
    let stats: Awaited<ReturnType<typeof lstat>>
    try {
      stats = await lstat(host)
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return undefined
      throw error
    }
    if (!stats.isFile()) return undefined
    try {
      await this.history?.keep(host, await readFile(host), 'editor', now)
    } catch (error: unknown) {
      this.ctx.logger.warn(`keeping the earlier version of ${host} failed: ${error instanceof Error ? error.message : String(error)}`)
    }
    return { mode: stats.mode & 0o7777 }
  }

  /**
   * The Host entry a save of `path` writes, when the Session may write it: inside the workspace or the account's Aeven
   * folder, under a policy wider than read-only, on this Host's own filesystem. A workspace path resolves as a listing's
   * does, so a symbolic link names its target, which must itself be inside the workspace; an Aeven folder path resolves
   * as a read of it does, to a file the folder itself holds.
   * @returns the entry.
   * @throws {RemoteError} the refusals of a write: outside the workspace and the Aeven folder, read-only, or unsupported.
   */
  private async editable(sessionId: SessionId, path: string, signal: AbortSignal): Promise<HostEntry> {
    const place = await this.placeOf(sessionId)
    const actor = this.ctx.get('identityUsers')?.actingUser()?.id ?? place.owner
    const own = await this.aevenFolderFile(actor, path, signal)
    if (own !== undefined && !this.ctx.fs.contains(await this.ctx.fs.resolve(place.root, { signal }), own)) {
      return await this.aevenFolderEntry(sessionId, path, own)
    }
    const { root, target } = await this.confine(place, path, signal)
    return await this.writableEntry(sessionId, workspacePathOf(this.ctx.fs.fileUrl(root), this.ctx.fs.fileUrl(target)), signal)
  }

  /**
   * The Host entry of a file in the account's Aeven folder outside the workspace, which the account's own reader may
   * save as a workspace file is saved: under a policy wider than read-only, on this Host's own filesystem.
   * @param sessionId - the Session asking.
   * @param path - the path the reader named, reported as the saved file's path.
   * @param target - the file the folder holds.
   * @returns the entry.
   * @throws {RemoteError} `workspace-file/read-only` or `workspace-file/unsupported`.
   */
  private async aevenFolderEntry(sessionId: SessionId, path: string, target: FsTarget): Promise<HostEntry> {
    const { mode } = await this.placeFor(sessionId)
    if (mode === 'read-only') throw new RemoteError('workspace-file/read-only', 'this Session\'s file policy is read-only', { path })
    const host = this.hostPathOf(target)
    if (host === undefined) {
      throw new RemoteError('workspace-file/unsupported', 'this Host cannot change the Aeven folder\'s files', { operation: 'write' })
    }
    return { host, parentHost: dirname(host), folder: dirname(path), name: basename(host), path }
  }

  /**
   * Say what the explorer may change in the Session's workspace, so it shows unavailable actions disabled.
   * @param sessionId - the Session asking.
   * @param signal - caller cancellation.
   * @returns whether writes are allowed and why not, whether a delete is recoverable, and whether changes stream.
   */
  @Remote
  async access(sessionId: SessionId, signal: AbortSignal): Promise<WorkspaceFilesAccess> {
    const { root, mode } = await this.placeFor(sessionId)
    const host = this.hostPathOf(await this.ctx.fs.resolve(root, { signal }))
    if (host === undefined) return { writable: false, reason: 'unsupported', trash: false, watch: false }
    const writable = mode !== 'read-only'
    return { writable, reason: writable ? null : 'read-only', trash: hasTrash(), watch: true }
  }

  /**
   * Create one empty file.
   * @param sessionId - the Session whose workspace changes.
   * @param folder - workspace-relative folder to create it in; empty for the root.
   * @param name - the new file's name.
   * @param signal - caller cancellation.
   * @returns the new file's workspace path.
   */
  @Remote
  async createFile(sessionId: SessionId, folder: string, name: string, signal: AbortSignal): Promise<WorkspaceEntryRef> {
    const place = await this.writableFolder(sessionId, folder, signal)
    const path = this.childPath(place.path, name)
    await this.hostWrite(sessionId, path, () => writeFile(join(place.host, name), '', { flag: 'wx', signal }))
    return { path }
  }

  /**
   * Save a file the Session made only as a stored copy, such as a generated picture, as a file in the workspace's root
   * folder, so the desktop can show it in the file manager or open it in an application. The Session must belong to
   * the caller and its log must cite the copy. A file of that name holding the same bytes is reused; another name is
   * found for a different one.
   * @param sessionId - the Session whose workspace receives the file.
   * @param attachmentId - the stored copy's id, as the Session's log cites it.
   * @param name - the name the file is shown under, such as `460182ea8073.jpg`.
   * @param signal - caller cancellation.
   * @returns the file's workspace path.
   * @throws {RemoteError} `workspace-file/not-found` for a copy the Session does not cite or this Host does not hold,
   * `workspace-file/invalid-name` for an unusable name, and the write refusals of {@link createFile}.
   */
  @Remote
  async saveCopy(sessionId: SessionId, attachmentId: string, name: string, signal: AbortSignal): Promise<WorkspaceEntryRef> {
    const reason = invalidName(name)
    if (reason !== undefined) throw new RemoteError('workspace-file/invalid-name', reason, { name, reason })
    const persistence = this.ctx.get('sessionPersistence')
    const attachments = this.ctx.get('attachments')
    if (persistence === undefined || attachments === undefined) {
      throw new RemoteError('workspace-file/unsupported', 'this Host keeps no stored copies', { operation: 'write' })
    }
    const place = await this.writableFolder(sessionId, '', signal)
    const inspection = await persistence.inspect(sessionId, signal)
    // The copy's id must appear in the part of the Session's own log the caller may read, as a stored result, a
    // produced file, or an attachment.
    const quoted = JSON.stringify(attachmentId)
    const readable = readableEvents(inspection.events, this.ctx.get('identityUsers')?.historyStart(inspection.meta))
    if (!readable.some(event => JSON.stringify(event.data).includes(quoted))) {
      throw new RemoteError('workspace-file/not-found', 'this conversation cites no such copy', { path: name })
    }
    const ref = { attachmentId } as unknown as FileAttachmentRef & ImageAttachmentRef
    const sources = [attachments.fileHostPath(ref), attachments.imageHostPath(ref)].filter(path => path !== undefined)
    let bytes: Uint8Array | undefined
    for (const source of sources) {
      try {
        bytes = new Uint8Array(await readFile(source, { signal }))
        break
      } catch {
        // A copy kept under the other store's layout is read from there.
      }
    }
    if (bytes === undefined) throw new RemoteError('workspace-file/not-found', 'this Host does not hold that copy', { path: name })
    const dot = name.lastIndexOf('.')
    const stem = dot > 0 ? name.slice(0, dot) : name
    const extension = dot > 0 ? name.slice(dot) : ''
    for (let attempt = 1; ; attempt += 1) {
      const candidate = attempt === 1 ? name : `${stem} (${String(attempt)})${extension}`
      const host = join(place.host, candidate)
      const existing = await readFile(host).catch(() => undefined)
      if (existing !== undefined && Buffer.compare(existing, bytes) === 0) return { path: this.childPath(place.path, candidate) }
      if (existing !== undefined) continue
      await this.hostWrite(sessionId, this.childPath(place.path, candidate), () => writeFile(host, bytes, { flag: 'wx', signal }))
      return { path: this.childPath(place.path, candidate) }
    }
  }

  /**
   * Create one empty folder.
   * @param sessionId - the Session whose workspace changes.
   * @param folder - workspace-relative folder to create it in; empty for the root.
   * @param name - the new folder's name.
   * @param signal - caller cancellation.
   * @returns the new folder's workspace path.
   */
  @Remote
  async createFolder(sessionId: SessionId, folder: string, name: string, signal: AbortSignal): Promise<WorkspaceEntryRef> {
    const place = await this.writableFolder(sessionId, folder, signal)
    const path = this.childPath(place.path, name)
    signal.throwIfAborted()
    await this.hostWrite(sessionId, path, () => mkdir(join(place.host, name)))
    return { path }
  }

  /**
   * Rename one entry inside its folder. A symbolic link is renamed itself, never the entry it points to.
   * @param sessionId - the Session whose workspace changes.
   * @param path - workspace-relative path of the entry.
   * @param name - the entry's new name.
   * @param signal - caller cancellation.
   * @returns the entry's new workspace path.
   */
  @Remote
  async rename(sessionId: SessionId, path: string, name: string, signal: AbortSignal): Promise<WorkspaceEntryRef> {
    const entry = await this.writableEntry(sessionId, path, signal)
    const renamed = this.childPath(entry.folder, name)
    if (name === entry.name) return { path: renamed }
    const to = join(entry.parentHost, name)
    // A change of letter case only is allowed on a case-insensitive filesystem, where the destination is the entry.
    if (name.toLowerCase() !== entry.name.toLowerCase() && await lstat(to).then(() => true, () => false)) {
      throw new RemoteError('workspace-file/exists', `"${renamed}" already exists`, { path: renamed })
    }
    signal.throwIfAborted()
    await this.hostWrite(sessionId, renamed, () => rename(entry.host, to))
    return { path: renamed }
  }

  /**
   * Copy one file beside itself as "name copy", "name copy 2" and so on.
   * @param sessionId - the Session whose workspace changes.
   * @param path - workspace-relative path of the file.
   * @param signal - caller cancellation.
   * @returns the copy's workspace path.
   */
  @Remote
  async duplicate(sessionId: SessionId, path: string, signal: AbortSignal): Promise<WorkspaceEntryRef> {
    const entry = await this.writableEntry(sessionId, path, signal)
    const info = await lstat(entry.host).catch(() => undefined)
    if (info === undefined) throw new RemoteError('workspace-file/not-found', `no entry at "${path}"`, { path })
    if (!info.isFile()) {
      throw new RemoteError('workspace-file/not-regular-file', `"${path}" is not a regular file`, { path, kind: info.isDirectory() ? 'directory' : 'other' })
    }
    const extension = extname(entry.name)
    const stem = extension === '' || extension === entry.name ? entry.name : entry.name.slice(0, -extension.length)
    const suffix = extension === entry.name ? '' : extension
    for (let attempt = 1; attempt < 1000; attempt += 1) {
      signal.throwIfAborted()
      const name = `${stem} copy${attempt === 1 ? '' : ` ${String(attempt)}`}${suffix}`
      const copy = this.childPath(entry.folder, name)
      try {
        await copyFile(entry.host, join(entry.parentHost, name), fsConstants.COPYFILE_EXCL)
        await this.ctx.parallel('workspace-files/changed', sessionId, copy)
        return { path: copy }
      } catch (error: unknown) {
        if (errnoOf(error) !== 'EEXIST') throw writeFailure(copy, error)
      }
    }
    throw new RemoteError('workspace-file/exists', `every copy name of "${path}" is taken`, { path })
  }

  /**
   * Count what deleting one entry takes with it, for the confirmation that names the number.
   * @param sessionId - the Session asking.
   * @param path - workspace-relative path of the entry.
   * @param signal - caller cancellation.
   * @returns the files and folders inside it, bounded by the count cap.
   */
  @Remote
  async count(sessionId: SessionId, path: string, signal: AbortSignal): Promise<WorkspaceEntryCount> {
    const entry = await this.hostEntry(sessionId, path, signal)
    const info = await lstat(entry.host).catch(() => undefined)
    if (info === undefined) throw new RemoteError('workspace-file/not-found', `no entry at "${path}"`, { path })
    if (!info.isDirectory()) return { items: 0, capped: false }
    let items = 0
    const queue = [entry.host]
    let head = 0
    while (head < queue.length) {
      signal.throwIfAborted()
      const next = queue[head++] as string
      const children = await readdir(next, { withFileTypes: true }).catch(() => [])
      for (const child of children) {
        items += 1
        if (items >= this.config.countMaxItems) return { items, capped: true }
        if (child.isDirectory()) queue.push(join(next, child.name))
      }
    }
    return { items, capped: false }
  }

  /**
   * Delete one entry: move it to the platform's trash where one exists, otherwise remove it and everything inside it.
   * @param sessionId - the Session whose workspace changes.
   * @param path - workspace-relative path of the entry; the root itself is refused.
   * @param signal - caller cancellation.
   * @returns whether the entry went to the trash rather than being removed.
   */
  @Remote
  async deleteEntry(sessionId: SessionId, path: string, signal: AbortSignal): Promise<{ readonly trashed: boolean }> {
    const entry = await this.writableEntry(sessionId, path, signal)
    if (await lstat(entry.host).then(() => false, () => true)) {
      throw new RemoteError('workspace-file/not-found', `no entry at "${path}"`, { path })
    }
    if (hasTrash()) {
      try {
        await moveToTrash(entry.host, signal)
      } catch (error: unknown) {
        signal.throwIfAborted()
        throw new RemoteError('workspace-file/permission-denied', `"${path}" could not be moved to the trash: ${String(error)}`, { path })
      }
      await this.ctx.parallel('workspace-files/changed', sessionId, entry.path)
      return { trashed: true }
    }
    signal.throwIfAborted()
    await this.hostWrite(sessionId, entry.path, () => rm(entry.host, { recursive: true }))
    return { trashed: false }
  }

  /**
   * Follow changes anywhere in the Session's workspace, other than inside the names `searchSkip` lists. The opening
   * batch is empty and confirms the watch; each later one gathers a burst of changes.
   * @param sessionId - the Session whose workspace is watched.
   * @param signal - the reader's observation lifetime.
   * @returns the change batches, until the reader stops or the watcher fails.
   */
  @Remote({ mode: 'stream' })
  async *changes(sessionId: SessionId, signal: AbortSignal): AsyncIterable<WorkspaceFileChanges> {
    const users = this.ctx.get('identityUsers')
    const caller = users?.actingUser()
    const root = await this.ctx.fs.resolve(await this.workspaceRootFor(sessionId), { signal })
    const host = this.hostPathOf(root)
    if (host === undefined) {
      throw new RemoteError('workspace-file/unsupported', 'this Host cannot watch the workspace', { operation: 'watch' })
    }
    const batches: WorkspaceFileChanges[] = []
    let failure: Error | undefined
    const reach = { revoked: false }
    let wake: (() => void) | undefined
    const notify = (): void => { wake?.(); wake = undefined }
    const unsubscribe = watchRoot(
      host,
      {
        ignore: new Set(this.config.searchSkip), delayMs: this.config.watchDelayMs,
        native: nativeRecursiveWatch(process.platform), keepMs: this.config.watchKeepMs,
      },
      (changes) => { batches.push({ changes }); notify() },
      (error) => { failure = error; notify() },
    )
    const stopReach = this.ctx.on('workspace/sharing', () => {
      const check = users === undefined ? this.placeOf(sessionId) : users.runAs(caller, () => this.placeOf(sessionId))
      void check.catch(() => { reach.revoked = true; notify() })
    })
    signal.addEventListener('abort', notify, { once: true })
    try {
      yield { changes: [] }
      while (!signal.aborted && !reach.revoked) {
        const batch = batches.shift()
        if (batch !== undefined) {
          yield batch
          continue
        }
        if (failure !== undefined) throw failure
        await new Promise<void>((resolve) => { wake = resolve })
      }
    } finally {
      unsubscribe()
      stopReach()
      signal.removeEventListener('abort', notify)
    }
  }

  /** The Host path of a target when the composed filesystem shares the Host's paths, else undefined. */
  private hostPathOf(target: FsTarget): string | undefined {
    const path = this.ctx.fs.processPath(target)
    return this.ctx.fs.processPathFromHostPath(path) === path ? path : undefined
  }

  /** Workspace path of a new child of `folder`, after refusing a name no platform accepts. */
  private childPath(folder: string, name: string): string {
    const reason = invalidName(name)
    if (reason !== undefined) throw new RemoteError('workspace-file/invalid-name', `"${name}": ${reason}`, { name, reason })
    return folder === '' ? name : `${folder}/${name}`
  }

  /**
   * One folder inside the workspace on the Host's filesystem, under a policy that allows writing.
   * @throws {RemoteError} `workspace-file/read-only`, `workspace-file/unsupported`, or a listing's own refusals.
   */
  private async writableFolder(sessionId: SessionId, folder: string, signal: AbortSignal): Promise<{ host: string; path: string }> {
    const { mode } = await this.placeFor(sessionId)
    if (mode === 'read-only') {
      throw new RemoteError('workspace-file/read-only', 'this Session\'s file policy is read-only', { path: folder })
    }
    const { root, target } = await this.confine(await this.placeOf(sessionId), folder, signal)
    const info = await this.ctx.fs.stat(target, signal)
    if (info === undefined) throw new RemoteError('workspace-file/not-found', `no entry at "${folder}"`, { path: folder })
    if (info.type !== 'directory') {
      throw new RemoteError('workspace-file/not-directory', `"${folder}" is a ${info.type}`, { path: folder, kind: info.type })
    }
    const host = this.hostPathOf(target)
    if (host === undefined) {
      throw new RemoteError('workspace-file/unsupported', 'this Host cannot change the workspace\'s files', { operation: 'write' })
    }
    return { host, path: workspacePathOf(this.ctx.fs.fileUrl(root), this.ctx.fs.fileUrl(target)) }
  }

  /** One existing entry named inside its confined folder, never followed, so a link is the entry itself. */
  private async hostEntry(sessionId: SessionId, path: string, signal: AbortSignal, writable = false): Promise<HostEntry> {
    const parts = path.split('/').filter(part => part !== '')
    const name = parts.pop()
    if (name === undefined || name === '.' || name === '..') {
      throw new RemoteError('workspace-file/outside-workspace', `"${path}" names no entry inside the workspace`, { path })
    }
    const folderPath = parts.join('/')
    const place = writable
      ? await this.writableFolder(sessionId, folderPath, signal)
      : await this.readableFolder(sessionId, folderPath, signal)
    return { host: join(place.host, name), parentHost: place.host, folder: place.path, name, path: this.childPath(place.path, name) }
  }

  private writableEntry(sessionId: SessionId, path: string, signal: AbortSignal): ReturnType<WorkspaceFiles['hostEntry']> {
    return this.hostEntry(sessionId, path, signal, true)
  }

  /** One folder inside the workspace on the Host's filesystem, for a read. */
  private async readableFolder(sessionId: SessionId, folder: string, signal: AbortSignal): Promise<{ host: string; path: string }> {
    const { root, target } = await this.confine(await this.placeOf(sessionId), folder, signal)
    const host = this.hostPathOf(target)
    if (host === undefined) {
      throw new RemoteError('workspace-file/unsupported', 'this Host cannot reach the workspace\'s files', { operation: 'count' })
    }
    return { host, path: workspacePathOf(this.ctx.fs.fileUrl(root), this.ctx.fs.fileUrl(target)) }
  }

  /** Run one Host filesystem write for a Session, reporting its failure in the explorer's codes and its success as a change. */
  private async hostWrite(sessionId: SessionId, path: string, write: () => Promise<unknown>): Promise<void> {
    try {
      await write()
    } catch (error: unknown) {
      throw writeFailure(path, error)
    }
    await this.ctx.parallel('workspace-files/changed', sessionId, path)
  }

  /**
   * Find entries whose name contains `query` (case-insensitive), or whose
   * path from `folder` does when `query` holds a `/`, walking `folder`
   * breadth-first and skipping the configured directory names.
   * @param sessionId - the Session asking; this device's binding for its workspace names the root.
   * @param query - the name fragment to match.
   * @param folder - the folder to walk, as {@link list} takes it; empty for the workspace root.
   * @param signal - caller cancellation.
   * @returns the matches in walk order, each path named as {@link list} names the folder's entries, and whether a cap
   * stopped the walk.
   */
  @Remote
  async search(sessionId: SessionId, query: string, folder: string, signal: AbortSignal): Promise<WorkspaceSearchResult> {
    const needle = query.trim().toLowerCase()
    if (needle.length === 0) return { hits: [], truncated: false }
    const start = await this.browsable(await this.placeOf(sessionId), folder, signal)
    const skip = new Set(this.config.searchSkip)
    const byPath = needle.includes('/')
    const hits: WorkspaceSearchHit[] = []
    const queue: Array<{ target: FsTarget; path: string }> = [{ target: start.target, path: '' }]
    let head = 0
    let listed = 0
    while (head < queue.length) {
      if (listed >= this.config.searchMaxDirectories || hits.length >= this.config.searchMaxHits) {
        return { hits, truncated: true }
      }
      const next = queue[head++]
      /* v8 ignore next -- the loop condition proves an entry is queued. */
      if (next === undefined) break
      listed += 1
      // A directory that vanished or refuses listing mid-walk is skipped; the
      // rest of the tree still answers.
      const children = await this.ctx.fs.listNames(next.target, signal).catch(() => [])
      for (const child of children) {
        const path = next.path === '' ? child.name : `${next.path}/${child.name}`
        if (child.type === 'directory' && !skip.has(child.name)) queue.push({ target: child.target, path })
        // A query naming a folder (`src/app`) matches the whole relative path; any other matches the name.
        const haystack = byPath ? path.toLowerCase() : child.name.toLowerCase()
        if (child.type !== 'other' && haystack.includes(needle)) {
          hits.push({ path: start.path === '' ? path : `${start.path}/${path}`, type: child.type })
          if (hits.length >= this.config.searchMaxHits) return { hits, truncated: true }
        }
      }
    }
    return { hits, truncated: false }
  }

  /**
   * The Session's workspace root: this device's binding for its workspace, or the sandbox policy root
   * when it records no directory.
   * @param agent - the Session asking.
   * @returns the absolute root listings, previews and searches resolve against.
   * @throws {WorkingDirectoryUnavailableError} when the Session's workspace has no folder on this device.
   */
  private workspaceRootOf(agent: Agent): string {
    return sessionWorkspaceRoot(this.ctx, agent.session) ?? this.ctx.sandboxPolicy.workspaceRoot
  }

  /**
   * The Session's workspace root and the file policy mode writes from the explorer run under: a running Session's
   * resolved mode, or the deployment default for a Session no Agent runs here.
   * @param sessionId - the Session the reader browses.
   * @returns the absolute root and the mode.
   */
  private async placeFor(sessionId: SessionId): Promise<{ root: string; mode: Context['sandboxPolicy']['defaultMode'] }> {
    const live = this.ctx.get('agents')?.get(sessionId)
    const root = await this.workspaceRootFor(sessionId)
    const mode = live === undefined ? this.ctx.sandboxPolicy.defaultMode : this.ctx.sandboxPolicy.resolve({ session: live.session }).mode
    return { root, mode }
  }

  /**
   * The workspace root of a Session a reader browses, whether or not an Agent
   * runs it here. Browsing never starts one: an idle Session, and a replica
   * another device of the account runs, answer from the stored log, so the
   * explorer neither waits on nor takes over the device running the work.
   * @param sessionId - the Session the reader browses.
   * @returns the absolute root listings, previews and searches resolve against.
   * @throws {RemoteError} `session/not-found` when the Session is absent or the caller may not reach it.
   * @throws {WorkingDirectoryUnavailableError} when the Session's workspace has no folder on this device.
   */
  private async workspaceRootFor(sessionId: SessionId): Promise<string> {
    return (await this.placeOf(sessionId)).root
  }

  /**
   * The file of the account's Aeven folder an absolute path names, as any device of the account wrote it. The folder
   * is the account's own, so it is read whether or not the workspace contains it.
   * @param owner - the Session's account.
   * @param path - the requested path.
   * @param signal - caller cancellation.
   * @returns the file here, or undefined when no Aeven folder is mounted or the path is inside none.
   */
  private async aevenFolderFile(owner: string | undefined, path: string, signal: AbortSignal): Promise<FsTarget | undefined> {
    const folder = this.ctx.get('aevenFolder')
    if (folder === undefined || owner === undefined || !isAbsolute(path)) return undefined
    const [local, here] = await Promise.all([folder.localPath(owner, path), folder.folderOf(owner)])
    if (local === undefined || here === undefined) return undefined
    const root = await this.ctx.fs.resolve(here, { signal })
    const target = await this.ctx.fs.resolve(local, { signal })
    // A symbolic link inside the folder may point anywhere; only files the folder itself holds are its own.
    return this.ctx.fs.contains(root, target) ? target : undefined
  }

  /**
   * The Session's workspace root on this device, its account, and the roots its log recorded, refusing a Session the
   * caller may not open.
   */
  private async placeOf(sessionId: SessionId): Promise<SessionPlace> {
    const live = this.ctx.get('agents')?.get(sessionId)
    if (live !== undefined) {
      this.assertMayAccess(sessionId, live.session.header)
      const logged = this.ctx.get('sessionProjections')?.stateOf(live.session, 'workingDirectory')
      return {
        root: this.workspaceRootOf(live),
        owner: live.session.header.owner,
        recorded: recordedRoots(live.session.header.cwd, logged),
      }
    }
    const { header, workingDirectory } = await this.storedPlaceOf(sessionId)
    this.assertMayAccess(sessionId, header)
    const local = observedSessionDirectory(this.ctx, header, workingDirectory)
    if (local.state === 'unresolved') throw new WorkingDirectoryUnavailableError(sessionId, local.reason)
    return {
      root: local.state === 'local' ? local.root : this.ctx.sandboxPolicy.workspaceRoot,
      owner: header.owner,
      recorded: recordedRoots(header.cwd, workingDirectory),
    }
  }

  /**
   * A stored Session's header and folded `workingDirectory`. The header comes from the stored log's header on every
   * call; the directory state is read from the whole log once per stored revision and kept, in memory and, when
   * `placesFile` is set, on disk, so a later call while the log keeps that revision, also after a restart, costs a
   * header read, and callers that ask at the same time share one log read.
   * @param sessionId - a Session this process holds no live agent for.
   * @returns the header and directory state of the Session's current stored log.
   */
  private async storedPlaceOf(sessionId: SessionId): Promise<StoredPlace> {
    if (this.config.placesFile !== '') await (this.placesLoaded ??= this.loadPlaces(this.config.placesFile))
    const persistence = this.ctx.get('sessionPersistence')
    const before = await persistence?.snapshot(sessionId).catch(() => {
      // An unreadable header leaves this call to the log read below, which reports the failure if the log has one.
      return undefined
    })
    if (persistence === undefined || before === undefined) {
      this.forgetPlace(sessionId)
      return await this.observeStoredPlace(sessionId)
    }
    const kept = this.storedPlaces.get(sessionId)
    if (kept?.revision === before.revision) return { header: before.header, workingDirectory: (await kept.read).workingDirectory }
    const read = this.observeStoredPlace(sessionId)
    const entry: KeptPlace = { revision: before.revision, read }
    this.storedPlaces.set(sessionId, entry)
    try {
      const place = await read
      const after = await persistence.snapshot(sessionId).catch(() => {
        // Without a second header the read cannot be tied to the revision, so the next call reads the log again.
        return undefined
      })
      // A log appended to while it was read may record a later directory than the read saw.
      if (after?.revision !== before.revision) {
        this.forgetPlace(sessionId, entry)
      } else if (place.workingDirectory !== undefined && this.storedPlaces.get(sessionId) === entry) {
        this.savedPlaces.set(sessionId, { revision: before.revision, workingDirectory: place.workingDirectory })
        this.savePlaces()
      }
      return place
    } catch (error: unknown) {
      this.forgetPlace(sessionId, entry)
      throw error
    }
  }

  /**
   * Drop a Session's kept place, in memory and from `placesFile`.
   * @param sessionId - the Session.
   * @param entry - the entry to drop; another entry kept since stays.
   */
  private forgetPlace(sessionId: SessionId, entry?: KeptPlace): void {
    if (entry !== undefined && this.storedPlaces.get(sessionId) !== entry) return
    this.storedPlaces.delete(sessionId)
    if (this.savedPlaces.delete(sessionId)) this.savePlaces()
  }

  /**
   * Keep the places `placesFile` holds. A file of another format or `workingDirectory` state version, and any entry
   * whose directory state does not validate, is left out; the next write replaces the file.
   * @param file - the file to read.
   */
  private async loadPlaces(file: string): Promise<void> {
    let parsed: { readonly version?: unknown; readonly stateVersion?: unknown; readonly places?: unknown }
    try {
      parsed = JSON.parse(await readFile(file, 'utf8')) as typeof parsed
    } catch {
      // No file yet, or one this build cannot read: every place is read from its log again.
      return
    }
    if (parsed.version !== PLACES_FILE_VERSION || parsed.stateVersion !== workingDirectoryProjectionDefinition.stateVersion) return
    if (typeof parsed.places !== 'object' || parsed.places === null) return
    for (const [id, saved] of Object.entries(parsed.places)) {
      const { revision, workingDirectory } = (saved ?? {}) as { readonly revision?: unknown; readonly workingDirectory?: unknown }
      const state = workingDirectoryProjectionDefinition.wire.viewSchema.safeParse(workingDirectory)
      if (typeof revision !== 'string' || !state.success) continue
      const sessionId = SessionId(id)
      const place: SavedPlace = { revision: SessionPersistenceRevision(revision), workingDirectory: state.data }
      this.savedPlaces.set(sessionId, place)
      this.storedPlaces.set(sessionId, { revision: place.revision, read: Promise.resolve(place) })
    }
  }

  /** Write `placesFile` with every saved place, through a temporary name, after the write already running. */
  private savePlaces(): void {
    const file = this.config.placesFile
    if (file === '') return
    this.placesDirty = true
    this.placesWriting ??= (async () => {
      while (this.placesDirty) {
        this.placesDirty = false
        const body = JSON.stringify({
          version: PLACES_FILE_VERSION,
          stateVersion: workingDirectoryProjectionDefinition.stateVersion,
          places: Object.fromEntries(this.savedPlaces),
        })
        await mkdir(dirname(file), { recursive: true })
        const temporary = `${file}.${String(process.pid)}.tmp`
        await writeFile(temporary, body)
        await rename(temporary, file)
      }
    })().catch((error: unknown) => {
      // A failed write costs only log reads after a restart; the next kept place writes the file again.
      this.ctx.logger.warn(`keeping the places of idle conversations failed: ${error instanceof Error ? error.message : String(error)}`)
    }).finally(() => {
      this.placesWriting = undefined
      if (this.placesDirty) this.savePlaces()
    })
  }

  /**
   * Read a stored Session's header and folded `workingDirectory` from its whole log.
   * @param sessionId - the Session to read.
   * @returns the header and directory state of the log as read.
   */
  private async observeStoredPlace(sessionId: SessionId): Promise<StoredPlace> {
    const query = this.ctx.get('sessionQuery')
    if (query === undefined) throw new RemoteError('session/not-found', `session "${sessionId}" not found`, { sessionId })
    let observation
    try {
      observation = await query.observeSession(sessionId)
    } catch (error: unknown) {
      if ((error as { code?: unknown } | null)?.code === 'SESSION_QUERY_SESSION_NOT_FOUND') {
        throw new RemoteError('session/not-found', `session "${sessionId}" not found`, { sessionId })
      }
      throw error
    }
    using held = observation
    return { header: held.header, workingDirectory: held.projections?.values.workingDirectory }
  }

  /**
   * Refuse a Session the caller may not reach exactly as an absent one, so a caller cannot learn which exist: one
   * another account owns, or a shared project's chat of a project the caller is no member of.
   */
  private assertMayAccess(sessionId: SessionId, state: Reachable): void {
    if (this.ctx.get('identityUsers')?.mayReach(state) === false) {
      throw new RemoteError('session/not-found', `session "${sessionId}" not found`, { sessionId })
    }
  }

  /**
   * Resolve a path a client names against the Session's workspace here and refuse it unless the workspace contains
   * it. A path another device of the account recorded under its own root for the Session names the same entry here.
   * @returns the resolved workspace root and the entry.
   */
  private async confine(place: SessionPlace, path: string, signal: AbortSignal): Promise<{ root: FsTarget; target: FsTarget }> {
    const root = await this.ctx.fs.resolve(place.root, { signal })
    const local = toLocal(place, path)
    const target = local.length === 0 ? root : await this.ctx.fs.resolve(local, { cwd: place.root, signal })
    if (!this.ctx.fs.contains(root, target)) {
      throw new RemoteError('workspace-file/outside-workspace', `"${path}" is outside the workspace`, { path })
    }
    return { root, target }
  }

  /**
   * The folder a listing or search of a client-named path walks: one inside the workspace, or outside it wherever a
   * read may reach.
   * @returns the resolved workspace root, the folder, and the folder's path as a listing names it: workspace-relative
   * inside the workspace, absolute outside it.
   */
  private async browsable(
    place: SessionPlace, path: string, signal: AbortSignal,
  ): Promise<{ root: FsTarget; target: FsTarget; path: string }> {
    const root = await this.ctx.fs.resolve(place.root, { signal })
    const target = path.length === 0 ? root : await this.readTarget(place, path, signal)
    const inside = this.ctx.fs.contains(root, target)
    return {
      root,
      target,
      path: inside ? workspacePathOf(this.ctx.fs.fileUrl(root), this.ctx.fs.fileUrl(target)) : this.ctx.fs.processPath(target),
    }
  }

  /**
   * The entry a read of a client-named path opens on this device: the account's Aeven folder copy for a path inside
   * any device's Aeven folder, otherwise the path under the workspace here, confined to it when reads are confined.
   */
  private async readTarget(place: SessionPlace, path: string, signal: AbortSignal): Promise<FsTarget> {
    const actor = this.ctx.get('identityUsers')?.actingUser()?.id ?? place.owner
    const own = await this.aevenFolderFile(actor, path, signal)
    if (own !== undefined) return own
    const elsewhere = await this.otherWorkspaceFile(place, actor, path, signal)
    if (elsewhere !== undefined) return elsewhere
    if (this.config.confineReads === true) return (await this.confine(place, path, signal)).target
    return this.ctx.fs.resolve(toLocal(place, path), { cwd: place.root, signal })
  }

  /**
   * The workspace of the acting account, other than the Session's own, that an absolute path lies in on the
   * device that recorded it, such as a project folder the Session made outside its workspace.
   * @returns the workspace as this device holds it and the path's segments inside it, or undefined.
   */
  private async otherWorkspace(place: SessionPlace, actor: string | undefined, path: string): Promise<Awaited<ReturnType<Context['workspaceRegistry']['locateRecordedPath']>>> {
    const registry = this.ctx.get('workspaceRegistry')
    if (registry === undefined || actor === undefined || !isAbsolute(path)) return undefined
    const located = await registry.locateRecordedPath(actor, path)
    return located?.workspace.path === place.root ? undefined : located
  }

  /**
   * The entry here that an absolute path inside another workspace of the acting account names. That workspace is
   * the account's own, so it is read whether or not the Session's workspace contains it.
   * @returns the entry in this device's directory of that workspace, or undefined when the path lies in no other
   *   workspace of the account or this device holds no directory for it yet.
   */
  private async otherWorkspaceFile(
    place: SessionPlace, actor: string | undefined, path: string, signal: AbortSignal,
  ): Promise<FsTarget | undefined> {
    const located = await this.otherWorkspace(place, actor, path)
    if (located?.workspace.path === undefined) return undefined
    const root = await this.ctx.fs.resolve(located.workspace.path, { signal })
    const target = located.segments.length === 0
      ? root
      : await this.ctx.fs.resolve(join(...located.segments), { cwd: located.workspace.path, signal })
    // A symbolic link inside the workspace may point anywhere; only entries the workspace itself holds are its own.
    return this.ctx.fs.contains(root, target) ? target : undefined
  }

  /**
   * A read that found nothing here: ask the workspace syncs to bring the Session's workspace, as a turn here would,
   * and wait for the files its last turn on another device left, at most `arrivalWaitMs`, then resolve the path again.
   * @returns the entry and its stat after the wait; the stat is undefined when the file still has not arrived.
   */
  private async afterArrival(sessionId: SessionId, path: string, signal: AbortSignal): Promise<{ target: FsTarget; info: Awaited<ReturnType<Context['fs']['stat']>> }> {
    const waited = AbortSignal.any([signal, AbortSignal.timeout(this.config.arrivalWaitMs)])
    await this.wantFiles(sessionId, signal)
    const initialPlace = await this.placeOf(sessionId)
    const actor = this.ctx.get('identityUsers')?.actingUser()?.id ?? initialPlace.owner
    const elsewhere = await this.otherWorkspace(initialPlace, actor, path)
    if (elsewhere !== undefined) await this.ctx.get('workspaceRegistry')?.wantFiles(elsewhere.workspace.id, waited)
    // A conversation arrives before the files another device's turn made in it, in a project or the Aeven folder alike.
    await this.ctx.serial('workspace/session-files-missing', sessionId, waited)
    const place = await this.placeOf(sessionId)
    const target = await this.readTarget(place, path, signal)
    // A file of a workspace that only now got a directory here is still on its way: wait for it as a tool's read does.
    await this.ctx.parallel('fs/pre-read', target, waited)
    return { target, info: await this.ctx.fs.stat(target, signal) }
  }

  /** Ask the workspace syncs for a Session's workspace files here, for a reader; a running Agent's turn already did. */
  private async wantFiles(sessionId: SessionId, signal: AbortSignal): Promise<void> {
    const registry = this.ctx.get('workspaceRegistry')
    if (registry === undefined || this.ctx.get('agents')?.get(sessionId) !== undefined) return
    await registry.wantSessionFiles(sessionId, AbortSignal.any([signal, AbortSignal.timeout(this.config.arrivalWaitMs)]))
  }
}

/** Where a Session's files are for this device: its workspace root here, its account, and every root it recorded. */
interface SessionPlace {
  readonly root: string
  readonly owner: string | undefined
  /** The roots the Session's log recorded on each device that ran it, the header's first. */
  readonly recorded: readonly string[]
}

/** A stored Session's place as read at one stored revision. */
interface KeptPlace {
  readonly revision: SessionPersistenceRevision
  /** The log read that settles the entry; only its directory state is used. */
  readonly read: Promise<Pick<StoredPlace, 'workingDirectory'>>
}

/** A settled place as `placesFile` holds it. */
interface SavedPlace {
  readonly revision: SessionPersistenceRevision
  readonly workingDirectory: WorkingDirectoryProjection
}

/** Format of `placesFile`; a file of another version is ignored and rewritten. */
const PLACES_FILE_VERSION = 1

/** What a stored Session's log records about where it ran. */
interface StoredPlace {
  readonly header: SessionHeader
  /** The log's folded `workingDirectory`, when the projection registry is mounted. */
  readonly workingDirectory: WorkingDirectoryProjection | undefined
}

/**
 * A path a client names, with a prefix that another device recorded as the Session's workspace root replaced by the
 * root here: a conversation that ran elsewhere names its files by that device's absolute paths.
 * @param place - the Session's root here and its recorded roots.
 * @param path - the path as the client names it, relative or absolute.
 * @returns the path to resolve here; relative and unrecorded paths come back unchanged.
 */
export function toLocal(place: Pick<SessionPlace, 'root' | 'recorded'>, path: string): string {
  let best: { readonly root: string; readonly rest: string } | undefined
  for (const recorded of place.recorded) {
    const root = recorded.replace(/[/\\]+$/, '')
    if (root.length === 0 || root === place.root.replace(/[/\\]+$/, '')) continue
    const rest = path === root ? '' : (path.startsWith(`${root}/`) || path.startsWith(`${root}\\`)) ? path.slice(root.length + 1) : undefined
    if (rest !== undefined && (best === undefined || root.length > best.root.length)) best = { root, rest }
  }
  if (best === undefined) return path
  const segments = best.rest.split(/[/\\]/).filter(segment => segment !== '')
  // A recorded path never climbs out of its own root; one that does stays unchanged and resolves as written.
  return segments.includes('..') ? path : join(place.root, ...segments)
}

/**
 * The workspace roots a Session recorded, first its header's, then each one its log recorded, without repeats.
 * @param header - the header's directory, the first device's root.
 * @param logged - the folded `workingDirectory` state or wire value, when one is known.
 * @returns the recorded roots.
 */
function recordedRoots(
  header: string | undefined,
  logged: { readonly root: string | null; readonly roots: readonly string[] } | undefined,
): readonly string[] {
  const roots = [header, ...logged?.roots ?? [], logged?.root ?? undefined]
  return [...new Set(roots.filter((root): root is string => root !== undefined))]
}

export default WorkspaceFiles
