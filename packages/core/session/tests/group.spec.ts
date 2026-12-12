import { describe, expect, it } from 'vitest'
import { callsAeven, historyShared, readableEvents, readableFrom } from '../src/group.ts'
import type { SessionEvent } from '../src/types.ts'

describe('callsAeven', () => {
  const text = (value: string) => [{ type: 'text', text: value }]

  it('calls Æven only by @aeven, @Æven or @æven as a word of its own', () => {
    expect(['@aeven help', 'hey @Æven!', 'ok @æven', '@AEVEN', '(@aeven)'].map(value => callsAeven(text(value)))).toEqual([true, true, true, true, true])
    expect(['aeven help', 'mail me@aeven.io', '@aevenbot', '@ even', ''].map(value => callsAeven(text(value)))).toEqual([false, false, false, false, false])
  })

  it('reads only text parts', () => {
    expect(callsAeven([{ type: 'image' }])).toBe(false)
  })
})

describe('history of a shared project\'s chat for members who joined later', () => {
  const event = (seq: number, time: number, type = 'turn/start', data: unknown = { turn: 1 }) => ({ type, seq, time, data }) as SessionEvent
  const setting = (seq: number, time: number, shared: boolean) => event(seq, time, 'group/history', { shared, changedBy: { account: 'owner' } })

  it('is shown until the latest setting hides it, and shown again once a later one does', () => {
    expect(historyShared([event(0, 1)])).toBe(true)
    expect(historyShared([event(0, 1), setting(1, 2, false)])).toBe(false)
    expect(historyShared([setting(0, 1, false), setting(1, 2, true)])).toBe(true)
  })

  it('starts a member who joined later at the first event logged at or after their join, only while hidden', () => {
    const log = [event(0, 1_000), setting(1, 1_500, false), event(2, 2_000), event(3, 2_500)]
    expect(readableFrom(log, 2_000)).toBe(2)
    expect(readableFrom(log, 1_999)).toBe(2)
    expect(readableFrom(log, undefined)).toBe(0)
    // Joined after everything: nothing yet, the next event is readable.
    expect(readableFrom(log, 9_000)).toBe(4)
    expect(readableEvents(log, 2_001).map(read => read.seq)).toEqual([3])
    const shown = [...log, setting(4, 3_000, true)]
    expect(readableFrom(shown, 2_000)).toBe(0)
    expect(readableEvents(shown, 2_000)).toBe(shown)
  })
})
