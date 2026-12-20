/**
 * Finding an existing checkout of a repository tries the directory its hint names before listing any other place, so
 * a slow listing of the discovery roots cannot use up the search's time before the hinted checkout is read.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { CheckoutDiscovery } from '../src/discovery.ts'
import { remoteKey } from '../src/remote.ts'

const slow = vi.hoisted(() => ({ root: '' }))
const reading = vi.hoisted(() => ({ now: 0, most: 0 }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    readdir: async (...args: Parameters<typeof actual.readdir>) => {
      if (String(args[0]) === slow.root) await new Promise((resolve) => { setTimeout(resolve, 200) })
      return actual.readdir(...args)
    },
    readFile: async (...args: Parameters<typeof actual.readFile>) => {
      reading.most = Math.max(reading.most, ++reading.now)
      try {
        return await actual.readFile(...args)
      } finally {
        reading.now--
      }
    },
  }
})

const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })

it('finds the checkout its hint names before the discovery roots are listed', async () => {
  const root = mkdtempSync(join(tmpdir(), 'avn-git-discovery-'))
  roots.push(root)
  const hinted = join(root, 'Projects', 'site')
  mkdirSync(join(hinted, '.git'), { recursive: true })
  writeFileSync(join(hinted, '.git', 'config'), '[remote "origin"]\n\turl = https://git.example/org/site.git\n')
  writeFileSync(join(hinted, '.git', 'index'), 'DIRC')
  slow.root = join(root, 'Code')
  mkdirSync(slow.root)
  const discovery = new CheckoutDiscovery({ roots: [slow.root], depth: 2, timeoutMs: 50, cacheMs: 0, concurrency: 4 })
  const key = remoteKey('https://git.example/org/site.git') ?? ''
  expect(await discovery.find(key, [hinted], [], new Set())).toBe(hinted)
})

it('passes over a clone that was killed before its files were checked out', async () => {
  const root = mkdtempSync(join(tmpdir(), 'avn-git-discovery-'))
  roots.push(root)
  const places = ['killed', 'whole'].map(name => join(root, name))
  for (const place of places) {
    mkdirSync(join(place, '.git'), { recursive: true })
    writeFileSync(join(place, '.git', 'config'), '[remote "origin"]\n\turl = https://git.example/org/site.git\n')
  }
  writeFileSync(join(root, 'whole', '.git', 'index'), 'DIRC')
  const discovery = new CheckoutDiscovery({ roots: [], depth: 1, timeoutMs: 5_000, cacheMs: 0, concurrency: 4 })
  expect(await discovery.find(remoteKey('https://git.example/org/site.git') ?? '', places, [], new Set())).toBe(join(root, 'whole'))
})

it('reads several candidates at once, and returns the first of two that match', async () => {
  const root = mkdtempSync(join(tmpdir(), 'avn-git-discovery-'))
  roots.push(root)
  const names = Array.from({ length: 10 }, (_, index) => `p${String(index)}`)
  for (const [index, name] of names.entries()) {
    mkdirSync(join(root, name, '.git'), { recursive: true })
    writeFileSync(join(root, name, '.git', 'config'), `[remote "origin"]\n\turl = https://git.example/org/${index < 6 ? name : 'site'}.git\n`)
    writeFileSync(join(root, name, '.git', 'index'), 'DIRC')
  }
  reading.most = 0
  const discovery = new CheckoutDiscovery({ roots: [root], depth: 1, timeoutMs: 5_000, cacheMs: 0, concurrency: 4 })
  expect(await discovery.find(remoteKey('https://git.example/org/site.git') ?? '', [], [], new Set())).toBe(join(root, 'p6'))
  expect(reading.most).toBe(4)
})
