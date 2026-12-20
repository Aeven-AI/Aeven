/**
 * The person's recent memories in a turn-start recall. A session's first turn always offers them, because recall
 * searches the turn's words; a later turn offers them only once the relevance judgment finds the person sharing their
 * life, so a work turn never pays for a scan of the person's own memories.
 */
import { describe, expect, it } from 'vitest'
import { brandString } from '@aeven/brand'
import type { MemoryHit, MemoryItemId, MemoryRecall } from '@aeven/memory'
import * as memoryContext from '@aeven/memory-context'
import { harness, resolveConfig, textOf } from './harness.ts'

const PERSON: MemoryHit = {
  kind: 'trace',
  id: brandString<MemoryItemId>('tr_person'),
  domain: 'person',
  tier: 2,
  score: 1,
  snippet: 'Their mother is in hospital in Delft.',
}

const PERSONAL: MemoryRecall = { hits: [PERSON], timedOut: false, lead: 'person', sharing: true }

describe('a conversation kept out of memory', () => {
  it('recalls nothing while a stranger steers it, and recalls again afterwards', async () => {
    const { ctx, provider, session, step } = await harness()
    const release = ctx.memory.withhold(session.id)
    expect(await step(1)).toEqual([])
    expect(provider.requests).toEqual([])
    release()
    await step(2)
    expect(provider.requests).toHaveLength(1)
  })
})

describe('the person\'s recent memories in a turn-start recall', () => {
  it('asks for a week of them by default', () => {
    expect(memoryContext.Config().recentPersonHours).toBe(168)
    expect(memoryContext.Config().recentPersonItems).toBe(24)
    expect(resolveConfig({ recentPersonHours: 0 }).recentPersonItems).toBe(24)
  })

  it('offers them on a session\'s first turn, without waiting for the judgment', async () => {
    const { provider, step } = await harness()
    await step(1)
    expect(provider.requests[0]?.recent).toEqual({ hours: 168, items: 24, perSession: 3, sharingOnly: false })
  })

  it('offers them on a later turn only when the judgment finds the person sharing', async () => {
    const { provider, step } = await harness()
    await step(2)
    expect(provider.requests[0]?.recent).toEqual({ hours: 168, items: 24, perSession: 3, sharingOnly: true })
  })

  it('sends no recent-memory request when the window is turned off', async () => {
    const { provider, step } = await harness({ recentPersonHours: 0 })
    await step(1)
    await step(2)
    expect(provider.requests.map(request => request.recent)).toEqual([undefined, undefined])
  })

  it('sends no recent-memory request when the item count is turned off', async () => {
    const { provider, step } = await harness({ recentPersonItems: 0 })
    await step(1)
    await step(2)
    expect(provider.requests.map(request => request.recent)).toEqual([undefined, undefined])
  })
})

describe('the guidance of a personal turn', () => {
  it('delivers the personal note when the recall reports the person sharing', async () => {
    const { provider, step } = await harness()
    provider.answer(PERSONAL)
    const added = await step(2)
    expect(added.map(textOf)).toContain(memoryContext.PERSONAL_NOTE)
    expect(added.map(textOf).join('\n')).toContain('About the user and people they mention:')
  })

  it('delivers no personal note when the recall does not report sharing', async () => {
    const { provider, step } = await harness()
    provider.answer({ hits: [PERSON], timedOut: false, lead: 'task', sharing: false })
    const added = await step(2)
    expect(added.map(textOf)).not.toContain(memoryContext.PERSONAL_NOTE)
    expect(added.map(textOf).join('\n')).toContain('About the user and people they mention:')
  })

  it('delivers no personal note when the recall states no sharing at all', async () => {
    const { provider, step } = await harness()
    provider.answer({ hits: [PERSON], timedOut: false })
    const added = await step(2)
    expect(added.map(textOf)).not.toContain(memoryContext.PERSONAL_NOTE)
  })
})

describe('a recall no relevance judgment selected', () => {
  it('opens the block by saying its memories are unchecked candidates', async () => {
    const { provider, step } = await harness()
    provider.answer({ hits: [PERSON], timedOut: false, unjudged: true })
    const block = (await step(2)).map(textOf).find(text => text.startsWith('<memory_context>'))
    expect(block?.startsWith(`<memory_context>\n${memoryContext.UNJUDGED_NOTE}\n\nAbout the user and people they mention:`)).toBe(true)
  })

  it('states more memories than a judged block may', async () => {
    const { provider, step } = await harness({ unjudgedMaxItems: 20 })
    const hits = Array.from({ length: 20 }, (_, index) => ({ ...PERSON, id: `tr_${String(index)}` as never, snippet: `Fact number ${String(index)} about them.` }))
    provider.answer({ hits, timedOut: false, unjudged: true })
    const block = (await step(2)).map(textOf).find(text => text.startsWith('<memory_context>')) ?? ''
    expect(block.match(/Fact number/gu)).toHaveLength(20)
  })
})

describe('memory in a shared project\'s chat', () => {
  const SHARED: MemoryHit = { ...PERSON, id: brandString<MemoryItemId>('tr_project'), domain: 'project', snippet: 'The launch is on Friday.' }

  it('recalls the project\'s memory, never the personal memory of the member who created the chat', async () => {
    const { provider, step } = await harness({}, { project: 'p-1', sender: 'bob' })
    provider.answer({ hits: [SHARED], timedOut: false })
    const added = await step(1, 'when is the launch?')
    expect(provider.requests.map(request => request.scope.owner)).toEqual(['project:p-1'])
    expect(added.map(textOf).join('\n')).toContain('The launch is on Friday.')
  })

  it('joins the starting member\'s own memory, read only, when that member turned it on', async () => {
    const { provider, step } = await harness({}, { project: 'p-1', sender: 'bob', sharedProjects: true })
    provider.answer({ hits: [SHARED], timedOut: false })
    provider.answer({ hits: [PERSON], timedOut: false })
    const added = (await step(1, 'when is the launch?')).map(textOf).join('\n')
    expect(provider.requests.map(request => request.scope.owner)).toEqual(['project:p-1', 'bob'])
    expect(added).toContain('The launch is on Friday.')
    expect(added).toContain('Their mother is in hospital in Delft.')
  })

  it('has a private chat in a shared project\'s workspace read the owner\'s memory and the project\'s', async () => {
    const { ctx, provider, session, step } = await harness()
    ctx.provide('workspaceRegistry', {
      sessionWorkspace: (id: string) => (id === session.id ? { id: 'ws-shared' } : undefined),
    } as never)
    ctx.on('workspace/shared-project', id => (id === 'ws-shared' ? 'p-1' : undefined))
    provider.answer({ hits: [PERSON], timedOut: false })
    provider.answer({ hits: [SHARED], timedOut: false })
    const added = (await step(1, 'when is the launch?')).map(textOf).join('\n')
    expect(provider.requests.map(request => request.scope.owner)).toEqual(['owner-1', 'project:p-1'])
    expect(added).toContain('The launch is on Friday.')
    expect(added).toContain('Their mother is in hospital in Delft.')
  })
})
