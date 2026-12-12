/**
 * Writing a checkpoint reads no part of tracked changes too large to travel, and recording applied checkpoints writes
 * the state file once per burst, through a file renamed into place.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { brandString } from '@aeven/brand'
import type { WorkspaceId } from '@aeven/workspace'
import { repositoryUnit } from '../src/nested.ts'
import { account, git, write } from './devices.ts'

const io = vi.hoisted(() => ({ reads: [] as string[], writes: [] as string[] }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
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

it('writes the applied state once for a burst of records, and keeps every record', async () => {
  const made = account()
  accounts.push(made)
  const desktop = made.device('desktop')
  const internals = desktop.state as unknown as {
    recordApplied(unit: string, entry: { id: string; at: number; path: string }): Promise<void>
  }
  const units = ['a', 'b', 'c', 'd', 'e']
  await Promise.all(units.map((unit, at) => internals.recordApplied(unit, { id: unit, at, path: `/work/${unit}` })))
  const stateFile = join(desktop.home, 'applied.json')
  expect(io.writes.filter(path => path.startsWith(stateFile)).length).toBeLessThanOrEqual(2)
  expect(Object.keys(JSON.parse(readFileSync(stateFile, 'utf8')) as object).sort()).toEqual(units)
})
