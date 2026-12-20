/** The shared answers to which change wins and which device is there. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { applyUpdate, Doc, encodeStateAsUpdate, type YMapEvent } from 'yjs'
import { accountNow, deviceGone, devicePresent, fieldTime, keepLaterFields, laterThan, stateServerTime, writeField } from '../src/index.ts'

const timeKey = (field: string): string => `${field}At`
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 }) })
afterEach(() => { vi.useRealTimers() })

describe('fields with their time', () => {
  /** Two devices with the same document; the second puts back what it wrote later. */
  const pair = (): { one: Doc; two: Doc } => {
    const [one, two] = [new Doc(), new Doc()]
    two.getMap<unknown>('fields').observe((event: YMapEvent<unknown>, transaction) => {
      if (!transaction.local) keepLaterFields(event, timeKey)
    })
    return { one, two }
  }

  it('keeps the later of two writes made apart, whichever device has the higher id', () => {
    for (const [first, second] of [[1, 2], [2, 1]] as const) {
      const { one, two } = pair()
      one.clientID = first
      two.clientID = second
      writeField(two.getMap('fields'), 'voice', 'later', timeKey, 200)
      writeField(one.getMap('fields'), 'voice', 'earlier', timeKey, 100)
      applyUpdate(two, encodeStateAsUpdate(one))
      applyUpdate(one, encodeStateAsUpdate(two))
      expect([one.getMap('fields').get('voice'), two.getMap('fields').get('voice')]).toEqual(['later', 'later'])
    }
  })

  it('takes a field an earlier build wrote without its time, and a removed field', () => {
    const { one, two } = pair()
    writeField(one.getMap('fields'), 'voice', 'warm', timeKey)
    applyUpdate(two, encodeStateAsUpdate(one))
    one.getMap('fields').set('voice', 'calm')
    applyUpdate(two, encodeStateAsUpdate(one))
    expect(two.getMap('fields').get('voice')).toBe('calm')
    one.getMap('fields').delete('voice')
    applyUpdate(two, encodeStateAsUpdate(one))
    expect(two.getMap('fields').has('voice')).toBe(false)
  })

  it('counts a write as later than the one it replaces, also when that device\'s clock was ahead', () => {
    const fields = new Doc().getMap<unknown>('fields')
    writeField(fields, 'voice', 'warm', timeKey, 5_000_000)
    writeField(fields, 'voice', 'calm', timeKey)
    expect(fieldTime(fields, 'voiceAt')).toBe(5_000_001)
  })
})

describe('the account\'s time', () => {
  afterEach(() => { stateServerTime(Date.now(), 0) })

  it('is the server\'s on a computer whose clock is off, and this computer\'s within the tolerance', () => {
    const times = [600_000, -600_000, 4_000, 0].map((ahead) => {
      stateServerTime(Date.now() - ahead, 5_000)
      return accountNow()
    })
    expect(times).toEqual([400_000, 1_600_000, 1_000_000, 1_000_000])
  })

  it('stamps a change and tells who is connected', () => {
    stateServerTime(400_000, 5_000)
    expect(laterThan(undefined)).toBe(400_000)
    expect([devicePresent({ seenAt: 399_900 }, 1_000), deviceGone({ seenAt: 399_900 }, 1_000)]).toEqual([true, false])
    const fields = new Doc().getMap<unknown>('fields')
    writeField(fields, 'voice', 'warm', timeKey)
    expect(fieldTime(fields, 'voiceAt')).toBe(400_000)
  })
})

describe('device presence', () => {
  it('tells a connected device, one that is gone, and one that says nothing', () => {
    const recent = Date.now() - 100
    const old = Date.now() - 10_000
    const answers = [
      undefined, {}, { seenAt: recent }, { seenAt: old }, { seenAt: recent, offline: true }, { alwaysOn: true },
      { seenAt: old, alwaysOn: true },
    ].map(entry => [devicePresent(entry, 1_000), deviceGone(entry, 1_000)])
    expect(answers).toEqual([
      [false, false], [false, false], [true, false], [false, true], [false, true], [false, false], [false, false],
    ])
  })
})
