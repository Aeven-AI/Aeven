/** Imported skills and skill switches across an account's devices; the storage domain is in memory. */
import { createHash } from 'node:crypto'
import { Context } from '@deepseek-ai/cordis'
import { afterEach, expect, it, vi } from 'vitest'
import { MemorySyncNetwork, type MemorySyncDevice } from '../../../sync/sync/tests/memory.ts'
import AccountIntegrations from '../src/index.ts'

const OWNER = 'owner-1'
const contexts: Context[] = []
afterEach(async () => { await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose())) })

/** One storage table in memory. */
function table() {
  const rows = new Map<string, Record<string, unknown>>()
  return {
    rows,
    get: (key: string) => rows.get(key),
    entries: () => rows.entries(),
    put: async (key: string, value: Record<string, unknown>) => { rows.set(key, value) },
    update: async (key: string, change: (value: Record<string, unknown>) => Record<string, unknown>) => {
      rows.set(key, change(rows.get(key)!))
    },
    delete: async (key: string) => { rows.delete(key) },
  }
}

/** The service on one device, holding only what sharing and the skill verbs read. */
function host(device: MemorySyncDevice) {
  const ctx = new Context()
  contexts.push(ctx)
  ctx.provide('sync', device.asSync())
  const told: string[] = []
  ctx.on('sync/changed', (owner, kind) => { told.push(`${owner}:${kind}`) })
  const tables: Record<string, ReturnType<typeof table>> = { skills: table(), skill_preferences: table() }
  const invalidated = vi.fn()
  const service = Object.assign(Object.create(AccountIntegrations.prototype) as object, {
    ctx, domain: { table: (name: string) => tables[name]! }, invalidateSkills: invalidated, owner: () => OWNER,
  }) as unknown as Pick<AccountIntegrations, 'setSkillModelInvocable' | 'removeSkill'> & { shareSkills(): void }
  service.shareSkills()
  return {
    service, told, invalidated,
    skills: () => [...tables['skills']!.rows.values()],
    preferences: () => [...tables['skill_preferences']!.rows.values()],
    tables, serve: () => { ctx.emit('sync/status', OWNER) },
  }
}

/** A stored skill row as an import writes it. */
const row = (directory: string, name: string) => ({
  key: `${directory}:${name}`,
  value: {
    owner: OWNER, name, description: 'Writes briefs', content: '# Brief', enabled: true, modelInvocable: true, userInvocable: true,
    resources: { 'notes.md': Buffer.from('note').toString('base64') }, revision: '3f0e5a3e-6f0a-4a3e-9c37-2f2f0f5f9d11',
  },
})

it('gives the account\'s other device an imported skill and its switches, and takes a removed one away', async () => {
  const network = new MemorySyncNetwork()
  const [a, b] = [host(network.device()), host(network.device())]
  const { key, value } = row(createHash('sha256').update(OWNER).digest('hex'), 'brief')
  a.tables['skills']!.rows.set(key, value)
  a.serve()
  b.serve()
  await vi.waitFor(() => { expect(b.skills()).toEqual([value]) })
  expect(b.invalidated).toHaveBeenCalled()
  expect(b.told).toContain(`${OWNER}:skills`)

  await a.service.setSkillModelInvocable('brief', false)
  await vi.waitFor(() => { expect(b.preferences()).toEqual([{ enabled: true, modelInvocable: false }]) })

  await b.service.removeSkill('brief')
  await vi.waitFor(() => { expect(a.skills()).toEqual([]) })
  expect(a.preferences()).toEqual([])
})
