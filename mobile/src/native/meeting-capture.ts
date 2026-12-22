/** The Recorder's utterances (`ui-sidebar-meeting` `capture.ts`) over the phone's own recorder instead of an audio worklet. */

import { MEETING_VOICE_DETECTION, type Utterance } from '../../../packages/client/ui-sidebar-meeting/src/client/capture'
import { chunksToWav } from '../../../packages/client/ui-voice-input/src/client/capture'
import type { SoundStream } from './sound-streams'
import { Meter, SpeechFrames } from './speech-frames'

export * from '../../../packages/client/ui-sidebar-meeting/src/client/capture'

/** The phone's recorder needs no worklet. */
export function loadUtteranceWorklet(): Promise<void> { return Promise.resolve() }

/** One live source feeding utterances: the microphone, or what other apps play. */
export class UtteranceSource {
  private readonly meter = new Meter()
  private readonly speech: SpeechFrames
  private readonly stopHearing: () => void
  private frames: Int16Array[] = []
  private samples = 0
  private startedAt = 0
  /** Samples since talking stopped, while an utterance too short to hand over waits. The sound tells the time: timers stand still while the screen is off. */
  private pause: number | undefined

  constructor(
    _context: AudioContext, stream: MediaStream,
    private readonly limits: { readonly minSamples: number; readonly maxSamples: number; readonly pauseMs: number },
    private readonly onUtterance: (utterance: Utterance) => void,
  ) {
    this.speech = new SpeechFrames(MEETING_VOICE_DETECTION, (frame) => { this.keep(frame) }, () => { this.paused() })
    this.stopHearing = (stream as unknown as SoundStream).hear((sound) => {
      this.meter.push(sound)
      this.speech.take(sound, 16_000)
      if (this.pause !== undefined && (this.pause += sound.length) >= this.limits.pauseMs * 16) this.flush()
    })
  }

  get analyser(): AnalyserNode { return this.meter as unknown as AnalyserNode }

  private keep(frame: Int16Array): void {
    this.pause = undefined
    if (this.samples === 0) this.startedAt = Date.now() - MEETING_VOICE_DETECTION.preRollMs
    this.frames.push(frame)
    this.samples += frame.length
    if (this.samples >= this.limits.maxSamples) this.flush()
  }

  private paused(): void {
    if (this.samples >= this.limits.minSamples) this.flush()
    else this.pause ??= 0
  }

  /** Hand over the utterance in progress, if any. */
  flush(): void {
    this.pause = undefined
    if (this.samples === 0) return
    const wav = chunksToWav(this.frames.splice(0), this.samples)
    this.samples = 0
    this.onUtterance({ wav, startedAt: this.startedAt })
  }

  /** Stop hearing the source; the utterance in progress is handed over first. */
  close(): void {
    this.stopHearing()
    this.flush()
  }

  /** Stop hearing the source without handing over the utterance in progress. */
  drop(): void {
    this.stopHearing()
    this.pause = undefined
    this.frames = []
    this.samples = 0
  }
}
