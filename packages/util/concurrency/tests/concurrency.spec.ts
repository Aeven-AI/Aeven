import { describe, expect, it } from 'vitest'
import { mapConcurrent } from '../src/index.ts'

/** Work that resolves when released, recording how many calls are in flight at once. */
function gated() {
  const releases: Array<() => void> = []
  let running = 0
  let peak = 0
  const run = async (item: number): Promise<number> => {
    running++
    peak = Math.max(peak, running)
    await new Promise<void>((resolve) => { releases.push(resolve) })
    running--
    return item * 10
  }
  const tick = () => new Promise(resolve => setImmediate(resolve))
  return { run, releases, tick, peak: () => peak }
}

describe('mapConcurrent', () => {
  it('runs at most the limit at once and answers in input order, whatever order the work ends in', async () => {
    const g = gated()
    const done = mapConcurrent([1, 2, 3, 4, 5], 2, g.run)
    await g.tick()
    expect(g.releases).toHaveLength(2)
    // The second call ends first; the third starts in its place.
    g.releases[1]!()
    await g.tick()
    expect(g.releases).toHaveLength(3)
    for (let index = 0; index < 5; index++) {
      g.releases[index]?.()
      await g.tick()
    }
    expect(await done).toEqual([10, 20, 30, 40, 50])
    expect(g.peak()).toBe(2)
  })

  it('answers an empty list without running anything, and takes a limit above the list\'s length', async () => {
    expect(await mapConcurrent([], 3, () => Promise.reject(new Error('not run')))).toEqual([])
    expect(await mapConcurrent(['a', 'b'], 8, async (item, index) => `${item}${String(index)}`)).toEqual(['a0', 'b1'])
  })

  it('rejects with the first failure and starts no further item', async () => {
    const started: number[] = []
    const failure = new Error('second failed')
    await expect(mapConcurrent([1, 2, 3, 4], 1, async (item) => {
      started.push(item)
      if (item === 2) throw failure
      return item
    })).rejects.toBe(failure)
    expect(started).toEqual([1, 2])
  })

  it('refuses a limit that is not a positive integer', async () => {
    for (const limit of [0, -1, 1.5, Number.NaN]) {
      await expect(mapConcurrent([1], limit, async item => item)).rejects.toBeInstanceOf(RangeError)
    }
  })
})
