/**
 * Produced-file facts read from one Turn's tool calls and results, shared by the client's turn-scoped
 * `deliverables` Definition and the Host's `turnDeliverables` projection unit so both list the same files.
 * Environment-neutral and model-free: paths come from successful mutation calls of Aeven's file tools, of Claude
 * Code's and of Antigravity's, and from verified generated-file result metadata, never from assistant prose.
 *
 * @module @aeven/session-turn-outline/produced
 */

import { diffArrays } from 'diff'
import type { ImageAttachmentRef } from '@aeven/attachment'

/** Lines one successful mutation added and deleted. */
export interface LineCounts {
  readonly added: number
  readonly deleted: number
}

/** One successful mutation of a path. */
export interface ProducedPath {
  readonly seq: number
  readonly path: string
  /** True for a finished preview, false for a reference or source. */
  readonly appEntry?: boolean | undefined
  /** Whether the mutation created the file rather than changing an existing one. */
  readonly created: boolean
  /** Line counts, absent when the tool records none. */
  readonly counts?: LineCounts | undefined
  /** The stored copy of the file the deployment shared, absent when it shared none. */
  readonly attachmentId?: string | undefined
  /** That copy's full reference when the result shared it as an image, which the image renderer draws. */
  readonly image?: ImageAttachmentRef | undefined
  /** Whether a command declared the file as an output, rather than a file tool writing it. */
  readonly declared?: true | undefined
  /**
   * Whether the path was read from a shell command's own text, as a command that records no files wrote it:
   * a guess from the command text, which only an app's changed files list.
   */
  readonly shell?: true | undefined
  /** Whether a command that did not name the page wrote it: a candidate for the Turn's preview, never a file row. */
  readonly built?: true | undefined
  /** Whether the Turn only showed the page in the Files sidebar: a candidate for its preview, not a change. */
  readonly opened?: true | undefined
}

/**
 * Whether an entry records a change to a file, rather than only a candidate for the Turn's preview.
 * @param file - one of a Turn's entries.
 * @returns false for a page the Turn opened, or one a command wrote without naming it.
 */
export function isFileChange(file: Pick<ProducedPath, 'built' | 'opened'>): boolean {
  return file.built !== true && file.opened !== true
}

/**
 * Final HTML roles by path within a turn. Explicit previews supersede inferred pages.
 * @param files - Successful mutations in session order.
 * @returns True for a preview, false for a file row, absent for automatic detection.
 */
export function appEntries(files: readonly Pick<ProducedPath, 'path' | 'appEntry'>[]): Map<string, boolean> {
  const roles = new Map<string, boolean>()
  for (const file of files) {
    if (file.appEntry !== undefined && /\.html?$/i.test(file.path)) roles.set(file.path, file.appEntry)
  }
  if ([...roles.values()].includes(true)) {
    for (const file of files) {
      if (/\.html?$/i.test(file.path) && !roles.has(file.path)) roles.set(file.path, false)
    }
  }
  return roles
}

/** A recognized mutation call, held until its result settles. */
export interface MutationCall {
  readonly name: string
  readonly appEntry?: boolean | undefined
  readonly path: string
  /** Lines of the `write` tool's full new content, which a create adds. */
  readonly lines?: number | undefined
  /** Whether the call itself names a create (`str_replace_editor` `create`). */
  readonly creates: boolean
}

/** A here-document's opening, whose body lines are data, not commands: `<<EOF`, `<<-'EOF'`, `<< "EOF"`. */
const HEREDOC = /<<-?\s*(?:'([^']+)'|"([^"]+)"|\\?([A-Za-z_][\w-]*))/g
/** A `cd` at a command's start, with its target. */
const CD = /(?:^|&&|\|\||;|\(|\bthen\b|\bdo\b)\s*cd\s+(?:'([^']+)'|"([^"]+)"|([^\s;&|)]+))/g
/** A file a command writes: an output redirection or `tee`, not a descriptor duplication such as `2>&1`. */
const WRITE = /(?:(?<![\d&<>=])>>?(?!&)|\btee\s+(?:-a\s+)?)\s*(?:'([^']+)'|"([^"]+)"|([^\s;&|()<>]+))/dg
/** A command that writes the file its last word names: a copy, a move, or an edit in place. */
const LAST_WORD_WRITE = new RegExp([
  String.raw`(?:^|&&|\|\||;|\(|\bthen\b|\bdo\b)\s*(?:cp|mv|sed\s+(?:-\w+\s+)*-i\S*)\s+[^;&|()<>]*?`,
  String.raw`(?:'([^']+)'|"([^"]+)"|([^\s;&|()<>'"]+))\s*(?=$|[;&|()<>]|\d>)`,
].join(''), 'dg')
/** A path with a hidden part or one in `node_modules`, such as `.env` or `.cache/shot.png`, which no reader opens. */
const HIDDEN = /(?:^|\/)(?:\.[^./]|node_modules\/)/
/** A line that runs its here-document as a Python or Node script. */
const SCRIPT = /\b(?:python[\d.]*|node)\b[^;&|]*<</
/**
 * The places a script's text names a file and writes it: a `Path` kept in a variable, a write through such a variable,
 * a write on a `Path` itself, `open` for writing, and Node's `writeFile`.
 */
