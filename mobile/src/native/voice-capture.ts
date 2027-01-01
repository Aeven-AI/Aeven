/**
 * Dictation's microphone half (`ui-voice-input` `capture.ts`) over the phone's audio stream: the same speech frames as
 * the web client's audio worklet, so only speech is kept.
 */

import { AudioModule, requestRecordingPermissionsAsync, setAudioModeAsync } from 'expo-audio'
import { CaptureError, chunksToWav, type VoiceDetection } from '../../../packages/client/ui-voice-input/src/client/capture'
import { Meter, SpeechFrames } from './speech-frames'

export * from '../../../packages/client/ui-voice-input/src/client/capture'

type Stream = InstanceType<typeof AudioModule.AudioStream>

/** One microphone acquisition: speech frames for transcription, and a meter for the waveform. */
export class Capture {
  private stream: Stream | undefined
  private listener: { remove(): void } | undefined
  private meter: Meter | undefined
  private chunks: Int16Array[] = []
  private samples = 0
  private released = false
  private readonly speech: SpeechFrames

  constructor(detection: VoiceDetection, private readonly maxSamples: number, private readonly onLimit: () => void) {
    this.speech = new SpeechFrames(detection, (samples) => { this.keep(samples) })
  }

  get analyser(): AnalyserNode | undefined { return this.meter as unknown as AnalyserNode | undefined }

  async start(): Promise<void> {
    const permission = await requestRecordingPermissionsAsync()
    if (!permission.granted) throw new CaptureError('permission')
    if (this.released) return
    await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true })
    // Released meanwhile, which has set the mode back: the microphone stays shut.
    if (this.released) return
    const stream = new AudioModule.AudioStream({ sampleRate: 16000, channels: 1, encoding: 'float32' })
    this.stream = stream
    this.meter = new Meter()
    this.listener = stream.addListener('audioStreamBuffer', ({ data, sampleRate, channels }) => { this.take(new Float32Array(data), sampleRate, channels) })
    try { await stream.start() } catch (error) { await this.release(); throw error }
    if (this.released) stream.stop()
  }

  private take(input: Float32Array, sampleRate: number, channels: number): void {
    const mono = channels === 1 ? input : new Float32Array(Math.floor(input.length / channels))
    if (channels > 1) for (let at = 0; at < mono.length; at++) { let sum = 0; for (let channel = 0; channel < channels; channel++) sum += input[at * channels + channel] ?? 0; mono[at] = sum / channels }
    this.meter?.push(mono)
    this.speech.take(mono, sampleRate)
  }

  private keep(samples: Int16Array): void {
    if (this.samples >= this.maxSamples) return
    this.chunks.push(samples)
    this.samples += samples.length
    if (this.samples >= this.maxSamples) this.onLimit()
  }

  finish(): Uint8Array<ArrayBuffer> | undefined {
    this.end()
    const kept = this.chunks.splice(0)
    return this.samples === 0 ? undefined : chunksToWav(kept, kept.reduce((sum, chunk) => sum + chunk.length, 0))
  }

  private end(): void {
    this.listener?.remove()
    this.listener = undefined
    if (this.stream?.isStreaming === true) this.stream.stop()
    this.stream = undefined
  }

  async release(): Promise<void> {
    if (this.released) return
    this.released = true
    this.end()
    this.chunks = []
    this.meter = undefined
    await setAudioModeAsync({ allowsRecording: false, playsInSilentMode: true })
  }
}
