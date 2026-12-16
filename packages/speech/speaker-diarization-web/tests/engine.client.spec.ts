import { describe, expect, it } from 'vitest'
import {
  cluster, decodePowerset, fbank, MEL_BINS, SAMPLE_RATE, SEGMENTATION, segmentSpeakers, windowShift,
  type DiarizationModels, type EngineOptions,
} from '../src/engine/index.ts'

const OPTIONS: EngineOptions = {
  windowShiftRatio: 0.1, clusteringThreshold: 0.3, minDurationOn: 0.3, minDurationOff: 0.5, minEmbeddingSeconds: 0.6, segmentationBatch: 4,
}

/** Frames the pinned segmentation model emits per 10 s window. */
const FRAMES = 589

/** Powerset scores whose winning class per frame is `classOf(frame)`. */
function scores(classOf: (frame: number) => number): Float32Array {
  const values = new Float32Array(FRAMES * 7).fill(-5)
  for (let f = 0; f < FRAMES; f++) values[f * 7 + classOf(f)] = 0
  return values
}

/** A sine tone of `seconds` at `hz`. */
function tone(seconds: number, hz: number, amplitude = 0.5): Float32Array {
  const length = Math.round(seconds * SAMPLE_RATE)
  return Float32Array.from({ length }, (_, i) => amplitude * Math.sin((2 * Math.PI * hz * i) / SAMPLE_RATE))
}

describe('fbank', () => {
  it('emits one 80-bin frame per 10 ms, rounding half a shift up, and none below it', () => {
    expect(fbank(new Float32Array(16_000)).frames).toBe(100)
    expect(fbank(new Float32Array(16_000 + 79)).frames).toBe(100)
    expect(fbank(new Float32Array(16_000 + 80)).frames).toBe(101)
    expect(fbank(new Float32Array(79)).frames).toBe(0)
    expect(fbank(new Float32Array(80)).values).toHaveLength(MEL_BINS)
  })

  it('floors silence at the log of single-precision epsilon', () => {
    const { values } = fbank(new Float32Array(1600))
    for (const value of values) expect(value).toBeCloseTo(Math.log(1.1920928955078125e-7), 5)
  })

  it('puts a tone\'s energy in the mel bin of its frequency, higher tones in higher bins', () => {
    const peak = (hz: number): number => {
      const { values } = fbank(tone(0.5, hz))
      const row = Array.from(values.subarray(20 * MEL_BINS, 21 * MEL_BINS))
      return row.indexOf(Math.max(...row))
    }
    expect(peak(300)).toBeLessThan(peak(1000))
    expect(peak(1000)).toBeLessThan(peak(4000))
    expect(peak(4000)).toBeLessThan(peak(7000))
  })

  it('reflects samples at both edges instead of padding with zeros', () => {
    const { values } = fbank(tone(0.1, 1000))
    const first = Array.from(values.subarray(0, MEL_BINS))
    const middle = Array.from(values.subarray(5 * MEL_BINS, 6 * MEL_BINS))
    expect(Math.max(...first)).toBeGreaterThan(Math.max(...middle) - 3)
  })
})

describe('decodePowerset', () => {
  it('maps each frame\'s best class to its speakers, the first class on a tie', () => {
    const values = new Float32Array(7 * 7).fill(-1)
    for (let f = 0; f < 7; f++) values[f * 7 + f] = 0
    values[0] = 0 // frame 0: classes 0 and … tie at 0 → class 0
    const { labels } = decodePowerset(7, values)
    expect(Array.from(labels)).toEqual([
      0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 1, 1, 0, 1, 0, 1, 0, 1, 1,
    ])
  })
})

describe('cluster', () => {
  const at = (...values: number[]): Float32Array => Float32Array.from(values)

  it('labels nothing for no rows and one cluster for one row', () => {
    expect(cluster([], 0.3)).toEqual([])
    expect(cluster([at(1, 0)], 0.3)).toEqual([0])
  })

  it('joins rows closer than the threshold by cosine distance, ignoring length', () => {
    expect(cluster([at(1, 0), at(10, 1), at(0, 1), at(0.1, 5)], 0.3)).toEqual([0, 0, 1, 1])
  })

  it('stops before a merge at the threshold, numbering clusters by first member', () => {
    const halfway = at(Math.SQRT1_2, Math.SQRT1_2) // distance 1 - cos(45°) ≈ 0.293 to each axis
    expect(cluster([at(0, 1), at(1, 0), halfway], 0.29)).toEqual([0, 1, 2])
    expect(cluster([at(0, 1), at(1, 0), halfway], 0.3).sort()).toEqual([0, 0, 1].sort())
  })

  it('uses complete linkage: a chain of near neighbours whose ends are far apart stays split', () => {
    const angle = (degrees: number): Float32Array => at(Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180))
    // Neighbours 30° apart (distance 0.134); the ends 90° apart (distance 1).
    const labels = cluster([angle(0), angle(30), angle(60), angle(90)], 0.3)
    expect(new Set(labels).size).toBeGreaterThan(1)
  })
})

