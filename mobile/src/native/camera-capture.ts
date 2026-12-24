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
  constructor(readonly facing: 'front' | 'back', readonly sound: boolean) {}
  ready(): void { this.opened?.() }
  whenReady(): Promise<void> { return this.live }
  async use(mode: 'picture' | 'video'): Promise<CameraView> {
    if (this.mode !== mode) {
      this.live = new Promise<void>((resolve) => { this.opened = resolve })
      this.mode = mode
      this.redraw()
      // A camera that switches modes without reopening reports nothing.
      await Promise.race([this.live, new Promise<void>((resolve) => { setTimeout(resolve, 800) })])
    }
    if (this.view === null) throw new CameraError('unavailable')
    return this.view
  }
  getTracks(): { stop(): void }[] { return [{ stop: () => { this.view = null } }] }
}

export async function openCamera(facing: CameraFacing): Promise<MediaStream> {
  const permission = await Camera.requestCameraPermissionsAsync()
  if (!permission.granted) throw new CameraError('permission')
  const microphone = await Camera.requestMicrophonePermissionsAsync()
  return new CameraStream(facing === 'user' ? 'front' : 'back', microphone.granted) as unknown as MediaStream
}

export async function grabFrame(video: HTMLVideoElement, name: string): Promise<File> {
  const stream = (video as unknown as { srcObject: CameraStream | null }).srcObject
  if (stream === null) throw new Error('camera: no frame yet')
  const picture = await (await stream.use('picture')).takePictureAsync({ quality: 0.9, exif: false, skipProcessing: false })
  return fileAt(picture.uri, name, 'image/jpeg') as unknown as File
}

export function clipMediaType(): string | null { return 'video/mp4' }

export function startClipRecorder(live: MediaStream, name: string): ClipRecorder {
  const stream = live as unknown as CameraStream
  const recording = stream.use('video').then(async view => ({ view, done: view.recordAsync() }))
  const file = recording.then(async ({ done }) => {
    const clip = await done
    if (clip === undefined) throw new CameraError('unavailable')
    return fileAt(clip.uri, `${name}.mp4`, 'video/mp4') as unknown as File
  })
  return { mediaType: 'video/mp4', stop: async () => { (await recording).view.stopRecording(); return await file } }
}
