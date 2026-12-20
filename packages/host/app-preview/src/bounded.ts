/**
 * Work over many files with a bound on how much of it runs at once.
 * @module
 */

/** Most file operations one scan, write or prune pass has under way. */
export const FILE_CONCURRENCY = 16

/** Most files a copy or listing of a site's folder holds in memory at once; each can be as large as a site's file may be. */
export const COPY_CONCURRENCY = 8

/**
 * Run an async operation over every item with at most `limit` in flight at once.
 * @param items - the items, started in order.
 * @param limit - most operations in flight.
 * @param work - the operation; after a failure no further one starts.
 * @returns once every started operation settled; rejects with the first failure.
 */
export async function mapBounded<T>(items: readonly T[], limit: number, work: (item: T) => Promise<void>): Promise<void> {
  if (items.length === 0) return
  let next = 0
  let failed = false
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (!failed && next < items.length) {
      const item = items[next] as T
      next += 1
      try {
        await work(item)
      } catch (error: unknown) {
        failed = true
        throw error
      }
    }
  })
  const results = await Promise.allSettled(workers)
  const rejected = results.find((result): result is PromiseRejectedResult => result.status === 'rejected')
  if (rejected !== undefined) throw rejected.reason
}
