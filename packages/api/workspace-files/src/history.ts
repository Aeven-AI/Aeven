/**
 * Earlier versions of workspace files, kept on the Host so the editor can show what changed and put an earlier
 * version back. A version is the file's content just before a change: before the agent's file tools write or edit it,
 * before the editor saves it, and, for a file the conversation produced, before a turn's first tool runs, which keeps
 * what a command then changes. A burst of changes by the same author keeps only the content before its first change,
 * so autosave and a turn's several edits each leave one version. Each file keeps its newest `maxVersions`
 * versions, each at most `maxBytes`, in a folder of its own named by the SHA-256 of its Host path: `index.json` lists
 * the versions, and each version's content is a file named by its own SHA-256.
 * @module
 */

import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { WorkspaceFileVersion, WorkspaceHistoryAuthor, WorkspaceHistoryEntry } from './types.ts'

/** How the history store is bounded. */
export interface HistoryLimits {
  /** Versions kept per file; the oldest go first. */
  readonly maxVersions: number
  /** Inclusive byte cap on one version; a larger file keeps no version. */
  readonly maxBytes: number
  /** How long after a change by the same author another change counts as the same burst, in milliseconds. */
  readonly coalesceMs: number
}

/** One file's index as stored. */
interface StoredIndex {
  readonly path: string
  readonly entries: WorkspaceHistoryEntry[]
}

/**
 * The SHA-256 of some bytes, in lowercase hex.
 * @param bytes - the content.
 * @returns the digest.
 */
function sha256(bytes: Uint8Array | string): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/** The Host's store of earlier file versions. */
export class FileHistory {
  /** One promise per file, so two recordings of the same file never interleave their index writes. */
  #queues = new Map<string, Promise<unknown>>()

  /**
   * @param root - the folder the store keeps its files in.
   * @param limits - the store's bounds.
   */
  constructor(private readonly root: string, private readonly limits: HistoryLimits) {}

  /**
   * Keep the content a file has now, before `by` changes it.
   * @param path - the file's Host path.
   * @param content - its content now, or undefined when it does not exist yet, which keeps nothing.
   * @param by - who is about to change it.
   * @param now - the time of the change, in epoch milliseconds.
   */
  async record(path: string, content: Uint8Array | undefined, by: WorkspaceHistoryAuthor, now: number): Promise<void> {
    await this.#store(path, content, by, now, true)
  }

  /**
   * Keep the content a file has now, before a turn's commands may change it, whatever was kept just before: a new
   * turn is not part of the previous turn's burst. Content equal to the newest version keeps nothing.
   * @param path - the file's Host path.
   * @param content - its content now.
   * @param by - who may change it.
   * @param now - the time, in epoch milliseconds.
   */
  async keep(path: string, content: Uint8Array, by: WorkspaceHistoryAuthor, now: number): Promise<void> {
    await this.#store(path, content, by, now, false)
  }

  async #store(path: string, content: Uint8Array | undefined, by: WorkspaceHistoryAuthor, now: number, burst: boolean): Promise<void> {
    if (content === undefined || content.byteLength > this.limits.maxBytes) return
    await this.#serially(path, async () => {
      const folder = this.#folder(path)
      const index = await this.#index(path)
      const version = sha256(content) as WorkspaceFileVersion
      const last = index.entries[0]
      // The same author changing the file again within the window is the same burst: its first version stands.
      if (burst && last !== undefined && last.by === by && now - last.at < this.limits.coalesceMs) return
      if (last?.version === version) return
      await mkdir(folder, { recursive: true })
      await writeFile(join(folder, version), content, { flag: 'w' })
      const entries = [{ version, at: now, by }, ...index.entries]
      const kept = entries.slice(0, this.limits.maxVersions)
      for (const dropped of entries.slice(this.limits.maxVersions)) {
        if (!kept.some(entry => entry.version === dropped.version)) await rm(join(folder, dropped.version), { force: true })
      }
      const staging = join(folder, `index.${String(now)}.tmp`)
      await writeFile(staging, JSON.stringify({ path, entries: kept } satisfies StoredIndex))
      await rename(staging, join(folder, 'index.json'))
    })
  }

  /**
   * The versions kept of one file, newest first.
   * @param path - the file's Host path.
   * @returns the versions.
   */
  async list(path: string): Promise<readonly WorkspaceHistoryEntry[]> {
    return (await this.#index(path)).entries
  }

  /**
   * The content of one kept version.
   * @param path - the file's Host path.
   * @param version - the version.
   * @returns the content, or undefined when the store keeps no such version of the file.
   */
  async read(path: string, version: WorkspaceFileVersion): Promise<Uint8Array | undefined> {
    if (!(await this.list(path)).some(entry => entry.version === version)) return undefined
    try {
      return await readFile(join(this.#folder(path), version))
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return undefined
      throw error
    }
  }

  #folder(path: string): string {
    return join(this.root, sha256(path))
  }

  async #index(path: string): Promise<StoredIndex> {
    try {
      const stored = JSON.parse(await readFile(join(this.#folder(path), 'index.json'), 'utf8')) as StoredIndex
      return stored.path === path ? stored : { path, entries: [] }
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return { path, entries: [] }
      throw error
    }
  }

  async #serially(path: string, work: () => Promise<void>): Promise<void> {
    const previous = this.#queues.get(path) ?? Promise.resolve()
    // An earlier recording's failure was reported to its own caller; this one runs regardless.
    const next = previous.catch(() => undefined).then(work)
    this.#queues.set(path, next)
    try {
      await next
    } finally {
      if (this.#queues.get(path) === next) this.#queues.delete(path)
    }
  }
}