const SCRIPT_WRITE = new RegExp([
  String.raw`\b(\w+)\s*=\s*(?:pathlib\.)?Path\(\s*(['"])([^'"\n]+)\2\s*\)(?!\s*[./])`,
  String.raw`\b(\w+)\.write_(?:text|bytes)\(`,
  String.raw`\bPath\(\s*(['"])([^'"\n]+)\5\s*\)\.write_(?:text|bytes)\(`,
  String.raw`\bopen\(\s*(['"])([^'"\n]+)\7\s*,\s*['"][wax]`,
  String.raw`\bwriteFile(?:Sync)?\(\s*(['"\x60])([^'"\x60$\n]+)\9`,
].join('|'), 'g')
/** A quoted string, whose `>` and `cd` are text, not shell syntax. */
const QUOTED = /'[^']*'|"(?:[^"\\]|\\.)*"/g

/**
 * The files a script's text writes by name.
 * @param script - the script, as a command's here-document carries it.
 * @returns the paths as the script spells them, in order.
 */
function scriptWrites(script: string): string[] {
  const paths = new Map<string, string>()
  const written: string[] = []
  for (const match of script.matchAll(SCRIPT_WRITE)) {
    if (match[1] !== undefined && match[3] !== undefined) {
      paths.set(match[1], match[3])
      continue
    }
    const path = match[4] === undefined ? match[6] ?? match[8] ?? match[10] : paths.get(match[4])
    if (path !== undefined && !HIDDEN.test(path)) written.push(path)
  }
  return written
}

/**
 * The files a shell command's text writes through redirections, `tee`, copies, moves, edits in place, and the Python
 * and Node scripts it carries, each resolved against the folder the command is in at that point: its `workdir`, then
 * each `cd` it makes. Other here-document bodies are skipped, and device and temporary paths are left out.
 * @param command - the command text.
 * @param workdir - the folder the command starts in, when the call named one.
 * @returns the written paths, relative to the starting folder unless absolute, in order and once each.
 */
