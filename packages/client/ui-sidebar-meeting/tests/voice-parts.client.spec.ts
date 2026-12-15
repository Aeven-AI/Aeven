/** `voiceParts`: the parts a recognizer without timed sentences transcribes one voice at a time. */
import { expect, it } from 'vitest'
import { voiceParts } from '../src/client/recorder.ts'

it('joins consecutive stretches of one voice and keeps the embedding of the longer one', () => {
  expect(voiceParts([
    { start: 0, end: 1, voice: 0, embedding: [1] },
    { start: 1, end: 4, voice: 0, embedding: [2] },
    { start: 4, end: 5, voice: 1, embedding: [3] },
    { start: 5, end: 6, voice: 0, embedding: undefined },
  ])).toEqual([
    { start: 0, end: 4, voice: 0, embedding: [2] },
    { start: 4, end: 5, voice: 1, embedding: [3] },
    { start: 5, end: 6, voice: 0, embedding: undefined },
  ])
})

it('keeps the shorter stretch\'s embedding when the longer one has none', () => {
  expect(voiceParts([
    { start: 0, end: 1, voice: 2, embedding: [1] },
    { start: 1, end: 3, voice: 2, embedding: undefined },
  ])).toEqual([{ start: 0, end: 3, voice: 2, embedding: [1] }])
})

it('returns one part for an utterance of a single voice', () => {
  expect(voiceParts([{ start: 0, end: 2, voice: undefined, embedding: undefined }])).toHaveLength(1)
})
