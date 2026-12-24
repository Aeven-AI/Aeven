import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { KeptCredentials } from '../src/kept-credentials.ts'

/** How long a credential lasts in these cases, and the least time between two renewals. */
const HOUR = 60 * 60 * 1000
const TTL = 12 * HOUR
const EVERY = 2 * HOUR

describe('a credential that use renews', () => {
  beforeEach(() => { vi.useFakeTimers({ now: 0 }) })
  afterEach(() => { vi.useRealTimers() })

  /** Issue one credential now and tell the hour it ends at as requests at the given hours find it. */
  const used = (hours: number[], visitor = false): Array<number | 'lapsed'> => {
    const credentials = new KeptCredentials(undefined, () => {})
    const token = credentials.issue({ site: 'calm-otter-sings', user: { id: 'owner-a' }, expires: TTL, ...visitor ? { visitor: true } : {} })
    return hours.map((hour) => {
      vi.setSystemTime(hour * HOUR)
      const pass = credentials.use(token, TTL, EVERY)
      return pass === undefined || pass.expires <= Date.now() ? 'lapsed' : pass.expires / HOUR
    })
  }

  it('lasts a whole life from its last use, however long it has been in use', () => {
    expect(used([10, 20, 30, 300, 310])).toEqual([22, 32, 42, 'lapsed', 'lapsed'])
    expect(used(Array.from({ length: 100 }, (_, index) => (index + 1) * 11)).at(-1)).toBe(1112)
  })

  it('is renewed no more often than the least time between two renewals', () => {
    expect(used([1, 1.5, 2, 3, 4])).toEqual([12, 12, 14, 14, 16])
  })

  it('lapses once its reader stayed away for a whole life', () => {
    expect(used([5, 17, 18])).toEqual([17, 'lapsed', 'lapsed'])
  })

  it('is not renewed when it is an invited reader\'s', () => {
    expect(used([7, 11, 12], true)).toEqual([12, 12, 'lapsed'])
  })
})
