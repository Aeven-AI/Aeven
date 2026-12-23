/** Whisper on the phone; see `WhisperModule.kt`. */

import { requireOptionalNativeModule } from 'expo'

interface NativeWhisper {
  /** Whether this phone can run the recognizer. */
  readonly available: boolean
  /** Load the model and the voice detection model; they stay in memory until `unload`. */
  load(model: string, vad: string): Promise<void>
  unload(): Promise<void>
  /**
   * @param language - `auto` or one of Whisper's language codes.
   * @param wav - a 16 kHz mono 16-bit WAV in base64.
   * @returns the reply line of the desktop's worker, as JSON.
   */
  transcribe(language: string, wav: string): Promise<string>
  /** End the transcription that is running. */
  cancel(): void
  sha256(path: string): Promise<string>
}

const native = requireOptionalNativeModule<NativeWhisper>('AevenWhisper')
/** Absent where the phone cannot run it. */
export const whisper: NativeWhisper | null = native?.available === true ? native : null
