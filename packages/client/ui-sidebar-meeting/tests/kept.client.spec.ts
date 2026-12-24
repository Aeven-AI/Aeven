import { describe, expect, it, vi, type Mock } from 'vitest'
import { keepRecordings, type LeftRecording, type RecordingKeep } from '../src/client/kept.ts'
import type { RecorderSnapshot, Segment } from '../src/client/recorder.ts'

const segment = (id: number, text: string): Segment => ({ id, speaker: 'me', startedAt: 1000 + id, text })

/** A Recorder whose state the test sets, and an app's store. */
function setUp(left: readonly LeftRecording[] = [], save = vi.fn(() => Promise.resolve())) {
  let state = { phase: 'idle', startedAt: null, stoppedAt: null, segments: [], saved: null } as unknown as RecorderSnapshot
  const listeners = new Set<() => void>()
  const keep = { keep: vi.fn(), drop: vi.fn(), left: () => Promise.resolve(left) } satisfies RecordingKeep
  const stop = keepRecordings(keep, {
    getSnapshot: () => state, subscribe: (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
  }, save)
  const set = (next: Partial<RecorderSnapshot>): void => { state = { ...state, ...next }; for (const listener of listeners) listener() }
  return { keep, save, set, stop }
}

describe('kept recordings', () => {
  it('keeps each transcript of the recording under way until it is saved', () => {
    const { keep, set } = setUp()
    const first = [segment(1, 'Hello')]
    set({ phase: 'recording', startedAt: 1000 })
    set({ segments: first })
    set({ pending: 1 })
    expect(keep.keep.mock.calls).toEqual([[{ startedAt: 1000, segments: first }]])
    set({ phase: 'finishing', stoppedAt: 9000 })
    set({ phase: 'done', saved: 'saving' })
    set({ saved: 'failed' })
    expect(keep.drop).not.toHaveBeenCalled()
    set({ saved: 'saved' })
    expect(keep.drop).toHaveBeenCalledOnce()
  })

  it('deletes a recording that ends without speech or is discarded', () => {
    const { keep, set } = setUp()
    set({ phase: 'recording', startedAt: 1000 })
    set({ phase: 'done' })
    expect(keep.drop).toHaveBeenCalledOnce()
    set({ phase: 'recording' })
    set({ phase: 'idle' })
    expect(keep.drop).toHaveBeenCalledTimes(2)
  })

  it('saves what an earlier run left, and leaves for later what cannot be saved', async () => {
    const left = (startedAt: number): LeftRecording & { drop: Mock<() => void> } =>
      ({ startedAt, durationMs: 5000, segments: [segment(1, 'Hello')], audio: new Blob(['sound']), drop: vi.fn<() => void>() })
    const [offline, fine] = [left(1000), left(2000)]
    const save = vi.fn(() => Promise.resolve()).mockRejectedValueOnce(new Error('offline'))
    setUp([offline, fine], save)
    await vi.waitFor(() => { expect(fine.drop).toHaveBeenCalledOnce() })
    expect(offline.drop).not.toHaveBeenCalled()
    expect(save).toHaveBeenLastCalledWith({ startedAt: 2000, stoppedAt: 7000, segments: fine.segments }, fine.audio)
  })
})
