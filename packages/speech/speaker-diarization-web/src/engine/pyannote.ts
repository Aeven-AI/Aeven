/**
 * The pyannote speaker diarization pipeline as sherpa-onnx 1.13.8 runs it
 * (`OfflineSpeakerDiarizationPyannoteImpl::Process`), over any ONNX runtime: the recording is cut
 * into overlapping segmentation windows, each window's powerset output decodes to at most three
 * local speakers per frame, every (window, local speaker) pair is embedded from its frames without
 * overlapped speech, the embeddings are clustered with complete linkage, and the clustered labels
 * are aggregated back into voiced segments per speaker.
 */
import type { RawStretch } from '@aeven/speaker-diarization/stretches'
import { fbank, frameCount, SAMPLE_RATE, type Features } from './fbank.ts'

/** Architecture facts of the pinned pyannote segmentation 3.0 export, from its ONNX metadata. */
export const SEGMENTATION = {
  /** Samples per segmentation window (10 s). */
  windowSize: 160_000,
  /** Samples one output frame sees. */
  receptiveFieldSize: 991,
  /** Samples between consecutive output frames. */
  receptiveFieldShift: 270,
  /** Local speakers per window. */
  speakers: 3,
} as const

/** Powerset classes: no speaker, each single speaker, each pair (pyannote's `Powerset(3, 2)`). */
const POWERSET: readonly (readonly number[])[] = [[], [0], [1], [2], [0, 1], [0, 2], [1, 2]]

/** The two models the pipeline runs. */
export interface DiarizationModels {
  /**
   * Run segmentation on a batch of windows; each window is independent of the others in the batch.
   * @param windows - each `SEGMENTATION.windowSize` samples.
   * @returns per window, in order: row-major `frames × 7` powerset scores and the frame count.
   */
  segment(windows: readonly Float32Array[]): Promise<readonly { readonly frames: number; readonly scores: Float32Array }[]>
  /**
   * Embed one stretch of features.
   * @param features - log-mel frames from {@link fbank}.
   * @returns the raw (not normalized) voice embedding.
   */
  embed(features: Features): Promise<Float32Array>
}

/** Pipeline settings, matching sherpa-onnx's `OfflineSpeakerDiarizationConfig` fields. */
export interface PyannoteOptions {
  /** Window shift as a fraction of the 10 s window (sherpa-onnx `window_shift_ratio`). */
  readonly windowShiftRatio: number
  /** Cosine distance below which two embeddings join one cluster. */
  readonly clusteringThreshold: number
  /** Shortest voiced segment kept, in seconds. */
  readonly minDurationOn: number
  /** Gaps up to this many seconds between segments of one speaker are closed. */
  readonly minDurationOff: number
  /** Most segmentation windows handed to the model in one run. */
  readonly segmentationBatch: number
}

/** A window's local speaker activity: `labels[frame * speakers + speaker]` is 0 or 1. */
interface Labels {
  readonly frames: number
  readonly speakers: number
  readonly labels: Uint8Array
}

/**
 * Samples between window starts for a shift ratio, clamped to `[1, windowSize]` as sherpa-onnx does.
 * @param ratio - the window shift ratio.
 * @returns the shift in samples.
 */
export function windowShift(ratio: number): number {
  const shift = ratio * SEGMENTATION.windowSize
  if (Number.isNaN(shift) || shift < 1) return 1
  return Math.min(SEGMENTATION.windowSize, Math.trunc(shift))
}

/**
 * Decode one window's powerset scores into per-speaker activity: each frame takes the speakers of
 * its highest-scoring class (the first on a tie).
 * @param frames - frame count.
 * @param scores - row-major `frames × 7` scores.
 * @returns the local speaker labels.
 */
export function decodePowerset(frames: number, scores: Float32Array): Labels {
  const speakers = SEGMENTATION.speakers
  const labels = new Uint8Array(frames * speakers)
  for (let f = 0; f < frames; f++) {
    let best = 0
    const row = f * POWERSET.length
    for (let c = 1; c < POWERSET.length; c++) if ((scores[row + c] ?? 0) > (scores[row + best] ?? 0)) best = c
    for (const speaker of POWERSET[best] ?? []) labels[f * speakers + speaker] = 1
  }
  return { frames, speakers, labels }
}

