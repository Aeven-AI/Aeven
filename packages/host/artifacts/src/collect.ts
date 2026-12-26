/**
 * Reads one Session log into its artifacts: the finished files a tool created, classified by extension.
 * The produced-file facts come from the `turnDeliverables` fold, so this list and the chat's file cards
 * name the same files.
 * @module @aeven/host-artifacts/collect
 */

import { homedir } from 'node:os'
import type { SessionEvent, SessionHeader, SessionLogOffset } from '@aeven/session'
import { appEntries, isFileChange, normal, previewPage, samePath, turnDeliverablesProjectionDefinition } from '@aeven/session-turn-outline'
import type { ProducedPath } from '@aeven/session-turn-outline/client'
import type { Artifact, ArtifactId, ArtifactKind } from './types.ts'

/** File extensions that count as artifacts, by kind. Source code and configuration files are deliberately absent. */
const KIND_BY_EXTENSION: Readonly<Record<string, ArtifactKind>> = {
  md: 'document', markdown: 'document', txt: 'document', rtf: 'document', doc: 'document', docx: 'document',
  odt: 'document', pages: 'document',
  ppt: 'slides', pptx: 'slides', key: 'slides', odp: 'slides',
  pdf: 'pdf',
  html: 'page', htm: 'page',
  png: 'image', jpg: 'image', jpeg: 'image', gif: 'image', webp: 'image', avif: 'image', svg: 'image',
  mp4: 'video', mov: 'video', webm: 'video', m4v: 'video',
}

/**
 * The file name at the end of a path written with either separator.
 * @param path - absolute or relative file path.
 * @returns the last path segment.
 */
export function artifactName(path: string): string {
  return path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1)
}

/**
 * Classify a path by its extension.
 * @param path - absolute or relative file path.
 * @returns the artifact kind, or undefined when the extension is not an artifact's.
 */
export function artifactKind(path: string): ArtifactKind | undefined {
  const name = artifactName(path)
  const dot = name.lastIndexOf('.')
  if (dot <= 0) return undefined
  return KIND_BY_EXTENSION[name.slice(dot + 1).toLowerCase()]
}

/**
 * The file paths a `project-offer/received` event lists.
 * @param data - the event's data, as the log holds it.
 * @returns the paths, or none when the data holds no list of paths.
 */
function receivedPaths(data: unknown): string[] {
  const files = typeof data === 'object' && data !== null ? (data as { files?: unknown }).files : undefined
  return Array.isArray(files) ? files.filter((path): path is string => typeof path === 'string' && path !== '') : []
}

/** The tool whose result shows a Motion film: a folder of HTML scenes played as one video. */
const SHOW_MOTION = 'show_motion'

/** Tools whose results hold the pictures and clips they generated as stored copies, with no file on disk. */
const GENERATORS = new Set(['generate_image', 'generate_video'])

/** Characters of a generation prompt a card's title keeps. */
const PROMPT_TITLE_CHARS = 120

/** One picture or clip a generation tool stored. */
interface GeneratedCopy {
  readonly seq: number
  readonly time: number
  readonly attachmentId: string
  readonly name: string
  readonly kind: 'image' | 'video'
  /** The prompt the call generated it from, as the card's title. */
  readonly prompt?: string | undefined
}

/** One file a reply names by a path on disk: an image it links, or a finished file it names in code or a link. */
interface LinkedFile {
  readonly seq: number
  readonly time: number
  readonly path: string
  readonly kind: ArtifactKind
  /** The link's own text, when it says something. */
  readonly label?: string | undefined
}

/** File extensions of the media types a generated copy is stored as. */
const EXTENSION_BY_TYPE: Readonly<Record<string, string>> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'video/mp4': 'mp4', 'video/webm': 'webm',
}

/** Media types of the finished files a conversation makes, by extension; a copy of another file is stored as bytes. */
const TYPE_BY_EXTENSION: Readonly<Record<string, string>> = {
  ...Object.fromEntries(Object.entries(EXTENSION_BY_TYPE).map(([type, extension]) => [extension, type])),
  jpeg: 'image/jpeg', svg: 'image/svg+xml', mov: 'video/quicktime', pdf: 'application/pdf', html: 'text/html',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
}

/**
 * The media type a finished file's name declares.
 * @param name - the file's name.
 * @returns the type its extension names, or `application/octet-stream` for one this list does not know.
 */
export function artifactMediaType(name: string): string {
  const dot = name.lastIndexOf('.')
  return (dot < 0 ? undefined : TYPE_BY_EXTENSION[name.slice(dot + 1).toLowerCase()]) ?? 'application/octet-stream'
}

/**
 * The stored copies one generation result holds.
 * @param content - the result's content blocks.
 * @returns each picture and clip with the name it is shown under: its own, else its digest's first characters and
 * the extension its media type names, the name the conversation shows it under.
 */
function generatedCopies(content: readonly unknown[]): Array<Pick<GeneratedCopy, 'attachmentId' | 'name' | 'kind'>> {
  return content.flatMap((block) => {
    if (typeof block !== 'object' || block === null || !('type' in block) || !('attachment' in block)) return []
    const attachment = block.attachment
    if (typeof attachment !== 'object' || attachment === null || !('attachmentId' in attachment)) return []
    const { attachmentId } = attachment
    const mediaType = 'mediaType' in attachment && typeof attachment.mediaType === 'string' ? attachment.mediaType : ''
    if (typeof attachmentId !== 'string') return []
    const kind = block.type === 'image' ? 'image' : block.type === 'file' && mediaType.startsWith('video/') ? 'video' : undefined
    if (kind === undefined) return []
    const own = 'name' in attachment && typeof attachment.name === 'string' && attachment.name !== '' ? attachment.name : undefined
    const name = own ?? `${attachmentId.replace(/^sha256:/u, '').slice(0, 12)}.${EXTENSION_BY_TYPE[mediaType] ?? kind}`
    return [{ attachmentId, name, kind }]
  })
}

/**
 * The prompt a generation call names, as a one-line title.
 * @param raw - the call's arguments as the model sent them.
 * @returns the prompt, clipped, or undefined when the call names none.
 */
function promptTitle(raw: string): string | undefined {
  let args: unknown
  try {
    args = JSON.parse(raw)
  } catch {
    // Unreadable arguments name no prompt; the card falls back to the conversation's title.
    return undefined
  }
  if (typeof args !== 'object' || args === null || !('prompt' in args) || typeof args.prompt !== 'string') return undefined
  const line = args.prompt.replace(/\s+/gu, ' ').trim()
  if (line === '') return undefined
  return line.length > PROMPT_TITLE_CHARS ? `${line.slice(0, PROMPT_TITLE_CHARS - 1).trimEnd()}\u2026` : line
}

/** The source file a skill keeps in the folder of each thing it makes, naming what that folder's files are. */
export const SOURCE_FAMILY: Readonly<Record<string, Family>> = { 'cv.json': 'resume', 'deck.json': 'deck' }

/** The files a skill renders beside its source, under the source's own stem: `cv.json` renders `cv.html`, `cv.pdf`, …. */
const SOURCE_EXPORTS = ['html', 'pdf', 'docx', 'pages', 'pptx', 'key'] as const

