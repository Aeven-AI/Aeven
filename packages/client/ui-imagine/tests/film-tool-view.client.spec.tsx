// @vitest-environment jsdom
/**
 * The `show_motion` card: a call that stored its film as a video is the shared video card playing the stored file,
 * a running call is the same frame with its loading indicator, and a call that stored a page keeps the live-page card.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { makeTranslate } from '@aeven/client-test-runtime'
import { en as commonEn } from '@aeven/client-locale/src/locales/en.ts'
import { en } from '../src/client/locales.ts'

vi.mock('@hyperframes/player', () => ({}))
const posted: { url: string; body: unknown }[] = []
vi.mock('@aeven/client-ui-primitives', async (importOriginal) => {
  const original = await importOriginal<typeof import('@aeven/client-ui-primitives')>()
  return {
    ...original,
    hostFetch: (url: URL, init?: RequestInit) => {
      posted.push({ url: url.pathname, body: JSON.parse(typeof init?.body === 'string' ? init.body : 'null') })
      return Promise.resolve(new Response(null, { status: 202 }))
    },
  }
})
vi.mock('../src/client/MotionToolView.tsx', () => ({
  MotionToolView: ({ callId }: { callId: string }) => <div data-testid="page-card" data-call={callId} />,
}))

const { FilmToolView } = await import('../src/client/FilmToolView.tsx')

const t = makeTranslate(en, commonEn)
type Props = ComponentProps<typeof FilmToolView>

/** Card props around one call block. */
function props(block: unknown): Props {
  return { callId: 'call-1', toolName: 'show_motion', block, cwd: '/work', sessionId: 'session-1', openFile: () => {}, t } as unknown as Props
}

/** A settled `show_motion` block with the given content and metadata. */
function settled(content: unknown[], meta: unknown, isError = false): unknown {
  return {
    kind: 'tool-result', seq: 4, time: 0, callId: 'call-1', callTime: null, subCalls: [], isError, content, meta,
    call: { name: 'show_motion', argsRaw: JSON.stringify({ composition: 'launch' }) },
  }
}

afterEach(() => { cleanup() })

describe('FilmToolView', () => {
  it('plays a film stored as a video from the attachment route, framed at its recorded size', () => {
    const video = { attachmentId: 'sha256:abc', mediaType: 'video/mp4', bytes: 9, name: 'launch.mp4' }
    render(<FilmToolView {...props(settled(
      [{ type: 'text', text: 'Showing launch.' }, { type: 'file', attachment: video }],
      { compositionDir: '/work/launch', durationSeconds: 5, width: 1080, height: 1920, film: video },
    ))} />)
    const frame = document.querySelector<HTMLElement>('[data-generated-video-frame]')
    expect(frame?.dataset.orientation).toBe('portrait')
    const source = document.querySelector('video')?.getAttribute('src') ?? ''
    expect(new URL(source).pathname.endsWith('/api/attachment-file')).toBe(true)
    expect(new URL(source).searchParams.get('id')).toBe('sha256:abc')
    expect(document.querySelector('[data-testid="page-card"]')).toBeNull()
  })

  it('shows the player frame with its loading indicator while the call runs', () => {
    render(<FilmToolView {...props({ callId: 'call-1', argsRaw: JSON.stringify({ composition: 'launch' }) })} />)
    expect(document.querySelector('[data-generated-video-call="call-1"]')?.getAttribute('data-state')).toBe('running')
    expect(document.querySelector('[data-generated-video-frame]')).not.toBeNull()
    expect(document.querySelector('[role="status"]')?.getAttribute('aria-label')).toBe(en['motion.pending'])
  })

  it('shows a failed call as the frame with the film failure', () => {
    render(<FilmToolView {...props(settled([{ type: 'text', text: 'index.html is missing' }], undefined, true))} />)
    expect(document.querySelector('[data-generated-video-call="call-1"]')?.getAttribute('data-state')).toBe('error')
    expect(document.querySelector('[data-testid="page-card"]')).toBeNull()
  })

  const pageCall = settled(
    [{ type: 'text', text: 'Showing launch.' }],
    { compositionDir: '/work/launch', durationSeconds: 5, film: { attachmentId: 'sha256:page', name: 'launch.html' } },
  )

  it('keeps the live-page card for a call that stored a page and asks the Host once for its video', () => {
    const first = render(<FilmToolView {...props(pageCall)} />)
    expect(document.querySelector('[data-testid="page-card"]')).not.toBeNull()
    expect(document.querySelector('video')).toBeNull()
    first.unmount()
    render(<FilmToolView {...props(pageCall)} />)
    expect(posted).toEqual([{ url: '/api/motion/film-video', body: { sessionId: 'session-1', callId: 'call-1' } }])
  })

  it('plays the video a later event added to a call that stored a page', () => {
    const laterFile = { attachmentId: 'sha256:later', mediaType: 'video/mp4', bytes: 9, name: 'launch.mp4' }
    render(<FilmToolView {...{ ...props(pageCall), laterFile } as unknown as Props} />)
    expect(document.querySelector('[data-testid="page-card"]')).toBeNull()
    expect(new URL(document.querySelector('video')?.getAttribute('src') ?? '').searchParams.get('id')).toBe('sha256:later')
  })
})
