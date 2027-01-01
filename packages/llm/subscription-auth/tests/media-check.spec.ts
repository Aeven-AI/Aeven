/** The content check around the Grok Imagine and Codex tools: run for a turn of the iPhone and iPad app, absent from every other. */
import type { ImageAttachmentRef } from '@aeven/attachment'
import { MediaError } from '@aeven/media'
import { Context } from '@deepseek-ai/cordis'
import { describe, expect, it, vi } from 'vitest'
import type { CapabilityImagineClient } from '../src/capability-tools.ts'
import { createCodexImageController } from '../src/codex-images.ts'
import { checkedImagine, mediaCheck, type MediaCheck } from '../src/media-check.ts'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
const CLIP = new Uint8Array([1, 2])
const reference = (id: string) => ({ attachmentId: id, mediaType: 'image/png', bytes: PNG.byteLength, width: 1, height: 1 }) as unknown as ImageAttachmentRef
const blocked = () => new MediaError('refused', 'MEDIA_BLOCKED')

/** A check that records what it is asked, in the turn of `app()`. */
function recorder(app: () => 'ios' | undefined, steps: string[], refuse?: string) {
  const ask = (step: string) => {
    steps.push(step)
    if (step === refuse) throw blocked()
  }
  const check: MediaCheck = {
    clientApp: app,
    review: async (review) => { ask(`check ${review.stage}`) },
    reviewVideo: async () => { ask('check clip') },
    requireFrames: () => { ask('ffmpeg'); return 'ffmpeg' },
  }
  return check
}

describe('Grok Imagine', () => {
  function client(app: () => 'ios' | undefined, refuse?: string) {
    const steps: string[] = []
    const images = { images: [{ attachment: reference('made') }] } as unknown as Awaited<ReturnType<CapabilityImagineClient['generateImage']>>
    const started = { requestId: 'job' } as unknown as Awaited<ReturnType<CapabilityImagineClient['startVideo']>>
    const status = { requestId: 'job', artifact: { artifactId: 'clip' } } as unknown as Awaited<ReturnType<CapabilityImagineClient['videoStatus']>>
    const imagine: CapabilityImagineClient = {
      generateImage: async () => { steps.push('generate'); return images },
      startVideo: async () => { steps.push('start'); return started },
      videoStatus: async () => { steps.push('status'); return status },
    }
    const clips = {
      read: vi.fn(async () => ({ meta: { mediaType: 'video/mp4' }, data: CLIP })),
      delete: vi.fn(async () => { steps.push('delete clip') }),
    }
    const pictures = { readImage: async (ref: ImageAttachmentRef) => ({ ref, data: new Uint8Array(PNG) }) }
    return {
      steps, images, started, status, clips, client: checkedImagine(imagine, recorder(app, steps, refuse), pictures, clips as never),
    }
  }

  it('checks before and after in a turn of the app', async () => {
    const { client: imagine, steps } = client(() => 'ios')
    await imagine.generateImage({ prompt: 'boat' })
    await imagine.startVideo({ prompt: 'boat' })
    await imagine.videoStatus('job')
    expect(steps).toEqual(['check request', 'generate', 'check result', 'ffmpeg', 'check request', 'start', 'status', 'check clip'])
  })

  it('asks xAI for nothing refused, and removes a refused clip', async () => {
    const request = client(() => 'ios', 'check request')
    await expect(request.client.generateImage({ prompt: 'x' })).rejects.toMatchObject({ code: 'MEDIA_BLOCKED' })
    await expect(request.client.startVideo({ prompt: 'x' })).rejects.toMatchObject({ code: 'MEDIA_BLOCKED' })
    expect(request.steps).toEqual(['check request', 'ffmpeg', 'check request'])
    const picture = client(() => 'ios', 'check result')
    await expect(picture.client.generateImage({ prompt: 'x' })).rejects.toMatchObject({ code: 'MEDIA_BLOCKED' })
    const clip = client(() => 'ios', 'check clip')
    await expect(clip.client.videoStatus('job')).rejects.toMatchObject({ code: 'MEDIA_BLOCKED' })
    expect(clip.steps).toEqual(['status', 'check clip', 'delete clip'])
  })

  it('keeps checking a clip the app started when another client asks for it', async () => {
    let app: 'ios' | undefined = 'ios'
    const { client: imagine, steps } = client(() => app)
    await imagine.startVideo({ prompt: 'boat' })
    app = undefined
    await imagine.videoStatus('job')
    expect(steps.at(-1)).toBe('check clip')
  })

  it('is the client\'s own answer in every other turn', async () => {
    const { client: imagine, steps, images, started, status, clips } = client(() => undefined, 'check request')
    expect(await imagine.generateImage({ prompt: 'x' })).toBe(images)
    expect(await imagine.startVideo({ prompt: 'x' })).toBe(started)
    expect(await imagine.videoStatus('job')).toBe(status)
    expect(steps).toEqual(['generate', 'start', 'status'])
    expect(clips.read).not.toHaveBeenCalled()
  })
})

