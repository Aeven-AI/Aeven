/**
 * The browser engine against the Host diarizer: both run the pinned models on sherpa-onnx's own
 * four-speaker sample, the engine through onnxruntime-web's CPU backend, the Host through the
 * sherpa-onnx Node addon, and must report the same stretches with the same voice embeddings.
 * Needs the network for the pinned files (cached under the OS temp directory) and a sherpa-onnx
 * build for this platform; skips without one.
 */
import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as ort from 'onnxruntime-web/wasm'
import { describe, expect, it } from 'vitest'
import { tileStretches } from '@aeven/speaker-diarization/stretches'
import { EMBEDDING_MODEL, SEGMENTATION_MODEL } from '@aeven/speaker-diarization/assets'
import { MEL_BINS, SAMPLE_RATE, segmentSpeakers, type DiarizationModels } from '../src/engine/index.ts'
import type { DiarizationAsset } from '../src/types.ts'

/** sherpa-onnx's diarization sample: four speakers, 57 s, 16 kHz mono PCM16. */
const SAMPLE: DiarizationAsset = {
  url: 'https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-segmentation-models/0-four-speakers-zh.wav',
  bytes: 1_819_586,
  sha256: 'bedf036caed208386c67b4ef4b11f83d74dd0d420b102163a1c33cd09cde7010',
}

const CACHE = join(tmpdir(), 'avn-speaker-diarization-web-parity')

/**
 * The pinned file, fetched once into the cache directory.
 * @param asset - the file.
 * @param name - cache file name.
 * @returns its path.
 */
async function fetched(asset: DiarizationAsset, name: string): Promise<string> {
  const path = join(CACHE, name)
  const digest = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')
  try {
    if (digest(await readFile(path)) === asset.sha256) return path
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  const response = await fetch(asset.url)
  const bytes = new Uint8Array(await response.arrayBuffer())
  expect(digest(bytes)).toBe(asset.sha256)
  await mkdir(CACHE, { recursive: true })
  const partial = `${path}.${String(process.pid)}.part`
  await writeFile(partial, bytes)
  await rename(partial, path)
  return path
}

/** The parts of the sherpa-onnx Node addon this suite compares against. */
interface Sherpa {
  OfflineSpeakerDiarization: new (config: object) => {
    process(samples: Float32Array): { start: number; end: number; speaker: number }[]
  }
  SpeakerEmbeddingExtractor: new (config: object) => {
    createStream(): { acceptWaveform(input: object): void; inputFinished(): void }
    compute(stream: object, normalize: boolean): Float32Array
  }
}

/**
 * The sherpa-onnx Node addon, or undefined on a platform without a build.
 * @returns the addon.
 */
function sherpa(): Sherpa | undefined {
  try {
    return createRequire(import.meta.url)('sherpa-onnx-node') as ReturnType<typeof sherpa>
  } catch {
    // No sherpa-onnx build for this platform: the comparison has no reference to run.
    return undefined
  }
}

const addon = sherpa()

describe.skipIf(addon === undefined)('browser engine against the Host diarizer', () => {
  it.each([0.1, 0.5])('reports the Host\'s stretches and embeddings at window shift ratio %s', async (ratio) => {
    if (addon === undefined) return
    const [segmentationPath, embeddingPath, samplePath] = await Promise.all([
      fetched(SEGMENTATION_MODEL, SEGMENTATION_MODEL.name), fetched(EMBEDDING_MODEL, EMBEDDING_MODEL.name),
      fetched(SAMPLE, 'four-speakers.wav'),
    ])
    const wav = await readFile(samplePath)
    const samples = Float32Array.from({ length: (wav.length - 44) / 2 }, (_, i) => wav.readInt16LE(44 + 2 * i) / 32_768)
    const options = {
      windowShiftRatio: ratio, clusteringThreshold: 0.3, minDurationOn: 0.3, minDurationOff: 0.5,
      minEmbeddingSeconds: 0.6, segmentationBatch: 8,
    }

    const host = new addon.OfflineSpeakerDiarization({
      segmentation: { pyannote: { model: segmentationPath, windowShiftRatio: ratio }, numThreads: 1, debug: 0 },
      embedding: { model: embeddingPath, numThreads: 1, debug: 0 },
      clustering: { numClusters: -1, threshold: options.clusteringThreshold },
      minDurationOn: options.minDurationOn, minDurationOff: options.minDurationOff,
    })
    const expected = tileStretches(host.process(samples), samples.length / SAMPLE_RATE, options.minEmbeddingSeconds)
    const extractor = new addon.SpeakerEmbeddingExtractor({ model: embeddingPath, numThreads: 1, debug: 0 })

    ort.env.wasm.numThreads = 1
    const segmenter = await ort.InferenceSession.create(await readFile(segmentationPath))
    const embedder = await ort.InferenceSession.create(await readFile(embeddingPath))
    const models: DiarizationModels = {
      segment: async windows => await Promise.all(windows.map(async (window) => {
        const output = (await segmenter.run({ x: new ort.Tensor('float32', window, [1, 1, window.length]) })).y
        return { frames: Number(output?.dims[1]), scores: output?.data as Float32Array }
      })),
      embed: async features => (await embedder.run({ feats: new ort.Tensor('float32', features.values, [1, features.frames, MEL_BINS]) })).embs?.data as Float32Array,
    }
    const actual = await segmentSpeakers(samples, models, options)

    expect(actual).toHaveLength(expected.length)
    expected.forEach((stretch, index) => {
      const segment = actual[index]
      expect(segment?.start).toBeCloseTo(stretch.start, 4)
      expect(segment?.end).toBeCloseTo(stretch.end, 4)
      const stream = extractor.createStream()
      const piece = samples.subarray(Math.floor(stretch.start * SAMPLE_RATE), Math.ceil(stretch.end * SAMPLE_RATE))
      stream.acceptWaveform({ sampleRate: SAMPLE_RATE, samples: piece })
      stream.inputFinished()
      const reference = extractor.compute(stream, false)
      const norm = Math.sqrt(reference.reduce((sum, value) => sum + value * value, 0))
      const cosine = (segment?.embedding ?? []).reduce((sum, value, i) => sum + value * (reference[i] ?? 0) / norm, 0)
      expect(cosine).toBeGreaterThan(0.9999)
    })
    // The sample holds four speakers; the Host's default window shift tells at least three apart.
    if (ratio === 0.1) expect(new Set(host.process(samples).map(segment => segment.speaker)).size).toBeGreaterThanOrEqual(3)
  }, 300_000)
})
