/**
 * Recordings an app keeps in case the system ends it while it records. The app sets `window.avnRecordingKeep` and stores
 * the sound itself; without it, as in a browser, a recording that is cut off is gone.
 */
import type { MeetingRecorder, RecorderSnapshot } from './recorder.ts'

/** What a kept recording holds beside its sound. */
export type KeptRecording = Pick<RecorderSnapshot, 'segments'> & { readonly startedAt: number }

/** A recording an earlier run of the app did not get to save. */
export interface LeftRecording extends KeptRecording {
  /** Length of its sound. */
  readonly durationMs: number
  readonly audio: Blob
  /** Delete it. */
  drop(): void
}

/** Where the app keeps the signed-in reader's recordings. */
export interface RecordingKeep {
  /**
   * Keep the recording under way.
   * @param recording - its transcript so far, which replaces the one kept before.
   */
  keep(recording: KeptRecording): void
  /** Delete the recording under way: it was saved or discarded. */
  drop(): void
  /**
   * Find what earlier runs left.
   * @returns the recordings that hold sound and a transcript.
   */
  left(): Promise<readonly LeftRecording[]>
}

/**
 * Keep the transcript of the recording under way, and save what earlier runs left.
 * @param keep - the app's store.
 * @param recorder - the Recorder.
 * @param save - saves a recording to the account.
 * @returns disposer that stops keeping.
 */
export function keepRecordings(
  keep: RecordingKeep, recorder: Pick<MeetingRecorder, 'subscribe' | 'getSnapshot'>,
  save: (recording: Pick<RecorderSnapshot, 'startedAt' | 'stoppedAt' | 'segments'>, audio: Blob) => Promise<unknown>,
): () => void {
  void (async () => {
    for (const recording of await keep.left()) {
      const { startedAt, segments, durationMs, audio } = recording
      // What cannot be saved now, such as without a connection, waits for the next start.
      await save({ startedAt, stoppedAt: startedAt + durationMs, segments }, audio).then(() => { recording.drop() }, () => {})
    }
  })()
  let kept: RecorderSnapshot['segments'] = []
  return recorder.subscribe(() => {
    const { phase, startedAt, segments, saved } = recorder.getSnapshot()
    if (phase === 'idle' || saved === 'saved' || (phase === 'done' && saved === null)) { kept = []; keep.drop(); return }
    if (startedAt === null || segments === kept || segments.length === 0) return
    kept = segments
    keep.keep({ startedAt, segments })
  })
}
