/**
 * The desktop's local recognizer on the phone: the same model and settings behind the client's own speech calls, so
 * dictation, the Recorder and Settings › Voice use it as they use the desktop's. Preferences and recordings stay the server's.
 */

import { Directory, File, Paths } from 'expo-file-system'
import type { SpeechCatalog, TranscriptionRequest } from '../../../packages/speech/api-speech-to-text/src/types'
import type { SpeechPreparationState, SpeechPreparationStep, SpeechPreparationStepKind, SpeechProviderId, Transcript } from '../../../packages/speech/speech-to-text/src/types'
import assets from '../../../packages/speech/speech-to-text-whisper/runtime/assets.json'
import { languages } from '../../../packages/speech/speech-to-text-whisper/src/input'
import { whisper } from '../../modules/whisper'

type Result<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: { readonly code: string; readonly message: string } }
type Asset = typeof assets.model

const PROVIDER = 'whisper-local' as SpeechProviderId
const STEPS: readonly SpeechPreparationStepKind[] = ['check', 'model', 'vad', 'verify', 'load']
/** The desktop's origins, tried in this order. */
const ORIGINS = ['https://huggingface.co', 'https://hf-mirror.com']
/** The loaded model takes about 600 MB of memory, so it goes after this long without a recording. */
const IDLE_MS = 300_000

const folder = new Directory(Paths.document, 'speech-to-text')
const fileOf = (asset: Asset): File => new File(folder, asset.name)
/** A file takes its name only once its hash was right. */
const isHere = (asset: Asset): boolean => { const file = fileOf(asset); return file.exists && file.size === asset.bytes }
const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error)

class PhoneWhisper {
  private state: SpeechPreparationState = { phase: isHere(assets.model) && isHere(assets.vad) ? 'standby' : 'unprepared', steps: STEPS.map(kind => ({ kind, status: 'pending' })) }
  private readonly listeners = new Set<() => void>()
  private preparing: { readonly abort: AbortController; readonly done: Promise<void> } | undefined
  private loading: Promise<void> | undefined
  private queue: Promise<unknown> = Promise.resolve()
  private waiting = 0
  private idle: ReturnType<typeof setTimeout> | undefined

  snapshot(): SpeechPreparationState { return this.state }
  subscribe(listener: () => void): () => void { this.listeners.add(listener); return () => { this.listeners.delete(listener) } }

  private publish(state: SpeechPreparationState): void {
    const at = state.step === undefined ? -1 : STEPS.indexOf(state.step)
    const steps = STEPS.map((kind, index): SpeechPreparationStep => state.phase === 'ready' || index < at ? { kind, status: 'complete' }
      : index > at ? { kind, status: 'pending' } : this.state.steps?.[index]?.status === 'running' ? this.state.steps[index] : { kind, status: 'running', startedAt: Date.now() })
    this.state = { ...state, steps }
    for (const listener of [...this.listeners]) listener()
  }

  /** Download what is missing and load the model; joins a preparation that runs. */
  prepare(): void {
    if (this.preparing !== undefined) return
    const abort = new AbortController()
    const done = (async () => {
      try {
        for (const [step, asset] of [['model', assets.model], ['vad', assets.vad]] as const) if (!isHere(asset)) await this.download(step, asset, abort.signal)
        await this.load()
      } catch (error) {
        this.publish(abort.signal.aborted ? { phase: 'cancelled' } : { phase: 'failed', message: messageOf(error) })
      } finally { this.preparing = undefined }
    })()
    this.preparing = { abort, done }
  }

  async cancel(): Promise<void> {
    this.preparing?.abort.abort()
    await this.preparing?.done
  }

  private async download(step: 'model' | 'vad', asset: Asset, signal: AbortSignal): Promise<void> {
    if (!folder.exists) folder.create({ intermediates: true })
    const partial = new File(folder, `${asset.name}.part`)
    let failure: unknown
    for (const origin of ORIGINS) {
      try {
        if (partial.exists) partial.delete()
        const report = (completedBytes: number): void => { this.publish({ phase: 'downloading', step, resource: asset.name, completedBytes, totalBytes: asset.bytes }) }
        report(0)
        await File.downloadFileAsync(new URL(new URL(asset.url).pathname, origin).href, partial, { signal, onProgress: ({ bytesWritten }) => { report(bytesWritten) } })
        this.publish({ phase: 'checking', step: 'verify', startedAt: Date.now() })
        if (await whisper?.sha256(partial.uri) !== asset.sha256) throw new Error(`${asset.name} arrived damaged`)
        await partial.move(fileOf(asset))
        return
      } catch (error) {
        if (partial.exists) partial.delete()
        if (signal.aborted) throw error
        failure = error
      }
    }
    throw failure
  }

