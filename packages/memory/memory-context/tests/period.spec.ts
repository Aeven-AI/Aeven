/**
 * The past time a message names, and what a turn-start recall does with it: the provider is asked for the person's
 * memories of that time, and the block says its first lines are those.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { brandString } from '@aeven/brand'
import type { MemoryHit, MemoryItemId } from '@aeven/memory'
import * as memoryContext from '@aeven/memory-context'
import { namedPeriod } from '../src/period.ts'
import { harness, textOf } from './harness.ts'

/** Wednesday 30 December 2026, 09:47 in Madrid. */
const NOW = Date.parse('2026-12-30T08:47:00Z')
const MADRID = 'Europe/Madrid'
const iso = (instant: number | undefined): string | undefined => instant === undefined ? undefined : new Date(instant).toISOString()
const read = (text: string, now = NOW, zone: string | undefined = MADRID) => {
  const period = namedPeriod(text, now, zone, 6)
  return period === undefined ? undefined : { from: iso(period.fromMs), to: iso(period.toMs), label: period.label }
}

afterEach(() => { vi.useRealTimers() })

describe('namedPeriod', () => {
  it('reads yesterday as the day before in the person\'s zone, running on until six the next morning', () => {
    expect(read('Tell me about yesterday')).toEqual({ from: '2026-12-28T23:00:00.000Z', to: '2026-12-30T05:00:00.000Z', label: 'Tuesday 29 December' })
  })

  it('never ends a window after the turn', () => {
    const early = Date.parse('2026-12-30T01:30:00Z')
    expect(read('what did I say yesterday?', early)?.to).toBe('2026-12-30T01:30:00.000Z')
  })

  it.each([
    ['How was last night?', '2026-12-29T17:00:00.000Z', '2026-12-30T05:00:00.000Z', 'the evening and night of Tuesday 29 December'],
    ['the day before yesterday we talked', '2026-12-27T23:00:00.000Z', '2026-12-29T05:00:00.000Z', 'Monday 28 December'],
    ['What did we do 3 days ago?', '2026-12-26T23:00:00.000Z', '2026-12-28T05:00:00.000Z', 'Sunday 27 December'],
    ['¿Qué te conté ayer?', '2026-12-28T23:00:00.000Z', '2026-12-30T05:00:00.000Z', 'Tuesday 29 December'],
    ['Wat zei ik gisteren?', '2026-12-28T23:00:00.000Z', '2026-12-30T05:00:00.000Z', 'Tuesday 29 December'],
    ['Summarise last week', '2026-12-20T23:00:00.000Z', '2026-12-27T23:00:00.000Z', 'Monday 21 December to Sunday 27 December'],
  ])('reads %j', (text, from, to, label) => {
    expect(read(text)).toEqual({ from, to, label })
  })

  it.each(['I am exhausted today', 'Send it to the payer', 'What happens 45 days ago?', 'hello'])('reads no past time in %j', (text) => {
    expect(read(text)).toBeUndefined()
  })

  it('starts a day at the zone\'s midnight across a clock change', () => {
    // Clocks in Madrid went forward on Sunday 29 March 2026.
    const monday = Date.parse('2026-03-30T10:00:00Z')
    expect(read('yesterday', monday)).toMatchObject({ from: '2026-03-28T23:00:00.000Z', to: '2026-03-30T04:00:00.000Z', label: 'Sunday 29 March' })
  })
})

describe('a turn whose message names a past time', () => {
  const hit = (id: string, recordedAt: number, domain: MemoryHit['domain'] = 'person'): MemoryHit => ({
    kind: 'trace', id: brandString<MemoryItemId>(id), domain, tier: 2, score: 0, snippet: `Memory ${id}.`, recordedAt,
  })

  it('asks the provider for the person\'s memories of that time, on any turn', async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
    const { provider, step } = await harness()
    await step(3, 'Tell me about yesterday')
    await step(4, 'I am exhausted today')
    expect(provider.requests.map(request => request.period)).toEqual([
      { fromMs: namedPeriod('yesterday', NOW, undefined, 6)?.fromMs, toMs: namedPeriod('yesterday', NOW, undefined, 6)?.toMs, items: 40 },
      undefined,
    ])
  })

  it('asks for none when the listing is turned off', async () => {
    const { provider, step } = await harness({ periodItems: 0 })
    await step(1, 'Tell me about yesterday')
    expect(provider.requests[0]?.period).toBeUndefined()
  })

  it('says that the first lines were recorded then, only when the block leads with such a memory', async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
    const { provider, step } = await harness()
    const period = namedPeriod('yesterday', NOW, undefined, 6)!
    const note = memoryContext.periodNote(period.label)
    expect(note).toBe(`The message names a time: ${period.label}. The first lines about the user are what memory recorded then, oldest first; a day counts until early the next morning.`)
    provider.answer({ hits: [hit('tr_dinner', period.fromMs + 3_600_000), hit('tr_old', 1)], timedOut: false, unjudged: true })
    const block = (await step(1, 'Tell me about yesterday')).map(textOf).find(text => text.startsWith('<memory_context>'))
    expect(block?.startsWith(`<memory_context>\n${memoryContext.UNJUDGED_NOTE}\n${note}\n\nAbout the user and people they mention:\n- Memory tr_dinner.`)).toBe(true)

    provider.answer({ hits: [hit('tr_older', 1)], timedOut: false, unjudged: true })
    const later = (await step(2, 'and yesterday?')).map(textOf).find(text => text.startsWith('<memory_context>'))
    expect(later).not.toContain('The message names a time')
  })
})

describe('a block no relevance judgment selected', () => {
  it('gives task experience and general knowledge few lines, and the person all that fit', async () => {
    const { provider, step } = await harness()
    const many = (domain: MemoryHit['domain'], count: number): MemoryHit[] => Array.from({ length: count }, (_, index) => ({
      kind: 'trace', id: brandString<MemoryItemId>(`tr_${domain}_${String(index)}`), domain, tier: 2, score: 0, snippet: `A ${domain} line ${String(index)}.`,
    }))
    provider.answer({ hits: [...many('experience', 10), ...many('world', 4), ...many('person', 20)], timedOut: false, unjudged: true })
    const block = (await step(2)).map(textOf).find(text => text.startsWith('<memory_context>')) ?? ''
    expect(block.match(/A experience line/gu)).toHaveLength(6)
    expect(block.match(/A world line/gu)).toHaveLength(1)
    expect(block.match(/A person line/gu)).toHaveLength(20)
  })
})
