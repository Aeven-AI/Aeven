/** The camera dialog's device half (`ui-conversation` `input/camera/capture.ts`) over the phone's camera. */

import { Camera, type CameraView } from 'expo-camera'
import { fileAt } from '../dom/blob'
import { CameraError, type CameraFacing, type ClipRecorder } from '../../../packages/client/ui-conversation/src/client/input/camera/capture'

export * from '../../../packages/client/ui-conversation/src/client/input/camera/capture'

/** The camera as the dialog's stream; the `<video>` that takes it draws the preview. */
export class CameraStream {
  view: CameraView | null = null
  /** What the shutter does next; a clip needs the camera in its recording mode. */
  mode: 'picture' | 'video' = 'picture'
  /** Redraws the preview after a change here; set by the element that draws it. */
  redraw: () => void = () => {}
  private opened: (() => void) | undefined
  private live = new Promise<void>((resolve) => { this.opened = resolve })
  /** `sound` says whether a clip records the microphone; a clip may turn it on when it starts. */
  constructor(readonly facing: 'front' | 'back', public sound: boolean) {}
  ready(): void { this.opened?.() }
  whenReady(): Promise<void> { return this.live }
  async use(mode: 'picture' | 'video', sound = this.sound): Promise<CameraView> {
    if (this.mode !== mode || this.sound !== sound) {
      this.live = new Promise<void>((resolve) => { this.opened = resolve })
      this.mode = mode
      this.sound = sound
      this.redraw()
      // A camera that switches modes without reopening reports nothing.
      await Promise.race([this.live, new Promise<void>((resolve) => { setTimeout(resolve, 800) })])
    }
    if (this.view === null) throw new CameraError('unavailable')
    return this.view
  }
  getTracks(): { stop(): void }[] { return [{ stop: () => { this.view = null } }] }
}

/** The microphone is asked for when a clip starts: a photo needs none. */
export async function openCamera(facing: CameraFacing): Promise<MediaStream> {
  const permission = await Camera.requestCameraPermissionsAsync()
  if (!permission.granted) throw new CameraError('permission')
  const microphone = await Camera.getMicrophonePermissionsAsync()
  return new CameraStream(facing === 'user' ? 'front' : 'back', microphone.granted) as unknown as MediaStream
}

export async function grabFrame(video: HTMLVideoElement, name: string): Promise<File> {
  const stream = (video as unknown as { srcObject: CameraStream | null }).srcObject
  if (stream === null) throw new Error('camera: no frame yet')
  const picture = await (await stream.use('picture')).takePictureAsync({ quality: 0.9, exif: false, skipProcessing: false })
  return fileAt(picture.uri, name, 'image/jpeg') as unknown as File
}

export function clipMediaType(): string | null { return 'video/mp4' }

/** A clip ended sooner than this after its start may hold no frame, which Android reports as a failure. */
const SHORTEST_CLIP_MS = 500
/** How long a stop is given before it is asked for again. */
const STOP_AGAIN_MS = 300

const wait = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms) })

export function startClipRecorder(live: MediaStream, name: string): ClipRecorder {
  const stream = live as unknown as CameraStream
  const recording = (async () => {
    // A clip without the microphone is recorded silent, as in the browser.
    const view = await stream.use('video', stream.sound || (await Camera.requestMicrophonePermissionsAsync()).granted)
    return { view, since: Date.now(), done: view.recordAsync() }
  })()
  const file = recording.then(async ({ done }) => {
    const clip = await done
    if (clip === undefined) throw new CameraError('unavailable')
    return fileAt(clip.uri, `${name}.mp4`, 'video/mp4') as unknown as File
  })
  let over = false
  // A recording that fails before anyone stops it is reported by the stop.
  file.then(() => { over = true }, () => { over = true })
  return {
    mediaType: 'video/mp4',
    stop: async () => {
      const { view, since } = await recording
      await wait(Math.max(0, since + SHORTEST_CLIP_MS - Date.now()))
      // The camera starts a recording on a thread of its own and ignores a stop that arrives before it. A closed dialog takes the view away.
      while (!over && stream.view === view) {
        view.stopRecording()
        await Promise.race([file.catch(() => undefined), wait(STOP_AGAIN_MS)])
      }
      return await file
    },
  }
}
