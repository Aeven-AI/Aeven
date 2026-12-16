/**
 * The browser diarizer's runtime-independent engine: what the Host's sherpa-onnx worker thread
 * computes, over any ONNX runtime that can run the two pinned models.
 */
import { tileStretches } from '@aeven/speaker-diarization/stretches'
import type { SpeakerSegment } from '@aeven/speaker-diarization/types'
import { fbank, frameCount, SAMPLE_RATE } from './fbank.ts'
import { diarize, type DiarizationModels, type PyannoteOptions } from './pyannote.ts'

export { fbank, MEL_BINS, SAMPLE_RATE, type Features } from './fbank.ts'
export { cluster, decodePowerset, SEGMENTATION, windowShift, type DiarizationModels, type PyannoteOptions } from './pyannote.ts'

/** Engine settings: the pipeline's plus the shortest stretch embedded on its own. */
export interface EngineOptions extends PyannoteOptions {
  /** Shortest stretch kept on its own, in seconds; shorter ones join a neighbour. */
  readonly minEmbeddingSeconds: number
}

/**
 * Split a recording into stretches of one voice each and embed every stretch.
 * @param samples - 16 kHz mono audio in [-1, 1].
 * @param models - the segmentation and embedding models.
 * @param options - engine settings.
 * @param signal - aborts between model runs.
 * @returns stretches tiling the recording; each carries a unit-length embedding unless it is too
 *   short for one frame of features.
 */
export async function segmentSpeakers(
  samples: Float32Array, models: DiarizationModels, options: EngineOptions, signal?: AbortSignal,
): Promise<SpeakerSegment[]> {
  const total = samples.length / SAMPLE_RATE
  const stretches = tileStretches(await diarize(samples, models, options, signal), total, options.minEmbeddingSeconds)
  const segments: SpeakerSegment[] = []
  for (const stretch of stretches) {
    signal?.throwIfAborted()
    const part = samples.subarray(Math.floor(stretch.start * SAMPLE_RATE), Math.ceil(stretch.end * SAMPLE_RATE))
    if (frameCount(part.length) === 0) {
      segments.push({ start: stretch.start, end: stretch.end })
      continue
    }
    const raw = await models.embed(fbank(part))
    let norm = 0
    for (const value of raw) norm += value * value
    norm = Math.sqrt(norm) || 1
    segments.push({ start: stretch.start, end: stretch.end, embedding: Array.from(raw, value => value / norm) })
  }
  return segments
}
