/**
 * Rebuilding an attachment from a stream with chunks from interrupted publishes tries one chunk order at a time and
 * makes the next only when the last did not match, so a large stream costs no more than the orders it tries.
 */
import { expect, it } from 'vitest'
import { attachmentCandidates, type SpooledChunk } from '../src/mirror.ts'

it('makes the next order only when the caller asks for it', () => {
  const expected = 1024
  // An interrupted publish's first half, then the retry's whole run.
  let reads = 0
  const chunks: SpooledChunk[] = Array.from({ length: expected + expected / 2 }, (_, index) => ({
    get offset() {
      reads++
      return index * 512
    },
    bytes: 512,
    digest: `d${String(index % expected)}`,
  }))
  const made: number[] = []
  const iterator = attachmentCandidates(chunks, expected)[Symbol.iterator]()
  for (let tried = 0; tried < 3; tried++) {
    const next = iterator.next()
    if (next.done === true) break
    made.push(next.value.length)
  }
  // The plain sequence, the first run, then the last run: three orders, not every run the stream holds.
  expect(made).toEqual([chunks.length, expected, expected])
  // Telling the three apart read a few chunks, not every chunk of every run.
  expect(reads).toBeLessThan(100)
  const rest = [...attachmentCandidates(chunks, expected)]
  expect(rest.length).toBe(expected / 2 + 2)
})
