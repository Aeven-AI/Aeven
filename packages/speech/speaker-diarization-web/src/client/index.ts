/**
 * Browser speaker diarization, browser half: provides `browserDiarization`, which runs the web
 * build's diarization worker with the settings the Host states in the page. The worker starts at
 * the first `start()`, so a page that never opens the Recorder loads nothing.
 */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
import { createSnapshotStore } from '@aeven/client-store'
import { assertNever } from '@aeven/util-values'
import type { ObservableSnapshot } from '@aeven/client-store'
import { SETTINGS_GLOBAL, WORKER_META } from '../page.ts'
import type { DiarizationState, SpeakerSegment } from '@aeven/speaker-diarization/types'
import type { BrowserDiarizationSettings, WorkerEvent, WorkerRequest } from '../types.ts'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Speaker diarization run in this browser. */
    browserDiarization: BrowserDiarization
  }
}

/** Speaker diarization run in this browser, for a Host without its own diarizer. */
export interface BrowserDiarization {
  /** The diarizer's state; null until `start()` and the worker's first report. */
  readonly state: ObservableSnapshot<DiarizationState | null>
  /** Start the worker, which inspects the GPU and its cache; later calls do nothing. */
  start(): void
  /** Download the missing files and load the models; does nothing unless `unprepared` or `failed`. */
  prepare(): void
  /**
   * Split one recording by voice.
   * @param samples - 16 kHz mono audio in [-1, 1]; transferred to the worker, so the caller's copy empties.
   * @param signal - cancels the request.
   * @returns stretches tiling the recording, each with a unit-length embedding when long enough.
   */
  diarize(samples: Float32Array, signal: AbortSignal): Promise<SpeakerSegment[]>
}

interface Pending {
  readonly resolve: (segments: SpeakerSegment[]) => void
  readonly reject: (error: Error) => void
}

/**
 * Create the diarizer over a worker factory.
 * @param settings - the Host's settings, or undefined when the page states none.
 * @param spawn - starts the worker; undefined when this browser or build has none.
 * @returns the diarizer and its teardown.
 */
export function createBrowserDiarization(
  settings: BrowserDiarizationSettings | undefined,
  spawn: (() => Worker) | undefined,
): { diarization: BrowserDiarization; dispose: () => void } {
  const state = createSnapshotStore<DiarizationState | null>(null, { flush: 'sync' })
  const pending = new Map<number, Pending>()
  let worker: Worker | undefined
  let nextId = 1
  const send = (message: WorkerRequest, transfer: Transferable[] = []): void => { worker?.postMessage(message, transfer) }
  const fail = (message: string): void => {
    state.set({ phase: 'failed', message })
    for (const request of pending.values()) request.reject(new Error(message))
    pending.clear()
  }
  const receive = (event: WorkerEvent): void => {
    switch (event.type) {
      case 'state':
        state.set(event.state)
        return
      case 'segments':
        pending.get(event.id)?.resolve(event.segments)
        pending.delete(event.id)
        return
      case 'failed':
        pending.get(event.id)?.reject(new Error(event.message))
        pending.delete(event.id)
        return
      default:
        assertNever(event, 'diarization worker event')
    }
  }
  const diarization: BrowserDiarization = {
    state,
    start() {
      if (worker !== undefined || state.getSnapshot() !== null) return
      if (settings === undefined || spawn === undefined) {
        state.set({ phase: 'unavailable', reason: 'This page carries no speaker diarization worker' })
        return
      }
      state.set({ phase: 'checking' })
      worker = spawn()
      worker.addEventListener('message', (event: MessageEvent<WorkerEvent>) => { receive(event.data) })
      worker.addEventListener('error', (event) => { fail(event.message || 'The speaker diarization worker failed') })
      send({ type: 'start', settings })
    },
    prepare() { send({ type: 'prepare' }) },
    diarize: async (samples, signal) => {
      signal.throwIfAborted()
      if (worker === undefined || state.getSnapshot()?.phase !== 'ready') throw new Error('Speaker diarization is not ready')
      const id = nextId++
      const result = new Promise<SpeakerSegment[]>((resolve, reject) => { pending.set(id, { resolve, reject }) })
      const cancel = (): void => { send({ type: 'cancel', id }) }
      signal.addEventListener('abort', cancel, { once: true })
      send({ type: 'diarize', id, samples }, [samples.buffer])
      try {
        return await result
      } finally {
        signal.removeEventListener('abort', cancel)
      }
    },
  }
  return {
    diarization,
    dispose: () => {
      worker?.terminate()
      worker = undefined
      for (const request of pending.values()) request.reject(new Error('Speaker diarization stopped'))
      pending.clear()
    },
  }
}

/**
 * Provide `browserDiarization` from the page's settings and worker script.
 * @param ctx - client root context.
 */
export function apply(ctx: ClientContext): void {
  const settings = (globalThis as { [SETTINGS_GLOBAL]?: BrowserDiarizationSettings })[SETTINGS_GLOBAL]
  const script = typeof document === 'undefined' ? undefined : document.querySelector<HTMLMetaElement>(`meta[name="${WORKER_META}"]`)?.content
  const spawn = script === undefined || typeof Worker === 'undefined'
    ? undefined
    : () => new Worker(new URL(script, document.baseURI), { type: 'module', name: 'speaker-diarization' })
  const { diarization, dispose } = createBrowserDiarization(settings, spawn)
  ctx.effect(() => dispose, 'speaker-diarization-web: worker')
  ctx.provide('browserDiarization', diarization)
}