describe('Codex images', () => {
  function controller(app: 'ios' | undefined, refuse?: string) {
    const steps: string[] = []
    const claims = Buffer.from(JSON.stringify({ 'https://api.openai.com/auth': { chatgpt_account_id: 'acct' } })).toString('base64url')
    return {
      steps,
      images: createCodexImageController({
        auth: { resolve: async () => ({ accessToken: `e30.${claims}.sig` }), invalidate: async () => {} },
        attachments: {
          imageLimits: { maxImageBytes: 1024 * 1024, maxImagesPerMessage: 6, maxMessageImageBytes: 4 * 1024 * 1024, mediaTypes: ['image/png'] },
          validateImage: async () => {},
          saveImage: async () => { steps.push('save'); return reference('saved') },
          readImage: async ref => ({ ref, data: new Uint8Array(PNG) }),
        },
        session: { deriveMessages: () => [], route: { provider: 'codex-oauth', inputModalities: ['image'] } },
        fetchImpl: async () => { steps.push('request'); return Response.json({ data: [{ b64_json: PNG.toString('base64') }] }) },
        sleep: async () => {},
        check: recorder(() => app, steps, refuse),
      }),
    }
  }

  it('are checked before the request and before they are stored, in a turn of the app', async () => {
    const { images, steps } = controller('ios')
    await images.generate({ prompt: 'boat' })
    expect(steps).toEqual(['check request', 'request', 'check result', 'save'])
    const before = controller('ios', 'check request')
    await expect(before.images.generate({ prompt: 'x' })).rejects.toMatchObject({ code: 'MEDIA_BLOCKED' })
    expect(before.steps).toEqual(['check request'])
    const after = controller('ios', 'check result')
    await expect(after.images.generate({ prompt: 'x' })).rejects.toMatchObject({ code: 'MEDIA_BLOCKED' })
    expect(after.steps).toEqual(['check request', 'request', 'check result'])
  })

  it('are requested and stored without a check in every other turn', async () => {
    const { images, steps } = controller(undefined, 'check request')
    await images.generate({ prompt: 'boat' })
    expect(steps).toEqual(['request', 'save'])
  })
})

describe('the check of the mounted media service', () => {
  it('refuses a checked turn without one, and names the app of the running turn', async () => {
    const ctx = new Context()
    const check = mediaCheck(ctx)
    expect(check.clientApp()).toBeUndefined()
    ctx.provide('agents', { currentInitiator: () => ({ session: { turnClientApp: () => 'ios' } }) })
    expect(check.clientApp()).toBe('ios')
    await expect(check.review({ stage: 'request', prompt: 'x' })).rejects.toMatchObject({ code: 'MEDIA_CHECK_UNAVAILABLE' })
    expect(() => check.requireFrames()).toThrow(expect.objectContaining({ code: 'MEDIA_CHECK_UNAVAILABLE' }))
  })
})
