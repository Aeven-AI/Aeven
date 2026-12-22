/**
 * The diarization Web Worker the web build ships as its own script (see `apps/web` `vite.config.ts`).
 * It needs WebGPU: on the CPU a browser runs the embedding model too slowly to keep up with a
 * meeting, so without a GPU adapter the worker reports `unavailable`.
 *
 * Three files are kept in Cache Storage: the ONNX Runtime WebAssembly binary the web build serves
 * beside this script, and the two models from {@link SEGMENTATION_MODEL} and
 * {@link EMBEDDING_MODEL}. `prepare` downloads the missing ones; every file is checked by size, and
 * the models by SHA-256, each time they are loaded. Requests run one at a time on the GPU.
 */
import * as ort from 'onnxruntime-web/webgpu'
import { assertNever } from '@aeven/util-values'
import { EMBEDDING_MODEL, SEGMENTATION_MODEL } from '@aeven/speaker-diarization/assets'
import { MEL_BINS, segmentSpeakers, type DiarizationModels, type EngineOptions } from './engine/index.ts'
import type { BrowserDiarizationSettings, DiarizationAsset, DiarizationState, WorkerEvent, WorkerRequest } from './types.ts'

/** The ONNX Runtime binary the web build emits beside this script: its file name and size. */
declare const __AVN_ORT_RUNTIME__: { readonly file: string; readonly bytes: number }

/** The parts of the dedicated worker scope this script uses. */
interface WorkerScope {
  readonly location: { readonly href: string }
  readonly navigator: { readonly gpu?: { requestAdapter(): Promise<object | null> } }
  postMessage(message: WorkerEvent): void
  addEventListener(type: 'message', listener: (event: MessageEvent<WorkerRequest>) => void): void
}

const scope = globalThis as unknown as WorkerScope

/** Cache Storage bucket holding the three files; entries for other addresses are removed. */
const CACHE = 'avn-speaker-diarization'

/** sherpa-onnx's default window shift, which the Host diarizer runs; larger shifts merge speakers. */
const WINDOW_SHIFT_RATIO = 0.1

const RUNTIME: DiarizationAsset = {
  url: new URL(__AVN_ORT_RUNTIME__.file, scope.location.href).href,
  bytes: __AVN_ORT_RUNTIME__.bytes,
}
const ASSETS: readonly DiarizationAsset[] = [RUNTIME, SEGMENTATION_MODEL, EMBEDDING_MODEL]

let settings: BrowserDiarizationSettings | undefined
let state: DiarizationState = { phase: 'checking' }
let preparing: Promise<void> | undefined
let models: DiarizationModels | undefined
let queue: Promise<void> = Promise.resolve()
const running = new Map<number, AbortController>()

/**
 * Publish the complete state.
 * @param next - the new state.
 */
function publish(next: DiarizationState): void {
  state = next
  scope.postMessage({ type: 'state', state })
}

/**
 * Lowercase hex SHA-256 of a buffer.
 * @param bytes - the content.
 * @returns the digest.
 */
async function sha256(bytes: ArrayBuffer): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('')
}

/**
 * The cached files for the current assets, dropping entries for any other address.
 * @returns the cache and which assets it holds at their pinned size.
 */
async function inventory(): Promise<{ cache: Cache; missing: DiarizationAsset[] }> {
  const cache = await caches.open(CACHE)
  const wanted = new Set(ASSETS.map(asset => asset.url))
  for (const request of await cache.keys()) if (!wanted.has(request.url)) await cache.delete(request)
  const missing: DiarizationAsset[] = []
  for (const asset of ASSETS) {
    const response = await cache.match(asset.url)
    if (response?.headers.get('content-length') !== String(asset.bytes)) missing.push(asset)
  }
  return { cache, missing }
}

/**
 * Read one asset from the cache, checking its size and pinned digest.
 * @param cache - the bucket.
 * @param asset - the asset.
 * @returns its bytes.
 */
async function load(cache: Cache, asset: DiarizationAsset): Promise<ArrayBuffer> {
  const bytes = await (await cache.match(asset.url))?.arrayBuffer()
  const valid = bytes !== undefined && bytes.byteLength === asset.bytes
    && (asset.sha256 === undefined || await sha256(bytes) === asset.sha256)
  if (!valid) {
    await cache.delete(asset.url)
    throw new Error(`${asset.url} failed verification`)
  }
  return bytes
}

/**
 * Download the missing assets into the cache, reporting progress across all of them.
 * @param cache - the bucket.
 * @param missing - the assets to fetch.
 * @param intervalMs - minimum time between progress states.
 */
