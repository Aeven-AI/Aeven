/**
 * Dictation's microphone half (`ui-voice-input` `capture.ts`) over the phone's audio stream: the same high-pass,
 * 16 kHz frames and voice detection as the web client's audio worklet, so only speech is kept.
 */

import { AudioModule, requestRecordingPermissionsAsync, setAudioModeAsync } from 'expo-audio'
import { CaptureError, chunksToWav, type VoiceDetection } from '../../../packages/client/ui-voice-input/src/client/capture'

export * from '../../../packages/client/ui-voice-input/src/client/capture'

const FRAME = 320
type Stream = InstanceType<typeof AudioModule.AudioStream>

/** The latest microphone samples, as the waveform reads them. */
class Meter {
  readonly fftSize = 1024
  private latest = new Float32Array(1024)
  push(samples: Float32Array): void {
    const next = new Float32Array(1024)
    if (samples.length >= 1024) next.set(samples.subarray(samples.length - 1024))
    else { next.set(this.latest.subarray(samples.length)); next.set(samples, 1024 - samples.length) }
    this.latest = next
  }
  getByteTimeDomainData(out: Uint8Array): void { for (let at = 0; at < out.length; at++) out[at] = Math.max(0, Math.min(255, Math.round(128 + (this.latest[at] ?? 0) * 128))) }
}

/** One microphone acquisition: speech frames for transcription, and a meter for the waveform. */
export class Capture {
  private stream: Stream | undefined
  private listener: { remove(): void } | undefined
  private meter: Meter | undefined
  private chunks: Int16Array[] = []
  private samples = 0
  private released = false
  private rest = new Float32Array(0)
  private at = 0
  private frame: number[] = []
  private before = 0
  private filtered = 0
  private talking = false
  private silence = 0
  private preRoll: Int16Array[] = []

  constructor(private readonly detection: VoiceDetection, private readonly maxSamples: number, private readonly onLimit: () => void) {}

  get analyser(): AnalyserNode | undefined { return this.meter as unknown as AnalyserNode | undefined }

  async start(): Promise<void> {
    const permission = await requestRecordingPermissionsAsync()
    if (!permission.granted) throw new CaptureError('permission')
    if (this.released) return
    await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true })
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
    const rc = 1 / (2 * Math.PI * this.detection.highPassHz)
    const pass = rc / (rc + 1 / sampleRate)
    const clean = new Float32Array(mono.length)
    for (let at = 0; at < mono.length; at++) {
      const sample = mono[at] ?? 0
      this.filtered = sample - this.before + pass * this.filtered
      this.before = sample
      clean[at] = this.filtered
    }
    const merged = new Float32Array(this.rest.length + clean.length)
    merged.set(this.rest)
    merged.set(clean, this.rest.length)
    const ratio = sampleRate / 16000
    while (this.at + 1 < merged.length) {
      const index = Math.floor(this.at)
      const low = merged[index] ?? 0
      this.frame.push(low + ((merged[index + 1] ?? low) - low) * (this.at - index))
      if (this.frame.length === FRAME) this.detect(this.frame.splice(0, FRAME))
      this.at += ratio
    }
    const from = Math.max(0, Math.floor(this.at))
    this.rest = merged.slice(from)
    this.at -= from
  }

  private detect(frame: readonly number[]): void {
    const rms = Math.sqrt(frame.reduce((sum, sample) => sum + sample * sample, 0) / FRAME)
    const wasTalking = this.talking
    if (!this.talking && rms >= this.detection.startThreshold) { this.talking = true; this.silence = 0 } else if (this.talking) {
      if (rms >= this.detection.stopThreshold) this.silence = 0
      else if (++this.silence >= Math.max(1, Math.round(this.detection.hangoverMs / 20))) { this.talking = false; this.silence = 0 }
    }
    const samples = Int16Array.from(frame, (value) => { const x = Math.max(-1, Math.min(1, value)); return x < 0 ? x * 0x8000 : x * 0x7fff })
    if (this.talking) {
      if (!wasTalking) for (const held of this.preRoll.splice(0)) this.keep(held)
      this.keep(samples)
      return
    }
    this.preRoll.push(samples)
    if (this.preRoll.length > Math.max(0, Math.round(this.detection.preRollMs / 20))) this.preRoll.shift()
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
