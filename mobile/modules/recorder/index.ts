/** Records the microphone; see `RecorderModule.kt` and `MeetingRecorderModule.swift`. */

import { requireOptionalNativeModule } from 'expo'
import { AppRegistry } from 'react-native'

/** A finished sound file. */
interface Sound { readonly uri: string; readonly size: number; readonly seconds: number }

interface NativeRecorder {
  openMicrophone(): Promise<void>
  close(): void
  /**
   * Write the sound to a file that can be read however far it got.
   * @param bits - bits of the file for each second of sound.
   * @param address - the file, ending in `.aac`.
   */
  startFile(bits: number, address: string): Promise<void>
  /** End the file and make an M4A file beside it; null without sound. */
  stopFile(): Promise<Sound | null>
  /** Make the M4A file from an `.aac` file an earlier run of the app left behind; null without sound. */
  finishFile(address: string): Promise<Sound | null>
  /** 16 kHz mono 16-bit sound. */
  addListener(name: 'sound', heard: (part: { readonly data: ArrayBuffer }) => void): { remove(): void }
}

/** Absent where the app has no recorder. */
export const recorder: NativeRecorder | null = requireOptionalNativeModule<NativeRecorder>('AevenRecorder')

// Runs for as long as the native side records, which ends it.
AppRegistry.registerHeadlessTask('AevenRecording', () => () => new Promise<void>(() => {}))
