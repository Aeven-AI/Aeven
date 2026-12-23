/** Records the microphone; see `RecorderModule.kt` and `MeetingRecorderModule.swift`. */

import { requireOptionalNativeModule } from 'expo'
import { AppRegistry } from 'react-native'

interface NativeRecorder {
  openMicrophone(): Promise<void>
  close(): void
  /** @param bits - bits of the file for each second of sound. */
  startFile(bits: number): Promise<void>
  stopFile(): Promise<{ readonly uri: string; readonly size: number } | null>
  /** 16 kHz mono 16-bit sound. */
  addListener(name: 'sound', heard: (part: { readonly data: ArrayBuffer }) => void): { remove(): void }
}

/** Absent where the app has no recorder. */
export const recorder: NativeRecorder | null = requireOptionalNativeModule<NativeRecorder>('AevenRecorder')

// Runs for as long as the native side records, which ends it.
AppRegistry.registerHeadlessTask('AevenRecording', () => () => new Promise<void>(() => {}))