/** What a set of exports is: a résumé or a slide deck. */
type Family = NonNullable<Artifact['family']>

/** Kinds an exporter writes beside the page it exports, whose page of the same name is the version to publish. */
const EXPORT_KINDS: ReadonlySet<ArtifactKind> = new Set(['document', 'slides', 'pdf'])

/**
 * A path without its extension, so the exports of one source match.
 * @param path - a path in either separator spelling.
 * @returns the path up to its last dot after the last separator.
 */
function stemOf(path: string): string {
  const dot = path.lastIndexOf('.')
  return dot > Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) ? path.slice(0, dot) : path
}

/**
 * The folder of a comparable path.
 * @param path - comparable path.
 * @returns the path up to its last slash.
 */
function folderOf(path: string): string {
  return path.slice(0, path.lastIndexOf('/'))
}

/** Whether a path names its folder's index page (`index.html` or `index.htm`). */
function isIndexPage(path: string): boolean {
  return /^index\.html?$/iu.test(artifactName(path))
}

/**
 * Whether a path names a scratch file: a hidden file, or one whose name or folder starts with `_`, the names Aeven
 * gives the throwaway pages, probes and review copies it makes while working. Such a file is not an artifact.
 * @param path - a path in either separator spelling.
 * @returns true for a scratch file.
 */
function scratch(path: string): boolean {
  const parts = path.split(/[\\/]/u)
  const name = parts.at(-1) ?? ''
  return name.startsWith('.') || name.startsWith('_') || (parts.at(-2) ?? '').startsWith('_')
}

/**
 * Tools whose successful results can add an artifact or another produced file on their own, beside any result that
 * declares output files: Aeven's file tools, Claude Code's (`Write`, `Edit`, `MultiEdit`), Motion, and the generators.
 */
export const ARTIFACT_TOOLS: ReadonlySet<string> = new Set([
  'write', 'edit', 'str_replace_editor', 'Write', 'Edit', 'MultiEdit', SHOW_MOTION, ...GENERATORS,
])

/**
 * Whether a reply's text names a file on disk that it lists: an image it links, or a finished file it names by a path.
 * @param text - the reply's text.
 * @returns true when the text holds such a link or path.
 */
export function linksFile(text: string): boolean {
  return (text.includes('](') && linkedImages(text).length > 0) || namedFiles(text).length > 0
}

