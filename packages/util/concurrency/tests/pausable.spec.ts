import { afterEach, describe, expect, it, vi } from 'vitest'
import { runAtOnce, runInSlices, type Pausable } from '../src/index.ts'

afterEach(() => { vi.restoreAllMocks() })

function* sum(count: number, log: string[] = []): Pausable<number> {
  let total = 0
  for (let index = 1; index <= count; index++) {
    yield
    total += index
    log.push(`step ${String(index)}`)
  }
  return total
}

describe('a computation that can pause', () => {
  it('runs to its end at once', () => {
    expect(runAtOnce(sum(4))).toBe(10)
  })

  it('lets other work in once a slice is used up, and not before', async () => {
    let now = 0
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    const log: string[] = []
    const work = function* (): Pausable<number> {
      const total = yield* sum(2, log)
      now += 1_000
      yield
      log.push('last')
      return total
    }
    setImmediate(() => { log.push('other work') })

    expect(await runInSlices(work())).toBe(3)
    expect(log).toEqual(['step 1', 'step 2', 'other work', 'last'])
  })

  it('rejects with the computation\'s failure', async () => {
    const failure = new Error('bad event')
    // eslint-disable-next-line require-yield
    const work = function* (): Pausable<never> { throw failure }
    await expect(runInSlices(work())).rejects.toBe(failure)
  })
})
