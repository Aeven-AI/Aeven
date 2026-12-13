import { tmpdir } from 'node:os'
import { describe, expect, it, vi } from 'vitest'

const GIB = 1024 ** 3
// A 926 GiB disk with 77 GiB free, as a 1 TB laptop that is 92% full.
const disk = { bsize: 4096, blocks: (926 * GIB) / 4096, bavail: (77 * GIB) / 4096 }

vi.mock('node:fs/promises', async original => ({
  ...await original<typeof import('node:fs/promises')>(),
  statfs: () => Promise.resolve(disk),
}))

const { fitsDisk } = await import('../src/placement.ts')

describe('fitsDisk', () => {
  it('holds a large disk to the size cap instead of its whole share', async () => {
    expect(await fitsDisk(tmpdir(), GIB, 0.1, 10 * GIB)).toBe(true)
    expect(await fitsDisk(tmpdir(), 68 * GIB, 0.1, 10 * GIB)).toBe(false)
  })

  it('keeps the whole share when the cap is larger than it', async () => {
    expect(await fitsDisk(tmpdir(), GIB, 0.1, Number.MAX_SAFE_INTEGER)).toBe(false)
    expect(await fitsDisk(tmpdir(), GIB, 0.05, Number.MAX_SAFE_INTEGER)).toBe(true)
  })
})
