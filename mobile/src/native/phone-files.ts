/**
 * A folder on the phone itself, answered in the form the Files pane asks a Host for a workspace's files
 * (`remote.workspaceFiles` and the three `remote.session` calls beside it). The pane stays the web's own; here every
 * call reads or changes the phone's storage and none leaves the phone.
 *
 * Paths follow the Host's: relative to the folder, with `/` between names, or absolute inside it. A path that leaves
 * the folder is refused. A file's version is the SHA-256 of its bytes, as on a Host, so a save over a file changed elsewhere is
 * refused. Nothing is kept of earlier versions and nothing goes to a trash: a delete removes.
 */

import { Directory, File } from 'expo-file-system'

/** A failed call, in the form the pane reads: a code of the `workspace-file/` family and the path. */
interface Failure { readonly ok: false; readonly error: { readonly code: string; readonly message: string; readonly details: Record<string, unknown> } }
type Answer<T> = Promise<{ readonly ok: true; readonly value: T } | Failure>

/** Raised inside an operation and turned into a `Failure` at its edge. */
class Refusal extends Error {
  constructor(readonly code: string, message: string, readonly details: Record<string, unknown>) { super(message) }
}

/** Most entries one listing returns, items a count walks and hits or folders a search takes: the Host's own limits. */
const MAX_ENTRIES = 2000
const COUNT_MAX_ITEMS = 10_000
const SEARCH_MAX_HITS = 200
const SEARCH_MAX_DIRECTORIES = 2000
/** Largest file opened as text. */
const MAX_TEXT_BYTES = 2 * 1024 * 1024

const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

/** The text of some bytes, or undefined for bytes that are not UTF-8 or hold a NUL, which marks a binary file. */
function decodeText(bytes: Uint8Array): string | undefined {
  if (bytes.includes(0)) return undefined
  try {
    return UTF8.decode(bytes)
  } catch {
    // A decode failure only means the bytes are not UTF-8 text, which the caller reports as such.
    return undefined
  }
}

/** How long a walk through folders holds the app before other work runs: half a frame. */
const WALK_MS = 8

/**
 * Lets other work run during a walk through folders, each of whose listings holds the app until it is read.
 * @param signal - ends the walk.
 * @returns what the walk awaits before each folder; it rejects once the walk is ended.
 */
export function breather(signal?: AbortSignal): () => Promise<void> {
  let since = Date.now()
  return async () => {
    signal?.throwIfAborted()
    if (Date.now() - since < WALK_MS) return
    await new Promise<void>((resolve) => { setTimeout(resolve, 0) })
    signal?.throwIfAborted()
    since = Date.now()
  }
}

