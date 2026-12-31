/**
 * Turn-start recall for a message that names a past time: the person's memories recorded in it lead the hits, oldest
 * first, and a turn that only greeted is left out of automatic recall wherever it would come from.
 */
import { describe, expect, it } from 'vitest'
import { saysNothing } from '../src/runtime.ts'
import { recallHarness, SCOPE, signal, type FakeTrace } from './harness.ts'

const HOUR = 3_600_000
const FROM = Date.parse('2026-12-28T23:00:00Z')
const TO = Date.parse('2026-12-30T05:00:00Z')
const told = (refId: string, ts: number, more: Partial<FakeTrace> = {}): FakeTrace => ({
  refId, ts, sessionId: 'session-2', tags: ['domain:person'], userText: `said ${refId}`, summary: `Summary of ${refId}.`, ...more,
})

const found = told('tr_found', 5, { summary: 'An old memory the search found.' })
const dinner = told('tr_dinner', FROM + 20 * HOUR)
const table = told('tr_table', FROM + 25 * HOUR)
const stung = told('tr_stung', FROM + 26 * HOUR)
const listed: FakeTrace[] = [
  stung,
  table,
  told('tr_evening', FROM + 24 * HOUR, { userText: 'Good evening' }),
  dinner,
  told('tr_own', FROM + 21 * HOUR, { sessionId: 'session-1' }),
  told('tr_imported', FROM + 22 * HOUR, { tags: ['domain:person', 'source:import'] }),
  told('tr_before', FROM - HOUR),
  told('tr_after', TO + HOUR),
]

const recall = (items: number, traces: readonly FakeTrace[] = [found]) => recallHarness(traces, { recent: listed }).memory.recall({
  scope: SCOPE, query: 'Tell me about yesterday', request: 'Tell me about yesterday', purpose: 'turn-start', timeoutMs: 5000, signal,
  period: { fromMs: FROM, toMs: TO, items },
})

describe('recall for a message that names a past time', () => {
  it('leads with the person\'s memories recorded in that time, oldest first, ahead of what the search found', async () => {
    const result = await recall(40)
    expect(result.hits.map(hit => hit.id)).toEqual(['tr_dinner', 'tr_table', 'tr_stung', 'tr_found'])
    expect(result.hits[0]).toMatchObject({ domain: 'person', recordedAt: dinner.ts })
    expect(result.hits[0]?.snippet).toContain('Summary of tr_dinner.')
  })

  it('keeps the newest when the time holds more than the limit', async () => {
    expect((await recall(2)).hits.map(hit => hit.id)).toEqual(['tr_table', 'tr_stung', 'tr_found'])
  })

  it('states a memory once when the search found it too', async () => {
    expect((await recall(40, [found, dinner])).hits.map(hit => hit.id)).toEqual(['tr_dinner', 'tr_table', 'tr_stung', 'tr_found'])
  })

  it('lists none when the limit is 0', async () => {
    expect((await recall(0)).hits.map(hit => hit.id)).toEqual(['tr_found'])
  })
})

describe('a captured turn that tells recall nothing', () => {
  it.each([
    ['hello', true], ['Hello!', true], ['hey how are you?', true], ['Good evening', true], ['hola, ¿qué tal?', true], ['你好', true],
    ['hello, can you check the build?', false], ['5 years ago', false], ['Ok', false],
  ])('message %j: %j', (userText, expected) => {
    expect(saysNothing({ userText, summary: 'User greeted the assistant.', toolCalls: [] })).toBe(expected)
  })

  it('counts a turn MemOS found empty, and keeps a greeting during which a tool ran', () => {
    expect(saysNothing({ userText: '', summary: '(empty turn)', toolCalls: [] })).toBe(true)
    expect(saysNothing({ userText: 'hello', summary: 'Greeted; mail was checked.', toolCalls: [{}] as never })).toBe(false)
  })

  it('is left out of automatic recall and still found by an explicit search', async () => {
    const greeting = told('tr_hello', 9, { userText: 'hello', summary: 'User greeted the assistant.' })
    const { memory } = recallHarness([greeting, found])
    const request = { scope: SCOPE, query: 'hello', timeoutMs: 5000, signal }
    expect((await memory.recall({ ...request, purpose: 'turn-start' })).hits.map(hit => hit.id)).toEqual(['tr_found'])
    expect((await memory.recall({ ...request, purpose: 'tool' })).hits.map(hit => hit.id)).toContain('tr_hello')
  })
})
