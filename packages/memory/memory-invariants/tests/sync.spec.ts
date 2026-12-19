/** Standing facts across an account's devices: a fact confirmed, edited or dropped on one reaches the block of all. */
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, expect, it, vi } from 'vitest'
import { MemorySyncNetwork, type MemorySyncDevice } from '../../../sync/sync/tests/memory.ts'
import { apply } from '../src/index.ts'

const OWNER = 'owner-1'
const roots: string[] = []
const contexts: Context[] = []
afterEach(async () => {
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function host(device: MemorySyncDevice) {
  const root = mkdtempSync(join(tmpdir(), 'facts-sync-'))
  roots.push(root)
  const ctx = new Context()
  contexts.push(ctx)
  ctx.provide('sync', device.asSync())
  ctx.provide('logger', () => ({ info: () => {}, warn: () => {} }) as never)
  const told: string[] = []
  ctx.on('sync/changed', (owner, kind) => { told.push(`${owner}:${kind}`) })
  apply(ctx, { root, maxChars: 500 })
  const facts = ctx.get('memoryInvariants')!
  return { facts, told, serve: () => { ctx.emit('sync/status', OWNER) }, texts: () => facts.read(OWNER).entries.map(entry => entry.text) }
}

it('keeps facts confirmed on either device on both, follows a dropped one, and tells open pages', async () => {
  const network = new MemorySyncNetwork()
  const [a, b] = [host(network.device()), host(network.device())]
  a.facts.add(OWNER, 'Prefers tabs.')
  b.facts.add(OWNER, 'Lives in Lisbon.')
  a.serve()
  b.serve()
  await vi.waitFor(() => {
    expect(a.texts().sort()).toEqual(['Lives in Lisbon.', 'Prefers tabs.'])
    expect(b.texts().sort()).toEqual(['Lives in Lisbon.', 'Prefers tabs.'])
  })
  expect(b.facts.block(OWNER)).toContain('Prefers tabs.')

  b.told.length = 0
  a.facts.remove(OWNER, a.facts.read(OWNER).entries.find(entry => entry.text === 'Prefers tabs.')!.id)
  await vi.waitFor(() => { expect(b.texts()).toEqual(['Lives in Lisbon.']) })
  expect(b.told).toContain(`${OWNER}:facts`)
})

it('shows a fact confirmed on both devices before they met once, the same one on each', async () => {
  const network = new MemorySyncNetwork()
  const [a, b] = [host(network.device()), host(network.device())]
  a.facts.add(OWNER, 'Prefers tabs.')
  b.facts.add(OWNER, 'Prefers tabs.')
  a.serve()
  b.serve()
  await vi.waitFor(() => {
    expect(a.facts.read(OWNER).entries).toHaveLength(1)
    expect(b.facts.read(OWNER).entries.map(entry => entry.id)).toEqual(a.facts.read(OWNER).entries.map(entry => entry.id))
  })
})
