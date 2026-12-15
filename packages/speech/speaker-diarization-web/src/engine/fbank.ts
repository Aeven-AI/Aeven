/**
 * Kaldi log-mel filterbank features as sherpa-onnx 1.13.8 computes them for a WeSpeaker voice
 * embedding (kaldi-native-fbank 1.22.3, sherpa-onnx's `FeatureExtractorConfig` defaults): 16 kHz
 * samples scaled to the 16-bit range, 25 ms Povey-windowed frames every 10 ms with edges
 * reflected rather than snipped, DC offset removed, 0.97 pre-emphasis, no dither, a 512-point power
 * spectrum, and 80 triangular mel bins from 20 Hz to 400 Hz below Nyquist. These values are what
 * the pinned embedding model was trained on, so they are fixed here rather than configured.
 */

/** Sample rate the features and both diarization models expect. */
export const SAMPLE_RATE = 16_000
/** Mel bins per frame. */
export const MEL_BINS = 80

const FRAME_LENGTH = 400
const FRAME_SHIFT = 160
const FFT_SIZE = 512
const PREEMPHASIS = 0.97
const LOW_FREQ = 20
const HIGH_FREQ = SAMPLE_RATE / 2 - 400
/** sherpa-onnx feeds WeSpeaker models samples in the 16-bit range (`normalize_samples` 0). */
const SAMPLE_SCALE = 32_768
/** Kaldi floors each mel energy at single-precision machine epsilon before the log. */
const FLOAT_EPSILON = 1.1920928955078125e-7

/** Log-mel features of one stretch of audio. */
export interface Features {
  /** Number of 10 ms frames. */
  readonly frames: number
  /** Row-major `frames × MEL_BINS` values. */
  readonly values: Float32Array
}

const mel = (hz: number): number => 1127 * Math.log(1 + hz / 700)

/** Povey window: a Hann window raised to 0.85. */
const WINDOW = Float64Array.from({ length: FRAME_LENGTH }, (_, i) =>
  (0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (FRAME_LENGTH - 1))) ** 0.85)

/** Triangular mel filters over the first `FFT_SIZE / 2` power-spectrum bins, as Kaldi builds them. */
const BANKS: readonly { readonly first: number; readonly weights: Float64Array }[] = (() => {
  const binWidth = SAMPLE_RATE / FFT_SIZE
  const low = mel(LOW_FREQ)
  const delta = (mel(HIGH_FREQ) - low) / (MEL_BINS + 1)
  return Array.from({ length: MEL_BINS }, (_, bin) => {
    const left = low + bin * delta
    const center = low + (bin + 1) * delta
    const right = low + (bin + 2) * delta
    const weights: number[] = []
    let first = -1
    for (let i = 0; i < FFT_SIZE / 2; i++) {
      const m = mel(binWidth * i)
      if (m <= left || m >= right) continue
      if (first === -1) first = i
      weights[i - first] = m <= center ? (m - left) / (center - left) : (right - m) / (right - center)
    }
    return { first, weights: Float64Array.from(weights) }
  })
})()

/** Bit-reversal permutation and twiddle factors of the radix-2 FFT. */
const REVERSED = Uint16Array.from({ length: FFT_SIZE }, (_, i) => {
  let reversed = 0
  for (let bit = 1, j = i; bit < FFT_SIZE; bit <<= 1, j >>= 1) reversed = (reversed << 1) | (j & 1)
  return reversed
})
const COS = Float64Array.from({ length: FFT_SIZE / 2 }, (_, i) => Math.cos((-2 * Math.PI * i) / FFT_SIZE))
const SIN = Float64Array.from({ length: FFT_SIZE / 2 }, (_, i) => Math.sin((-2 * Math.PI * i) / FFT_SIZE))

/**
 * In-place iterative radix-2 FFT.
 * @param re - real parts, permuted into bit-reversed order by the caller.
 * @param im - imaginary parts, likewise.
 */
function fft(re: Float64Array, im: Float64Array): void {
  for (let size = 2; size <= FFT_SIZE; size <<= 1) {
    const half = size >> 1
    const step = FFT_SIZE / size
    for (let start = 0; start < FFT_SIZE; start += size) {
      for (let k = 0; k < half; k++) {
        const a = start + k
        const b = a + half
        const wr = COS[k * step] ?? 1
        const wi = SIN[k * step] ?? 0
        const br = (re[b] ?? 0) * wr - (im[b] ?? 0) * wi
        const bi = (re[b] ?? 0) * wi + (im[b] ?? 0) * wr
        re[b] = (re[a] ?? 0) - br
        im[b] = (im[a] ?? 0) - bi
        re[a] = (re[a] ?? 0) + br
        im[a] = (im[a] ?? 0) + bi
      }
    }
  }
}

/**
 * Number of frames Kaldi extracts from `samples` samples with unsnipped edges.
 * @param samples - sample count.
 * @returns the frame count; 0 below half a frame shift.
 */
export function frameCount(samples: number): number {
  return Math.floor((samples + FRAME_SHIFT / 2) / FRAME_SHIFT)
}

/**
 * Compute the features of one stretch of 16 kHz mono audio in [-1, 1].
 * @param samples - the audio.
 * @returns its log-mel frames.
 */
export function fbank(samples: Float32Array): Features {
  const frames = frameCount(samples.length)
  const values = new Float32Array(frames * MEL_BINS)
  const frame = new Float64Array(FRAME_LENGTH)
  const re = new Float64Array(FFT_SIZE)
  const im = new Float64Array(FFT_SIZE)
  const power = new Float64Array(FFT_SIZE / 2)
  const last = samples.length - 1
  for (let f = 0; f < frames; f++) {
    // A frame is centred on its shift; samples before the start or past the end reflect inward.
    const start = f * FRAME_SHIFT + FRAME_SHIFT / 2 - FRAME_LENGTH / 2
    let sum = 0
    for (let s = 0; s < FRAME_LENGTH; s++) {
      let at = start + s
      while (at < 0 || at > last) at = at < 0 ? -at - 1 : 2 * last + 1 - at
      const value = (samples[at] ?? 0) * SAMPLE_SCALE
      frame[s] = value
      sum += value
    }
    const mean = sum / FRAME_LENGTH
    for (let s = 0; s < FRAME_LENGTH; s++) frame[s] = (frame[s] ?? 0) - mean
    for (let s = FRAME_LENGTH - 1; s > 0; s--) frame[s] = (frame[s] ?? 0) - PREEMPHASIS * (frame[s - 1] ?? 0)
    frame[0] = (frame[0] ?? 0) - PREEMPHASIS * (frame[0] ?? 0)
    re.fill(0)
    im.fill(0)
    for (let s = 0; s < FRAME_LENGTH; s++) re[REVERSED[s] ?? 0] = (frame[s] ?? 0) * (WINDOW[s] ?? 0)
    fft(re, im)
    for (let k = 0; k < FFT_SIZE / 2; k++) power[k] = (re[k] ?? 0) * (re[k] ?? 0) + (im[k] ?? 0) * (im[k] ?? 0)
    for (let bin = 0; bin < MEL_BINS; bin++) {
      const bank = BANKS[bin]
      if (bank === undefined) continue
      const { first, weights } = bank
      let energy = 0
      for (let w = 0; w < weights.length; w++) energy += (weights[w] ?? 0) * (power[first + w] ?? 0)
      values[f * MEL_BINS + bin] = Math.log(Math.max(energy, FLOAT_EPSILON))
    }
  }
  return { frames, values }
}
