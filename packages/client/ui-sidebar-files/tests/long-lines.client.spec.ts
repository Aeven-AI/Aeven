/**
 * A file with lines too long to draw shows whole: each long line splits into pieces, every character stays, and the
 * line numbers name each file line once, on its first piece.
 */
import { describe, expect, it } from 'vitest'
import { splitLongLines } from '../src/client/long-lines.ts'

describe('splitLongLines', () => {
  it('splits a long line into pieces and keeps every character', () => {
    const split = splitLongLines('short\nabcdefghijk\nend', 5)
    expect(split.text).toBe('short\nabcde\nfghij\nk\nend')
    expect(split.text.replaceAll('\n', '')).toBe('shortabcdefghijkend')
  })

  it('numbers each file line on its first piece only', () => {
    const split = splitLongLines('short\nabcdefghijk\nend', 5)
    expect([1, 2, 3, 4, 5].map(split.numberOf)).toEqual(['1', '2', '', '', '3'])
  })

  it('keeps empty lines and a trailing line break', () => {
    const split = splitLongLines('a\n\nb\n', 4)
    expect(split.text).toBe('a\n\nb\n')
    expect([1, 2, 3, 4].map(split.numberOf)).toEqual(['1', '2', '3', '4'])
  })

  it('never splits a character made of two halves', () => {
    const split = splitLongLines('ab😀cd', 3)
    expect(split.text.split('\n')).toEqual(['ab', '😀c', 'd'])
  })
})
