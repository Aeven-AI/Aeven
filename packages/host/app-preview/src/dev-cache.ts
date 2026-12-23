/**
 * The cache Expo's dev servers keep of the files they compiled, which an app opened again starts from. Expo keeps it in
 * the system's folder for temporary files, where macOS removes files after three days, and never removes any itself.
 * @module
 */
import { readdir, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { FILE_CONCURRENCY, mapBounded } from './bounded.ts'

/**
 * Remove a cache's least recently used files until the rest fit a size. A dev server that misses a file compiles it
 * again.
 * @param folder - the cache folder; one that does not exist holds nothing.
 * @param maxBytes - the most bytes kept.
 */
export async function trimCache(folder: string, maxBytes: number): Promise<void> {
  const entries = await readdir(folder, { recursive: true, withFileTypes: true }).catch(() => [])
  const files: Array<{ readonly path: string; readonly size: number; readonly usedAt: number }> = []
  await mapBounded(entries.filter(entry => entry.isFile()), FILE_CONCURRENCY, async (entry) => {
    const path = join(entry.parentPath, entry.name)
    const info = await stat(path).catch(() => undefined)
    if (info !== undefined) files.push({ path, size: info.size, usedAt: Math.max(info.atimeMs, info.mtimeMs) })
  })
  let total = files.reduce((sum, file) => sum + file.size, 0)
  if (total <= maxBytes) return
  const removed: string[] = []
  for (const file of files.sort((left, right) => left.usedAt - right.usedAt)) {
    if (total <= maxBytes) break
    total -= file.size
    removed.push(file.path)
  }
  await mapBounded(removed, FILE_CONCURRENCY, path => rm(path, { force: true }))
}
