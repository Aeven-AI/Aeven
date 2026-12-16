/**
 * The Recorder's speaker diarizer: the Host's when it has one, else the browser's
 * (`@aeven/speaker-diarization-web`) when the page provides it. The browser diarizer starts when a
 * Recorder pane first observes the state, so a page that never shows the Recorder loads nothing.
 */
import type { ObservableSnapshot } from '@aeven/client-store'
import type { DiarizationState, SpeakerSegment } from '@aeven/api-speech-to-text/types'
// Type-only: pulls the browser diarizer's Context merge and service type.
import type { BrowserDiarization } from '@aeven/speaker-diarization-web/client'
import { utteranceSamples, wavBase64, type Utterance } from './capture.ts'
import type { RemoteResult } from '@aeven/typert-protocol'

/** The Host diarizer as the Recorder reaches it. */
export interface HostDiarizer {
  /** The Host diarizer's followed state; null before the first observation. */
  readonly state: ObservableSnapshot<DiarizationState | null>
  /** Start or join the Host's model download. */
  prepare(): void
  /**
   * Diarize one recording on the Host.
   * @param audioBase64 - the WAV, base64-encoded.
   * @param signal - cancels the request.
   * @returns the Remote result.
   */
  diarize(audioBase64: string, signal: AbortSignal): Promise<RemoteResult<SpeakerSegment[]>>
}

/** The diarizer the Recorder uses. */
export interface MeetingDiarizer {
  /** The state the pane shows. */
  readonly state: ObservableSnapshot<DiarizationState | null>
  /** Start or join the model download. */
  prepare(): void
  /** Whether a request is served now. */
  ready(): boolean
  /**
   * Split one utterance by voice.
   * @param utterance - the utterance.
   * @param signal - cancels the request.
   * @returns its stretches, or undefined when diarization failed.
   */
  diarize(utterance: Utterance, signal: AbortSignal): Promise<readonly SpeakerSegment[] | undefined>
}

/**
 * Combine the Host diarizer with the browser one.
 * @param host - the Host diarizer.
 * @param browser - the page's browser diarizer, read when needed; undefined when not composed.
 * @returns the Recorder's diarizer.
 */
export function meetingDiarizer(host: HostDiarizer, browser: () => BrowserDiarization | undefined): MeetingDiarizer {
  const local = (): BrowserDiarization | undefined => host.state.getSnapshot()?.phase === 'unavailable' ? browser() : undefined
  const state: ObservableSnapshot<DiarizationState | null> = {
    getSnapshot: () => {
      const hosted = host.state.getSnapshot()
      return hosted?.phase === 'unavailable' ? browser()?.state.getSnapshot() ?? hosted : hosted
    },
    subscribe: (listener) => {
      let detach: (() => void) | undefined
      const attach = (): void => {
        const diarizer = local()
        if (diarizer === undefined || detach !== undefined) return
        detach = diarizer.state.subscribe(listener)
        diarizer.start()
      }
      attach()
      const stop = host.state.subscribe(() => {
        attach()
        listener()
      })
      return () => {
        stop()
        detach?.()
      }
    },
  }
  return {
    state,
    prepare: () => {
      const diarizer = local()
      if (diarizer === undefined) host.prepare()
      else diarizer.prepare()
    },
    ready: () => state.getSnapshot()?.phase === 'ready',
    diarize: async (utterance, signal) => {
      const diarizer = local()
      if (diarizer !== undefined) {
        try {
          return await diarizer.diarize(utteranceSamples(utterance), signal)
        } catch {
          // A failed or cancelled browser request leaves the utterance unlabelled, as a failed Host request does.
          return undefined
        }
      }
      const result = await host.diarize(wavBase64(utterance.wav), signal)
      return result.ok ? result.value : undefined
    },
  }
}
