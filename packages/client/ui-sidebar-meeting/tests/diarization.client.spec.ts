/** The Recorder's diarizer: the Host's when it has one, else the browser's, and the audio each one receives. */
import { expect, it, vi } from 'vitest'
import { createSnapshotStore } from '@aeven/client-store'
import type { DiarizationState, SpeakerSegment } from '@aeven/api-speech-to-text/types'
import type { BrowserDiarization } from '@aeven/speaker-diarization-web/client'
import type { RemoteResult } from '@aeven/typert-protocol'
import { sliceUtterance, utteranceSamples, type Utterance } from '../src/client/capture.ts'
import { meetingDiarizer, type HostDiarizer } from '../src/client/diarization.ts'

const STRETCHES: SpeakerSegment[] = [{ start: 0, end: 1 }]

/**
 * A WAV-framed utterance: a 44-byte header the readers skip, then the given PCM16 samples.
 * @param samples - the samples.
 * @returns the utterance, started at t = 1000 ms.
 */
function utterance(samples: readonly number[]): Utterance {
  const wav = new Uint8Array(44 + samples.length * 2)
  new Int16Array(wav.buffer, 44).set(samples)
  return { wav, startedAt: 1000 }
}

function host(phase: DiarizationState | null) {
  const state = createSnapshotStore<DiarizationState | null>(phase, { flush: 'sync' })
  const diarizer = {
    state,
    prepare: vi.fn(),
    diarize: vi.fn<HostDiarizer['diarize']>(async () => ({ ok: true, value: STRETCHES })),
  } satisfies HostDiarizer
  return { diarizer, state }
}

function browser(phase: DiarizationState | null) {
  const state = createSnapshotStore<DiarizationState | null>(phase, { flush: 'sync' })
  const diarizer = {
    state,
    start: vi.fn(),
    prepare: vi.fn(),
    diarize: vi.fn<BrowserDiarization['diarize']>(async () => STRETCHES),
  } satisfies BrowserDiarization
  return { diarizer, state }
}

it('uses the Host diarizer whenever the Host has one, even with a browser diarizer composed', async () => {
  const { diarizer: hosted } = host({ phase: 'ready' })
  const { diarizer: local } = browser({ phase: 'ready' })
  const diarizer = meetingDiarizer(hosted, () => local)
  diarizer.prepare()
  expect(diarizer.ready()).toBe(true)
  expect(await diarizer.diarize(utterance([1, 2]), new AbortController().signal)).toEqual(STRETCHES)
  expect(hosted.prepare).toHaveBeenCalledOnce()
  expect(hosted.diarize).toHaveBeenCalledOnce()
  expect(local.diarize).not.toHaveBeenCalled()
  expect(local.prepare).not.toHaveBeenCalled()
})

it('falls back to the browser diarizer on a Host without one, starting it when a pane observes the state', async () => {
  const { diarizer: hosted } = host({ phase: 'unavailable', reason: 'no runtime' })
  const { diarizer: local, state } = browser(null)
  const diarizer = meetingDiarizer(hosted, () => local)
  const seen = vi.fn()
  const stop = diarizer.state.subscribe(seen)
  expect(local.start).toHaveBeenCalledOnce()
  state.set({ phase: 'ready' })
  expect(seen).toHaveBeenCalled()
  expect(diarizer.state.getSnapshot()).toEqual({ phase: 'ready' })
  diarizer.prepare()
  expect(local.prepare).toHaveBeenCalledOnce()
  expect(await diarizer.diarize(utterance([16_384, -32_768]), new AbortController().signal)).toEqual(STRETCHES)
  expect(local.diarize.mock.calls[0]?.[0]).toEqual(Float32Array.from([0.5, -1]))
  expect(hosted.diarize).not.toHaveBeenCalled()
  stop()
})

it('starts the browser diarizer once the Host reports it has none after a pane subscribed', () => {
  const { diarizer: hosted, state: hostState } = host(null)
  const { diarizer: local } = browser(null)
  const diarizer = meetingDiarizer(hosted, () => local)
  const stop = diarizer.state.subscribe(vi.fn())
  expect(local.start).not.toHaveBeenCalled()
  hostState.set({ phase: 'unavailable', reason: 'no runtime' })
  hostState.set({ phase: 'unavailable', reason: 'still none' })
  expect(local.start).toHaveBeenCalledOnce()
  stop()
})

it('shows the Host\'s unavailable state when the page composes no browser diarizer', () => {
  const unavailable: DiarizationState = { phase: 'unavailable', reason: 'no runtime' }
  const diarizer = meetingDiarizer(host(unavailable).diarizer, () => undefined)
  expect(diarizer.state.getSnapshot()).toEqual(unavailable)
  expect(diarizer.ready()).toBe(false)
})

it('leaves an utterance unlabelled when the browser request fails', async () => {
  const { diarizer: local } = browser({ phase: 'ready' })
  local.diarize.mockRejectedValueOnce(new Error('GPU lost'))
  const diarizer = meetingDiarizer(host({ phase: 'unavailable', reason: 'none' }).diarizer, () => local)
  expect(await diarizer.diarize(utterance([1]), new AbortController().signal)).toBeUndefined()
})

it('leaves an utterance unlabelled when the Host request fails', async () => {
  const { diarizer: hosted } = host({ phase: 'ready' })
  hosted.diarize.mockResolvedValueOnce({ ok: false, error: { code: 'x', message: 'x' } } as unknown as RemoteResult<SpeakerSegment[]>)
  expect(await meetingDiarizer(hosted, () => undefined).diarize(utterance([1]), new AbortController().signal)).toBeUndefined()
})

it('slices one voice\'s part out of an utterance, shifting its start time', () => {
  const samples = Array.from({ length: 32_000 }, (_, i) => i % 1000)
  const piece = sliceUtterance(utterance(samples), 0.5, 1.25)
  expect(piece.startedAt).toBe(1500)
  expect(Array.from(utteranceSamples(piece)).map(sample => Math.round(sample * 32_768))).toEqual(samples.slice(8000, 20_000))
})

it('clamps a slice to the utterance', () => {
  const piece = sliceUtterance(utterance([1, 2, 3, 4]), -1, 9)
  expect(Array.from(utteranceSamples(piece)).map(sample => sample * 32_768)).toEqual([1, 2, 3, 4])
  expect(piece.startedAt).toBe(1000)
  expect(utteranceSamples(sliceUtterance(utterance([1, 2]), 3, 2))).toHaveLength(0)
})
