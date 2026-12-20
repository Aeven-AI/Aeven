/**
 * Undeclared-output detection for foreground bash commands: the files of watched types a command creates or changes
 * in the workspace and in the folders the command itself works in, recorded as if the command had declared them.
 * @module
 */

import { homedir, tmpdir } from 'node:os'
import { dirname, isAbsolute, relative, resolve as resolvePath, sep } from 'node:path'
import type { FileSystem, FsTarget } from '@aeven/fs'

/** One watched file's target and freshness token. */
interface WatchedFile {
  target: FsTarget
  version: string | undefined
  /** Whether the file held no bytes, when the backend reports sizes. */
  empty: boolean
}

/** A directory the watch lists, and whether it descends into subdirectories. */
interface WatchedDirectory {
  target: FsTarget
  recursive: boolean
  extensions: ReadonlySet<string>
}

/** One file a command created or changed. */
export interface DetectedOutput {
  target: FsTarget
  /** Whether the file was absent or empty before the command ran. */
  created: boolean
}

/** The files a watch saw before the command, and how to list the ones it then created or changed. */
export interface OutputWatch {
  /**
   * List the watched files again and compare them with the listing taken before the command.
   * @param signal - the call's lifetime.
   * @returns the created or changed files, in listing order.
   */
  changed(signal: AbortSignal): Promise<DetectedOutput[]>
}

/** What a watch needs to know about the command and the deployment. */
export interface OutputWatchOptions {
  fs: FileSystem
  command: string
  /** The resolved workspace root, listed recursively for the types the command names. */
  workspace: FsTarget
  /** Absolute path of the workspace root, whose own hidden folders alone are left out of the command's folders. */
  workspaceRoot: string
  /** The command's starting directory. */
  workdir: string
  /** Extensions, lower-case without the dot, a command is watched for when its text names them. */
  namedExtensions: ReadonlySet<string>
  /** Extensions, lower-case without the dot, watched in the command's own folders whether or not it names them. */
  documentExtensions: ReadonlySet<string>
  /** Whether a folder outside the workspace may be listed; false where readers must not learn about other folders. */
  outsideWorkspace: boolean
  /** Most directory entries one listing visits across every watched directory. */
  maxEntries: number
  signal: AbortSignal
}

/**
 * The configured extensions a command's text names, as `.ext` ending a word.
 * @param command - the command text.
 * @param extensions - configured lower-case extensions without the dot.
 * @returns the named extensions, lower-cased; empty when the command names none.
 */
export function namedExtensions(command: string, extensions: ReadonlySet<string>): Set<string> {
  const named = new Set<string>()
  for (const match of command.matchAll(/\.([A-Za-z0-9]+)\b/g)) {
    const extension = match[1]?.toLowerCase()
    if (extension !== undefined && extensions.has(extension)) named.add(extension)
  }
  return named
}

/** Shell words: a double- or single-quoted string, or a run of characters that are not quotes, blanks, or operators. */
const WORD = /"((?:[^"\\]|\\.)*)"|'([^']*)'|([^\s"';&|()<>]+)/g

/** A `cd` at the start of a command or after an operator or `then`/`do`/`else`, and its target word. */
const CD = /(?:^|[;&|(\n]|\b(?:then|do|else))\s*cd\s+(?:"((?:[^"\\]|\\.)*)"|'([^']*)'|([^\s;&|)]+))/g

/**
 * A shell word with `~`, `$HOME`, and `$PWD` expanded the way the folders a command works in need, and a `file://`
 * prefix dropped.
 * @param word - the word as the command spells it.
 * @param pwd - the directory `$PWD` stands for.
 * @returns the expanded word, or undefined when it still holds a variable or substitution.
 */
