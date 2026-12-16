import type { RecordingId } from '@aeven/api-speech-to-text/types'
import { describe, expect, it } from 'vitest'
import { MeetingRecorder, type RecorderSnapshot } from '../src/client/recorder.ts'

const shown = 'a6f1c2d4-0000-4000-8000-000000000001' as RecordingId
const other = 'a6f1c2d4-0000-4000-8000-000000000002' as RecordingId

/** A recorder whose done view shows the saved recording `shown`. */
function finished(): MeetingRecorder {
  const recorder = new MeetingRecorder(
    { catalog: () => Promise.reject(new Error('unused')), transcribe: () => Promise.reject(new Error('unused')) },
    { ready: () => false, diarize: () => Promise.reject(new Error('unused')) },
    () => Promise.resolve(shown),
  )
  const done: RecorderSnapshot = {
    phase: 'done', startedAt: 1, stoppedAt: 2, segments: [], pending: 0, system: null, error: null,
    saved: 'saved', recording: shown, audio: new Blob(['audio']),
  }
  ;(recorder as unknown as { set(next: RecorderSnapshot): void }).set(done)
  return recorder
}

describe('deleting the recording the Recorder shows', () => {
  it('returns the Recorder to its start view', () => {
    const recorder = finished()
    recorder.forget(shown)
    expect(recorder.getSnapshot()).toMatchObject({ phase: 'idle', recording: null, audio: null, saved: null })
  })

  it('keeps the done view when another recording is deleted', () => {
    const recorder = finished()
    recorder.forget(other)
    expect(recorder.getSnapshot()).toMatchObject({ phase: 'done', recording: shown, saved: 'saved' })
  })
})
