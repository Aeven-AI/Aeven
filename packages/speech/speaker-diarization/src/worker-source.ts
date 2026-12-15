import { tileStretches } from './stretches.ts'

/**
 * Source of the diarization worker thread, run with `eval: true` so the bundled Host needs no
 * second entry file. The thread loads the sherpa-onnx Node-API addon from the absolute path in
 * `workerData.addon`, builds the pyannote segmenter and the speaker-embedding extractor once, then
 * answers `{ id, samples }` messages (16 kHz mono Float32) with `{ id, segments }` or
 * `{ id, error }`. Native inference is synchronous, so it runs here rather than on the Host's
 * event loop.
 *
 * Each recording is segmented by voice and tiled into stretches by {@link tileStretches}, whose
 * source text the thread embeds; each stretch gets a unit-length embedding so the caller can
 * recognize the same voice across recordings.
 */
export const WORKER_SOURCE = `
const { parentPort, workerData } = require('node:worker_threads')
const sherpa = require(workerData.addon)
const options = workerData.options
const diarizer = new sherpa.OfflineSpeakerDiarization({
  segmentation: { pyannote: { model: workerData.segmentation }, numThreads: options.threads, debug: 0 },
  embedding: { model: workerData.embedding, numThreads: options.threads, debug: 0 },
  clustering: { numClusters: -1, threshold: options.clusteringThreshold },
  minDurationOn: options.minDurationOn,
  minDurationOff: options.minDurationOff,
})
const extractor = new sherpa.SpeakerEmbeddingExtractor({ model: workerData.embedding, numThreads: options.threads, debug: 0 })
const RATE = diarizer.sampleRate

function embed(samples) {
  const stream = extractor.createStream()
  stream.acceptWaveform({ sampleRate: RATE, samples })
  stream.inputFinished()
  if (!extractor.isReady(stream)) return undefined
  const vector = extractor.compute(stream, false)
  let norm = 0
  for (const value of vector) norm += value * value
  norm = Math.sqrt(norm) || 1
  return Array.from(vector, value => value / norm)
}

const tile = ${tileStretches.toString()}

function segment(samples) {
  const total = samples.length / RATE
  const stretches = tile(diarizer.process(samples), total, options.minEmbeddingSeconds)
  return stretches.map((s) => {
    const embedding = embed(samples.subarray(Math.floor(s.start * RATE), Math.ceil(s.end * RATE)))
    return embedding === undefined ? { start: s.start, end: s.end } : { start: s.start, end: s.end, embedding }
  })
}

parentPort.on('message', ({ id, samples }) => {
  try { parentPort.postMessage({ id, segments: segment(samples) }) }
  catch (error) { parentPort.postMessage({ id, error: error instanceof Error ? error.message : String(error) }) }
})
parentPort.postMessage({ ready: RATE })
`