function expandWord(word: string, pwd: string): string | undefined {
  const home = homedir()
  const expanded = word
    .replace(/^file:\/\//, '')
    .replace(/^~(?=\/|$)/, home)
    .replace(/\$\{HOME\}|\$HOME\b/g, home)
    .replace(/\$\{PWD\}|\$PWD\b/g, pwd)
  return expanded.includes('$') || expanded.includes('`') ? undefined : expanded
}

/**
 * Whether a directory holds only throwaway files: the system temporary folders, and any folder below a hidden one.
 * Inside the workspace only the folders below its root count, so a workspace that itself lies below a hidden folder,
 * such as a shared project's `accounts/.projects/<id>`, keeps its own folders.
 * @param path - absolute directory path.
 * @param workspaceRoot - absolute path of the workspace root.
 * @returns true when nothing a command leaves there is a deliverable.
 */
function isScratchDirectory(path: string, workspaceRoot: string): boolean {
  const temporary = [tmpdir(), '/tmp', '/private/tmp', '/var/folders', '/private/var/folders']
  if (temporary.some(root => path === root || path.startsWith(`${root}${sep}`))) return true
  const below = relative(workspaceRoot, path)
  const inside = !below.startsWith('..') && !isAbsolute(below)
  return (inside ? below : path).split(/[\\/]/).some(segment => segment.startsWith('.') && segment !== '.' && segment !== '..')
}

/**
 * The folders a command works in: its starting directory, each directory it changes into, and the folder of each path
 * in its text that ends in a watched extension. A relative path resolves against each of those working directories.
 * @param command - the command text.
 * @param workdir - the command's starting directory.
 * @param extensions - every watched extension, lower-case without the dot.
 * @param workspaceRoot - absolute path of the workspace root, below which only its own hidden folders are left out.
 * @returns absolute directory paths, first-seen order, without temporary or hidden folders.
 */
export function commandDirectories(
  command: string, workdir: string, extensions: ReadonlySet<string>, workspaceRoot: string,
): string[] {
  const bases = [workdir]
  for (const match of command.matchAll(CD)) {
    const word = match[1] ?? match[2] ?? match[3]
    const target = word === undefined ? undefined : expandWord(word, workdir)
    if (target !== undefined && target !== '-') bases.push(resolvePath(workdir, target))
  }
  const directories = new Set(bases)
  for (const match of command.matchAll(WORD)) {
    const raw = match[1] ?? match[2] ?? match[3]
    if (raw === undefined) continue
    // `--print-to-pdf=out.pdf` and `-o=out.pdf` carry the path after the option's `=`.
    const word = match[3] !== undefined && raw.startsWith('-') && raw.includes('=') ? raw.slice(raw.indexOf('=') + 1) : raw
    const dot = word.lastIndexOf('.')
    if (dot <= 0 || !extensions.has(word.slice(dot + 1).toLowerCase())) continue
    for (const base of bases) {
      const path = expandWord(word, base)
      if (path === undefined) continue
      directories.add(dirname(isAbsolute(path) ? path : resolvePath(base, path)))
      if (isAbsolute(path)) break
    }
  }
  return [...directories].filter(directory => !isScratchDirectory(directory, workspaceRoot))
}

/** A word of a command's text that can be a path, the words of its here-documents included. */
const PATH_WORD = /[\w@.+~$/-][\w@.+()[\]/~${}-]*/g

/** The most folders named in one command that are asked whether they hold an app. */
const MAX_NAMED_FOLDERS = 64

/**
 * The folders below the workspace root that a command names or works in, its here-documents included: the folders an
 * app it works on may stand in, such as `shop` for `cp draft.ts shop/src/cart.ts` run from the folder above.
 * @param command - the command text.
 * @param bases - the folders the command works in, as absolute paths.
 * @param workspaceRoot - absolute path of the workspace root.
 * @param top - the names of the folders directly in the workspace root; a path below none of them is left out.
 * @returns absolute folder paths, each after the folders that hold it, at most {@link MAX_NAMED_FOLDERS}.
 */
export function namedFolders(command: string, bases: readonly string[], workspaceRoot: string, top: ReadonlySet<string>): string[] {
  const folders = new Set<string>()
  const add = (path: string): void => {
    const parts = relative(workspaceRoot, path).split(sep)
    if (!top.has(parts[0] ?? '')) return
    let folder = workspaceRoot
    for (const part of parts) {
      if (part.startsWith('.') || part === 'node_modules' || folders.size >= MAX_NAMED_FOLDERS) return
      folder = resolvePath(folder, part)
      folders.add(folder)
    }
  }
  for (const base of bases) add(base)
  for (const word of new Set(command.match(PATH_WORD))) {
    for (const base of bases) {
      const path = expandWord(word, base)
      if (path === undefined) continue
      add(resolvePath(base, path))
      if (isAbsolute(path)) break
    }
  }
  return [...folders]
}

/**
 * Record a listed file's target and version, once per file.
 * @param found - the files recorded so far, by target key.
 * @param fs - the filesystem provider, asked for the version a listing left out.
 * @param entry - the listed file.
 * @param signal - the call's lifetime.
 */
async function recordFile(
  found: Map<string, WatchedFile>, fs: FileSystem, entry: Awaited<ReturnType<FileSystem['listDir']>>[number], signal: AbortSignal,
): Promise<void> {
  const key = String(entry.target.targetKey)
  if (found.has(key)) return
  const version = entry.version ?? (await fs.stat(entry.target, signal))?.version
  found.set(key, { target: entry.target, version: version === undefined ? undefined : String(version), empty: entry.size === 0 })
}

/**
 * The version of every file of a watched extension in the watched directories, each listed breadth first when
 * recursive, skipping hidden directories and `node_modules`, and stopping after `maxEntries` visited entries in all.
 * @param fs - the filesystem provider.
 * @param directories - the watched directories.
 * @param maxEntries - most directory entries visited across every directory.
 * @param signal - the call's lifetime.
 * @returns each matching file's target and version, by target key.
 */
async function watchedVersions(
  fs: FileSystem,
  directories: readonly WatchedDirectory[],
  maxEntries: number,
  signal: AbortSignal,
): Promise<Map<string, WatchedFile>> {
  const found = new Map<string, WatchedFile>()
  let visited = 0
  for (const directory of directories) {
    const queue: FsTarget[] = [directory.target]
    while (queue.length > 0 && visited < maxEntries) {
      const dir = queue.shift() as FsTarget
      let entries: Awaited<ReturnType<FileSystem['listDir']>>
      try {
        entries = await fs.listDir(dir, signal)
      } catch {
        // A directory the command removed, has yet to create, or the Host cannot read holds no output this call can record.
        continue
      }
      for (const entry of entries) {
        if (++visited > maxEntries) break
        if (entry.type === 'directory') {
          if (directory.recursive && !entry.name.startsWith('.') && entry.name !== 'node_modules') queue.push(entry.target)
          continue
        }
        const dot = entry.name.lastIndexOf('.')
        if (entry.type !== 'file' || dot <= 0 || !directory.extensions.has(entry.name.slice(dot + 1).toLowerCase())) continue
        await recordFile(found, fs, entry, signal)
      }
    }
  }
  return found
}

/**
 * The files a later listing holds that an earlier one lacked or held at another version.
 * @param before - the listing taken before the command.
 * @param now - the listing taken after it.
 * @returns the created or changed files, in listing order.
 */
function changedFiles(before: ReadonlyMap<string, WatchedFile>, now: ReadonlyMap<string, WatchedFile>): DetectedOutput[] {
  return [...now]
    .filter(([key, file]) => !before.has(key) || before.get(key)?.version !== file.version)
    // An empty file holds nothing to change, such as one a failed earlier write left behind: filling it creates the file.
    .map(([key, file]) => ({ target: file.target, created: before.get(key)?.empty ?? true }))
}

/**
 * Start watching for a command's undeclared outputs: the files of the types the command names anywhere in the
 * workspace, and documents of the configured types in the folders the command works in. Temporary and hidden folders
 * are never watched, so a scratch preview there stays out.
 * @param options - the command, its folders, and the deployment's watch settings.
 * @returns the watch, or undefined when nothing is watched.
 */
export async function watchOutputs(options: OutputWatchOptions): Promise<OutputWatch | undefined> {
  const { fs, command, workspace, workdir, signal, maxEntries } = options
  const named = namedExtensions(command, options.namedExtensions)
  const local = new Set([...named, ...options.documentExtensions])
  const directories: WatchedDirectory[] = []
  if (local.size > 0) {
    const all = new Set([...options.namedExtensions, ...options.documentExtensions])
    for (const path of commandDirectories(command, workdir, all, options.workspaceRoot)) {
      let target: FsTarget
      try {
        target = await fs.resolve(path, { signal })
      } catch {
        // A folder the provider refuses to resolve is one this call cannot list.
        continue
      }
      if (!options.outsideWorkspace && !fs.contains(workspace, target)) continue
      directories.push({ target, recursive: false, extensions: local })
    }
  }
  if (named.size > 0) directories.push({ target: workspace, recursive: true, extensions: named })
  if (directories.length === 0) return undefined
  const before = await watchedVersions(fs, directories, maxEntries, signal)
  return {
    async changed(callSignal) {
      return changedFiles(before, await watchedVersions(fs, directories, maxEntries, callSignal))
    },
  }
}

/** What an app-build watch needs to know about the command and the deployment. */
export interface AppBuildWatchOptions {
  fs: FileSystem
  command: string
  /** The resolved workspace root. */
  workspace: FsTarget
  /** Absolute path of the workspace root, whose own hidden folders alone are left out of the command's folders. */
  workspaceRoot: string
  /** The command's starting directory. */
  workdir: string
  /** Folders, relative to an app's folder, whose `index.html` a build of the app writes. */
  buildOutputs: readonly string[]
  /** Whether a folder outside the workspace may be read; false where readers must not learn about other folders. */
  outsideWorkspace: boolean
  /**
   * Whether a page that is no file stands for a running app, as in a TanStack Start or Expo project.
   * @param page - the absolute path of a folder's missing `index.html`.
   */
  runsAt: (page: string) => Promise<boolean>
  /** Most entries the app folders' file listing visits before and after the command, across every app. */
  maxEntries: number
  signal: AbortSignal
}

/** The build pages and app files a watch saw before the command, and how to list what the command then changed. */
export interface AppBuildWatch {
  /**
   * Read the build pages again and compare them with the versions taken before the command.
   * @param signal - the call's lifetime.
   * @returns the `index.html` of each app folder whose build page the command wrote, in folder order.
   */
  built(signal: AbortSignal): Promise<FsTarget[]>
  /**
   * List the app folders' files again and compare them with the listing taken before the command.
   * @param signal - the call's lifetime.
   * @returns the app files the command created or changed, in listing order.
   */
  sources(signal: AbortSignal): Promise<DetectedOutput[]>
  /**
   * List the web pages of the folders the command works in again and compare them with the listing taken before it.
   * @param signal - the call's lifetime.
   * @returns the pages the command created or changed, in listing order.
   */
  pages(signal: AbortSignal): Promise<DetectedOutput[]>
}

/** The extensions of a web page. */
const PAGE_EXTENSIONS: ReadonlySet<string> = new Set(['html', 'htm'])

/**
 * The version of every file in app folders, listed breadth first, skipping hidden entries, `node_modules`, and the
 * folders a build writes, and stopping after `maxEntries` visited entries in all.
 * @param fs - the filesystem provider.
 * @param folders - the app folders.
 * @param skipped - folder names, directly under an app folder, that hold build output.
 * @param maxEntries - most directory entries visited across every folder.
 * @param signal - the call's lifetime.
 * @returns each file's target and version, by target key.
 */
async function appFiles(
  fs: FileSystem,
  folders: readonly FsTarget[],
  skipped: ReadonlySet<string>,
  maxEntries: number,
  signal: AbortSignal,
): Promise<Map<string, WatchedFile>> {
  const found = new Map<string, WatchedFile>()
  let visited = 0
  for (const folder of folders) {
    const queue: Array<{ dir: FsTarget; top: boolean }> = [{ dir: folder, top: true }]
    while (queue.length > 0 && visited < maxEntries) {
      const { dir, top } = queue.shift() as { dir: FsTarget; top: boolean }
      let entries: Awaited<ReturnType<FileSystem['listDir']>>
      try {
        entries = await fs.listDir(dir, signal)
      } catch {
        // A directory the command removed or the Host cannot read holds no file this call can record.
        continue
      }
      for (const entry of entries) {
        if (++visited > maxEntries) break
        if (entry.name.startsWith('.')) continue
        if (entry.type === 'directory') {
          if (entry.name !== 'node_modules' && !(top && skipped.has(entry.name))) queue.push({ dir: entry.target, top: false })
          continue
        }
        if (entry.type !== 'file') continue
        await recordFile(found, fs, entry, signal)
      }
    }
  }
  return found
}

/**
 * Start watching for the apps a command works on. An app folder is a folder that holds an `index.html` or a project
 * that runs without one, and that is the command's starting directory, one it changes into, or the outermost such
 * folder below the workspace root on the way to a path its text names; the command built it when the `index.html`
 * inside one of the folder's build outputs is new or changed afterwards. The app's own `index.html` then
 * stands for the app, so a command that changes only the app's sources and builds still names the page the reader opens.
 * The app folder's own files, outside hidden folders, `node_modules`, and the build outputs, are listed too, so the
 * files a command writes into the app, such as sources it writes with a shell redirect, are named as the app's.
 *
 * A folder that is no app by those rules can still hold one whose page its own script builds from another folder, as
 * `python3 build.py` writes `game.html` and `dist/index.html` from `src/`. The web pages directly inside each folder
 * the command works in are therefore listed, with the `index.html` of each build output where the folder is no app.
 * @param options - the command, its folders, and the build output folders.
 * @returns the watch, or undefined when no build output is configured or no folder can be watched.
 */
export async function watchAppBuilds(options: AppBuildWatchOptions): Promise<AppBuildWatch | undefined> {
  const { fs, command, workspace, workdir, buildOutputs, signal } = options
  if (buildOutputs.length === 0) return undefined
  const version = async (target: FsTarget, callSignal: AbortSignal): Promise<string | undefined> => {
    const info = await fs.stat(target, callSignal)
    return info?.type === 'file' ? String(info.version) : undefined
  }
  const apps: Array<{ page: FsTarget; builds: Array<{ target: FsTarget; before: string | undefined }> }> = []
  const folders: FsTarget[] = []
  const pageFolders: WatchedDirectory[] = []
  const looseBuilds: FsTarget[] = []
  const worked = commandDirectories(command, workdir, new Set(), options.workspaceRoot)
  const top = new Set<string>()
  try {
    for (const entry of await fs.listDir(workspace, signal)) if (entry.type === 'directory') top.add(entry.name)
  } catch {
    // A workspace root the provider cannot list names no folder to look in.
  }
  const named = namedFolders(command, worked, options.workspaceRoot, top).filter(folder => !worked.includes(folder))
  const appFolders: string[] = []
  for (const directory of [...worked, ...named]) {
    const works = worked.includes(directory)
    // The folders inside an app are the app's, so only its outermost folder stands for it.
    if (!works && appFolders.some(folder => directory.startsWith(`${folder}${sep}`))) continue
    let page: FsTarget
    let folder: FsTarget
    const builds: Array<{ target: FsTarget; before: string | undefined }> = []
    try {
      folder = await fs.resolve(directory, { signal })
      page = await fs.resolve(resolvePath(directory, 'index.html'), { signal })
      if (!options.outsideWorkspace && !fs.contains(workspace, page)) continue
      if (works) pageFolders.push({ target: folder, recursive: false, extensions: PAGE_EXTENSIONS })
      const isApp = await version(page, signal) !== undefined || await options.runsAt(resolvePath(directory, 'index.html'))
      for (const output of buildOutputs) {
        const target = await fs.resolve(resolvePath(directory, output, 'index.html'), { signal })
        if (isApp) builds.push({ target, before: await version(target, signal) })
        else if (works) looseBuilds.push(target)
      }
      if (!isApp) continue
    } catch {
      // A folder the provider refuses to resolve or read is one this call cannot watch.
      continue
    }
    apps.push({ page, builds })
    folders.push(folder)
    appFolders.push(directory)
  }
  if (pageFolders.length === 0 && folders.length === 0) return undefined
  const pageVersions = async (callSignal: AbortSignal): Promise<Map<string, WatchedFile>> => {
    const found = await watchedVersions(fs, pageFolders, options.maxEntries, callSignal)
    for (const target of looseBuilds) {
      const info = await fs.stat(target, callSignal)
      if (info?.type === 'file') found.set(String(target.targetKey), { target, version: String(info.version), empty: info.size === 0 })
    }
    return found
  }
  const pagesBefore = await pageVersions(signal)
  const skipped = new Set(buildOutputs.map(output => output.split(/[\\/]/)[0] ?? output))
  const before = await appFiles(fs, folders, skipped, options.maxEntries, signal)
  return {
    async sources(callSignal) {
      return changedFiles(before, await appFiles(fs, folders, skipped, options.maxEntries, callSignal))
    },
    async pages(callSignal) {
      return changedFiles(pagesBefore, await pageVersions(callSignal))
    },
    async built(callSignal) {
      const pages: FsTarget[] = []
      for (const app of apps) {
        for (const build of app.builds) {
          const after = await version(build.target, callSignal)
          if (after === undefined || after === build.before) continue
          pages.push(app.page)
          break
        }
      }
      return pages
    },
  }
}
