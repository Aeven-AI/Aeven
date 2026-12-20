import { describe, expect, it } from 'vitest'
import { AccountPasses } from '../src/index.ts'

/** A pass that starts when asked and ends when told. */
function controlled(): { passes: AccountPasses; started: string[]; end: Array<() => void> } {
  const started: string[] = []
  const end: Array<() => void> = []
  const passes = new AccountPasses((owner) => {
    started.push(owner)
    return new Promise((resolve) => { end.push(resolve) })
  })
  return { passes, started, end }
}

const turn = (): Promise<void> => new Promise((resolve) => { setImmediate(resolve) })

describe('AccountPasses', () => {
  it('runs one more pass for every request made while one runs, and keeps accounts apart', async () => {
    const { passes, started, end } = controlled()
    const first = passes.run('a')
    await turn()
    const later = [passes.run('a'), passes.run('a'), passes.run('b')]
    await turn()
    expect(started).toEqual(['a', 'b'])
    end[0]?.()
    await first
    await turn()
    expect(started).toEqual(['a', 'b', 'a'])
    for (const resolve of end) resolve()
    await Promise.all(later)
    expect(started).toEqual(['a', 'b', 'a'])
  })

  it('runs the next pass after one that failed', async () => {
    let failing = true
    const passes = new AccountPasses(() => failing ? Promise.reject(new Error('failed')) : Promise.resolve())
    await expect(passes.run('a')).rejects.toThrow('failed')
    failing = false
    await expect(passes.run('a')).resolves.toBeUndefined()
    await passes.settled()
  })
})