/**
 * Complete-linkage agglomerative clustering on cosine distance, stopped before the first merge at
 * or above `threshold` (sherpa-onnx `FastClustering` with hclust-cpp `cutree_cdist`). Labels are
 * numbered in order of each cluster's first member.
 * @param embeddings - one embedding per row.
 * @param threshold - the distance cut.
 * @returns a cluster label per row.
 */
export function cluster(embeddings: readonly Float32Array[], threshold: number): number[] {
  const n = embeddings.length
  if (n <= 1) return n === 1 ? [0] : []
  const unit = embeddings.map((row) => {
    let norm = 0
    for (const value of row) norm += value * value
    norm = Math.sqrt(norm) || 1
    return Float64Array.from(row, value => value / norm)
  })
  const distance = Array.from({ length: n }, (_, i) => Float64Array.from({ length: n }, (_, j) => {
    let dot = 0
    const a = unit[i]
    const b = unit[j]
    if (a === undefined || b === undefined) return 0
    for (let k = 0; k < a.length; k++) dot += (a[k] ?? 0) * (b[k] ?? 0)
    return Math.max(0, 1 - dot)
  }))
  const members: (number[] | undefined)[] = Array.from({ length: n }, (_, i) => [i])
  const linkage = (a: readonly number[], b: readonly number[]): number => {
    let worst = 0
    for (const i of a) for (const j of b) worst = Math.max(worst, distance[i]?.[j] ?? 0)
    return worst
  }
  for (;;) {
    let best: { a: number; b: number; d: number } | undefined
    for (let a = 0; a < n; a++) {
      const left = members[a]
      if (left === undefined) continue
      for (let b = a + 1; b < n; b++) {
        const right = members[b]
        if (right === undefined) continue
        const d = linkage(left, right)
        if (best === undefined || d < best.d) best = { a, b, d }
      }
    }
    if (best === undefined || best.d >= threshold) break
    members[best.a] = [...members[best.a] ?? [], ...members[best.b] ?? []]
    members[best.b] = undefined
  }
  const labels = new Array<number>(n).fill(-1)
  let next = 0
  for (let i = 0; i < n; i++) {
    if ((labels[i] ?? -1) >= 0) continue
    const group = members.find(m => m?.includes(i) === true) ?? [i]
    for (const j of group) labels[j] = next
    next++
  }
  return labels
}

/**
 * First frame of window `index` on the recording's frame grid.
 * @param index - window index.
 * @param shift - window shift in samples.
 * @returns the frame offset.
 */
function frameOffset(index: number, shift: number): number {
  return Math.trunc(Math.fround(Math.fround(index * shift) / SEGMENTATION.receptiveFieldShift) + 0.5)
}

/**
 * Segment a recording into voiced segments per speaker.
 * @param samples - 16 kHz mono audio in [-1, 1].
 * @param models - the segmentation and embedding models.
 * @param options - pipeline settings.
 * @param signal - aborts between model runs.
 * @returns voiced segments; speaker indices are local to this recording.
 */