export function shellWrites(command: string, workdir?: string): string[] {
  const join = (base: string, path: string): string => {
    if (path.startsWith('/') || path.startsWith('~')) return path
    const parts = base === '' ? [] : base.split('/')
    for (const part of path.split('/')) {
      if (part === '' || part === '.') continue
      if (part === '..') parts.pop()
      else parts.push(part)
    }
    return (base.startsWith('/') ? '/' : '') + parts.filter(Boolean).join('/')
  }
  let folder = workdir ?? ''
  const written: string[] = []
  const write = (target: string): void => {
    const path = join(folder, target)
    if (/^\/(?:dev|tmp|private\/tmp|var\/folders)\//.test(path) || written.includes(path)) return
    written.push(path)
  }
  const ends: string[] = []
  let script: string[] | undefined
  for (const line of command.split('\n')) {
    if (ends.length > 0) {
      if (line.replace(/^\t+/, '') !== ends[0]) {
        script?.push(line)
        continue
      }
      ends.shift()
      for (const path of scriptWrites(script?.join('\n') ?? '')) write(path)
      script = undefined
      continue
    }
    // Quoted text is blanked for matching and read back by position, so only a quoted target keeps its text.
    const masked = line.replace(QUOTED, quoted => `${quoted[0]}${'\u0000'.repeat(quoted.length - 2)}${quoted[0]}`)
    const original = (match: RegExpMatchArray): string | undefined => {
      for (const group of [1, 2, 3]) {
        const span = match.indices?.[group]
        if (span !== undefined) return line.slice(span[0], span[1])
      }
      return undefined
    }
    const events: Array<{ at: number; cd?: string; write?: string }> = []
    for (const match of masked.matchAll(new RegExp(CD.source, 'dg'))) {
      const target = original(match)
      if (target !== undefined) events.push({ at: match.index, cd: target })
    }
    for (const match of masked.matchAll(WRITE)) {
      const target = original(match)
      if (target !== undefined && !target.includes('$')) events.push({ at: match.index, write: target })
    }
    for (const match of masked.matchAll(LAST_WORD_WRITE)) {
      const target = original(match)
      // A copy into a folder names no file, as a path without an extension does.
      const named = target !== undefined && !/[$*`]/.test(target) && /[^/]\.\w+$/.test(target) && !HIDDEN.test(target)
      if (named) events.push({ at: match.index, write: target })
    }
    for (const event of events.sort((a, b) => a.at - b.at)) {
      if (event.cd !== undefined) folder = join(folder, event.cd)
      else if (event.write !== undefined) write(event.write)
    }
    for (const match of line.matchAll(HEREDOC)) {
      const end = match[1] ?? match[2] ?? match[3]
      if (end !== undefined) ends.push(end)
    }
    script = ends.length > 0 && SCRIPT.test(line) ? [] : undefined
  }
  return written
}

/**
 * Narrow parsed JSON to an object.
 * @param value - any parsed value.
 * @returns whether the value is a non-array object.
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * A non-blank path, with the exact spelling supplied to the tool.
 * @param value - a candidate path value.
 * @returns the path, or null for a missing or blank one.
 */
export function pathValue(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value : null
}

/**
 * Trailing path segment, the part that identifies the file at a glance.
 * @param path - Slash- or backslash-separated path.
 * @returns The final segment, or the whole string when separator-free.
 */
export function basename(path: string): string {
  const at = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
  return at === -1 ? path : path.slice(at + 1)
}

/** A composition folder a motion tool call of a Turn named, with the call's seq. */
export interface FilmFolder {
  readonly seq: number
  /** The folder as the model wrote it. */
  readonly folder: string
}

/** The motion tools whose `composition` argument names a film's folder. */
const FILM_TOOLS = new Set(['show_motion', 'review_motion', 'render_motion'])

/**
 * The composition folder a motion tool call names.
 * @param name - wire tool name.
 * @param argsRaw - model-produced JSON arguments.
 * @returns the folder as the model wrote it, or undefined for another tool or arguments without one.
 */
export function filmFolder(name: string, argsRaw: string): string | undefined {
  if (!FILM_TOOLS.has(name)) return undefined
  let args: unknown
  try {
    args = JSON.parse(argsRaw) as unknown
  } catch {
    // Malformed model JSON names no folder.
    return undefined
  }
  return isRecord(args) ? pathValue(args.composition) ?? undefined : undefined
}

/** A path with forward slashes, without a leading `./` or a trailing slash. */
function normalPath(path: string): string {
  return path.replaceAll('\\', '/').replace(/^(\.\/)+/u, '').replace(/\/+$/u, '')
}

/** A HyperFrames scene file, `compositions/<scene>.html`, which only a film's root composition loads. */
const SCENE_FILE = /(?:^|\/)compositions\/[^/]+\.html$/iu

/**
 * Drop a Turn's files that are a motion film's own sources: every file inside a folder a motion call of the Turn
 * named, every scene file `compositions/<scene>.html`, and every file inside the folder holding such a scene. The
 * film card shows the film, and its HTML sources open in no viewer a reader would use.
 * @param files - the Turn's produced files.
 * @param folders - the composition folders the Turn's motion calls named.
 * @returns the files that are not film sources, in their order.
 */
export function withoutFilmSources<T extends { readonly path: string }>(files: readonly T[], folders: readonly string[]): readonly T[] {
  const roots = new Set(folders.map(normalPath))
  for (const file of files) {
    const path = normalPath(file.path)
    if (SCENE_FILE.test(path)) roots.add(path.split('/').slice(0, -2).join('/'))
  }
  if (roots.size === 0) return files
  const inside = (path: string): boolean => [...roots].some(root => root === ''
    ? SCENE_FILE.test(path) || path === 'index.html'
    : path.startsWith(`${root}/`) || (!root.startsWith('/') && path.includes(`/${root}/`)))
  return files.filter(file => !inside(normalPath(file.path)))
}

/** Lines a text holds, not counting the empty remainder after a final newline. */
function lineCount(text: string): number {
  if (text === '') return 0
  const lines = text.split('\n').length
  return text.endsWith('\n') ? lines - 1 : lines
}

/**
 * Claude Code's file tools, which a chat on a Claude Code model logs under Claude Code's own names, by the Aeven tool
 * that takes the same arguments: `Write` takes `file_path` and `content`, `Edit` one replacement in `file_path`, and
 * `MultiEdit` an `edits` list for it.
 */
const CLAUDE_CODE_TOOLS: Readonly<Record<string, 'write' | 'edit'>> = { Write: 'write', Edit: 'edit', MultiEdit: 'edit' }

/**
 * A call of Antigravity's own file tools, which a chat on an Antigravity model logs under Antigravity's names and
 * argument keys: `write_file` takes `Path` and `Content`, and `edit_file` takes `Path` with one `Target`/`Replacement`
 * pair or an `Edits` list of them. Their results carry no text or hunks to read a create or line counts from.
 * @param wireName - wire tool name.
 * @param args - the call's parsed arguments.
 * @returns the mutated path as the Aeven tool with the same effect, empty for an incomplete call, and undefined for
 *   another tool.
 */
function antigravityMutation(wireName: string, args: Readonly<Record<string, unknown>>): MutationCall[] | undefined {
  let path: string | null
  switch (wireName) {
    case 'write_file':
      path = typeof args.Content === 'string' ? pathValue(args.Path) : null
      return path === null ? [] : [{ name: 'write', path, creates: false }]
    case 'edit_file': {
      const edits = args.Edits === undefined ? [args] : args.Edits
      const valid = Array.isArray(edits) && edits.length > 0 && (edits as unknown[]).every(edit => isRecord(edit)
        && typeof edit.Target === 'string' && edit.Target.length > 0 && typeof edit.Replacement === 'string')
      path = valid ? pathValue(args.Path) : null
      return path === null ? [] : [{ name: 'edit', path, creates: false }]
    }
    default:
      return undefined
  }
}

/**
 * Extract the paths from a supported mutation call: one per file, several for an `edit` with a `files` list. A call
 * of one of Claude Code's or Antigravity's file tools reads as the Aeven tool it matches, whose name the returned
 * call carries.
 * Session `tool/call` events are root calls; Code Dispatch children do not enter independently.
 * @param wireName - wire tool name.
 * @param argsRaw - model-produced JSON arguments.
 * @returns each mutated path and what its result needs; empty when the call is not a supported mutation.
 */
export function mutationCalls(wireName: string, argsRaw: string): MutationCall[] {
  const name = CLAUDE_CODE_TOOLS[wireName] ?? wireName
  let args: unknown
  try {
    args = JSON.parse(argsRaw) as unknown
  } catch {
    // Malformed model JSON is not a mutation the tool ran.
    return []
  }
  if (!isRecord(args)) return []
  const antigravity = antigravityMutation(wireName, args)
  if (antigravity !== undefined) return antigravity
  const entry = (file: Record<string, unknown>, path: string) =>
    typeof file.app_entry === 'boolean' && /\.html?$/i.test(path) ? { appEntry: file.app_entry } : {}
  let path: string | null
  switch (name) {
    case 'write':
      path = typeof args.content === 'string' ? pathValue(args.file_path) : null
      return path === null ? [] : [{ name, path, ...entry(args, path), lines: lineCount(args.content as string), creates: false }]
    case 'edit': {
      const files = args.files === undefined ? [args] : args.files
      if (!Array.isArray(files) || files.length === 0) return []
      const calls: MutationCall[] = []
      for (const file of files as unknown[]) {
        if (!isRecord(file)) return []
        path = validEditArgs(file) ? pathValue(file.file_path) : null
        if (path === null) return []
        calls.push({ name, path, ...entry(file, path), creates: false })
      }
      return calls
    }
    case 'str_replace_editor':
      path = editorMutationPath(args)
      return path === null ? [] : [{ name, path, creates: args.command === 'create' }]
    case 'bash':
      // A command result that records its files replaces these guesses (`declaredOutputs`).
      if (typeof args.command !== 'string') return []
      return shellWrites(args.command, typeof args.workdir === 'string' ? args.workdir : undefined)
        .map(written => ({ name, path: written, creates: false }))
    case 'sidebar_files':
      path = args.action === 'open' ? pathValue(args.path) : null
      return path === null || !/\.html?$/i.test(path) ? [] : [{ name, path, creates: false }]
    default:
      return []
  }
}

/**
 * The calls of one tool call that took effect. A failed `edit` of several files keeps the files it changed before the
 * failure, which its error reports as `Already edited: …` with the count of files it did not reach.
 * @param calls - the recognized calls, in the order the tool applies them.
 * @param text - the result's model-facing text.
 * @param isError - whether the tool call failed.
 * @returns every call of a successful result, the applied ones of a partly applied edit, else none.
 */
export function appliedCalls(calls: readonly MutationCall[], text: string, isError: boolean): readonly MutationCall[] {
  if (!isError) return calls
  if (calls[0]?.name !== 'edit' || !/^(?:Error: )?Already edited: /.test(text)) return []
  const skipped = / The remaining (\d+) file\(s\) were not edited\.\s*$/.exec(text)?.[1]
  return calls.slice(0, Math.max(0, calls.length - 1 - Number(skipped ?? 0)))
}

/**
 * Added and deleted lines of the `write`/`edit` result-time hunks. Each hunk carries three context lines on each
 * side, so the counts come from a line diff of the hunk's two sides rather than their lengths.
 * @param meta - the tool result's opaque `meta`, `{ diffs: [{ path, oldText, newText }] }` for these tools.
 * @param path - the mutated path; only its hunks count, since one `edit` call can change several files.
 * @returns the counts, or undefined when `meta` holds no hunks.
 */
function hunkCounts(meta: unknown, path: string): LineCounts | undefined {
  if (!isRecord(meta) || !Array.isArray(meta.diffs)) return undefined
  let added = 0
  let deleted = 0
  for (const hunk of meta.diffs as unknown[]) {
    if (!isRecord(hunk) || typeof hunk.newText !== 'string') return undefined
    if (hunk.path !== path) continue
    const before = typeof hunk.oldText === 'string' ? hunk.oldText.split('\n') : []
    for (const part of diffArrays(before, hunk.newText.split('\n'))) {
      if (part.added) added += part.count
      else if (part.removed) deleted += part.count
    }
  }
  return { added, deleted }
}

/**
 * What one successful mutation did, read from its call and result.
 * @param call - the recognized call.
 * @param text - the result's model-facing text.
 * @param meta - the result's opaque `meta`.
 * @returns whether it created the file, and its line counts when recorded; a shell command's guessed write is marked
 * `shell` and counts as a change, and a page the Files sidebar opened is marked `opened`. The wire value omits missing
 * counts.
 */
export function settledMutation(
  call: MutationCall, text: string, meta: unknown,
): Pick<ProducedPath, 'created' | 'counts' | 'appEntry' | 'shell' | 'opened'> {
  const entry = call.appEntry === undefined ? {} : { appEntry: call.appEntry }
  if (call.name === 'bash') return { created: false, shell: true }
  if (call.name === 'sidebar_files') return { created: false, opened: true }
  if (call.name === 'str_replace_editor') return { created: call.creates }
  // `write` reports `Created file` for a path that did not exist, and Claude Code's `Write` reports `File created`;
  // both record hunks only for an update, so a create's lines are its whole content.
  if (call.name === 'write' && /\b(?:Created file|File created)\b/.test(text)) {
    return { ...entry, created: true, counts: { added: call.lines ?? 0, deleted: 0 } }
  }
  const counts = hunkCounts(meta, call.path)
  return { ...entry, created: false, ...counts === undefined ? {} : { counts } }
}

/** Validate the replacement fields that one `edit` file requires: the single form or an `edits` list. */
function validEditArgs(args: Readonly<Record<string, unknown>>): boolean {
  if (args.edits !== undefined) {
    return Array.isArray(args.edits) && args.edits.length > 0
      && (args.edits as unknown[]).every(edit => isRecord(edit) && validReplacement(edit))
  }
  return validReplacement(args)
}

/** Validate one literal replacement. */
function validReplacement(args: Readonly<Record<string, unknown>>): boolean {
  return typeof args.old_string === 'string'
    && args.old_string.length > 0
    && typeof args.new_string === 'string'
    && args.old_string !== args.new_string
    && (args.replace_all === undefined || typeof args.replace_all === 'boolean')
}

/** Extract a path only from a complete mutating editor command. */
function editorMutationPath(args: Readonly<Record<string, unknown>>): string | null {
  const path = pathValue(args.path)
  if (path === null) return null
  switch (args.command) {
    case 'create':
      return typeof args.file_text === 'string' ? path : null
    case 'str_replace':
      return typeof args.old_str === 'string'
        && args.old_str.length > 0
        && (args.new_str === undefined || typeof args.new_str === 'string')
        ? path
        : null
    case 'insert':
      return typeof args.insert_line === 'number'
        && Number.isInteger(args.insert_line)
        && args.insert_line >= 0
        && typeof args.new_str === 'string'
        ? path
        : null
    default:
      return null
  }
}

/**
 * The stored copies a tool result attached, by file name; a name two copies share maps to neither.
 * @param content - the result's content blocks.
 * @returns attachment ids by attachment name.
 */
export function storedCopies(content: readonly unknown[]): Map<string, string> {
  const copies = new Map<string, string>()
  const shared = new Set<string>()
  for (const block of content) {
    if (!isRecord(block) || (block.type !== 'file' && block.type !== 'image') || !isRecord(block.attachment)) continue
    const { name, attachmentId } = block.attachment
    if (typeof name !== 'string' || typeof attachmentId !== 'string') continue
    if (copies.has(name)) shared.add(name)
    copies.set(name, attachmentId)
  }
  for (const name of shared) copies.delete(name)
  return copies
}

/**
 * The images a tool result shared, by attachment id, with the full reference the image renderer draws them from.
 * @param content - the result's content blocks.
 * @returns image references by attachment id.
 */
export function sharedImages(content: readonly unknown[]): Map<string, ImageAttachmentRef> {
  const images = new Map<string, ImageAttachmentRef>()
  for (const block of content) {
    if (!isRecord(block) || block.type !== 'image' || !isRecord(block.attachment)) continue
    const ref = block.attachment as unknown as ImageAttachmentRef
    if (typeof ref.attachmentId === 'string') images.set(ref.attachmentId, ref)
  }
  return images
}

/**
 * The output files a command result declared in its `meta.producedFiles`, with their stored copies.
 * @param seq - the result's seq.
 * @param meta - the result's opaque `meta`.
 * @param content - the result's content blocks.
 * @returns the declared files, or undefined when the result declares none (a file-tool result).
 */
export function declaredOutputs(seq: number, meta: unknown, content: readonly unknown[]): ProducedPath[] | undefined {
  if (!isRecord(meta) || !Array.isArray(meta.producedFiles)) return undefined
  const stored = storedCopies(content)
  const images = sharedImages(content)
  return meta.producedFiles.flatMap((file: unknown) => {
    if (!isRecord(file) || pathValue(file.path) === null || typeof file.created !== 'boolean') return []
    // A result recorded before entries named their copy still attached it, under the file's own name.
    const attachmentId = typeof file.attachmentId === 'string' ? file.attachmentId : stored.get(basename(file.path as string))
    const image = attachmentId === undefined ? undefined : images.get(attachmentId)
    return [{
      seq, path: file.path as string, created: file.created,
      // A file a command wrote inside an app is one of the app's sources, listed as a file tool's write is.
      ...file.source === true ? {} : { declared: true as const },
      ...file.built === true ? { built: true as const } : {},
      ...typeof file.appEntry === 'boolean' && /\.html?$/i.test(file.path as string) ? { appEntry: file.appEntry } : {},
      ...attachmentId === undefined ? {} : { attachmentId },
      ...image === undefined ? {} : { image },
    }]
  })
}

/**
 * The files a background job's completion notice lists: `@aeven/tool-jobs` records them on the source of a notice that
 * carries the job's output, in the entries `meta.producedFiles` holds on a tool result.
 * @param seq - the notice's seq.
 * @param source - the `user/message` source, treated as wire data.
 * @returns the files as declared outputs, or undefined for a message that is no such notice.
 */
export function noticeOutputs(seq: number, source: unknown): ProducedPath[] | undefined {
  if (!isRecord(source) || source.kind !== 'tool-jobs') return undefined
  return declaredOutputs(seq, { producedFiles: source.producedFiles }, [])
}

/**
 * The model-facing text of a tool result.
 * @param content - the result's content blocks.
 * @returns the text blocks joined by newlines.
 */
export function resultText(content: readonly unknown[]): string {
  return content.map(block => isRecord(block) && block.type === 'text' && typeof block.text === 'string' ? block.text : '').join('\n')
}
