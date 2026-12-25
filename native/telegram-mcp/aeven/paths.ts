/**
 * Confinement of the two upstream tools that touch local files: `send_file` reads one and
 * `download_media` writes one. On a Host that serves several accounts the connector names the
 * account's own folder in `TELEGRAM_MCP_READ_ROOTS`; with no root named, both tools reach any path
 * this process can, as on a single-user desktop.
 */

import { lstatSync, realpathSync } from 'node:fs'
import { basename, dirname, join, resolve, sep } from 'node:path'

/**
 * Where a path lands once symbolic links are followed, for a path whose last segments may not exist yet.
 * @param target - an absolute path.
 * @returns the real path of the nearest existing ancestor with the missing segments appended.
 * @throws when a segment exists but cannot be resolved, such as a symbolic link to nothing.
 */
function realTarget(target: string): string {
  const missing: string[] = []
  for (let existing = target; ; existing = dirname(existing)) {
    try {
      return join(realpathSync(existing), ...missing)
    } catch {
      // realpath fails for a path that does not exist yet; the walk continues at its parent.
    }
    if (lstatSync(existing, { throwIfNoEntry: false }) !== undefined || dirname(existing) === existing) {
      throw new Error(`Cannot resolve ${target}.`)
    }
    missing.unshift(basename(existing))
  }
}

/** Whether a real path is the folder itself or lies inside it. */
function within(real: string, folder: string): boolean {
  return real === folder || real.startsWith(folder + sep)
}

/** The real paths of the named roots; a root that does not exist admits nothing. */
function realRoots(readRoots: readonly string[]): string[] {
  return readRoots.flatMap((root) => {
    try {
      return [realpathSync(root)]
    } catch {
      // A root that is absent or unreadable holds no file to admit.
      return []
    }
  })
}

/**
 * The local file `send_file` reads.
 * @param file - the path the model gave.
 * @param readRoots - folders the file must resolve inside; empty allows any file this process can read.
 * @returns the absolute path to send: the resolved file when roots are named, the given path made absolute otherwise.
 * @throws when roots are named and the file is absent or resolves outside every one of them.
 */
export function confinedFile(file: string, readRoots: readonly string[]): string {
  const target = resolve(file)
  if (readRoots.length === 0) return target
  let real: string
  try {
    real = realpathSync(target)
  } catch {
    // realpath fails only for an absent or unreadable path, reported as upstream reports a missing file.
    throw new Error(`File not found: ${target}`)
  }
  if (!realRoots(readRoots).some(root => real.startsWith(root + sep))) {
    throw new Error('Only files in your own Æven folder can be sent.')
  }
  return real
}

/**
 * The folder `download_media` writes into, checked before anything is created.
 * @param directory - the folder the model gave, or the default download folder.
 * @param readRoots - folders the target must resolve inside; empty allows any folder this process can write.
 * @param downloadDir - the daemon's own download folder, always allowed.
 * @returns the absolute folder to create and write into.
 * @throws when roots are named and the folder resolves outside every one of them and outside `downloadDir`.
 */
export function confinedDirectory(directory: string, readRoots: readonly string[], downloadDir: string): string {
  const target = resolve(directory)
  if (readRoots.length === 0) return target
  const real = realTarget(target)
  if (!within(real, realTarget(resolve(downloadDir))) && !realRoots(readRoots).some(root => within(real, root))) {
    throw new Error('Media can be saved only in your own Æven folder.')
  }
  return real
}