export async function diarize(
  samples: Float32Array, models: DiarizationModels, options: PyannoteOptions, signal?: AbortSignal,
): Promise<RawStretch[]> {
  const n = samples.length
  const size = SEGMENTATION.windowSize
  const shift = windowShift(options.windowShiftRatio)
  if (n <= 0) return []
  const hasLastChunk = (n - size) % shift > 0
  const starts: number[] = []
  if (n <= size) starts.push(0)
  else {
    const chunks = Math.floor((n - size) / shift) + 1
    for (let i = 0; i < chunks; i++) starts.push(i * shift)
    if (hasLastChunk) starts.push(chunks * shift)
  }
  const windows: Labels[] = []
  const batch = Math.max(1, Math.trunc(options.segmentationBatch))
  for (let from = 0; from < starts.length; from += batch) {
    signal?.throwIfAborted()
    const inputs = starts.slice(from, from + batch).map((start) => {
      const window = new Float32Array(size)
      window.set(samples.subarray(start, Math.min(n, start + size)))
      return window
    })
    for (const output of await models.segment(inputs)) windows.push(decodePowerset(output.frames, output.scores))
  }
  const first = windows[0]
  if (first === undefined) return []
  if (windows.length === 1) {
    const frames = hasLastChunk ? Math.min(Math.floor(n / SEGMENTATION.receptiveFieldShift), first.frames) : first.frames
    return result({ frames, speakers: first.speakers, labels: first.labels.subarray(0, frames * first.speakers) }, options)
  }
  const speakersPerFrame = countSpeakers(windows, shift)
  if (Math.max(...speakersPerFrame) === 0) return []
  const pairs = chunkSpeakerSamples(windows, shift)
  const embeddings: Float32Array[] = []
  const kept: { chunk: number; speaker: number; ranges: [number, number][] }[] = []
  for (const pair of pairs) {
    signal?.throwIfAborted()
    const parts = pair.ranges.map(([start, end]) => samples.subarray(start, Math.min(end, n))).filter(part => part.length > 0)
    const joined = new Float32Array(parts.reduce((total, part) => total + part.length, 0))
    let at = 0
    for (const part of parts) { joined.set(part, at); at += part.length }
    if (frameCount(joined.length) === 0) continue
    const embedding = await models.embed(fbank(joined))
    if (embedding.some(Number.isNaN)) continue
    embeddings.push(embedding)
    kept.push(pair)
  }
  const clusters = cluster(embeddings, options.clusteringThreshold)
  if (clusters.length === 0) return []
  const clusterCount = Math.max(...clusters) + 1
  const toCluster = new Map<string, number>()
  kept.forEach((pair, index) => { toCluster.set(`${String(pair.chunk)}:${String(pair.speaker)}`, clusters[index] ?? 0) })
  // Aggregate the clustered windows onto the recording's frame grid.
  const gridFrames = Math.floor((size + (windows.length - 1) * shift) / SEGMENTATION.receptiveFieldShift) + 1
  const count = new Int32Array(gridFrames * clusterCount)
  windows.forEach((window, chunk) => {
    const start = frameOffset(chunk, shift)
    for (let speaker = 0; speaker < window.speakers; speaker++) {
      const target = toCluster.get(`${String(chunk)}:${String(speaker)}`)
      if (target === undefined) continue
      for (let f = 0; f < window.frames && start + f < gridFrames; f++) {
        const cell = (start + f) * clusterCount + target
        if (window.labels[f * window.speakers + speaker] === 1) count[cell] = (count[cell] ?? 0) + 1
      }
    }
  })
  const rows = hasLastChunk ? Math.min(Math.floor(n / SEGMENTATION.receptiveFieldShift), gridFrames - 1) + 1 : gridFrames
  const final = new Uint8Array(rows * clusterCount)
  const order = Array.from({ length: clusterCount }, (_, c) => c)
  for (let f = 0; f < rows; f++) {
    const k = Math.min(clusterCount, speakersPerFrame[f] ?? 0)
    if (k === 0) continue
    const ranked = [...order].sort((a, b) => (count[f * clusterCount + b] ?? 0) - (count[f * clusterCount + a] ?? 0) || a - b)
    for (const c of ranked.slice(0, k)) final[f * clusterCount + c] = 1
  }
  return result({ frames: rows, speakers: clusterCount, labels: final }, options)
}

/**
 * Speakers active per frame of the recording's grid: each frame's average local speaker count
 * across the windows covering it, rounded.
 * @param windows - every window's labels.
 * @param shift - window shift in samples.
 * @returns the count per grid frame.
 */