describe('windowShift', () => {
  it('clamps the shift to between one sample and one window', () => {
    expect(windowShift(0.1)).toBe(16_000)
    expect(windowShift(0)).toBe(1)
    expect(windowShift(Number.NaN)).toBe(1)
    expect(windowShift(2)).toBe(SEGMENTATION.windowSize)
  })
})

describe('segmentSpeakers', () => {
  /** Models whose segmentation answers `classOf` for every window and whose embedding is `embed`. */
  function models(
    classOf: (window: number, frame: number) => number, embed: (features: Float32Array) => number[],
  ): DiarizationModels & { windows: number } {
    const state = { windows: 0 }
    return {
      get windows() { return state.windows },
      segment: async windows => windows.map(() => {
        const index = state.windows++
        return { frames: FRAMES, scores: scores(frame => classOf(index, frame)) }
      }),
      embed: async features => Float32Array.from(embed(features.values)),
    }
  }

  it('returns one unit-length embedded stretch for a short recording with one voice', async () => {
    const fake = models(() => 1, () => [3, 4])
    const segments = await segmentSpeakers(tone(4, 300), fake, OPTIONS)
    expect(fake.windows).toBe(1)
    expect(segments).toEqual([{ start: 0, end: 4, embedding: [0.6, 0.8] }])
  })

  it('tiles silence as one stretch so every recording reports at least one', async () => {
    const segments = await segmentSpeakers(new Float32Array(SAMPLE_RATE * 2), models(() => 0, () => [1, 0]), OPTIONS)
    expect(segments).toEqual([{ start: 0, end: 2, embedding: [1, 0] }])
  })

  it('splits a recording where the local speaker changes and keeps both voices apart', async () => {
    // One 8 s window: speaker 0 for the first half, speaker 1 for the second; each embeds to its own axis.
    const half = Math.floor(FRAMES / 2)
    const fake = models((_, frame) => (frame < half ? 1 : 2), values => (values.length > 0 ? [1, 0] : [0, 1]))
    const segments = await segmentSpeakers(tone(8, 300), fake, OPTIONS)
    expect(segments).toHaveLength(2)
    expect(segments[0]?.start).toBe(0)
    expect(segments[1]?.end).toBe(8)
    expect(segments[0]?.end).toBe(segments[1]?.start)
    expect(segments[0]?.end).toBeGreaterThan(4.5)
    expect(segments[0]?.end).toBeLessThan(5.5)
  })

  it('clusters local speakers across windows into one voice when their embeddings agree', async () => {
    // 20 s: eleven 10 s windows. The window's local speaker index alternates, but every
    // embedding points the same way, so clustering joins them into one voice.
    const fake = models(window => (window % 2 === 0 ? 1 : 2), () => [0, 1])
    const segments = await segmentSpeakers(tone(20, 300), fake, OPTIONS)
    expect(fake.windows).toBe(11)
    expect(segments).toEqual([{ start: 0, end: 20, embedding: [0, 1] }])
  })

  it('separates two voices across windows when their embeddings differ', async () => {
    // Windows before 10 s hear local speaker 0, later windows speaker 1; embeddings follow the
    // recording time of the audio they are given, so the voices change at 10 s.
    let calls = 0
    const fake: DiarizationModels = {
      segment: async windows => windows.map(() => {
        const index = calls++
        return { frames: FRAMES, scores: scores(frame => (index * 16_000 + frame * 270 < 160_000 ? 1 : 2)) }
      }),
      embed: async features => Float32Array.from(features.values[0] !== undefined && features.values[0] > -1 ? [1, 0] : [0, 1]),
    }
    const audio = new Float32Array(SAMPLE_RATE * 20)
    audio.set(tone(10, 300), 0)
    const segments = await segmentSpeakers(audio, fake, OPTIONS)
    expect(segments.length).toBeGreaterThanOrEqual(2)
    expect(segments[0]?.embedding).toEqual([1, 0])
    expect(segments.at(-1)?.embedding).toEqual([0, 1])
  })

  it('stops between model runs once the signal aborts', async () => {
    const controller = new AbortController()
    const fake: DiarizationModels = {
      segment: async (windows) => { controller.abort(new Error('stopped')); return windows.map(() => ({ frames: FRAMES, scores: scores(() => 1) })) },
      embed: async () => Float32Array.from([1, 0]),
    }
    await expect(segmentSpeakers(tone(30, 300), fake, OPTIONS, controller.signal)).rejects.toThrow('stopped')
  })

  it('leaves a stretch shorter than one feature frame without an embedding', async () => {
    const segments = await segmentSpeakers(new Float32Array(40), models(() => 1, () => [1, 0]), OPTIONS)
    expect(segments).toEqual([{ start: 0, end: 40 / SAMPLE_RATE }])
  })

  it('drops embeddings that come back NaN and clusters the rest', async () => {
    let embedded = 0
    const fake: DiarizationModels = {
      segment: async windows => windows.map(() => ({ frames: FRAMES, scores: scores(() => 1) })),
      embed: async () => Float32Array.from(embedded++ === 0 ? [Number.NaN, 0] : [0, 1]),
    }
    const segments = await segmentSpeakers(tone(20, 300), fake, OPTIONS)
    expect(segments).toEqual([{ start: 0, end: 20, embedding: [0, 1] }])
  })
})
