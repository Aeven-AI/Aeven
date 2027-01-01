/** What this package tells the gateway for Æven's iPhone and iPad app, and that it tells it nothing for any other client. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { MediaRuntime } from '@aeven/media'
import * as provider from '../src/index.ts'
import { CHECK_BYTES_PER_CALL, CHECK_IMAGES_PER_CALL, checkCalls, gatewayError, videoJob } from '../src/index.ts'

const PNG = Uint8Array.of(137, 80, 78, 71)
const PICTURE = `data:image/png;base64,${Buffer.from(PNG).toString('base64')}`
const IMAGE = { provider: 'aeven', model: 'Aeven-1.0-Image-Flash', prompt: 'a red boat' }
const VIDEO = { provider: 'aeven', model: 'Aeven-1.0-Video-Flash', prompt: 'a red boat' }

interface Call { path: string; headers: Headers; body: unknown }
const calls: Call[] = []
let answer: (call: Call) => Response

function json(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
}

const refusal = (code: string, status: number): Response => json({ error: { message: 'refused', code, category: 'violence' } }, status)

/** The media seam with this package and one provider that checks nothing itself, in a turn of `app`. */
async function media(app: 'ios' | undefined): Promise<MediaRuntime> {
  const ctx = new Context()
  await ctx.plugin(MediaRuntime)
  ctx.provide('agents', { currentInitiator: () => ({ session: { turnClientApp: () => app, actor: () => 'ada' } }) })
  ctx.provide('credentials', { resolve: async (_ref: string, user?: string) => ({ value: `token-of-${String(user)}` }) })
  await ctx.plugin(provider, {})
  ctx.media.registerImageProvider({
    id: 'own-key', available: () => true,
    generateImage: async () => ({ provider: 'own-key', model: 'm', images: [{ kind: 'bytes', mediaType: 'image/png', data: PNG }] }),
  })
  return ctx.media
}

beforeEach(() => {
  calls.length = 0
  answer = (call) => {
    if (call.path === '/v1/safety/check') return json({ allowed: true, category: null })
    if (call.path.startsWith('/v1/videos')) return json({ id: 'job', status: 'completed', result: { data: [{ b64_json: 'AAAA', media_type: 'video/webm' }] } })
    return json({ data: [{ b64_json: Buffer.from(PNG).toString('base64') }] })
  }
  vi.stubGlobal('fetch', async (input: URL | string, init?: RequestInit) => {
    const call = { path: new URL(String(input)).pathname, headers: new Headers(init?.headers), body: typeof init?.body === 'string' ? JSON.parse(init.body) as unknown : undefined }
    calls.push(call)
    return answer(call)
  })
})
afterEach(() => { vi.unstubAllGlobals() })

describe('a turn of the iPhone and iPad app', () => {
  it('names the app on every picture and video call', async () => {
    const runtime = await media('ios')
    await runtime.generateImage(IMAGE)
    const job = await runtime.startVideo(VIDEO)
    await runtime.fetchVideo(await runtime.videoStatus(job))
    expect(calls.map(call => [call.path, call.headers.get('x-aeven-app')])).toEqual([
      ['/v1/images/generations', 'ios'], ['/v1/videos', 'ios'], ['/v1/videos/job', 'ios'], ['/v1/videos/job', 'ios'],
    ])
  })

  it('has another provider\'s prompt and picture checked by the gateway, under the acting account', async () => {
    await (await media('ios')).generateImage({ provider: 'own-key', model: 'm', prompt: 'a red boat', references: [{ mediaType: 'image/png', data: PNG }] })
    expect(calls.map(call => [call.path, call.headers.get('x-aeven-app'), call.headers.get('authorization'), call.body])).toEqual([
      ['/v1/safety/check', 'ios', 'Bearer token-of-ada', { stage: 'request', prompt: 'a red boat', images: [PICTURE] }],
      ['/v1/safety/check', 'ios', 'Bearer token-of-ada', { stage: 'result', prompt: 'a red boat', images: [PICTURE] }],
    ])
  })

  it.each([
    ['content_blocked', 400, 'MEDIA_BLOCKED'],
    ['safety_unavailable', 503, 'MEDIA_CHECK_UNAVAILABLE'],
    ['media_paused', 403, 'MEDIA_ACCOUNT_PAUSED'],
    ['account_suspended', 403, 'MEDIA_ACCOUNT_SUSPENDED'],
  ])('reads %s as a refusal of its own', async (code, status, expected) => {
    answer = () => refusal(code, status)
    await expect((await media('ios')).generateImage(IMAGE)).rejects.toMatchObject({ code: expected })
    await expect((await media('ios')).startVideo(VIDEO)).rejects.toMatchObject({ code: expected })
    expect(videoJob('aeven', { id: 'job', status: 'failed', error: { code, message: 'refused' } }, 'ios'))
      .toMatchObject({ status: 'failed', errorCode: expected })
  })

  it.each([
    ['no answer', () => json({ error: { message: 'down' } }, 500), 'MEDIA_UPSTREAM'],
    ['an answer without a verdict', () => json({ allowed: 'yes' }), 'MEDIA_CHECK_UNAVAILABLE'],
    ['a page in place of an answer', () => new Response('<html>'), 'MEDIA_CHECK_UNAVAILABLE'],
    ['a refusal', () => json({ allowed: false, category: 'hate' }), 'MEDIA_BLOCKED'],
  ])('makes nothing on %s', async (_name, response, code) => {
    const runtime = await media('ios')
    answer = response
    await expect(runtime.generateImage({ provider: 'own-key', model: 'm', prompt: 'x' })).rejects.toMatchObject({ code })
    expect(calls).toHaveLength(1)
  })
})

describe('every other turn', () => {
  it('names no app and asks for no check', async () => {
    const runtime = await media(undefined)
    await runtime.generateImage(IMAGE)
    await runtime.generateImage({ provider: 'own-key', model: 'm', prompt: 'a red boat' })
    await runtime.fetchVideo(await runtime.startVideo(VIDEO))
    expect(calls.map(call => call.path)).toEqual(['/v1/images/generations', '/v1/videos', '/v1/videos/job'])
    expect(calls.every(call => !call.headers.has('x-aeven-app'))).toBe(true)
  })

  it('keeps the failure codes it had', () => {
    expect(gatewayError(403, JSON.stringify({ error: { message: 'no', code: 'account_suspended' } }))).toMatchObject({ code: 'MEDIA_UPSTREAM' })
    expect(videoJob('aeven', { id: 'job', status: 'failed', error: { code: 'content_blocked', message: 'no' } }))
      .toEqual({ provider: 'aeven', id: 'job', status: 'failed', error: 'no' })
  })
})

describe('the calls one check is split into', () => {
  const picture = (bytes: number) => ({ mediaType: 'image/png', data: new Uint8Array(bytes) })

  it('carry at most the gateway\'s picture count and a bounded size', () => {
    expect(checkCalls([])).toEqual([[]])
    const pictures = Array.from({ length: CHECK_IMAGES_PER_CALL + 1 }, () => picture(1))
    expect(checkCalls(pictures).map(call => call.length)).toEqual([CHECK_IMAGES_PER_CALL, 1])
    expect(checkCalls([picture(CHECK_BYTES_PER_CALL), picture(1)]).map(call => call.length)).toEqual([1, 1])
  })
})
