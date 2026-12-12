import { describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import InvariantRegistry from '@aeven/invariants'
import type { DomainChanged } from '@aeven/storage-domain'
import * as WorkspaceInvariant from '../src/invariant.ts'
import { WorkspaceId } from '../src/index.ts'

interface Shape { kind: string; path: string | undefined; owner?: string }

/**
 * Boot the invariant service plus the companion over a stubbed registry knowing exactly `ids`, each shaped `entity`
 * unless `shapes` names its own.
 */
async function setup(ids: string[], entity?: Shape, shapes: Record<string, Shape> = {}): Promise<Context> {
  const ctx = new Context()
  await ctx.plugin(InvariantRegistry)
  const shape = entity ?? { kind: 'folder', path: '/workspace' }
  const of = (id: string) => ({ id, ...(shapes[id] ?? shape) })
  ctx.provide('workspaceRegistry', {
    get: (id: WorkspaceId) => (ids.includes(id) ? of(id) : undefined),
    list: () => ids.map(of),
  })
  await ctx.plugin(WorkspaceInvariant)
  return ctx
}

type ChangeLocation = Partial<Pick<DomainChanged, 'domain' | 'table' | 'key'>> & { value?: unknown }

const put = (overrides?: ChangeLocation): DomainChanged => ({
  domain: 'workspace',
  table: 'workspaces',
  key: 'w1',
  operation: 'put',
  value: {},
  ...overrides,
})

const deleted = (): DomainChanged => ({
  domain: 'workspace',
  table: 'workspaces',
  key: 'w1',
  operation: 'deleted',
})

describe('workspace cache/table invariant', () => {
  it('accepts a put whose record has a cached entity and ignores foreign events', async () => {
    const ctx = await setup(['w1'])
    expect(() => { ctx.emit('domain/changed', put()) }).not.toThrow()
    // Other domains and other tables are out of scope, whatever their shape.
    expect(() => { ctx.emit('domain/changed', put({ domain: 'other', key: 'missing' })) }).not.toThrow()
    expect(() => { ctx.emit('domain/changed', put({ table: 'other', key: 'missing' })) }).not.toThrow()
  })

  it('fails deletion while the registry still publishes the entity', async () => {
    const ctx = await setup(['w1'])
    expect(() => { ctx.emit('domain/changed', deleted()) })
      .toThrow(/cache still publishes/)
  })

  it('allows deletion after the registry removed the cache entry for rollback or explicit deletion', async () => {
    const ctx = await setup([])
    expect(() => { ctx.emit('domain/changed', deleted()) }).not.toThrow()
  })

  it('fails a put whose record the registry cache does not hold', async () => {
    const ctx = await setup([])
    expect(() => { ctx.emit('domain/changed', put()) }).toThrow(/diverged/)
  })

  it('fails a put whose kind and path disagree', async () => {
    // A folder workspace is defined by its directory; publishing one without a
    // path means a writer paired the two facts wrongly.
    const folderless = await setup(['w1'], { kind: 'folder', path: undefined })
    expect(() => { folderless.emit('domain/changed', put()) })
      .toThrow(/kind 'folder' but records no path/)

    // The inverse: a path on a pathless record is a machine-local fact inside a
    // record that must stay portable.
    const located = await setup(['w1'], { kind: 'virtual', path: '/workspace' })
    expect(() => { located.emit('domain/changed', put()) })
      .toThrow(/kind 'virtual' but records path/)
  })

  it('fails a put of a directory another workspace of the same account claims', async () => {
    const shapes = { w1: { kind: 'folder', path: '/project', owner: 'a' }, w2: { kind: 'folder', path: '/project', owner: 'a' } }
    const ctx = await setup(['w1', 'w2'], undefined, shapes)
    expect(() => { ctx.emit('domain/changed', put({ value: { kind: 'folder', path: '/project', owner: 'a' } })) })
      .toThrow(/workspace 'w2' of the same account already claims/)
  })

  it('accepts workspaces of two accounts on one shared project folder', async () => {
    const shapes = { w1: { kind: 'folder', path: '/project', owner: 'a' }, w2: { kind: 'folder', path: '/project', owner: 'b' } }
    const ctx = await setup(['w1', 'w2'], undefined, shapes)
    expect(() => { ctx.emit('domain/changed', put({ value: { kind: 'folder', path: '/project', owner: 'a' } })) }).not.toThrow()
  })

  it('accepts a pathless record whose kind agrees and a folder record that has one', async () => {
    const virtual = await setup(['w1'], { kind: 'virtual', path: undefined })
    expect(() => { virtual.emit('domain/changed', put()) }).not.toThrow()
    const folder = await setup(['w1'], { kind: 'folder', path: '/workspace' })
    expect(() => { folder.emit('domain/changed', put()) }).not.toThrow()
  })
})
