/** `tileStretches`: the stretches a recording is reported as, on the Host's worker thread and in the browser. */
import { runInNewContext } from 'node:vm'
import { expect, it } from 'vitest'
import { tileStretches, type RawStretch } from '../src/stretches.ts'
import { WORKER_SOURCE } from '../src/worker-source.ts'

it('tiles the recording, splitting each gap halfway between two voices', () => {
  expect(tileStretches([{ start: 1, end: 3, speaker: 0 }, { start: 5, end: 9, speaker: 1 }], 10, 0.5)).toEqual([
    { start: 0, end: 4, speaker: 0 },
    { start: 4, end: 10, speaker: 1 },
  ])
})

it('merges adjacent segments of one voice and sorts segments given out of order', () => {
  expect(tileStretches([{ start: 4, end: 6, speaker: 0 }, { start: 1, end: 3, speaker: 0 }], 8, 0.5)).toEqual([
    { start: 0, end: 8, speaker: 0 },
  ])
})

it('folds a stretch too short to embed into its longer neighbour, then merges that voice again', () => {
  const segments: RawStretch[] = [
    { start: 0, end: 4, speaker: 0 },
    { start: 4, end: 4.2, speaker: 1 },
    { start: 4.2, end: 5, speaker: 0 },
    { start: 5, end: 6, speaker: 2 },
  ]
  expect(tileStretches(segments, 6, 0.5)).toEqual([
    { start: 0, end: 5, speaker: 0 },
    { start: 5, end: 6, speaker: 2 },
  ])
})

it('clamps segments to the recording and drops the ones outside it', () => {
  expect(tileStretches([{ start: -1, end: 2, speaker: 1 }, { start: 12, end: 14, speaker: 0 }], 10, 0.5)).toEqual([
    { start: 0, end: 10, speaker: 1 },
  ])
})

it('reports a recording with no voiced segment as one stretch', () => {
  expect(tileStretches([], 3, 0.5)).toEqual([{ start: 0, end: 3, speaker: 0 }])
})

it('keeps a lone short stretch, which has no neighbour to fold into', () => {
  expect(tileStretches([{ start: 0, end: 0.2, speaker: 3 }], 0.2, 0.5)).toEqual([{ start: 0, end: 0.2, speaker: 3 }])
})

it('runs from its source text alone, as the Host worker thread embeds it', () => {
  expect(WORKER_SOURCE).toContain(tileStretches.toString())
  // A fresh global scope: the source must name nothing outside its own body.
  const embedded = runInNewContext(`(${tileStretches.toString()})`) as typeof tileStretches
  const segments: RawStretch[] = [{ start: 1, end: 3, speaker: 0 }, { start: 5, end: 9, speaker: 1 }]
  expect(embedded(segments, 10, 0.5)).toEqual(tileStretches(segments, 10, 0.5))
})
