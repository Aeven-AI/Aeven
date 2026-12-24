/** Finds speech in live sound as the web client's audio worklets do: high-pass, 16 kHz, 20 ms frames and loudness with hysteresis. */

const FRAME = 320

/** Tuning of the detection, as the web client's captures state it. */
export interface Detection {
  readonly startThreshold: number
  readonly stopThreshold: number
  readonly hangoverMs: number
  readonly preRollMs: number
  readonly highPassHz: number
}

/** The latest samples of a source, as a waveform or level meter reads them. */
export class Meter {
  readonly fftSize = 1024
  private latest = new Float32Array(1024)
  push(samples: Float32Array): void {
    const next = new Float32Array(1024)
    if (samples.length >= 1024) next.set(samples.subarray(samples.length - 1024))
    else { next.set(this.latest.subarray(samples.length)); next.set(samples, 1024 - samples.length) }
    this.latest = next
  }
  getFloatTimeDomainData(out: Float32Array): void { out.set(this.latest.subarray(Math.max(0, 1024 - out.length))) }
  getByteTimeDomainData(out: Uint8Array): void { for (let at = 0; at < out.length; at++) out[at] = Math.max(0, Math.min(255, Math.round(128 + (this.latest[at] ?? 0) * 128))) }
}

/** Cuts one mono source into the frames that hold speech. */
export class SpeechFrames {
  private rest = new Float32Array(0)
  private at = 0
  private frame: number[] = []
  private before = 0
  private filtered = 0
  private talking = false
  private silence = 0
  private preRoll: Int16Array[] = []

  /**
   * @param detection - the tuning.
   * @param onFrame - receives each 16-bit frame with speech, and the ones just before it.
   * @param onPause - told when talking stops.
   */
  constructor(private readonly detection: Detection, private readonly onFrame: (samples: Int16Array) => void, private readonly onPause: () => void = () => {}) {}

  /**
   * Take the next samples.
   * @param mono - samples between -1 and 1.
   * @param sampleRate - samples for each second.
   */
  take(mono: Float32Array, sampleRate: number): void {
    const rc = 1 / (2 * Math.PI * this.detection.highPassHz)
    const pass = rc / (rc + 1 / sampleRate)
    const merged = new Float32Array(this.rest.length + mono.length)
    merged.set(this.rest)
    for (let at = 0; at < mono.length; at++) {
      const sample = mono[at] ?? 0
      this.filtered = sample - this.before + pass * this.filtered
      this.before = sample
      merged[this.rest.length + at] = this.filtered
    }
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
      if (!wasTalking) for (const held of this.preRoll.splice(0)) this.onFrame(held)
      this.onFrame(samples)
      return
    }
    this.preRoll.push(samples)
    if (this.preRoll.length > Math.max(0, Math.round(this.detection.preRollMs / 20))) this.preRoll.shift()
    if (wasTalking) this.onPause()
  }
}