/** An inline code span. */
const CODE_SPAN = /`([^`\n]+)`/gu

/**
 * Kinds a reply's named path lists: the finished files a turn hands over. A document is left out: a reply names the
 * READMEs and notes a turn read or edited as often as one it made, and the documents Aeven makes are recorded by the
 * tools that write them, or listed as a skill's exports.
 */
const NAMED_KINDS: ReadonlySet<ArtifactKind> = new Set(['page', 'slides', 'pdf', 'video'])

/**
 * The finished files a reply names by a path, in a code span or as a link's target. A bare file name says nothing
 * about where the file is, so a name counts only with a folder in it.
 * @param text - the reply's text.
 * @returns each path as written.
 */
function namedFiles(text: string): string[] {
  const found: string[] = []
  const add = (raw: string): void => {
    const path = raw.trim().replace(/^file:\/\//u, '')
    if (!/[\\/]/u.test(path) || /\s/u.test(path) || /^[a-z][a-z\d+.-]*:/iu.test(path) && !/^[a-z]:[\\/]/iu.test(path)) return
    const kind = artifactKind(path)
    if (kind !== undefined && NAMED_KINDS.has(kind)) found.push(path)
  }
  for (const match of text.matchAll(CODE_SPAN)) add(match[1] ?? '')
  for (const match of text.matchAll(MARKDOWN_LINK)) {
    if (match[1] === '!') continue
    let target = match[3] ?? ''
    try {
      target = decodeURI(target)
    } catch {
      // A malformed escape stays as written.
    }
    add(target)
  }
  return found
}

/** A code span naming a folder: an absolute or home-relative path that ends in a separator. */
const FOLDER_SPAN = /^(?:~|\/|[A-Za-z]:[\\/])\S*[\\/]$/u

/**
 * The finished files a reply names by bare name after naming their folder, as in "Files in `~/Decks/`:
 * `Pitch.key`, `.pptx`, `.pdf`": each bare name lies in the folder named before it, and a bare extension names the
 * previous file's other export.
 * @param text - the reply's text.
 * @returns each file's path, as the folder was written, with that folder.
 */
function folderNamedFiles(text: string): Array<{ path: string; folder: string }> {
  const found: Array<{ path: string; folder: string }> = []
  let folder: string | undefined
  let stem: string | undefined
  const add = (path: string, within: string): void => {
    const kind = artifactKind(path)
    if (kind !== undefined && NAMED_KINDS.has(kind)) found.push({ path, folder: within })
  }
  for (const match of text.matchAll(CODE_SPAN)) {
    const span = (match[1] ?? '').trim()
    if (FOLDER_SPAN.test(span)) {
      folder = span
      stem = undefined
      continue
    }
    if (folder === undefined) continue
    if (/^\.[A-Za-z0-9]+$/u.test(span)) {
      if (stem !== undefined) add(`${folder}${stem}${span}`, folder)
      continue
    }
    if (/[\\/\s]/u.test(span)) continue
    const dot = span.lastIndexOf('.')
    if (dot <= 0) continue
    stem = span.slice(0, dot)
    add(`${folder}${span}`, folder)
  }
  return found
}

/** The user folder at the start of a working directory, on macOS, Linux or Windows. */
const USER_FOLDER = /^(?:\/Users\/[^/]+|\/home\/[^/]+|[A-Za-z]:[\\/]Users[\\/][^\\/]+)/u

/**
 * The home folder of the device that wrote a Session, read from its working directory when that lies in a user
 * folder, so a home-relative path names the same file on every device that reads the log; else this device's home.
 * @param header - the Session's metadata.
 * @returns the home folder, written with forward slashes.
 */
function sessionHome(header: SessionHeader): string {
  const match = header.cwd === undefined ? null : USER_FOLDER.exec(header.cwd)
  return (match?.[0] ?? homedir()).replaceAll('\\', '/')
}

/**
 * A home-relative path made absolute against the home folder of the device that wrote the Session.
 * @param path - a path that may start with `~/`.
 * @param home - that device's home folder.
 * @returns the absolute path; other paths are returned as written.
 */
function expandHome(path: string, home: string): string {
  return path.startsWith('~/') ? `${home}${path.slice(1)}` : path
}

/** An absolute path in a tool call's arguments or a message: from a slash or a drive letter to the next delimiter. */
const ABSOLUTE_PATH = /(?:^|[\s"'=(`])((?:\/|[A-Za-z]:[\\/])[^\s"'`<>|;&()*]+)/gu

/**
 * The absolute paths a text mentions, so a relative name a reply gives can be placed.
 * @param text - a tool call's raw arguments or a message's text.
 * @returns each absolute path, with forward slashes.
 */
function absolutePaths(text: string): string[] {
  return [...text.replaceAll('\\\\', '\\').matchAll(ABSOLUTE_PATH)].map(match => (match[1] ?? '').replaceAll('\\', '/').replace(/[.,:]+$/u, ''))
}

/** A Markdown image or link: its text, then its target up to the first space or closing parenthesis. */
const MARKDOWN_LINK = /(!?)\[([^\]\n]*)\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/gu

/**
 * The images on disk a reply links to, written as Markdown images or links.
 * @param text - the reply's text.
 * @returns each image's path as written and the link's text; web addresses and inline data are not files.
 */
function linkedImages(text: string): Array<{ path: string; label?: string }> {
  const found: Array<{ path: string; label?: string }> = []
  for (const match of text.matchAll(MARKDOWN_LINK)) {
    let target = match[3] ?? ''
    try {
      target = decodeURI(target)
    } catch {
      // A malformed escape stays as written.
    }
    target = target.replace(/^file:\/\//u, '')
    if (/^[a-z][a-z\d+.-]*:/iu.test(target) && !/^[a-z]:[\\/]/iu.test(target)) continue
    if (target.startsWith('#') || artifactKind(target) !== 'image') continue
    const label = (match[2] ?? '').trim()
    found.push({ path: target, ...label === '' || label === '...' ? {} : { label } })
  }
  return found
}

/** One Motion film as its latest `show_motion` result recorded it. */
interface MotionFilm {
  readonly seq: number
  readonly time: number
  /** The `show_motion` call that showed it; absent for a film whose scenes a turn wrote but no call showed. */
  readonly callId?: string | undefined
  /** Absolute composition folder, with forward slashes and no trailing slash. */
  readonly dir: string
  /** Attachment id of the film the call stored, absent when it stored none. */
  readonly attachmentId?: string | undefined
  /** File name of the film's stored video; absent for a call that stored a page or nothing. */
  readonly video?: string | undefined
  /** Whether the video was added after the call, so no file of the folder is that video. */
  readonly added?: true | undefined
}

/**
 * A path with forward slashes, made absolute against the Session's working directory when it is relative.
 * @param path - absolute or relative path in the writing device's spelling.
 * @param cwd - the Session's working directory, when recorded.
 * @returns the comparable path.
 */
export function comparable(path: string, cwd: string | undefined): string {
  const forward = path.replaceAll('\\', '/').replace(/^\.\//u, '')
  const absolute = forward.startsWith('/') || /^[A-Za-z]:\//u.test(forward)
  const joined = absolute || cwd === undefined ? forward : `${cwd.replaceAll('\\', '/').replace(/\/+$/u, '')}/${forward}`
  return joined.replace(/\/+$/u, '')
}

/**
 * Whether an absolute comparable path ends in a folder-qualified relative path (such as `shots/clients-book.png`)
 * from the same Session, which happens when a Session moved to a shared project after earlier turns ran in another folder.
 * @param absolute - comparable path to test.
 * @param relatives - folder-qualified relative paths already listed for the Session.
 * @returns true when `absolute` names one of those relative paths under some parent folder.
 */
export function matchesRelativePath(absolute: string, relatives: ReadonlySet<string>): boolean {
  if (!absolute.startsWith('/') && !/^[A-Za-z]:\//u.test(absolute)) return false
  for (const rel of relatives) {
    if (absolute.endsWith(`/${rel}`)) return true
  }
  return false
}

/**
 * A folder-qualified relative path normalized to forward slashes without a leading `./`, or undefined when the path is
 * absolute or a bare file name without a folder segment.
 * @param path - path as recorded.
 * @returns the normalized relative path, or undefined.
 */
export function qualifiedRelative(path: string): string | undefined {
  const forward = path.replaceAll('\\', '/').replace(/^\.\//u, '').replace(/\/+$/u, '')
  if (forward.startsWith('/') || /^[A-Za-z]:\//u.test(forward) || !forward.includes('/')) return undefined
  return forward
}

/**
 * The file a path a reply names stands for: the latest absolute path the turn's tool calls mentioned that is it or
 * ends in it. A path no call of the turn touched is a passing mention, such as a source file a review talks about,
 * and names nothing the turn hands over.
 * @param named - the path as the reply wrote it.
 * @param mentioned - absolute paths the turn's tool calls mentioned, newest last.
 * @returns the comparable path, or undefined when no call of the turn mentioned it.
 */
function placed(named: string, mentioned: readonly string[]): string | undefined {
  const forward = named.replaceAll('\\', '/').replace(/^\.\//u, '')
  const absolute = forward.startsWith('/') || /^[A-Za-z]:\//u.test(forward)
  for (let index = mentioned.length - 1; index >= 0; index -= 1) {
    const path = mentioned[index] as string
    if (absolute ? path === forward : path.endsWith(`/${forward}`)) return path
  }
  return undefined
}

/**
 * Read a `show_motion` result's presentation metadata.
 * @param meta - the result's metadata as logged.
 * @returns the composition folder, the stored film's attachment id, and its file name when it is a video, or
 *   undefined when the metadata names no folder.
 */
function motionOf(meta: unknown): { dir: string; attachmentId?: string; video?: string } | undefined {
  if (typeof meta !== 'object' || meta === null || !('compositionDir' in meta) || typeof meta.compositionDir !== 'string') return undefined
  const dir = comparable(meta.compositionDir, undefined)
  const film = 'film' in meta ? meta.film : undefined
  if (typeof film !== 'object' || film === null || !('attachmentId' in film) || typeof film.attachmentId !== 'string') return { dir }
  const stored = { dir, attachmentId: film.attachmentId }
  if (!('mediaType' in film) || film.mediaType !== 'video/mp4') return stored
  return { ...stored, video: 'name' in film && typeof film.name === 'string' ? film.name : `${artifactName(dir)}.mp4` }
}

/**
 * Read a `tool/result-file` event that adds a video to a settled call.
 * @param data - the event's data as logged.
 * @returns the call, the video's attachment id, and its file name, or undefined when the file is not a named video.
 */
function laterVideo(data: unknown): { callId: string; attachmentId: string; name: string } | undefined {
  if (typeof data !== 'object' || data === null || !('callId' in data) || !('file' in data)) return undefined
  const file = data.file
  if (typeof file !== 'object' || file === null || !('mediaType' in file) || file.mediaType !== 'video/mp4') return undefined
  if (!('attachmentId' in file) || typeof file.attachmentId !== 'string' || !('name' in file) || typeof file.name !== 'string') return undefined
  return { callId: String(data.callId), attachmentId: file.attachmentId, name: file.name }
}

/**
 * Read a `tool/result-file` event that stores a copy of a file the conversation names by path.
 * @param data - the event's data as logged.
 * @returns the file's path, the copy's attachment id, and the file version copied, or undefined for another event.
 */
function laterCopy(data: unknown): { path: string; attachmentId: string; version: string | undefined } | undefined {
  if (typeof data !== 'object' || data === null || !('path' in data) || typeof data.path !== 'string' || !('file' in data)) return undefined
  const file = data.file
  if (typeof file !== 'object' || file === null || !('attachmentId' in file) || typeof file.attachmentId !== 'string') return undefined
  const version = 'version' in data && typeof data.version === 'string' ? data.version : undefined
  return { path: data.path, attachmentId: file.attachmentId, version }
}

/** File names, without their extension, that say nothing about what the file is. */
const GENERIC_STEMS = new Set(['index', 'main', 'home', 'default', 'output', 'out', 'untitled', 'document', 'file', 'page', 'final'])

/** Folder names that say nothing about what the files inside them are. */
const GENERIC_FOLDERS = new Set([
  'src', 'dist', 'build', 'public', 'out', 'output', 'site', 'www', 'web', 'app', 'docs', 'assets', 'static',
  'tmp', 'temp', 'chats', 'aeven', 'documents', 'desktop', 'downloads', 'compositions', 'pages', 'html',
])

/** Characters an HTML title escapes, by entity name. */
const ENTITIES: Readonly<Record<string, string>> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', mdash: '\u2014', ndash: '\u2013', hellip: '\u2026',
  middot: '\u00b7', laquo: '\u00ab', raquo: '\u00bb', rsquo: '\u2019', lsquo: '\u2018', rdquo: '\u201d', ldquo: '\u201c',
}

/**
 * The text of an HTML document's `<title>`, with entities decoded and whitespace collapsed.
 * @param html - the document's text.
 * @returns the title, or undefined when the document has no non-empty title.
 */
export function htmlTitle(html: string): string | undefined {
  const match = /<title[^>]*>([\s\S]*?)<\/title>/iu.exec(html)
  if (match === null) return undefined
  const text = (match[1] ?? '')
    .replace(/&#x([0-9a-f]+);/giu, (_, hex: string) => String.fromCodePoint(Number.parseInt(hex, 16)))
    .replace(/&#(\d+);/gu, (_, dec: string) => String.fromCodePoint(Number(dec)))
    .replace(/&([a-z]+);/giu, (entity, name: string) => ENTITIES[name.toLowerCase()] ?? entity)
    .replace(/\s+/gu, ' ')
    .trim()
  return text === '' ? undefined : text
}

/**
 * A folder or file name as words: separators become spaces and the first letter is capitalised.
 * @param name - a folder name or file stem, such as `vase-reassembly`.
 * @returns the readable name, such as `Vase reassembly`.
 */
export function readableName(name: string): string {
  const words = name.replace(/[-_.]+/gu, ' ').replace(/\s+/gu, ' ').trim()
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/**
 * The name of the folder holding a path, when it says something about the file.
 * @param path - comparable path.
 * @returns the folder's name, or undefined when it is generic or absent.
 */
function telling(path: string): string | undefined {
  const parts = path.split('/').filter(part => part !== '')
  const folder = parts.at(-2)
  if (folder === undefined || GENERIC_FOLDERS.has(folder.toLowerCase())) return undefined
  return folder
}

/**
 * What to call one artifact.
 * @param path - comparable path of the file, or of a Motion film's `index.html`.
 * @param written - the page's own title, when the content Aeven wrote declared one.
 * @param conversation - the conversation's title, when it has one.
 * @returns the title the card shows.
 */
export function titleOf(path: string, written: string | undefined, conversation: string | undefined): string {
  if (written !== undefined) return written
  const name = artifactName(path)
  const dot = name.lastIndexOf('.')
  const stem = dot > 0 ? name.slice(0, dot) : name
  if (!GENERIC_STEMS.has(stem.toLowerCase())) return name
  const folder = telling(path)
  if (folder !== undefined) return readableName(folder)
  return conversation ?? name
}

/**
 * The whole page a write call puts on disk: `write` with its content, or `str_replace_editor` creating a file.
 * @param name - the tool's name.
 * @param raw - the call's arguments as the model sent them.
 * @returns the path as the call named it and the content, or undefined for any other call or a non-HTML file.
 */
function writtenPage(name: string, raw: string): { path: string; content: string } | undefined {
  // Claude Code's `Write` takes the arguments of `write`.
  const tool = name === 'Write' ? 'write' : name
  if (tool !== 'write' && tool !== 'str_replace_editor') return undefined
  let args: unknown
  try {
    args = JSON.parse(raw)
  } catch {
    // Unreadable arguments wrote nothing the turn's files list either.
    return undefined
  }
  if (typeof args !== 'object' || args === null) return undefined
  const record = args as Record<string, unknown>
  const path = tool === 'write' ? record.file_path : record.command === 'create' ? record.path : undefined
  const content = tool === 'write' ? record.content : record.file_text
  if (typeof path !== 'string' || typeof content !== 'string' || artifactKind(path) !== 'page') return undefined
  return { path, content }
}

/**
 * The artifacts one Session log records, newest first. A file counts when a tool created it or a command
 * declared it as an output; a later change to a file the Session did not create does not. A path created
 * more than once is listed once, at its latest creation. Events inherited from a fork parent are skipped,
 * because the parent Session lists them.
 *
 * A Motion film is one artifact, the video of its composition folder, and the pages inside that folder are left
 * out. A page beside an export of the same name, such as `deck.html` next to `deck.pdf`, is listed beside it, because
 * the page is the version that can be published.
 * @param header - the Session's immutable metadata.
 * @param inheritedEventCount - length of the fork-inherited event prefix.
 * @param events - the Session's whole logical log.
 * @returns the Session's artifacts.
 */
export function collectArtifacts(
  header: SessionHeader,
  inheritedEventCount: SessionLogOffset,
  events: readonly SessionEvent[],
): Artifact[] {
  const definition = turnDeliverablesProjectionDefinition
  const home = sessionHome(header)
  let state = definition.init()
  const times = new Map<number, number>()
  const motionCalls = new Set<string>()
  let films = new Map<string, MotionFilm>()
  const generations = new Map<string, string | undefined>()
  let generated: GeneratedCopy[] = []
  /** Copies stored for files by path, from `tool/result-file` events. */
  const laterCopies = new Map<string, { attachmentId: string; version: string | undefined }>()
  let linked: LinkedFile[] = []
  // Absolute paths the current turn's tool calls mention, newest last, to place the paths a reply names.
  let mentioned: string[] = []
  // The current turn's tool call arguments as written, to tell whether a folder a reply names was worked in.
  let worked = ''
  // The `<title>` of each page as Aeven last wrote it whole, by the path the call named.
  const written = new Map<string, string>()
  let conversation: string | undefined
  // The working directory in force from each seq on, which a relative path logged from then resolves against.
  const moves: Array<{ readonly seq: number; readonly cwd: string }> = []
  // Whether one of the Session's own commands started a project, so a folder it then worked in may be an app it made.
  let scaffolded = false
  // The `index.html` pages the Session's own calls opened beside the conversation, with the seq of the call.
  const openedPages: Array<{ readonly seq: number; readonly path: string }> = []
  const ownSeq = events[inheritedEventCount]?.seq ?? Number.POSITIVE_INFINITY
  for (const event of events) {
    state = definition.apply(state, event)
    if ((event.type as string) === 'session/cwd') {
      const data: unknown = event.data
      if (typeof data === 'object' && data !== null && 'cwd' in data && typeof data.cwd === 'string') moves.push({ seq: event.seq, cwd: data.cwd })
    }
    if (event.type === 'turn/start') {
      mentioned = []
      worked = ''
    }
    if (event.type === 'tool/call') {
      mentioned.push(...absolutePaths(event.data.arguments))
      worked += `\n${event.data.arguments}`
      if (event.seq >= ownSeq && SHELL_TOOLS.has(event.data.name) && SCAFFOLDER.test(event.data.arguments)) scaffolded = true
      const opened = event.seq >= ownSeq ? openedPage(event.data.name, event.data.arguments) : undefined
      if (opened !== undefined) {
        openedPages.push({ seq: event.seq, path: opened })
        times.set(event.seq, event.time)
      }
      if (event.data.name === SHOW_MOTION) motionCalls.add(String(event.data.callId))
      if (GENERATORS.has(event.data.name)) generations.set(String(event.data.callId), promptTitle(event.data.arguments))
      const page = writtenPage(event.data.name, event.data.arguments)
      if (page !== undefined) {
        const title = htmlTitle(page.content)
        if (title === undefined) written.delete(page.path)
        else written.set(page.path, title)
      }
    } else if ((event.type as string) === 'session/title') {
      const data: unknown = event.data
      const title = typeof data === 'object' && data !== null && 'title' in data && typeof data.title === 'string' ? data.title.trim() : ''
      if (title !== '') conversation = title
    } else if (event.type === 'tool/result') {
      times.set(event.seq, event.time)
      const result = event.data.message.content[0]
      const callId = String(event.data.message.source.callId)
      if (motionCalls.delete(callId) && result.isError !== true) {
        const motion = motionOf(event.data.meta)
        if (motion !== undefined) films.set(motion.dir, { seq: event.seq, time: event.time, callId, ...motion })
      }
      if (generations.has(callId)) {
        const prompt = generations.get(callId)
        generations.delete(callId)
        if (result.isError !== true) {
          for (const copy of generatedCopies(result.content)) generated.push({ seq: event.seq, time: event.time, prompt, ...copy })
        }
      }
    } else if ((event.type as string) === 'tool/result-file') {
      // A film whose call stored a page gains its video here; the film is then listed as that video.
      const added = laterVideo(event.data)
      const film = added === undefined ? undefined : [...films.values()].find(candidate => candidate.callId === added.callId)
      if (added !== undefined && film !== undefined) {
        films.set(film.dir, { ...film, attachmentId: added.attachmentId, video: added.name, added: true })
      }
      // A copy stored for a file no result stored one for; the latest copy of a path stands.
      const copy = laterCopy(event.data)
      if (copy !== undefined) laterCopies.set(copy.path, copy)
    } else if (event.type === 'assistant/message') {
      for (const block of event.data.message.content) {
        if (block.type !== 'text') continue
        for (const link of linkedImages(block.text)) linked.push({ seq: event.seq, time: event.time, kind: 'image', ...link })
        for (const named of namedFiles(block.text)) {
          const path = placed(named, mentioned)
          const kind = artifactKind(named)
          if (path !== undefined && kind !== undefined) linked.push({ seq: event.seq, time: event.time, path, kind })
        }
        // A bare name under a folder the reply named counts when the turn's calls worked in that folder.
        for (const named of folderNamedFiles(block.text)) {
          const folder = named.folder.replace(/[\\/]+$/u, '')
          const absolute = expandHome(folder, home)
          if (!worked.includes(folder) && !worked.includes(absolute)) continue
          const kind = artifactKind(named.path)
          if (kind !== undefined) linked.push({ seq: event.seq, time: event.time, path: expandHome(named.path, home), kind })
        }
      }
    } else if ((event.type as string) === 'project-offer/received') {
      // The documents and app pages of a received copy, relative to its folder, which is the chat's.
      for (const path of receivedPaths(event.data)) {
        const kind = artifactKind(path)
        const absolute = header.cwd === undefined ? path : `${header.cwd.replace(/[\\/]+$/u, '')}/${path}`
        if (kind !== undefined) linked.push({ seq: event.seq, time: event.time, path: absolute, kind })
      }
    } else if (event.type === 'session/rewind') {
      const target = event.data.seq
      films = new Map([...films].filter(([, film]) => film.seq < target))
      generated = generated.filter(copy => copy.seq < target)
      linked = linked.filter(link => link.seq < target)
    }
  }
  const ownFrom = ownSeq
  /** The working directory a path logged at a seq is relative to. */
  const cwdAt = (seq: number): string | undefined => moves.findLast(move => move.seq <= seq)?.cwd ?? header.cwd
  const byPath = new Map<string, Artifact>()
  const producedComparable = new Set<string>()
  const producedRelative = new Set<string>()
  const linkedOnly = new Set<string>()
  // Folders the Session keeps a skill's source in, and the family their files belong to.
  const families = new Map<string, Family>()
  // Files an exporter wrote that no result declared: the page beside the exports a command declared, and the exports
  // beside a skill source the Session wrote, which its render command may not declare.
  const pages = new Map<string, { readonly seq: number }>()
  const excludedPages = new Set<string>()
  // A page a Turn only opened, or a command wrote without naming it, is a preview candidate of the chat's app card.
  const changes = state.turns.map(turn => turn.produced.filter(isFileChange))
  for (const produced of changes) {
    const entries = appEntries(produced)
    for (const file of produced) {
      const entry = entries.get(file.path)
      if (file.seq >= ownFrom && entry !== undefined) {
        const path = comparable(file.path, cwdAt(file.seq))
        if (entry) excludedPages.delete(path)
        else excludedPages.add(path)
      }
      const family = SOURCE_FAMILY[artifactName(file.path)]
      if (family !== undefined) families.set(folderOf(comparable(file.path, header.cwd)), family)
      if (family !== undefined && file.seq >= ownFrom) {
        for (const extension of SOURCE_EXPORTS) pages.set(`${stemOf(file.path)}.${extension}`, { seq: file.seq })
      }
      if (file.seq < ownFrom || !(file.created || file.declared === true || entry === true)) continue
      const kind = artifactKind(file.path)
      if (kind === undefined || scratch(file.path)) continue
      if (file.declared === true && EXPORT_KINDS.has(kind)) pages.set(`${stemOf(file.path)}.html`, { seq: file.seq })
      producedComparable.add(comparable(file.path, header.cwd))
      producedComparable.add(comparable(file.path, cwdAt(file.seq)))
      const rel = qualifiedRelative(file.path)
      if (rel !== undefined) producedRelative.add(rel)
      // A web page only a command saved that is not an `index.html` (such as a fetched reference copy `ref/home.html`)
      // is not a standalone app; skill exports (`cv.html`, `deck.html`) still enter through `pages` below.
      if (kind === 'page' && entry !== true && file.declared === true && !isIndexPage(file.path) && !byPath.has(file.path)) continue
      byPath.set(file.path, {
        id: `${header.id}:${file.path}` as ArtifactId,
        sessionId: header.id,
        path: file.path,
        name: artifactName(file.path),
        title: titleOf(comparable(file.path, header.cwd), written.get(file.path), conversation),
        kind,
        createdAt: times.get(file.seq) ?? header.createdAt,
        ...file.attachmentId === undefined ? {} : { attachmentId: file.attachmentId },
      })
    }
  }
  mergeDevicePaths(byPath, header.cwd, written)
  // Listed while it is on disk; the presence check leaves out one the exporter did not write.
  for (const [path, page] of pages) {
    const kind = artifactKind(path)
    if (byPath.has(path) || kind === undefined) continue
    byPath.set(path, {
      id: `${header.id}:${path}` as ArtifactId,
      sessionId: header.id,
      path,
      name: artifactName(path),
      title: titleOf(comparable(path, header.cwd), written.get(path), conversation),
      kind,
      createdAt: times.get(page.seq) ?? header.createdAt,
    })
  }
  // A file a reply names is listed when no tool's record of the file already lists it, at its latest mention.
  for (const link of linked) {
    if (link.seq < ownFrom || scratch(link.path) || byPath.has(link.path) && !linkedOnly.has(link.path)) continue
    const path = comparable(link.path, header.cwd)
    const atSeq = comparable(link.path, cwdAt(link.seq))
    if (producedComparable.has(path) || producedComparable.has(atSeq) || matchesRelativePath(path, producedRelative)) continue
    linkedOnly.add(link.path)
    byPath.set(link.path, {
      id: `${header.id}:${link.path}` as ArtifactId,
      sessionId: header.id,
      path: link.path,
      name: artifactName(link.path),
      title: link.label ?? titleOf(path, written.get(link.path), conversation),
      kind: link.kind,
      createdAt: link.time,
    })
  }
  // An app the Session made is listed by its folder's `index.html`, which a scaffolder writes and no file tool creates.
  const listedPages = new Set([...byPath.values()].map(item => comparable(item.path, header.cwd)))
  // A path guessed from a command's text proves no folder of an app.
  const candidates = appPages(changes.flat().filter(file => file.shell !== true), ownFrom, scaffolded, cwdAt)
  // A page the Session showed is its app's page even when only commands wrote the app's files.
  if (scaffolded) {
    for (const { seq, path } of openedPages) {
      // A build's own page stands for the app above it, whose page is the one listed.
      const page = `${appFolderOf(comparable(path, cwdAt(seq)))}/index.html`
      if ((page.startsWith('/') || /^[A-Za-z]:\//u.test(page)) && !candidates.has(page)) candidates.set(page, seq)
    }
  }
  for (const [page, seq] of candidates) {
    if (listedPages.has(page) || scratch(page)) continue
    byPath.set(page, {
      id: `${header.id}:${page}` as ArtifactId,
      sessionId: header.id,
      path: page,
      name: artifactName(page),
      title: titleOf(page, undefined, conversation),
      kind: 'page',
      createdAt: times.get(seq) ?? header.createdAt,
      project: true,
    })
  }
  for (const page of shownPages(state.turns.map(turn => turn.produced.filter(file => file.seq >= ownFrom)), cwdAt)) {
    if (scratch(page.path) || excludedPages.has(comparable(page.path, cwdAt(page.seq)))) continue
    const listed = [...byPath].find(([path]) => samePath(comparable(path, header.cwd), comparable(page.path, cwdAt(page.seq))))
    if (listed !== undefined) {
      byPath.set(listed[0], { ...listed[1], app: true })
      continue
    }
    byPath.set(page.path, {
      id: `${header.id}:${page.path}` as ArtifactId,
      sessionId: header.id,
      path: page.path,
      name: artifactName(page.path),
      title: titleOf(comparable(page.path, header.cwd), written.get(page.path), conversation),
      kind: 'page',
      createdAt: times.get(page.seq) ?? header.createdAt,
      app: true,
    })
  }
  const laterCopiesByComparable = new Map<string, { attachmentId: string; version: string | undefined }>()
  for (const [copyPath, copy] of laterCopies) {
    laterCopiesByComparable.set(comparable(copyPath, header.cwd), copy)
  }
  for (const [key, item] of byPath) {
    const copy = item.attachmentId === undefined
      ? laterCopies.get(item.path) ?? laterCopiesByComparable.get(comparable(item.path, header.cwd))
      : undefined
    if (copy === undefined) continue
    byPath.set(key, { ...item, attachmentId: copy.attachmentId, ...copy.version === undefined ? {} : { copied: copy.version } })
  }
  const files = [...byPath.values()]
  // A folder whose scene pages the Session wrote under `compositions/` is a composition even when no call showed it.
  for (const item of files) {
    const dir = item.kind === 'page' ? /^(.*)\/compositions\/[^/]+\.html$/u.exec(comparable(item.path, header.cwd))?.[1] : undefined
    if (dir === undefined) continue
    const known = films.get(dir)
    if (known === undefined) films.set(dir, { seq: ownFrom, time: item.createdAt, dir })
    else if (known.callId === undefined && known.time < item.createdAt) films.set(dir, { ...known, time: item.createdAt })
  }
  const dirs = [...films.keys()]
  // A file beside a deck's own slides file, such as `deck.pdf` next to `deck.pptx`, is one of its exports.
  const decks = new Set(files.filter(item => item.kind === 'slides').map(item => stemOf(comparable(item.path, header.cwd))))
  const listed = files.flatMap((item) => {
    const path = comparable(item.path, header.cwd)
    if (item.kind === 'page' && excludedPages.has(path)) return []
    if (dirs.some(dir => path.startsWith(`${dir}/`))) return []
    if (item.kind === 'image' || item.kind === 'video') return [item]
    const family = families.get(folderOf(path)) ?? (decks.has(stemOf(path)) ? 'deck' : undefined)
    return [family === undefined ? item : { ...item, family }]
  })
  for (const film of films.values()) {
    // A folder no `show_motion` call showed has no film to list; its scene pages stay out of the list all the same.
    if (film.callId === undefined || film.seq < ownFrom || scratch(`${film.dir}/index.html`)) continue
    const name = film.video ?? `${artifactName(film.dir)}.mp4`
    listed.push({
      id: `${header.id}:${film.dir}` as ArtifactId,
      sessionId: header.id,
      // A film is the MP4 under its folder's `renders/`; a video added after the call exists only as its stored copy.
      path: film.added === true ? name : `${film.dir}/renders/${name}`,
      name,
      title: titleOf(`${film.dir}/index.html`, undefined, conversation),
      kind: 'video',
      createdAt: film.time,
      callId: film.callId,
      // A call that stored a page cites no video; its page is not the artifact.
      ...film.video === undefined ? { pending: true as const } : film.attachmentId === undefined ? {} : { attachmentId: film.attachmentId },
      ...film.added === true ? { stored: true as const } : {},
    })
  }
  // A generated picture the Session also saved as a file is that file: its copy is the file's, and is listed once.
  const copies = new Set<string>(listed.flatMap(item => item.attachmentId === undefined ? [] : [item.attachmentId]))
  for (const copy of generated) {
    if (copy.seq < ownFrom || copies.has(copy.attachmentId)) continue
    copies.add(copy.attachmentId)
    listed.push({
      id: `${header.id}:${copy.attachmentId}` as ArtifactId,
      sessionId: header.id,
      path: copy.name,
      name: copy.name,
      title: copy.prompt ?? conversation ?? copy.name,
      kind: copy.kind,
      createdAt: copy.time,
      attachmentId: copy.attachmentId,
      stored: true,
    })
  }
  const apps = withoutSourcePages(listed, header.cwd)
  // A folder's `index.html` may be an app whose other files the Session edits; its card picture follows those edits.
  // A build page follows the edits of the app whose build wrote it.
  const edits = changes.flatMap(produced => produced.map(file => ({
    path: comparable(file.path, cwdAt(file.seq)),
    time: times.get(file.seq),
  })))
  const shown = apps.map((item) => {
    if (item.kind !== 'page' || (item.app !== true && artifactName(item.path) !== 'index.html')) return item
    const folder = `${appFolderOf(comparable(item.path, header.cwd))}/`
    // A relative folder also takes the edits another device logged under its absolute path (see mergeDevicePaths).
    const relative = !/^(?:\/|[A-Za-z]:\/)/u.test(folder)
    let edited: number | undefined
    for (const edit of edits) {
      const nested = relative && /^(?:\/|[A-Za-z]:\/)/u.test(edit.path) ? edit.path.indexOf(`/${folder}`) : -1
      const start = edit.path.startsWith(folder) ? 0 : nested < 0 ? -1 : nested + 1
      if (edit.time === undefined || start < 0 || BUILT_OR_HIDDEN.test(edit.path.slice(start + folder.length))) continue
      if (edited === undefined || edit.time > edited) edited = edit.time
    }
    return edited === undefined ? item : { ...item, edited }
  })
  return shown.sort((a, b) => b.createdAt - a.createdAt)
}

/**
 * Lists once a file the Session's tools recorded under two spellings: an absolute path on one device and a
 * folder-qualified relative path on another, such as a chat that ran on the desktop and then in Aeven Cloud, whose
 * working folders differ. The relative entry stands, as for a reply's link ({@link matchesRelativePath}), with the
 * earlier creation time, the stored copy of either, and the title of a page the absolute path wrote whole.
 * @param byPath - the Session's produced artifacts by recorded path; changed in place.
 * @param cwd - the Session's working directory, when recorded.
 * @param written - the `<title>` of each page Aeven last wrote whole, by the path the call named.
 */
function mergeDevicePaths(byPath: Map<string, Artifact>, cwd: string | undefined, written: ReadonlyMap<string, string>): void {
  const relatives = new Map<string, string>()
  for (const path of byPath.keys()) {
    const rel = qualifiedRelative(path)
    if (rel !== undefined) relatives.set(rel, path)
  }
  if (relatives.size === 0) return
  for (const [path, item] of [...byPath]) {
    const full = comparable(path, cwd)
    if (!full.startsWith('/') && !/^[A-Za-z]:\//u.test(full)) continue
    const rel = [...relatives.keys()].find(candidate => full.endsWith(`/${candidate}`))
    const key = rel === undefined ? undefined : relatives.get(rel)
    const kept = key === undefined ? undefined : byPath.get(key)
    if (key === undefined || key === path || kept === undefined) continue
    const attachmentId = kept.attachmentId ?? item.attachmentId
    byPath.delete(path)
    byPath.set(key, {
      ...kept,
      createdAt: Math.min(kept.createdAt, item.createdAt),
      ...written.has(path) && !written.has(key) ? { title: item.title } : {},
      ...attachmentId === undefined ? {} : { attachmentId },
    })
  }
}

/**
 * The pages a command of the Session wrote that stand for an app it made: the one each Turn's app card opens, and each
 * one the Session showed in the Files sidebar. A page a Turn only showed, or only edited, is the user's own.
 * @param turns - the files each Turn of the Session's own recorded.
 * @param cwdAt - the working directory a path logged at a seq is relative to.
 * @returns each page once, where its path was first recorded, under its absolute path when one was recorded.
 */
function shownPages(
  turns: ReadonlyArray<readonly ProducedPath[]>, cwdAt: (seq: number) => string | undefined,
): Array<{ readonly seq: number; readonly path: string }> {
  const placed = (file: ProducedPath): string => comparable(file.path, cwdAt(file.seq))
  const recorded = turns.flat()
  const shown = turns.flatMap((produced) => {
    const card = previewPage(produced)
    return [...produced.filter(file => file.opened === true), ...card === undefined ? [] : [card]]
  })
  const pages = new Map<string, { readonly seq: number; readonly path: string }>()
  for (const file of shown) {
    if (artifactKind(file.path) !== 'page') continue
    const same = recorded.filter(other => samePath(placed(other), placed(file)))
    const first = same.find(other => other.opened !== true && other.declared === true)
    if (first === undefined) continue
    const absolute = same.map(placed).find(path => /^(?:\/|[A-Za-z]:\/)/u.test(path))
    const path = absolute ?? normal(first.path)
    if (!pages.has(path)) pages.set(path, { seq: first.seq, path })
  }
  return [...pages.values()]
}

/**
 * One Session's artifacts without the source page of an app whose build page they also hold: such an app is listed by
 * its build page alone. An app listed by a page of another name ({@link Artifact.app}) is listed without its build's
 * `index.html` and without the `src/index.html` it is built from. Applies to artifacts another device recorded as well
 * as to those the Session's log names.
 * @param items - artifacts of one Session.
 * @param cwd - that Session's working directory, when known; relative paths are compared among themselves without it.
 * @returns the artifacts in their order, without those source pages.
 */
export function withoutSourcePages<T extends Pick<Artifact, 'kind' | 'path' | 'app'>>(
  items: readonly T[], cwd: string | undefined,
): T[] {
  const pages = new Set(items.filter(item => item.kind === 'page').map(item => comparable(item.path, cwd)))
  const apps = items.flatMap((item) => {
    const path = comparable(item.path, cwd)
    return item.app === true && !isIndexPage(path) ? [`${folderOf(path)}/`] : []
  })
  return items.filter((item) => {
    if (item.kind !== 'page' || artifactName(item.path) !== 'index.html') return true
    const folder = folderOf(comparable(item.path, cwd))
    if (apps.some(app => [...BUILD_OUTPUTS, 'src'].some(inner => samePath(folder, `${app}${inner}`)))) return false
    return !BUILD_OUTPUTS.some(output => pages.has(`${folder}/${output}/index.html`))
  })
}

/**
 * The `index.html` a `sidebar_files` call asks the Files view to show, which is how the Session shows an app it made.
 * @param name - wire tool name.
 * @param raw - model-produced JSON arguments.
 * @returns the path as the model wrote it, or undefined for another call.
 */
function openedPage(name: string, raw: string): string | undefined {
  if (name !== 'sidebar_files') return undefined
  let args: unknown
  try {
    args = JSON.parse(raw)
  } catch {
    // Unreadable arguments opened nothing.
    return undefined
  }
  if (typeof args !== 'object' || args === null) return undefined
  const { action, path } = args as Record<string, unknown>
  return action === 'open' && typeof path === 'string' && artifactName(path) === 'index.html' ? path : undefined
}

/**
 * The folders inside a project where its build writes the app's page, as `@aeven/host-app-preview` publishes them. That
 * package is an optional peer of this one, so the list is kept here as well.
 */
const BUILD_OUTPUTS: readonly string[] = ['dist', 'dist/client', '.output/public', 'build']

/**
 * The folder of the app a page belongs to: for a build's page, the project folder above the build output.
 * @param page - the page's path, in the form {@link comparable} answers.
 * @returns the app's folder.
 */
function appFolderOf(page: string): string {
  const folder = folderOf(page)
  const output = BUILD_OUTPUTS.find(candidate => folder.endsWith(`/${candidate}`))
  return output === undefined ? folder : folder.slice(0, -output.length - 1)
}

/** A path inside a project folder that a build writes or that is hidden or installed: not one of the app's own sources. */
const BUILT_OR_HIDDEN = /(?:^|\/)(?:node_modules|dist|build|\.[^/]*)\//u

/**
 * How many folders above a file changed outside the working directory may be the app's own: a source file sits at most
 * this deep in the projects the scaffolders write, such as `src/components/ui/button.tsx`.
 */
const APP_FOLDER_DEPTH = 4

/** Tools whose command text can start a project: Aeven's shells and Claude Code's, logged under its own name. */
const SHELL_TOOLS: ReadonlySet<string> = new Set(['bash', 'pwsh', 'Bash'])

/**
 * A command that starts a project from a template: a package manager's `create` or `init`, a `create-*` package or a
 * package's `create` command run directly, such as `npx @tanstack/cli@latest create`, or Aeven's own `aeven-new-app`
 * and the web-apps skill's `new-app.mjs`.
 */
const SCAFFOLDER = new RegExp([
  String.raw`\b(?:npm|pnpm|yarn|bun)\s+(?:create|init)\b`,
  String.raw`\b(?:npx|bunx|pnpm\s+dlx|yarn\s+dlx)\s+(?:--?\S+\s+)*(?:create-|\S+\s+create\b)`,
  String.raw`\baeven-new-app\b`,
  String.raw`\bnew-app\.mjs\b`,
].join('|'), 'u')

/**
 * The pages that may be apps the Session made: when one of the Session's commands started a project, the `index.html`
 * of each folder from a changed file's own folder up to the working directory it was changed in, or up to the
 * `APP_FOLDER_DEPTH` nearest folders below the filesystem's top-level one for a file outside that directory, such as an
 * app made in the Aeven folder, or for a file logged by its absolute path in a Session without a working directory; and
 * the `index.html` of a folder whose `package.json` a file tool created. The reader keeps a page only while it is on
 * disk as such a project's page.
 * @param produced - every file the Session's tools changed.
 * @param ownFrom - the first seq that is the Session's own.
 * @param scaffolded - whether one of the Session's commands started a project.
 * @param cwdAt - the working directory a path logged at a seq is relative to.
 * @returns each candidate page's absolute path, with the seq of the first change in its folder.
 */
function appPages(
  produced: ReadonlyArray<{ readonly seq: number; readonly path: string; readonly created: boolean }>,
  ownFrom: number,
  scaffolded: boolean,
  cwdAt: (seq: number) => string | undefined,
): Map<string, number> {
  const pages = new Map<string, number>()
  const add = (folder: string, seq: number): void => {
    const page = `${folder}/index.html`
    const first = pages.get(page)
    if (first === undefined || seq < first) pages.set(page, seq)
  }
  for (const file of produced) {
    if (file.seq < ownFrom) continue
    const cwd = cwdAt(file.seq)
    const path = comparable(file.path, cwd)
    if (!path.startsWith('/') && !/^[A-Za-z]:\//u.test(path)) continue
    if (file.created && artifactName(path) === 'package.json') add(folderOf(path), file.seq)
    if (!scaffolded) continue
    const root = cwd === undefined ? undefined : comparable(cwd, undefined)
    if (root !== undefined && path.startsWith(`${root}/`)) {
      if (BUILT_OR_HIDDEN.test(path.slice(root.length + 1))) continue
      for (let folder = folderOf(path); folder.length >= root.length; folder = folderOf(folder)) add(folder, file.seq)
      continue
    }
    if (BUILT_OR_HIDDEN.test(path)) continue
    let folder = folderOf(path)
    for (let depth = 0; depth < APP_FOLDER_DEPTH && folderOf(folder) !== ''; depth += 1, folder = folderOf(folder)) add(folder, file.seq)
  }
  return pages
}

/** A file a Session's own tools wrote or changed, with the latest copy its log stored of it. */
export interface ProducedFile {
  /** The path as the Session's log names it. */
  readonly path: string
  /** The file name. */
  readonly name: string
  /** The latest stored copy: a later `tool/result-file` copy, else the copy the producing result stored. */
  readonly attachmentId?: string | undefined
  /** The file version the later copy was stored from, absent for a copy the producing result stored. */
  readonly copied?: string | undefined
}

/**
 * Read every file a Session's own turns produced, the files the chat's produced-files row lists, so a copy of each
 * can reach the account's other devices. A page is left out, as for artifacts: its copy would lack the folder it
 * loads from.
 * @param inheritedEventCount - how many leading events a fork inherited, which name its parent's files.
 * @param events - the Session's log.
 * @returns one entry per produced path, in the order the turns first produced them.
 */
export function collectProducedFiles(
  inheritedEventCount: SessionLogOffset,
  events: readonly SessionEvent[],
): ProducedFile[] {
  const definition = turnDeliverablesProjectionDefinition
  let state = definition.init()
  const copies = new Map<string, { attachmentId: string; version: string | undefined }>()
  for (const event of events) {
    state = definition.apply(state, event)
    if ((event.type as string) !== 'tool/result-file') continue
    const copy = laterCopy(event.data)
    if (copy !== undefined) copies.set(copy.path, copy)
  }
  const ownFrom = events[inheritedEventCount]?.seq ?? Number.POSITIVE_INFINITY
  const files = new Map<string, ProducedFile>()
  for (const turn of state.turns) {
    for (const file of turn.produced) {
      if (file.seq < ownFrom || artifactKind(file.path) === 'page') continue
      const copy = copies.get(file.path)
      const stored = copy === undefined
        ? file.attachmentId === undefined ? {} : { attachmentId: file.attachmentId }
        : { attachmentId: copy.attachmentId, ...copy.version === undefined ? {} : { copied: copy.version } }
      files.set(file.path, { path: file.path, name: artifactName(file.path), ...stored })
    }
  }
  return [...files.values()]
}

/**
 * Whether a Session's latest turn has ended, so the files its turns produced hold their settled versions.
 * @param events - the Session's log.
 * @returns false while a `turn/start` has no later `turn/end`.
 */
export function turnsSettled(events: readonly SessionEvent[]): boolean {
  const started = events.findLastIndex(event => event.type === 'turn/start')
  return started < 0 || events.findLastIndex(event => event.type === 'turn/end') > started
}
