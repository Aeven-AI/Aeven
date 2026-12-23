/** Records the microphone and, on Android with the system's consent, the sound other apps play; see `RecorderModule.kt`. */

import { requireOptionalNativeModule } from 'expo'
import { AppRegistry } from 'react-native'

export type SoundSource = 'me' | 'them'

interface NativeRecorder {
  /** Whether the phone can record other apps' sound. */
  readonly recordsSystem: boolean
  /** @returns false when the person declines. */
  openSystem(): Promise<boolean>
  openMicrophone(): Promise<void>
  close(source: SoundSource): void
  /** @param bits - bits of the file for each second of sound. */
  startFile(bits: number): Promise<void>
  stopFile(): Promise<{ readonly uri: string; readonly size: number } | null>
  /** 16 kHz mono 16-bit sound. */
  addListener(name: 'sound', heard: (part: { readonly source: SoundSource; readonly data: ArrayBuffer }) => void): { remove(): void }
  /** The system ended a source, such as by its own stop button. */
  addListener(name: 'ended', heard: (event: { readonly source: SoundSource }) => void): { remove(): void }
}

/** Absent where the app has no recorder yet (iOS). */
export const recorder: NativeRecorder | null = requireOptionalNativeModule<NativeRecorder>('AevenRecorder')

// Runs for as long as the native side records, which ends it.
AppRegistry.registerHeadlessTask('AevenRecording', () => () => new Promise<void>(() => {}))
