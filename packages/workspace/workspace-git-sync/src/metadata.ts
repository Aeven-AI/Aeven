/**
 * What the files of a repository's `.git` folder say without running Git: whether anything a listing depends on may
 * have changed, and whether its files were ever checked out.
 * @module @aeven/workspace-git-sync/metadata
 */
import { lstatSync, type Stats } from 'node:fs'
import { lstat } from 'node:fs/promises'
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
 * The stamps of some files of a repository's `.git` folder. Git replaces these files rather than write into them, so an
 * equal stamp means equal contents.
 * @param path - the work tree.
 * @param names - paths inside `.git`; a missing one has a stamp of its own.
 * @returns the stamp, or undefined when `.git` is no folder, as in a linked work tree or a submodule.
 */
export async function gitStamp(path: string, names: readonly string[]): Promise<string | undefined> {
  const git = join(path, '.git')
  const stat = (target: string): Promise<Stats | undefined> => lstat(target).catch(() => undefined)
  if ((await stat(git))?.isDirectory() !== true) return undefined
  const stats = await Promise.all(names.map(name => stat(join(git, ...name.split('/')))))
  return stats.map(info => info === undefined ? '-' : stampOf(info)).join('|')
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
