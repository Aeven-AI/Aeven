/** The browser half: the worker's lifecycle, state, requests, cancellation and failures, over a fake Worker. */
import { expect, it, vi } from 'vitest'
import { createBrowserDiarization } from '../src/client/index.ts'
import type { BrowserDiarizationSettings, WorkerEvent, WorkerRequest } from '../src/types.ts'

const SETTINGS: BrowserDiarizationSettings = {
  clusteringThreshold: 0.3, minDurationOn: 0.3, minDurationOff: 0.5, minEmbeddingSeconds: 0.6,
  segmentationBatch: 32, progressIntervalMs: 250,
}

/** A Worker that records what it is sent and replays what the test makes it say. */
class FakeWorker {
  readonly sent: Array<{ message: WorkerRequest; transfer: Transferable[] }> = []
  readonly terminate = vi.fn()
  private readonly listeners = new Map<string, Array<(event: unknown) => void>>()
  addEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.set(type, [...this.listeners.get(type) ?? [], listener])
  }
  postMessage(message: WorkerRequest, transfer: Transferable[]): void { this.sent.push({ message, transfer }) }
  say(event: WorkerEvent): void { for (const listener of this.listeners.get('message') ?? []) listener({ data: event }) }
  crash(message: string): void { for (const listener of this.listeners.get('error') ?? []) listener({ message }) }
}

function harness() {
  const worker = new FakeWorker()
  const spawn = vi.fn(() => worker as unknown as Worker)
  return { worker, spawn, ...createBrowserDiarization(SETTINGS, spawn) }
}

it('starts the worker once, with the Host\'s settings, and mirrors its state', () => {
  const { worker, spawn, diarization } = harness()
  expect(diarization.state.getSnapshot()).toBeNull()
  diarization.start()
  diarization.start()
  expect(spawn).toHaveBeenCalledOnce()
  expect(worker.sent.map(({ message }) => message)).toEqual([{ type: 'start', settings: SETTINGS }])
  expect(diarization.state.getSnapshot()).toEqual({ phase: 'checking' })
  worker.say({ type: 'state', state: { phase: 'downloading', completedBytes: 1, totalBytes: 2 } })
  expect(diarization.state.getSnapshot()).toEqual({ phase: 'downloading', completedBytes: 1, totalBytes: 2 })
  diarization.prepare()
  expect(worker.sent.at(-1)?.message).toEqual({ type: 'prepare' })
})

it('reports unavailable without a worker script or settings in the page', () => {
  const { diarization } = createBrowserDiarization(undefined, undefined)
  diarization.start()
  expect(diarization.state.getSnapshot()?.phase).toBe('unavailable')
})

it('refuses a request before the models are ready', async () => {
  const { diarization } = harness()
  diarization.start()
  await expect(diarization.diarize(new Float32Array(1), new AbortController().signal)).rejects.toThrow('not ready')
})

it('transfers the samples and resolves with the worker\'s stretches', async () => {
  const { worker, diarization } = harness()
  diarization.start()
  worker.say({ type: 'state', state: { phase: 'ready' } })
  const samples = new Float32Array(4)
  const result = diarization.diarize(samples, new AbortController().signal)
  const request = worker.sent.at(-1)
  expect(request?.message).toMatchObject({ type: 'diarize', id: 1 })
  expect(request?.transfer).toEqual([samples.buffer])
  worker.say({ type: 'segments', id: 1, segments: [{ start: 0, end: 1 }] })
  await expect(result).resolves.toEqual([{ start: 0, end: 1 }])
})

it('asks the worker to cancel an aborted request and rejects with its failure', async () => {
  const { worker, diarization } = harness()
  diarization.start()
  worker.say({ type: 'state', state: { phase: 'ready' } })
  const abort = new AbortController()
  const result = diarization.diarize(new Float32Array(1), abort.signal)
  abort.abort()
  expect(worker.sent.at(-1)?.message).toEqual({ type: 'cancel', id: 1 })
  worker.say({ type: 'failed', id: 1, message: 'cancelled' })
  await expect(result).rejects.toThrow('cancelled')
})

it('fails every pending request and the state when the worker crashes', async () => {
  const { worker, diarization } = harness()
  diarization.start()
  worker.say({ type: 'state', state: { phase: 'ready' } })
  const result = diarization.diarize(new Float32Array(1), new AbortController().signal)
  worker.crash('out of memory')
  await expect(result).rejects.toThrow('out of memory')
  expect(diarization.state.getSnapshot()).toEqual({ phase: 'failed', message: 'out of memory' })
})

it('terminates the worker and rejects pending requests on disposal', async () => {
  const { worker, diarization, dispose } = harness()
  diarization.start()
  worker.say({ type: 'state', state: { phase: 'ready' } })
  const result = diarization.diarize(new Float32Array(1), new AbortController().signal)
  dispose()
  expect(worker.terminate).toHaveBeenCalledOnce()
  await expect(result).rejects.toThrow('stopped')
})
