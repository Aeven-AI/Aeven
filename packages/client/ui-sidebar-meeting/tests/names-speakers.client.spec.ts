import { describe, expect, it } from 'vitest'
import { namesSpeakers } from '../src/client/format.ts'

describe('namesSpeakers', () => {
  it('names no one when only the person recording speaks, as with a phone microphone', () => {
    expect(namesSpeakers([{ speaker: 'me' }, { speaker: 'me' }])).toBe(false)
    expect(namesSpeakers([])).toBe(false)
  })

  it('names every speaker once another voice is in the transcript', () => {
    expect(namesSpeakers([{ speaker: 'me' }, { speaker: 'them' }])).toBe(true)
  })
})