async function download(cache: Cache, missing: readonly DiarizationAsset[], intervalMs: number): Promise<void> {
  const totalBytes = missing.reduce((sum, asset) => sum + asset.bytes, 0)
  let completedBytes = 0
  let reported = 0
  publish({ phase: 'downloading', completedBytes, totalBytes })
  await Promise.all(missing.map(async (asset) => {
    const response = await fetch(asset.url)
    if (!response.ok || response.body === null) throw new Error(`${asset.url} answered ${String(response.status)}`)
    const body = new Uint8Array(asset.bytes)
    let at = 0
    const reader = response.body.getReader()
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (at + value.byteLength > asset.bytes) throw new Error(`${asset.url} is larger than ${String(asset.bytes)} bytes`)
      body.set(value, at)
      at += value.byteLength
      completedBytes += value.byteLength
      if (Date.now() - reported >= intervalMs) {
        reported = Date.now()
        publish({ phase: 'downloading', completedBytes, totalBytes })
      }
    }
    if (at !== asset.bytes) throw new Error(`${asset.url} ended after ${String(at)} of ${String(asset.bytes)} bytes`)
    if (asset.sha256 !== undefined && await sha256(body.buffer) !== asset.sha256) throw new Error(`${asset.url} does not match its pinned SHA-256`)
    await cache.put(asset.url, new Response(body, { headers: { 'content-length': String(asset.bytes) } }))
  }))
}

/**
 * Load the runtime and both models onto the GPU.
 * @param cache - the bucket holding all three files.
 * @returns the models the engine runs.
 */
async function open(cache: Cache): Promise<DiarizationModels> {
  const [runtime, segmentation, embedding] = await Promise.all(ASSETS.map(async asset => await load(cache, asset)))
  if (runtime === undefined || segmentation === undefined || embedding === undefined) throw new Error('Diarization assets are incomplete')
  ort.env.wasm.wasmBinary = runtime
  ort.env.wasm.numThreads = 1
  // Severity 3 logs errors only: at the default, each model warns that the runtime keeps its shape steps on the CPU,
  // which it does on purpose.
  const options: ort.InferenceSession.SessionOptions = { executionProviders: ['webgpu'], logSeverityLevel: 3 }
  const segmenter = await ort.InferenceSession.create(new Uint8Array(segmentation), options)
  const embedder = await ort.InferenceSession.create(new Uint8Array(embedding), options)
  return {
    segment: async (windows) => {
      const size = windows[0]?.length ?? 0
      const input = new Float32Array(windows.length * size)
      windows.forEach((window, index) => { input.set(window, index * size) })
      const output = (await segmenter.run({ x: new ort.Tensor('float32', input, [windows.length, 1, size]) })).y
      if (output === undefined) throw new Error('The segmentation model returned no output')
      const scores = output.data as Float32Array
      const frames = Number(output.dims[1])
      const classes = Number(output.dims[2])
      return windows.map((_, index) => ({ frames, scores: scores.slice(index * frames * classes, (index + 1) * frames * classes) }))
    },
    embed: async (features) => {
      const output = (await embedder.run({ feats: new ort.Tensor('float32', features.values, [1, features.frames, MEL_BINS]) })).embs
      if (output === undefined) throw new Error('The embedding model returned no output')
      return Float32Array.from(output.data as Float32Array)
    },
  }
}

/** Inspect the GPU and the cache; load the models when every file is present. */
async function check(): Promise<void> {
  if ((await scope.navigator.gpu?.requestAdapter()) == null) {
    publish({ phase: 'unavailable', reason: 'This browser offers no WebGPU adapter' })
    return
  }
  const { missing } = await inventory()
  if (missing.length > 0) {
    publish({ phase: 'unprepared', totalBytes: missing.reduce((sum, asset) => sum + asset.bytes, 0) })
    return
  }
  await prepare()
}

/** Download what is missing, then load the models; concurrent calls share one run. */
async function prepare(): Promise<void> {
  preparing ??= (async () => {
    try {
      const { cache, missing } = await inventory()
      if (missing.length > 0) await download(cache, missing, settings?.progressIntervalMs ?? 0)
      publish({ phase: 'checking' })
      models = await open(cache)
      publish({ phase: 'ready' })
    } catch (error) {
      publish({ phase: 'failed', message: error instanceof Error ? error.message : String(error) })
    } finally {
      preparing = undefined
    }
  })()
  await preparing
}

/**
 * Diarize one recording after the requests before it.
 * @param id - request id.
 * @param samples - 16 kHz mono audio.
 */
function diarize(id: number, samples: Float32Array): void {
  const controller = new AbortController()
  running.set(id, controller)
  queue = queue.then(async () => {
    try {
      const current = models
      const config = settings
      if (current === undefined || config === undefined) throw new Error('Speaker diarization is not ready')
      const options: EngineOptions = { ...config, windowShiftRatio: WINDOW_SHIFT_RATIO }
      const segments = await segmentSpeakers(samples, current, options, controller.signal)
      scope.postMessage({ type: 'segments', id, segments })
    } catch (error) {
      scope.postMessage({ type: 'failed', id, message: error instanceof Error ? error.message : String(error) })
    } finally {
      running.delete(id)
    }
  })
}

scope.addEventListener('message', ({ data }) => {
  switch (data.type) {
    case 'start':
      settings = data.settings
      void check().catch((error: unknown) => {
        publish({ phase: 'failed', message: error instanceof Error ? error.message : String(error) })
      })
      return
    case 'prepare':
      if (state.phase === 'unprepared' || state.phase === 'failed') void prepare()
      return
    case 'diarize':
      diarize(data.id, data.samples)
      return
    case 'cancel':
      running.get(data.id)?.abort(new Error('Diarization cancelled'))
      return
    default:
      assertNever(data, 'diarization worker request')
  }
})
