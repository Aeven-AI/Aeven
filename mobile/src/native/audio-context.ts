/** The part of Web Audio that plays decoded sounds one after another, as read-aloud schedules its sentences. */

import { createAudioPlayer, setAudioModeAsync, type AudioPlayer } from 'expo-audio'
import { createObjectURL, NativeBlob, revokeObjectURL } from '../dom/blob'

class Sound {
  constructor(readonly player: AudioPlayer, readonly duration: number, readonly address: string) {}
}

export class NativeAudioContext {
  readonly destination = {}
  state: 'running' | 'suspended' | 'closed' = 'running'
  private base = 0
  private since = performance.now()
  readonly sources = new Set<Source>()

  get currentTime(): number { return this.state === 'running' ? this.base + (performance.now() - this.since) / 1000 : this.base }

  async decodeAudioData(data: ArrayBuffer): Promise<Sound> {
    await setAudioModeAsync({ playsInSilentMode: true })
    const address = createObjectURL(new NativeBlob([data], { type: kindOf(new Uint8Array(data)) }))
    const player = createAudioPlayer({ uri: address }, { updateInterval: 100 })
    if (!player.isLoaded) await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { listener.remove(); player.remove(); revokeObjectURL(address); reject(new Error('The sound could not be decoded')) }, 10_000)
      const listener = player.addListener('playbackStatusUpdate', (status) => { if (!status.isLoaded) return; clearTimeout(timer); listener.remove(); resolve() })
    })
    return new Sound(player, player.duration, address)
  }
  createBufferSource(): Source { return new Source(this) }
  /** The phone's recorder mixes and meters by itself (`sound-streams.ts`), so a recording's graph has nothing to do. */
  createMediaStreamDestination(): { readonly stream: object } { return { stream: {} } }
  createMediaStreamSource(): { connect(): void; disconnect(): void } { return { connect: () => {}, disconnect: () => {} } }
  suspend(): Promise<void> {
    if (this.state === 'running') { this.base = this.currentTime; this.state = 'suspended'; for (const source of this.sources) source.hold() }
    return Promise.resolve()
  }
  resume(): Promise<void> {
    if (this.state === 'suspended') { this.since = performance.now(); this.state = 'running'; for (const source of this.sources) source.go() }
    return Promise.resolve()
  }
  close(): Promise<void> { this.state = 'closed'; for (const source of [...this.sources]) source.stop(); return Promise.resolve() }
}

class Source {
  buffer: Sound | null = null
  onended: (() => void) | null = null
  private when = 0
  private timer: ReturnType<typeof setTimeout> | undefined
  private begun = false
  private over = false
  constructor(private readonly context: NativeAudioContext) {}
  connect(): void {}
  disconnect(): void {}
  start(when = 0): void {
    this.when = when
    this.context.sources.add(this)
    this.buffer?.player.addListener('playbackStatusUpdate', (status) => { if (status.didJustFinish) this.end() })
    this.go()
  }
  go(): void {
    if (this.over || this.context.state !== 'running') return
    if (this.begun) { this.buffer?.player.play(); return }
    this.timer = setTimeout(() => { this.begun = true; this.buffer?.player.play() }, Math.max(0, (this.when - this.context.currentTime) * 1000))
  }
  hold(): void { clearTimeout(this.timer); if (this.begun) this.buffer?.player.pause() }
  stop(): void { this.end() }
  private end(): void {
    if (this.over) return
    this.over = true
    clearTimeout(this.timer)
    this.context.sources.delete(this)
    if (this.buffer !== null) { this.buffer.player.remove(); revokeObjectURL(this.buffer.address) }
    this.onended?.()
  }
}

/** The container of a sound by its first bytes; players pick their decoder by the file's extension. */
function kindOf(bytes: Uint8Array): string {
  const head = String.fromCharCode(...bytes.subarray(0, 4))
  return head === 'RIFF' ? 'audio/wav' : head === 'OggS' ? 'audio/ogg' : String.fromCharCode(...bytes.subarray(4, 8)) === 'ftyp' ? 'audio/mp4' : 'audio/mpeg'
}
