/**
 * The published copies of sites: for each site name one folder of files everyone can read, replaced whole on every
 * publish. A site's copies live under `<dir>/<name>/`, one folder per publish, and `<dir>/<name>/current` is a
 * symbolic link to the one being served, switched in one rename so a reader never gets a mix of two publishes. A
 * static file server can serve `<dir>/<name>/current` itself.
 * @module
 */
import { randomBytes } from 'node:crypto'
import { mkdir, readFile, readdir, rename, rm, stat, symlink } from 'node:fs/promises'
import { join } from 'node:path'

/** Name of the link to the copy being served. */
const CURRENT = 'current'

/** One file of a published copy. */
export interface PublishedFile {
  readonly bytes: Uint8Array
  /** Changes whenever the file's bytes do. */
  readonly tag: string
}

/** Metadata of one file of a published copy, without its bytes. */
export interface PublishedFileInfo {
  /** Absolute path to the file on disk. */
  readonly path: string
  /** File size in bytes. */
  readonly size: number
  /** Changes whenever the file's bytes do. */
  readonly tag: string
}

/** The published copies under one directory. Changes of one site's copies run one after another, in the order they were asked for. */
export class PublishedCopies {
  /** The end of each site's last change, which the site's next one waits for. */
  private readonly turns = new Map<string, Promise<void>>()

  /** @param dir - absolute path of the directory that holds every site's copies. */
  constructor(private readonly dir: string) {}

  /**
   * Replace a site's published copy.
   * @param name - the site's name.
   * @param fill - writes the new copy's files under the folder it is given; the copy is served only if it returns.
   * @throws what `fill` throws, after removing the unfinished copy; the copy served before stays.
   */
  async replace(name: string, fill: (root: string) => Promise<void>): Promise<void> {
    await this.inTurn([name], () => this.replaceNow(name, fill))
  }

  /** Run a change of some sites' copies once every earlier change of them ended. */
  private async inTurn(names: readonly string[], change: () => Promise<void>): Promise<void> {
    const turn = Promise.all(names.map(name => this.turns.get(name) ?? Promise.resolve())).then(change)
    // Whoever asked for a change hears of its failure; the next change only waits for its end.
    const ended = turn.catch(() => undefined)
    for (const name of names) this.turns.set(name, ended)
    try {
      await turn
    } finally {
      for (const name of names) if (this.turns.get(name) === ended) this.turns.delete(name)
    }
  }

  private async replaceNow(name: string, fill: (root: string) => Promise<void>): Promise<void> {
    const site = join(this.dir, name)
    const version = `${Date.now().toString(36)}-${randomBytes(4).toString('hex')}`
    const root = join(site, version)
    const link = join(site, `${CURRENT}.${version}`)
    await mkdir(root, { recursive: true })
    try {
      await fill(root)
      await symlink(version, link)
      await rename(link, join(site, CURRENT))
    } catch (error: unknown) {
      await rm(link, { force: true })
      await rm(root, { recursive: true, force: true })
      throw error
    }
    for (const entry of await readdir(site)) {
      if (entry !== CURRENT && entry !== version) await rm(join(site, entry), { recursive: true, force: true })
    }
  }

  /**
   * Move a site's published copy to the site's new name; a site without a copy has nothing to move.
   * @param from - the name the site had.
   * @param to - the name the site has now.
   */
  async move(from: string, to: string): Promise<void> {
    await this.inTurn([from, to], async () => {
      try {
        await rename(join(this.dir, from), join(this.dir, to))
      } catch (error: unknown) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
    })
  }

  /**
   * Remove a site's published copy.
   * @param name - the site's name.
   */
  async remove(name: string): Promise<void> {
    await this.inTurn([name], () => rm(join(this.dir, name), { recursive: true, force: true }))
  }

  /**
   * Stat one file of a site's published copy without reading its bytes.
   * @param name - the site's name.
   * @param segments - the file's path inside the copy, as path segments without `.` or `..`.
   * @param maxBytes - inclusive byte cap; a larger file reads as absent.
   * @returns the file's metadata, `directory` for a folder, or undefined for a path the copy does not hold.
   */
  async stat(name: string, segments: readonly string[], maxBytes: number): Promise<PublishedFileInfo | 'directory' | undefined> {
    const path = join(this.dir, name, CURRENT, ...segments)
    let info
    try {
      info = await stat(path)
    } catch (error: unknown) {
      const code = (error as NodeJS.ErrnoException).code
      if (code === 'ENOENT' || code === 'ENOTDIR') return undefined
      throw error
    }
    if (info.isDirectory()) return 'directory'
    if (!info.isFile() || info.size > maxBytes) return undefined
    return { path, size: info.size, tag: `${String(info.mtimeMs)}:${String(info.size)}` }
  }

  /**
   * Read one file of a site's published copy.
   * @param name - the site's name.
   * @param segments - the file's path inside the copy, as path segments without `.` or `..`.
   * @param maxBytes - inclusive byte cap; a larger file reads as absent.
   * @returns the file, `directory` for a folder, or undefined for a path the copy does not hold.
   */
  async read(name: string, segments: readonly string[], maxBytes: number): Promise<PublishedFile | 'directory' | undefined> {
    const info = await this.stat(name, segments, maxBytes)
    if (info === undefined || info === 'directory') return info
    return { bytes: await readFile(info.path), tag: info.tag }
  }
}
