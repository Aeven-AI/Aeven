/**
 * What file metadata says without running Git: whether a file may have changed, and whether a repository's files were
 * ever checked out.
 * @module @aeven/workspace-git-sync/metadata
 */
import { lstatSync, type Stats } from 'node:fs'
import { join } from 'node:path'

/**
 * What changes when a file's contents may have: its size, modification and change times, and inode.
 * @param info - the file's stat.
 * @returns the stamp.
 */
export function stampOf(info: Stats): string {
  return `${String(info.size)}:${String(info.mtimeMs)}:${String(info.ctimeMs)}:${String(info.ino)}`
}

/**
 * Whether Git never finished checking out a repository's files: it writes the index last, so a clone that was killed
 * has none. Every file would count as deleted there.
 * @param path - a work tree.
 * @returns whether the index is missing.
 */
export function lacksIndex(path: string): boolean {
  return lstatSync(join(path, '.git'), { throwIfNoEntry: false })?.isDirectory() === true
    && lstatSync(join(path, '.git', 'index'), { throwIfNoEntry: false }) === undefined
}
