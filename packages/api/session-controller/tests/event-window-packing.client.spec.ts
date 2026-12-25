import { describe, expect, it } from 'vitest'
import { decodeStorageRecord } from '@aeven/session/chunk-rows'
import { SessionSeq, type SessionEvent } from '@aeven/session/types'
import { MutableSessionEventSource, type SessionEventLikeEntry, type SessionLiveEventEntry } from '../src/client/contract/events.ts'

function live(event: SessionEvent): SessionLiveEventEntry { return { type: 'event', event } }

/** `count` text pieces of one step, then the message that ends the step. */
function step(seq0: number, count: number, stepNumber: number): SessionLiveEventEntry[] {
  const chunks = Array.from({ length: count }, (_, index): SessionLiveEventEntry => live({
    type: 'assistant/chunk', seq: SessionSeq(seq0 + index), time: 1000 + index,
    data: { turn: 1, step: stepNumber, chunk: { type: 'text-delta', index: 0, text: `t${String(index)} ` } },
  }))
  const message = live({
    type: 'assistant/message', seq: SessionSeq(seq0 + count), time: 2000,
    data: { turn: 1, step: stepNumber, content: [{ type: 'text', text: 'done' }] },
  } as SessionEvent)
  return [...chunks, message]
}

/** The scalar events a window stands for, packed rows expanded. */
function expand(entries: readonly SessionEventLikeEntry[]): SessionEvent[] {
  return entries.flatMap((entry) => {
    if (entry.type === 'event') return [entry.event]
    const { type, seq, time, data } = entry.event
    return decodeStorageRecord({ type: type.slice('chunkrow/'.length), seq0: seq, time0: time, data })
  })
}

describe('the live event window of a long turn', () => {
  it('packs the stream pieces of finished steps once many have gathered, losing none', () => {
    const feed = new MutableSessionEventSource()
    feed.replace([], false)
    const first = step(0, 400, 1)
    for (const entry of first) feed.append(entry)
    // A short reply stays as it streamed.
    expect(feed.getSnapshot().change.kind).toBe('append')
    expect(feed.getSnapshot().entries).toHaveLength(401)

    const second = step(401, 400, 2)
    for (const entry of second) feed.append(entry)
    const window = feed.getSnapshot()
    // The change names the new rows alone, and the entries that joined no row are the ones appended.
    expect(window.change).toEqual({ kind: 'pack', entries: window.entries.filter(entry => entry.type === 'chunks') })
    expect(window.change.entries).toHaveLength(2)
    expect(window.entries).toHaveLength(4)
    expect(window.entries[1]).toBe(first[400])
    expect(window.entries[3]).toBe(second[400])
    expect(expand(window.entries)).toEqual([...first, ...second].map(entry => entry.event))

    // The count starts again: the next short step is appended one by one.
    for (const entry of step(802, 3, 3)) feed.append(entry)
    expect(feed.getSnapshot().change.kind).toBe('append')
    expect(feed.getSnapshot().entries).toHaveLength(8)
  })
})
