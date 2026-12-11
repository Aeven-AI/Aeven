/**
 * A file's version token stays the same while the file is unchanged, even when the operating system numbers the
 * volume holding it differently, as macOS does for an APFS volume after a restart.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const renumber = vi.hoisted(() => ({ dev: 0n }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  const shifted = (info: import('node:fs').BigIntStats): import('node:fs').BigIntStats =>
    Object.assign(Object.create(Object.getPrototypeOf(info) as object) as import('node:fs').BigIntStats, info, { dev: info.dev + renumber.dev })
  return {
    ...actual,
    stat: async (...args: Parameters<typeof actual.stat>) => {
      const info = await actual.stat(...args)
      return typeof info.dev === 'bigint' ? shifted(info as import('node:fs').BigIntStats) : info
    },
    lstat: async (...args: Parameters<typeof actual.lstat>) => {
      const info = await actual.lstat(...args)
      return typeof info.dev === 'bigint' ? shifted(info as import('node:fs').BigIntStats) : info
    },
  }
})

const { probe, probeNoFollow } = await import('../src/fsio.ts')

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'avn-fs-version-'))
  renumber.dev = 0n
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('file version', () => {
  it('does not change when only the volume number changes', async () => {
    const file = join(dir, 'shot.png')
    await writeFile(file, 'pixels')
    const before = await probe(file)
    const linkBefore = await probeNoFollow(file)
    renumber.dev = 3n
    expect((await probe(file))?.version).toBe(before?.version)
    expect((await probeNoFollow(file))?.version).toBe(linkBefore?.version)
  })

  it('changes when the file is rewritten', async () => {
    const file = join(dir, 'notes.md')
    await writeFile(file, 'one')
    const before = await probe(file)
    await writeFile(file, 'two and more')
    expect((await probe(file))?.version).not.toBe(before?.version)
  })
})
