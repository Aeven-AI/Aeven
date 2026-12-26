/** Opens a file for reading only when the opened file itself lies inside a folder. */
import { constants } from 'node:fs'
import { open, readlink, realpath, stat, type FileHandle } from 'node:fs/promises'
import { sep } from 'node:path'

/**
 * Open a regular file for reading, refusing one that a link leads out of `root`.
 *
 * A path checked first and opened later can be swapped for a link in between, by whoever may write the folder. Here
 * the file is opened first, without following a link in its last part, and then the opened file is checked: on Linux
 * by the path the kernel holds for the descriptor, elsewhere by comparing it with the file its resolved path names.
 * @param root - the folder the file must lie in.
 * @param file - the absolute path of the file.
 * @returns the open handle, which the caller closes; undefined when the file is missing, is no regular file, or lies
 *   outside `root`.
 */
export async function openInside(root: string, file: string): Promise<FileHandle | undefined> {
  // `O_NOFOLLOW` is undefined on Windows and adds no bit there; the check after the open still applies.
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => undefined)
  if (handle === undefined) return undefined
  const inside = await liesInside(root, file, handle).catch(() => false)
  if (inside) return handle
  await handle.close()
  return undefined
}

async function liesInside(root: string, file: string, handle: FileHandle): Promise<boolean> {
  const held = await handle.stat()
  if (!held.isFile()) return false
  const base = await realpath(root)
  if (process.platform === 'linux') return (await readlink(`/proc/self/fd/${String(handle.fd)}`)).startsWith(base + sep)
  const real = await realpath(file)
  const named = await stat(real)
  return real.startsWith(base + sep) && named.dev === held.dev && named.ino === held.ino
}