/** The path a `file://` address names. */
const pathOf = (uri: string): string => decodeURIComponent(uri.replace(/^file:\/\//u, '')).replace(/\/+$/u, '')

/**
 * The file operations of one folder on the phone.
 * @param folder - the folder that is the root; it must exist.
 * @returns `workspaceFiles` and `session`, to stand where the pane expects a Host's.
 */
export function phoneFiles(folder: Directory) {
  const root = pathOf(folder.uri)

  /** The folder-relative form of a path the pane names, refusing one outside the folder. */
  const relative = (path: string): string => {
    const inside = path === root ? '' : path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path
    const names = inside.split('/').filter(name => name !== '' && name !== '.')
    if (inside.startsWith('/') || names.includes('..')) throw new Refusal('workspace-file/outside-workspace', `"${path}" is outside the folder`, { path })
    return names.join('/')
  }
  const absolute = (path: string): string => path === '' ? root : `${root}/${path}`
  const directory = (path: string): Directory => path === '' ? folder : new Directory(folder, ...path.split('/'))
  const file = (path: string): File => new File(folder, ...path.split('/'))

  /** What stands at a path: a folder, a file, or nothing. */
  const kindOf = (path: string): 'directory' | 'file' | undefined => {
    if (path === '' || directory(path).exists) return 'directory'
    return file(path).exists ? 'file' : undefined
  }
  const missing = (path: string): Refusal => new Refusal('workspace-file/not-found', `no entry at "${path}"`, { path })

  /** A file that exists, or the refusal the Host gives for a folder or nothing there. */
  const regular = (path: string): File => {
    const kind = kindOf(path)
    if (kind === undefined) throw missing(path)
    if (kind === 'directory') throw new Refusal('workspace-file/not-regular-file', `"${path}" is a directory`, { path, kind })
    return file(path)
  }

  /** A file's bytes as text with their version. */
  const textOf = async (path: string): Promise<{ readonly text: string; readonly bytes: number; readonly version: string }> => {
    const found = regular(path)
    const size = found.size ?? 0
    if (size > MAX_TEXT_BYTES) throw new Refusal('workspace-file/too-large', `"${path}" is too large to open as text`, { path, bytes: size })
    const bytes = new Uint8Array(await found.arrayBuffer())
    const text = decodeText(bytes)
    if (text === undefined) throw new Refusal('workspace-file/not-text', `"${path}" is not text`, { path })
    return { text, bytes: bytes.length, version: await found.digest('SHA-256') }
  }

  /**
   * A name an entry may take in a folder, refusing separators and the two dot names. `from` is the entry a rename gives
   * it to: storage that takes two letter cases for one name, as the iOS simulator's does, finds that entry under the
   * new name, so its folder's listing decides.
   */
  const named = (parent: string, name: string, from?: string): string => {
    const trimmed = name.trim()
    if (trimmed === '' || trimmed === '.' || trimmed === '..' || /[/\\\0]/u.test(trimmed)) {
      throw new Refusal('workspace-file/invalid-name', `"${name}" is not a name an entry can take`, { name })
    }
    if (kindOf(parent) !== 'directory') throw new Refusal('workspace-file/not-directory', `"${parent}" is not a folder`, { path: parent })
    const path = parent === '' ? trimmed : `${parent}/${trimmed}`
    const recased = from !== undefined && path.toLowerCase() === from.toLowerCase() && !directory(parent).list().some(child => child.name === trimmed)
    if (!recased && kindOf(path) !== undefined) throw new Refusal('workspace-file/exists', `"${path}" exists already`, { path })
    return path
  }
  const parentOf = (path: string): string => path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
  const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1)

  /** Run one operation and give its value or its refusal in the pane's form. */
  const answer = async <T>(run: () => T | Promise<T>): Answer<T> => {
    try {
      return { ok: true, value: await run() }
    } catch (error: unknown) {
      if (error instanceof Refusal) return { ok: false, error: { code: error.code, message: error.message, details: error.details } }
      // The system's own refusals (no permission, storage gone) have no finer code on a phone.
      return { ok: false, error: { code: 'workspace-file/permission-denied', message: error instanceof Error ? error.message : String(error), details: {} } }
    }
  }
  const unsupported = (what: string) => answer<never>(() => { throw new Refusal('workspace-file/unsupported', `a folder on the phone has no ${what}`, {}) })

  const workspaceFiles = {
    list: (_session: string, asked: string) => answer(() => {
      const path = relative(asked)
      const kind = kindOf(path)
      if (kind === undefined) throw missing(path)
      if (kind !== 'directory') throw new Refusal('workspace-file/not-directory', `"${path}" is a file`, { path, kind })
      const children = directory(path).list()
      return {
        root,
        path,
        entries: children.slice(0, MAX_ENTRIES).map((child) => {
          const isFile = child instanceof File
          const size = isFile ? child.size ?? null : null
          return {
            name: child.name,
            type: isFile ? 'file' as const : 'directory' as const,
            size,
            stamp: isFile ? `${String(child.modificationTime ?? 0)}:${String(size ?? 0)}` : null,
            ignored: false,
          }
        }),
        truncated: children.length > MAX_ENTRIES,
      }
    }),
    read: (_session: string, asked: string) => answer(async () => {
      const path = relative(asked)
      const { text, bytes } = await textOf(path)
      return { absolutePath: absolute(path), bytes, text, eof: true }
    }),
    open: (_session: string, asked: string) => answer(async () => {
      const path = relative(asked)
      const { text, version } = await textOf(path)
      return { absolutePath: absolute(path), text, version, writable: true, clipped: [], complete: true }
    }),
    write: (_session: string, asked: string, text: string, base: string) => answer(async () => {
      const path = relative(asked)
      const found = regular(path)
      const version = await found.digest('SHA-256')
      if (version !== base) throw new Refusal('workspace-file/conflict', `"${path}" changed since it was opened`, { path, version })
      await found.write(text)
      return { version: await found.digest('SHA-256') }
    }),
    access: () => answer(() => ({ writable: true, reason: null, trash: false, watch: false })),
    // The pane then reads again whenever the app comes back and after each of its own changes.
    // eslint-disable-next-line require-yield
    changes: async function* (): AsyncGenerator<{ readonly changes: readonly never[] }> {
      throw Object.assign(new Error('a folder on the phone reports no changes'), { code: 'workspace-file/unsupported' })
    },
    count: (_session: string, asked: string, signal?: AbortSignal) => answer(async () => {
      const path = relative(asked)
      const kind = kindOf(path)
      if (kind === undefined) throw missing(path)
      if (kind !== 'directory') return { items: 0, capped: false }
      let items = 0
      const queue = [directory(path)]
      const breathe = breather(signal)
      for (let head = 0; head < queue.length; head++) {
        await breathe()
        for (const child of (queue[head] as Directory).list()) {
          items += 1
          if (items >= COUNT_MAX_ITEMS) return { items, capped: true }
          if (child instanceof Directory) queue.push(child)
        }
      }
      return { items, capped: false }
    }),
    createFile: (_session: string, parent: string, name: string) => answer(() => {
      const path = named(relative(parent), name)
      file(path).create()
      return { path }
    }),
    createFolder: (_session: string, parent: string, name: string) => answer(() => {
      const path = named(relative(parent), name)
      directory(path).create()
      return { path }
    }),
    rename: (_session: string, asked: string, name: string) => answer(async () => {
      const from = relative(asked)
      const kind = kindOf(from)
      if (kind === undefined || from === '') throw missing(from)
      if (name.trim() === nameOf(from)) return { path: from }
      const to = named(parentOf(from), name, from)
      if (kind === 'directory') await directory(from).move(directory(to))
      else await file(from).move(file(to))
      return { path: to }
    }),
    duplicate: (_session: string, asked: string) => answer(async () => {
      const path = relative(asked)
      const found = regular(path)
      const name = nameOf(path)
      const dot = name.lastIndexOf('.')
      const stem = dot > 0 ? name.slice(0, dot) : name
      const suffix = dot > 0 ? name.slice(dot) : ''
      const parent = parentOf(path)
      for (let attempt = 1; attempt <= 99; attempt++) {
        const copyName = `${stem} copy${attempt === 1 ? '' : ` ${String(attempt)}`}${suffix}`
        const copy = parent === '' ? copyName : `${parent}/${copyName}`
        if (kindOf(copy) !== undefined) continue
        await found.copy(file(copy))
        return { path: copy }
      }
      throw new Refusal('workspace-file/exists', `every copy name of "${path}" is taken`, { path })
    }),
    deleteEntry: (_session: string, asked: string) => answer(() => {
      const path = relative(asked)
      const kind = kindOf(path)
      if (kind === undefined || path === '') throw missing(path)
      if (kind === 'directory') directory(path).delete()
      else file(path).delete()
      return { trashed: false }
    }),
    search: (_session: string, query: string, asked: string, signal?: AbortSignal) => answer(async () => {
      const needle = query.trim().toLowerCase()
      if (needle.length === 0) return { hits: [], truncated: false }
      const start = relative(asked)
      const byPath = needle.includes('/')
      const hits: Array<{ path: string; type: 'file' | 'directory' }> = []
      const queue = [{ at: directory(start), path: '' }]
      const breathe = breather(signal)
      for (let head = 0; head < queue.length; head++) {
        if (head >= SEARCH_MAX_DIRECTORIES) return { hits, truncated: true }
        await breathe()
        const next = queue[head] as { at: Directory; path: string }
        let children: Array<Directory | File> = []
        try {
          children = next.at.list()
        } catch {
          // A folder that vanished or refuses listing mid-walk is skipped; the rest of the tree still answers.
        }
        for (const child of children) {
          const path = next.path === '' ? child.name : `${next.path}/${child.name}`
          const isFolder = child instanceof Directory
          if (isFolder) queue.push({ at: child, path })
          if ((byPath ? path : child.name).toLowerCase().includes(needle)) {
            hits.push({ path: start === '' ? path : `${start}/${path}`, type: isFolder ? 'directory' : 'file' })
            if (hits.length >= SEARCH_MAX_HITS) return { hits, truncated: true }
          }
        }
      }
      return { hits, truncated: false }
    }),
    fileHistory: () => answer(() => ({ available: false, entries: [] })),
    historyVersion: () => unsupported('earlier versions'),
    saveCopy: () => unsupported('stored copies'),
  }

  const session = {
    canOpenWorkspacePath: () => answer(() => false),
    workspacePathApplications: () => answer(() => []),
    openWorkspacePath: () => unsupported('other programs to open a file with'),
  }

  return { workspaceFiles, session, root }
}
