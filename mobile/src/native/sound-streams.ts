/** The browser's recording parts the Recorder uses (`navigator.mediaDevices`, `MediaRecorder`) over the phone's own recorder. */

import { requestRecordingPermissionsAsync } from 'expo-audio'
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake'
import { recorder, type SoundSource } from '../../modules/recorder'
import { DomEvent } from '../dom/document'
import { NativeBlob } from '../dom/blob'

type Heard = (sound: Float32Array) => void

/** One live source with a single track. */
export class SoundStream {
  private readonly listeners = new Set<Heard>()
  private readonly ended = new Set<(event: DomEvent) => void>()
  private readonly sound: { remove(): void } | undefined
  private readonly end: { remove(): void } | undefined
  private readonly track = {
    kind: 'audio', stop: () => { this.release(); recorder?.close(this.source) },
    addEventListener: (type: string, listener: (event: DomEvent) => void) => { if (type === 'ended') this.ended.add(listener) },
  }

  constructor(private readonly source: SoundSource) {
    this.sound = recorder?.addListener('sound', ({ source: from, data }) => {
      if (from !== source) return
      const sound = Float32Array.from(new Int16Array(data), sample => sample / 32768)
      for (const listener of [...this.listeners]) listener(sound)
    })
    this.end = recorder?.addListener('ended', ({ source: from }) => {
      if (from !== source) return
      this.release()
      for (const listener of [...this.ended]) listener(new DomEvent('ended'))
    })
  }

  /**
   * Hear the source.
   * @param listener - receives 16 kHz mono samples between -1 and 1.
   * @returns stops it.
   */
  hear(listener: Heard): () => void {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }
  getTracks(): readonly unknown[] { return [this.track] }
  getAudioTracks(): readonly unknown[] { return [this.track] }
  getVideoTracks(): readonly unknown[] { return [] }

  private release(): void {
    this.sound?.remove()
    this.end?.remove()
    this.listeners.clear()
  }
}

async function permit(): Promise<void> {
  if (!(await requestRecordingPermissionsAsync()).granted) throw new DOMException('The microphone is not allowed', 'NotAllowedError')
}

/** Whether the phone can record what other apps play, once the reader asks for it (`other-apps-sound`). */
export const recordsOtherApps = recorder?.recordsSystem === true

/** `navigator.mediaDevices`; absent where the app has no recorder. */
export const mediaDevices = recorder === null ? undefined : {
  getUserMedia: async (): Promise<SoundStream> => {
    await permit()
    await recorder.openMicrophone()
    return new SoundStream('me')
  },
  ...recordsOtherApps ? {
    getDisplayMedia: async (): Promise<SoundStream> => {
      await permit()
      if (!await recorder.openSystem()) throw new DOMException('Sharing sound was declined', 'NotAllowedError')
      return new SoundStream('them')
    },
  } : {},
}

/** `navigator.wakeLock`: keeps the screen on while the app is in front. */
export const wakeLock = {
  request: async (): Promise<{ released: boolean; release(): Promise<void> }> => {
    await activateKeepAwakeAsync('page')
    const lock = { released: false, release: async (): Promise<void> => { lock.released = true; await deactivateKeepAwake('page') } }
    return lock
  },
}

/** Saves everything being recorded, mixed, as one AAC file. */
export class SoundRecorder {
  static isTypeSupported(type: string): boolean { return type === 'audio/mp4' }
  readonly mimeType = 'audio/mp4'
  state: 'inactive' | 'recording' = 'inactive'
  ondataavailable: ((event: { readonly data: NativeBlob }) => void) | null = null
  onstop: (() => void) | null = null
  onerror: ((error: unknown) => void) | null = null
  private started: Promise<void> = Promise.resolve()

  constructor(_mix: unknown, private readonly options: { readonly audioBitsPerSecond?: number } = {}) {}

  start(): void {
    this.state = 'recording'
    this.started = recorder?.startFile(this.options.audioBitsPerSecond ?? 32_000) ?? Promise.resolve()
    this.started.catch((error: unknown) => { this.state = 'inactive'; this.onerror?.(error) })
  }

  stop(): void {
    if (this.state === 'inactive') return
    this.state = 'inactive'
    void this.started.then(() => recorder?.stopFile()).then((file) => {
      if (file != null) this.ondataavailable?.({ data: new NativeBlob([], { type: this.mimeType, uri: file.uri, size: file.size }) })
      this.onstop?.()
    }).catch((error: unknown) => { this.onerror?.(error) })
  }
}
