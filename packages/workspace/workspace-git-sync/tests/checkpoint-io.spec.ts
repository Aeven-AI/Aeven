/**
 * Writing a checkpoint reads no part of tracked changes too large to travel, and recording the work a copy holds writes
 * the state file once per burst, through a file renamed into place.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { brandString } from '@aeven/brand'
import type { WorkspaceId } from '@aeven/workspace'
import { repositoryUnit } from '../src/nested.ts'
import { account, git, write } from './devices.ts'

const io = vi.hoisted(() => ({ reads: [] as string[], writes: [] as string[], copying: 0, most: 0, refused: '' }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  /** Count the copies under way, and fail the one of the refused name at once. */
  const copying = async (from: unknown, copy: () => Promise<void>): Promise<void> => {
    if (io.refused !== '' && String(from).endsWith(io.refused)) throw new Error('no space left')
    io.most = Math.max(io.most, ++io.copying)
    try {
      await copy()
    } finally {
      io.copying--
    }
  }
  return {
    ...actual,
    cp: (...args: Parameters<typeof actual.cp>) => copying(args[0], () => actual.cp(...args)),
    copyFile: (...args: Parameters<typeof actual.copyFile>) => copying(args[0], () => actual.copyFile(...args)),
    readFile: (...args: Parameters<typeof actual.readFile>) => {
      io.reads.push(args[0] as string)
      return actual.readFile(...args)
    },
    writeFile: (...args: Parameters<typeof actual.writeFile>) => {
      io.writes.push(args[0] as string)
      return actual.writeFile(...args)
    },
  }
})

const accounts: Array<ReturnType<typeof account>> = []
afterEach(async () => {
  for (const made of accounts.splice(0)) await made.dispose()
  io.reads.length = 0
  io.writes.length = 0
  Object.assign(io, { most: 0, refused: '' })
})

it('copies several untracked files at once, and takes every one out again when one cannot be copied', async () => {
  const made = account()
  accounts.push(made)
  const unit = repositoryUnit(brandString<WorkspaceId>('11111111-1111-4111-8111-111111111111'))
  const [desktop, cloud] = [made.device('desktop'), made.device('cloud')]
  const [here, there] = [join(desktop.home, 'site'), join(cloud.home, 'site')]
  write(join(here, 'app.txt'), 'first\n')
  await git(made.root, 'init', here)
  await git(here, 'add', '.')
  await git(here, 'commit', '-m', 'first')
  await git(made.root, 'clone', here, there)
  const names = Array.from({ length: 12 }, (_, index) => `new/${String(index)}.txt`)
  for (const name of names) write(join(here, name), name)
  await desktop.state.checkpoint('owner', unit, here)
  expect(io.most).toBe(4)
  io.refused = '5.txt'
  await expect(cloud.state.apply('owner', unit, there, new AbortController().signal)).rejects.toThrow('no space left')
  expect(io.copying).toBe(0)
  expect(names.filter(name => existsSync(join(there, name)))).toEqual([])
  Object.assign(io, { most: 0, refused: '' })
  await cloud.state.apply('owner', unit, there, new AbortController().signal)
  expect(io.most).toBe(4)
  expect(names.map(name => readFileSync(join(there, name), 'utf8'))).toEqual(names)
})

it('reads none of tracked changes larger than the checkpoint may carry', async () => {
  const made = account()
  accounts.push(made)
  const desktop = made.device('desktop', false, 256)
  const here = join(desktop.home, 'site')
  write(join(here, 'app.txt'), 'first\n')
  await git(made.root, 'init', here)
  await git(here, 'add', '.')
  await git(here, 'commit', '-m', 'first')
  write(join(here, 'app.txt'), 'x'.repeat(4096))
  await desktop.state.checkpoint('owner', repositoryUnit(brandString<WorkspaceId>('11111111-1111-4111-8111-111111111111')), here)
  expect(made.warnings.some(warning => warning.includes('larger than checkpointMaxBytes'))).toBe(true)
  expect(io.reads.filter(path => path.endsWith('changes.diff'))).toEqual([])
})

it('writes the state file once for a burst of records, and keeps every record', async () => {
  const made = account()
  accounts.push(made)
  const desktop = made.device('desktop')
  const internals = desktop.state as unknown as {
    record(unit: string, path: string, seen: Record<string, number>): Promise<void>
  }
  const units = ['a', 'b', 'c', 'd', 'e']
  await Promise.all(units.map((unit, at) => internals.record(unit, `/work/${unit}`, { laptop: at + 1 })))
  const stateFile = join(desktop.home, 'applied.json')
  expect(io.writes.filter(path => path.startsWith(stateFile)).length).toBeLessThanOrEqual(2)
  expect(Object.keys(JSON.parse(readFileSync(stateFile, 'utf8')) as object).sort()).toEqual(units)
})
