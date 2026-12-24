/**
 * A recursive watch built from one watch per folder, for platforms whose own `fs.watch` cannot follow a tree. It opens
 * no watch on a file and reads folders one after another between other work, so starting on a workspace of thousands of
 * folders never holds the event loop.
 * @module
 */
import { type FSWatcher, watch } from 'node:fs'
import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { WorkspaceFileChange } from './types.ts'

/** What a {@link watchFolders} caller receives. */
export interface FolderWatchEvents {
  /** One changed entry, by its path from the root with `/` separators. */
  readonly changed: (path: string, kind: WorkspaceFileChange['kind']) => void
  /** The watch ended because the platform refused one more folder, such as at its limit of watches. */
  readonly failed: (error: Error) => void
}

/** One watched folder and the watched folders inside it, by name. */
interface WatchedFolder {
  readonly watcher: FSWatcher
  readonly inside: Map<string, WatchedFolder>
}

/** Why a folder found a moment ago is left out rather than failing the watch: it is gone, replaced, or unreadable. */
const LEFT_OUT = new Set(['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ELOOP'])

/** Whether an error says that a folder is gone, replaced, or unreadable. */
function leftOut(error: unknown): boolean {
  return LEFT_OUT.has((error as NodeJS.ErrnoException).code ?? '')
}

/**
 * Watch every folder below a root, the nearest ones first. A folder that appears later, or takes another one's place,
 * is watched from then on and everything in it is reported as created, since files may precede its watch. A symbolic
 * link is reported and never followed.
 *
 * A deleted folder may also be reported as deleted inside itself, under its own name.
 * @param root - absolute Host path of the root.
 * @param ignore - names of files and folders that are neither read nor reported, at any depth.
 * @param events - receives each change and the end of a failed watch.
 * @returns a handle whose `close` stops every event.
 * @throws when the root itself cannot be watched.
 */
export function watchFolders(root: string, ignore: ReadonlySet<string>, events: FolderWatchEvents): { close(): void } {
  // Paths to look at, oldest first: `found` is a folder the first walk came across, `changed` one an event named.
  const waiting = new Map<string, 'found' | 'changed'>()
  let working = false
  let closed = false

  const release = (folder: WatchedFolder): void => {
    folder.watcher.close()
    for (const inner of folder.inside.values()) release(inner)
  }
  const close = (): void => {
    if (closed) return
    closed = true
    waiting.clear()
    release(top)
  }
  const fail = (error: unknown): void => {
    if (closed) return
    close()
    events.failed(error instanceof Error ? error : new Error(String(error)))
  }
  const open = (path: string): WatchedFolder => {
    const inside = new Map<string, WatchedFolder>()
    const watcher = watch(join(root, path), { persistent: false })
    watcher.on('change', (event: string, name: string | null) => {
      if (closed || name === null || ignore.has(name)) return
      const changed = path === '' ? name : `${path}/${name}`
      if (event === 'rename') look(changed, 'changed')
      // A folder's own attributes changed, which shows nowhere.
      else if (!inside.has(name)) events.changed(changed, 'changed')
    })
    watcher.on('error', fail)
    return { watcher, inside }
  }
  /** The watched folder an entry lies in, with the entry's name, or undefined once that folder is not watched. */
  const placeOf = (path: string): { parent: WatchedFolder; name: string } | undefined => {
    const names = path.split('/')
    const name = names.pop() ?? ''
    let parent: WatchedFolder | undefined = top
    for (const step of names) parent = parent?.inside.get(step)
    return parent === undefined ? undefined : { parent, name }
  }
  /** Queue the entries of a watched folder: its folders, and with `report` every entry as created. */
  const read = async (path: string, report: boolean): Promise<void> => {
    let entries
    try {
      entries = await readdir(join(root, path), { withFileTypes: true })
    } catch (error: unknown) {
      if (leftOut(error)) return
      throw error
    }
    for (const entry of entries) {
      if (closed) return
      if (ignore.has(entry.name)) continue
      const inner = path === '' ? entry.name : `${path}/${entry.name}`
      if (entry.isDirectory()) look(inner, report ? 'changed' : 'found')
      else if (report) events.changed(inner, 'created')
    }
  }
  const visit = async (path: string, why: 'found' | 'changed'): Promise<void> => {
    const isFolder = why === 'found' || await lstat(join(root, path)).then(entry => entry.isDirectory(), () => undefined)
    const place = placeOf(path)
    if (closed || place === undefined) return
    const { parent, name } = place
    const before = parent.inside.get(name)
    if (why === 'found' && before !== undefined) return
    // An event on a folder's name means another folder may have its name now, so the old watches never stay.
    if (before !== undefined) {
      parent.inside.delete(name)
      release(before)
    }
    if (why === 'changed') events.changed(path, isFolder === undefined ? 'deleted' : 'created')
    if (isFolder !== true) return
    try {
      parent.inside.set(name, open(path))
    } catch (error: unknown) {
      if (leftOut(error)) return
      throw error
    }
    await read(path, why === 'changed')
  }
  const work = async (): Promise<void> => {
    working = true
    try {
      for (let next = waiting.entries().next(); !next.done; next = waiting.entries().next()) {
        const [path, why] = next.value
        waiting.delete(path)
        await visit(path, why)
      }
    } catch (error: unknown) {
      fail(error)
    } finally {
      working = false
    }
  }
  const look = (path: string, why: 'found' | 'changed'): void => {
    if (why === 'changed' || !waiting.has(path)) waiting.set(path, why)
    if (!working) void work()
  }

  const top = open('')
  working = true
  void read('', false).then(work, fail)
  return { close }
}
