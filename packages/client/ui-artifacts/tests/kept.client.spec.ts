// @vitest-environment jsdom
/**
 * The Created list kept in the browser between page loads: one record per signed-in account, written once per burst
 * of changes, read back with only the cards it can draw, and ignored when it is unreadable or of another format.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Artifact, ArtifactId } from '@aeven/host-artifacts/types'
import { readKept, shortKey, writeKeptSoon, type Kept } from '../src/client/kept.ts'

/** The global the page reads the signed-in account from. */
const reader = globalThis as { __AVN_AEVEN_READER__?: { readonly userId: string } }

function artifact(name: string): Artifact {
  return { id: name as ArtifactId, sessionId: 's' as Artifact['sessionId'], path: `/a/${name}`, name, title: name, kind: 'page', createdAt: 1 }
}

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => {
  vi.useRealTimers()
  localStorage.clear()
  delete reader.__AVN_AEVEN_READER__
})

describe('the kept Created list', () => {
  it('reads nothing when nothing was kept', () => {
    expect(readKept()).toEqual({ pictures: new Map() })
  })

  it('writes a burst of changes once, after the delay, and reads it back', () => {
    const kept: Kept = { revision: 'r1', items: [artifact('vase.html')], pictures: new Map([['k', [1, '#fff']]]) }
    const setItem = vi.spyOn(Storage.prototype, 'setItem')
    writeKeptSoon(kept)
    kept.items = [artifact('vase.html'), artifact('tesla.html')]
    writeKeptSoon(kept)
    expect(setItem).not.toHaveBeenCalled()
    vi.advanceTimersByTime(500)
    expect(setItem).toHaveBeenCalledTimes(1)
    setItem.mockRestore()
    const read = readKept()
    expect(read.revision).toBe('r1')
    expect(read.items?.map(item => item.name)).toEqual(['vase.html', 'tesla.html'])
    expect(read.pictures).toEqual(new Map([['k', [1, '#fff']]]))
  })

  it('keeps one record per signed-in account', () => {
    reader.__AVN_AEVEN_READER__ = { userId: 'user-a' }
    writeKeptSoon({ revision: 'a', pictures: new Map() })
    vi.advanceTimersByTime(500)
    reader.__AVN_AEVEN_READER__ = { userId: 'user-b' }
    expect(readKept().revision).toBeUndefined()
    expect(localStorage.getItem('aeven.created.user-a')).toContain('"revision":"a"')
  })

  it('drops stored cards it cannot draw and picture outcomes of the wrong shape', () => {
    localStorage.setItem('aeven.created.local', JSON.stringify({
      format: 1,
      items: [artifact('ok.html'), { ...artifact('bad.bin'), kind: 'binary' }, { id: 'no-fields' }],
      pictures: { good: [0], bad: ['x'], ground: [2, '#000'] },
    }))
    const read = readKept()
    expect(read.items?.map(item => item.name)).toEqual(['ok.html'])
    expect(read.pictures).toEqual(new Map([['good', [0]], ['ground', [2, '#000']]]))
  })

  it('ignores a record of another format or one that does not parse', () => {
    localStorage.setItem('aeven.created.local', JSON.stringify({ format: 99, revision: 'r' }))
    expect(readKept()).toEqual({ pictures: new Map() })
    localStorage.setItem('aeven.created.local', '{cut short')
    expect(readKept()).toEqual({ pictures: new Map() })
  })
})

describe('shortKey', () => {
  it('gives a stable short key and different keys for different addresses', () => {
    expect(shortKey('/api/preview?a=1')).toBe(shortKey('/api/preview?a=1'))
    expect(shortKey('/api/preview?a=1')).not.toBe(shortKey('/api/preview?a=2'))
    expect(shortKey('x'.repeat(4000)).length).toBeLessThanOrEqual(11)
  })
})
