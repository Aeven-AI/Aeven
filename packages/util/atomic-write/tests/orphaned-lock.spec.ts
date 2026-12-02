import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { hostname, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { withFileLock } from '../src/index.ts'

const dirs: string[] = []

async function scratch(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'avn-orphaned-lock-'))
  dirs.push(dir)
  return dir
}

afterEach(async () => {
  await Promise.all(dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true })))
})

/** A PID no process on this machine holds: past the largest PID macOS and Linux assign. */
const DEAD_PID = 2 ** 22 + 7

describe('withFileLock orphaned locks', () => {
  it('reclaims a lock whose recorded process no longer exists on this host', async () => {
    const target = join(await scratch(), 'document')
    await writeFile(`${target}.lock`, `${String(DEAD_PID)}\n${hostname()}\n`)

    await expect(withFileLock(target, async () => 'written', { waitMs: 200 })).resolves.toBe('written')
  })

  it('reclaims a lock written before host names were recorded', async () => {
    const target = join(await scratch(), 'document')
    await writeFile(`${target}.lock`, `${String(DEAD_PID)}\n`)

    await expect(withFileLock(target, async () => 'written', { waitMs: 200 })).resolves.toBe('written')
  })

  it('keeps a lock whose recorded process is alive', async () => {
    const target = join(await scratch(), 'document')
    // The parent of this test process is alive for the whole test.
    await writeFile(`${target}.lock`, `${String(process.ppid)}\n${hostname()}\n`)

    await expect(withFileLock(target, async () => 'written', { waitMs: 100 }))
      .rejects.toThrow(/timed out waiting for the writer lock/)
    expect(await readFile(`${target}.lock`, 'utf8')).toBe(`${String(process.ppid)}\n${hostname()}\n`)
  })

  it('keeps a lock another host wrote, whose process this machine cannot see', async () => {
    const target = join(await scratch(), 'document')
    await writeFile(`${target}.lock`, `${String(DEAD_PID)}\nanother-machine.example\n`)

    await expect(withFileLock(target, async () => 'written', { waitMs: 100 }))
      .rejects.toThrow(/timed out waiting for the writer lock/)
  })

  it('records its own PID and host while it holds the lock', async () => {
    const target = join(await scratch(), 'document')
    const recorded = await withFileLock(target, () => readFile(`${target}.lock`, 'utf8'))
    expect(recorded).toBe(`${String(process.pid)}\n${hostname()}\n`)
  })
})
