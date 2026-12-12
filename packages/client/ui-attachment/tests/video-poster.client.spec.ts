// @vitest-environment jsdom
/**
 * Video posters stay bounded: a few videos decode at once, memory keeps the most recently drawn posters, and browser
 * storage keeps the most recently made ones, giving up the oldest.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type PosterModule = typeof import('../src/video-poster.ts')

/** Videos the module created for decoding, in order. */
let videos: HTMLVideoElement[] = []

beforeEach(() => {
  vi.resetModules()
  localStorage.clear()
  videos = []
  const create = document.createElement.bind(document)
  vi.spyOn(document, 'createElement').mockImplementation(((tag: string, options?: ElementCreationOptions) => {
    const element = create(tag, options)
    if (tag === 'video') videos.push(element as HTMLVideoElement)
    return element
  }) as typeof document.createElement)
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: () => {} } as never)
  vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL').mockReturnValue('data:image/jpeg;base64,cG9zdGVy')
  vi.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
})

const load = (): Promise<PosterModule> => import('../src/video-poster.ts')
const settle = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 0) })

/** Finish the decode of the latest video the module created, as the browser does once the frame is ready. */
function decoded(): void {
  videos.at(-1)?.dispatchEvent(new Event('seeked'))
}

describe('video posters', () => {
  it('decodes at most three videos at once', async () => {
    const { videoPoster } = await load()
    for (let index = 0; index < 6; index += 1) void videoPoster(`blob:https://app.test/${String(index)}`).catch(() => {})
    await settle()
    expect(videos).toHaveLength(3)
  })

  it('forgets the least recently drawn posters beyond its memory, and keeps the recent ones', async () => {
    const { videoPoster } = await load()
    const urls = Array.from({ length: 201 }, (_, index) => `https://app.test/video-${String(index)}.mp4`)
    for (const url of urls) localStorage.setItem(`avn-video-poster:${url}`, 'data:image/jpeg;base64,c3RvcmVk')
    for (const url of urls) await videoPoster(url)
    localStorage.clear()

    void videoPoster(urls[200] ?? '')
    await settle()
    expect(videos).toHaveLength(0)
    void videoPoster(urls[0] ?? '').catch(() => {})
    await settle()
    expect(videos).toHaveLength(1)
  })

  it('keeps at most a hundred posters in browser storage, giving up the oldest first', async () => {
    const { videoPoster } = await load()
    const urls = Array.from({ length: 105 }, (_, index) => `https://app.test/clip-${String(index)}.mp4`)
    for (const url of urls) {
      const poster = videoPoster(url)
      await settle()
      decoded()
      await poster
    }
    const kept = Object.keys(localStorage).filter(key => key.startsWith('avn-video-poster:'))
    expect(kept).toHaveLength(100)
    expect(localStorage.getItem(`avn-video-poster:${urls[0] ?? ''}`)).toBeNull()
    expect(localStorage.getItem(`avn-video-poster:${urls[104] ?? ''}`)).not.toBeNull()
  })
})
