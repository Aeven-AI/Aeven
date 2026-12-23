import { describe, expect, it, vi } from 'vitest'
import { choosesOtherApps, MeetingRecorder } from '../src/client/recorder.ts'

/** The recorder's computer-audio request, called without a recorder: it reads only the devices it is given. */
const openSystemAudio = (devices: Partial<MediaDevices>): Promise<{ state: unknown }> =>
  (MeetingRecorder.prototype as unknown as { openSystemAudio(devices: Partial<MediaDevices>): Promise<{ state: unknown }> })
    .openSystemAudio.call(undefined, devices)

describe('computer audio', () => {
  it('has no state on a browser that cannot share it, so a phone shows no computer-audio notice', async () => {
    expect(await openSystemAudio({})).toEqual({ state: null })
  })

  it('is unavailable when the shared tab or screen carries no audio', async () => {
    const stream = { getVideoTracks: () => [], getAudioTracks: () => [], removeTrack: () => undefined }
    expect(await openSystemAudio({ getDisplayMedia: () => Promise.resolve(stream as unknown as MediaStream) })).toEqual({ state: 'unavailable' })
  })

  it('is a choice only in an app that asks to share the screen for it', () => {
    vi.stubGlobal('window', {})
    expect(choosesOtherApps()).toBe(false)
    vi.stubGlobal('window', { avnMobile: { capabilities: ['haptics', 'other-apps-sound'] } })
    expect(choosesOtherApps()).toBe(true)
    vi.unstubAllGlobals()
  })
})