  private load(): Promise<void> {
    if (this.state.phase === 'ready') return Promise.resolve()
    return this.loading ??= (async () => {
      this.publish({ phase: this.state.phase === 'standby' ? 'waking' : 'loading', step: 'load', startedAt: Date.now() })
      try { await whisper?.load(fileOf(assets.model).uri, fileOf(assets.vad).uri) } catch (error) { this.publish({ phase: 'failed', message: messageOf(error) }); throw error } finally { this.loading = undefined }
      this.publish({ phase: 'ready' })
      this.rest()
    })()
  }

  /** Give the memory back after a while without recordings. */
  private rest(): void {
    clearTimeout(this.idle)
    this.idle = setTimeout(() => { if (this.waiting === 0 && this.state.phase === 'ready') { this.publish({ phase: 'standby' }); void whisper?.unload() } }, IDLE_MS)
  }

  /** Transcribe one recording; they run in the order they came. */
  async transcribe({ audioBase64, language = 'auto' }: TranscriptionRequest, signal: AbortSignal | undefined): Promise<Transcript> {
    if (!languages.includes(language)) throw new Error('Unsupported Whisper language')
    if (!isHere(assets.model) || !isHere(assets.vad)) throw new Error('Prepare the local speech provider before recording')
    this.waiting++
    const turn = this.queue.then(async () => {
      signal?.throwIfAborted()
      await this.load()
      const stop = (): void => { whisper?.cancel() }
      signal?.addEventListener('abort', stop)
      try { return JSON.parse(await whisper?.transcribe(language, audioBase64) ?? '{}') as Transcript & { error?: string } } finally { signal?.removeEventListener('abort', stop) }
    }).finally(() => { this.waiting--; this.rest() })
    this.queue = turn.catch(() => { /* The caller of that recording has it. */ })
    const { error, segments, ...reply } = await turn
    signal?.throwIfAborted()
    if (error !== undefined) throw new Error(error)
    // A WAV is 32,000 bytes a second after a header of 44, and base64 is 4 characters for 3 bytes.
    return { ...reply, audioSeconds: (audioBase64.length * 0.75 - 44) / 32_000, segments: (segments ?? []).filter(segment => segment.text !== '') }
  }
}

type Call = (...args: never[]) => unknown
interface Scope { get(name: string): object | undefined }

export const name = 'phone-whisper'
export const inject = ['remote', 'remote.speech']

/**
 * Put the phone's recognizer in front of the server's in the client's speech calls.
 * @param ctx - the client's context, whose speech calls are there.
 */
export function apply(ctx: Scope): void {
  const speech = ctx.get('remote.speech')
  if (whisper === null || speech === undefined) return
  const local = new PhoneWhisper()
  const mix = (catalog: SpeechCatalog): SpeechCatalog => ({
    ...catalog,
    providers: [{ id: PROVIDER, name: 'Whisper small', location: 'host-local', languages, timedSegments: true, preparation: local.snapshot() }],
    selection: { ...catalog.selection, providerId: PROVIDER, language: languages.includes(catalog.selection.language) ? catalog.selection.language : 'auto' },
  })
  const done: Result<void> = { ok: true, value: undefined }
  const replace = <Server extends Call>(method: string, make: (server: Server) => Call): void => {
    const server = Object.getOwnPropertyDescriptor(speech, method)
    if (server?.get === undefined) throw new Error(`The speech call ${method} is missing`)
    Object.defineProperty(speech, method, { configurable: true, enumerable: true, get(this: unknown) { return make(server.get?.call(this) as Server) } })
  }
  replace<() => Promise<Result<SpeechCatalog>>>('catalog', server => async () => { const result = await server(); return result.ok ? { ok: true, value: mix(result.value) } : result })
  replace<(signal: AbortSignal) => AsyncIterable<SpeechCatalog>>('follow', server => async function* follow(signal: AbortSignal) {
    let latest: SpeechCatalog | undefined
    let ended = false
    let wake: () => void = () => {}
    let changed = false
    const tell = (): void => { changed = true; wake() }
    const stop = local.subscribe(tell)
    let failure: unknown
    const reading = (async () => { for await (const catalog of server(signal)) { latest = catalog; tell() } })().catch((error: unknown) => { failure = error }).finally(() => { ended = true; wake() })
    try {
      for (;;) {
        if (changed && latest !== undefined) { changed = false; yield mix(latest) }
        else if (ended) { if (failure !== undefined) throw failure; return }
        else { changed = false; await new Promise<void>((resolve) => { wake = resolve }) }
      }
    } finally { stop(); void reading }
  })
  replace('prepare', () => async () => { local.prepare(); return done })
  replace('cancelPreparation', () => async () => { await local.cancel(); return done })
  replace('transcribe', () => async (request: TranscriptionRequest, signal?: AbortSignal): Promise<Result<Transcript>> => {
    try { return { ok: true, value: await local.transcribe(request, signal) } } catch (error) {
      return { ok: false, error: { code: 'speech/transcription-failed', message: messageOf(error) } }
    }
  })
}
