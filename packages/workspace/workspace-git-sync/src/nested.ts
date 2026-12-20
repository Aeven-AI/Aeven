/**
 * Repositories inside a repository workspace's work tree: a folder Git does not track that holds its own work tree, or
 * a commit entry pointing at one. Each travels to the account's other devices as a repository of its own, at the same
 * place inside the workspace.
 * @module @aeven/workspace-git-sync/nested
 */
import { existsSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import { brandString, type Branded } from '@aeven/brand'
import type { WorkspaceId } from '@aeven/workspace'
import { OutputLimitError, type Git } from './git.ts'
import { gitStamp } from './metadata.ts'

/**
 * One repository of a workspace as the account's documents key it: the workspace id for the repository at the
 * workspace's folder, and the workspace id with the encoded path for one inside it. Neither form contains `/`, which
 * separates the device in `<unit>/<device>` keys.
 */
export type RepositoryUnit = Branded<'RepositoryUnit'>

/**
 * The key of a workspace's repository, or of one inside its work tree.
 * @param workspace - the workspace.
 * @param path - the nested repository's path inside the work tree, `/`-separated; empty for the workspace's own.
 * @returns the unit key.
 */
export function repositoryUnit(workspace: WorkspaceId, path = ''): RepositoryUnit {
  return brandString<RepositoryUnit>(path === '' ? workspace : `${workspace}#${encodeURIComponent(path)}`)
}

/**
 * Whether a unit is a workspace's own repository or one inside its work tree.
 * @param workspace - the workspace's repository key.
 * @param unit - the unit key.
 * @returns whether the unit belongs to the workspace.
 */
export function isUnitOf(workspace: WorkspaceId, unit: string): boolean {
  return unit === workspace || unit.startsWith(`${workspace}#`)
}

/**
 * Whether a path another device wrote names a place inside a work tree: relative, `/`-separated, and without a
 * segment that is empty, `.`, `..`, or `.git`.
 * @param path - the path as published.
 * @returns whether it is safe to join onto a work tree.
 */
export function isNestedPath(path: string): boolean {
  if (path === '' || path.startsWith('/') || path.includes('\\') || path.includes('\0')) return false
  return path.split('/').every(segment => segment !== '' && segment !== '.' && segment !== '..' && segment !== '.git')
}

/** Each work tree's commit entries, with the stamp of the index they were listed from. */
export type CommitEntries = Map<string, { stamp: string; paths: readonly string[] }>

/**
 * The repositories inside a work tree, nested ones of nested ones included, shallowest first. A folder Git does not
 * track, ignored or not, counts when it holds a `.git`; so does the folder of a commit entry (a submodule, registered
 * or not). Folders inside an untracked folder are not searched, and a symbolic link is never followed.
 * @param git - this device's Git.
 * @param root - the work tree.
 * @param known - the commit entries earlier calls listed, which are listed again once the index changed.
 * @returns paths relative to `root`, `/`-separated.
 */
export async function nestedRepositories(git: Git, root: string, known: CommitEntries = new Map()): Promise<string[]> {
  const found: string[] = []
  const visit = async (prefix: string): Promise<void> => {
    const dir = prefix === '' ? root : join(root, prefix)
    const [untracked, entries] = await Promise.all([
      git.run(['ls-files', '-z', '--others', '--directory', '--no-empty-directory'], { cwd: dir }),
      commitEntries(git, dir, known),
    ])
    const candidates = new Set(entries)
    if (untracked.exitCode === 0) {
      for (const entry of untracked.stdout.split('\0')) if (entry.endsWith('/')) candidates.add(entry.slice(0, -1))
    }
    for (const candidate of [...candidates].sort()) {
      const path = prefix === '' ? candidate : `${prefix}/${candidate}`
      if (!isNestedPath(path)) continue
      const folder = join(root, path)
      // A link may point outside the work tree; only folders the work tree itself holds are its repositories.
      if (lstatSync(folder, { throwIfNoEntry: false })?.isDirectory() !== true || !existsSync(join(folder, '.git'))) continue
      found.push(path)
      await visit(path)
    }
  }
  await visit('')
  return found
}

/** A work tree's commit entries, listed only when its index changed since they were listed last. */
async function commitEntries(git: Git, dir: string, known: CommitEntries): Promise<readonly string[]> {
  const stamp = await gitStamp(dir, ['index'])
  const before = known.get(dir)
  if (stamp !== undefined && before?.stamp === stamp) return before.paths
  const paths = await listCommitEntries(git, dir)
  if (paths === undefined) return []
  if (stamp !== undefined) known.set(dir, { stamp, paths })
  return paths
}

/** The paths of a work tree's commit entries, or undefined when Git cannot list them. */
async function listCommitEntries(git: Git, dir: string): Promise<string[] | undefined> {
  try {
    const staged = await git.run(['ls-files', '-z', '--stage'], { cwd: dir })
    return staged.exitCode === 0 ? commitPaths(staged.stdout) : undefined
  } catch (error) {
    if (!(error instanceof OutputLimitError)) throw error
  }
  // Too many files for one listing: the folders and commits of `HEAD`, and what is staged on top of it.
  const committed = await git.run(['ls-tree', '-r', '-d', '-z', 'HEAD'], { cwd: dir })
  const staged = await git.run(['diff', '--cached', '--raw', '-z', '--no-renames', '--no-relative', 'HEAD'], { cwd: dir })
  if (committed.exitCode !== 0 || staged.exitCode !== 0) return undefined
  // `:<old mode> <new mode> <old object> <new object> <status>`, then the path.
  const fields = staged.stdout.split('\0')
  return [...commitPaths(committed.stdout), ...fields.filter((_, index) => /^:\d+ 160000 /u.test(fields[index - 1] ?? ''))]
}

/** The paths of the commit entries, mode 160000, among lines of the form `<mode> <...>\t<path>`. */
function commitPaths(listing: string): string[] {
  return listing.split('\0').filter(line => line.startsWith('160000 ')).map(line => line.slice(line.indexOf('\t') + 1))
}
