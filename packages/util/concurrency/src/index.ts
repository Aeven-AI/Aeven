/**
 * Bounded-concurrency mapping for asynchronous work over a finite list, and long computations that pause.
 * @module @aeven/concurrency
 */
export { runAtOnce, runInSlices, Slices, type Pausable } from './pausable.ts'

/**
 * Map `items` through `run` with at most `limit` calls in flight, preserving input order in the result. The first
 * rejection rejects the map and leaves the items not yet started unstarted; calls already in flight run to their end.
 * @param items - inputs to map.
 * @param limit - maximum concurrent `run` calls; a positive integer.
 * @param run - per-item asynchronous work, given the item and its index.
 * @returns results in `items` order.
 * @throws RangeError when `limit` is not a positive integer.
 */
export async function mapConcurrent<T, R>(
  items: readonly T[],
  limit: number,
  run: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError(`concurrency limit must be a positive integer, got ${String(limit)}`)
  const results = new Array<R>(items.length)
  let next = 0
  let failed = false
  const worker = async (): Promise<void> => {
    while (!failed) {
      const index = next++
      if (index >= items.length) return
      try {
        results[index] = await run(items[index] as T, index)
      } catch (error) {
        failed = true
        throw error
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}
