/** The browser's recording parts the Recorder uses (`navigator.mediaDevices`, `MediaRecorder`) over the phone's own recorder. */

import { requestRecordingPermissionsAsync } from 'expo-audio'
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake'
import { recorder } from '../../modules/recorder'
import { NativeBlob } from '../dom/blob'
import { nextSound } from './recording-keep'

type Heard = (sound: Float32Array) => void

/** The microphone, live, as a stream with a single track. */
export class SoundStream {
  private readonly listeners = new Set<Heard>()
  private readonly sound = recorder?.addListener('sound', ({ data }) => {
    const sound = Float32Array.from(new Int16Array(data), sample => sample / 32768)
    for (const listener of [...this.listeners]) listener(sound)
  })
  private readonly track = {
    kind: 'audio', addEventListener: () => {},
    stop: () => { this.sound?.remove(); this.listeners.clear(); recorder?.close() },
  }

  /**
   * Hear the microphone.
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
}

/** `navigator.mediaDevices`; absent where the app has no recorder. As on the mobile web there is no `getDisplayMedia`, so a recording is the microphone and nothing asks to share the screen. */
export const mediaDevices = recorder === null ? undefined : {
  getUserMedia: async (): Promise<SoundStream> => {
    if (!(await requestRecordingPermissionsAsync()).granted) throw new DOMException('The microphone is not allowed', 'NotAllowedError')
    await recorder?.openMicrophone()
    return new SoundStream()
  },
}

/** `navigator.wakeLock`: keeps the screen on while the app is in front. */
export const wakeLock = {
  request: async (): Promise<{ released: boolean; release(): Promise<void> }> => {
    await activateKeepAwakeAsync('page')
    const lock = { released: false, release: async (): Promise<void> => { lock.released = true; await deactivateKeepAwake('page') } }
    return lock
  },
}

/** Saves what is being recorded as one AAC file. */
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
    this.started = recorder?.startFile(this.options.audioBitsPerSecond ?? 32_000, nextSound()) ?? Promise.resolve()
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