function countSpeakers(windows: readonly Labels[], shift: number): number[] {
  const gridFrames = Math.floor((SEGMENTATION.windowSize + (windows.length - 1) * shift) / SEGMENTATION.receptiveFieldShift) + 1
  const count = new Float64Array(gridFrames)
  const weight = new Float64Array(gridFrames)
  windows.forEach((window, chunk) => {
    const start = frameOffset(chunk, shift)
    for (let f = 0; f < window.frames && start + f < gridFrames; f++) {
      let active = 0
      for (let s = 0; s < window.speakers; s++) active += window.labels[f * window.speakers + s] ?? 0
      count[start + f] = (count[start + f] ?? 0) + active
      weight[start + f] = (weight[start + f] ?? 0) + 1
    }
  })
  // Single precision as sherpa-onnx computes it: the 1e-12 guard vanishes beside a weight of 1 or
  // more, so a frame half-covered by two windows rounds 0.5 up to one speaker.
  return Array.from(count, (value, f) =>
    Math.trunc(Math.fround(Math.fround(value / Math.fround((weight[f] ?? 0) + Math.fround(1e-12))) + 0.5)))
}

/**
 * For every local speaker active at least ten frames in a window, the sample ranges where it speaks
 * alone.
 * @param windows - every window's labels.
 * @param shift - window shift in samples.
 * @returns (window, speaker, ranges) in window then speaker order.
 */
function chunkSpeakerSamples(windows: readonly Labels[], shift: number): { chunk: number; speaker: number; ranges: [number, number][] }[] {
  const size = SEGMENTATION.windowSize
  const pairs: { chunk: number; speaker: number; ranges: [number, number][] }[] = []
  windows.forEach((window, chunk) => {
    const { frames, speakers, labels } = window
    const offset = chunk * shift
    const alone = (f: number, s: number): boolean => {
      let active = 0
      for (let k = 0; k < speakers; k++) active += labels[f * speakers + k] ?? 0
      return active < 2 && labels[f * speakers + s] === 1
    }
    const at = (frame: number): number => Math.trunc(Math.fround(Math.fround(Math.fround(frame / frames) * size) + offset))
    for (let speaker = 0; speaker < speakers; speaker++) {
      let total = 0
      for (let f = 0; f < frames; f++) if (alone(f, speaker)) total++
      if (total < 10) continue
      const ranges: [number, number][] = []
      let start = -1
      for (let f = 0; f < frames; f++) {
        if (alone(f, speaker)) { if (start === -1) start = f }
        else if (start !== -1) { ranges.push([at(start), at(f)]); start = -1 }
      }
      if (start !== -1) ranges.push([at(start), at(frames - 1)])
      pairs.push({ chunk, speaker, ranges })
    }
  })
  return pairs
}

/**
 * Turn frame labels into time segments per speaker, close gaps up to `minDurationOff`, and drop
 * segments not longer than `minDurationOn`.
 * @param labels - final per-frame speaker labels.
 * @param options - pipeline settings.
 * @returns the segments, speaker by speaker.
 */
function result(labels: Labels, options: PyannoteOptions): RawStretch[] {
  const scale = SEGMENTATION.receptiveFieldShift / SAMPLE_RATE
  const offset = (0.5 * SEGMENTATION.receptiveFieldSize) / SAMPLE_RATE
  const segments: RawStretch[] = []
  for (let speaker = 0; speaker < labels.speakers; speaker++) {
    const own: RawStretch[] = []
    const active = (f: number): boolean => labels.labels[f * labels.speakers + speaker] === 1
    let on = labels.frames > 0 && active(0)
    let start = on ? 0 : -1
    for (let f = 1; f < labels.frames; f++) {
      if (on && !active(f)) {
        own.push({ start: start * scale + offset, end: f * scale + offset, speaker })
        on = false
      } else if (!on && active(f)) {
        on = true
        start = f
      }
    }
    if (on) own.push({ start: start * scale + offset, end: (labels.frames - 1) * scale + offset, speaker })
    for (let i = 0; i < own.length - 1;) {
      const a = own[i]
      const b = own[i + 1]
      if (a !== undefined && b !== undefined && a.end < b.start && a.end + options.minDurationOff >= b.start) {
        own.splice(i, 2, { start: a.start, end: b.end, speaker })
        i = 0
      } else i++
    }
    for (const segment of own) if (segment.end - segment.start > options.minDurationOn) segments.push(segment)
  }
  return segments
}
