// @vitest-environment jsdom
/**
 * The `show_motion` card: the newest call for a composition folder plays the folder's current files, and every
 * earlier call for the same folder stays a full player of the film that call stored, fetched only once its card
 * nears the viewport.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, render, waitFor } from '@testing-library/react'
import type { ComponentProps, ReactNode } from 'react'
import { makeTranslate } from '@aeven/client-test-runtime'
import { en as commonEn } from '@aeven/client-locale/src/locales/en.ts'
import { en } from '../src/client/locales.ts'

const fetched: URL[] = []

vi.mock('@hyperframes/player', () => ({}))
vi.mock('@aeven/client-ui-primitives', async (importOriginal) => {
  const original = await importOriginal<typeof import('@aeven/client-ui-primitives')>()
  return {
    ...original,
    hostFetch: (url: URL) => {
      fetched.push(url)
      return Promise.resolve(new Response('<html>film</html>', { status: 200 }))
    },
    createFilmPlayer: (_html: string, onReady: (ratio: number | undefined) => void) => {
      queueMicrotask(() => { onReady(16 / 9) })
      return document.createElement('div')
    },
    MediaPlayer: ({ children }: { children: ReactNode }) => <div data-testid="film-player">{children}</div>,
  }
})

const { MotionToolView } = await import('../src/client/MotionToolView.tsx')

/** IntersectionObserver stand-in: the test decides when a card comes near the viewport. */
class FakeIntersectionObserver {
  static readonly observers: FakeIntersectionObserver[] = []
  readonly targets: Element[] = []
  constructor(private readonly callback: IntersectionObserverCallback) {
    FakeIntersectionObserver.observers.push(this)
  }
  observe(target: Element): void { this.targets.push(target) }
  disconnect(): void { this.targets.length = 0 }
  unobserve(): void {}
  takeRecords(): IntersectionObserverEntry[] { return [] }
  /** Report the observed card as near the viewport. */
  near(): void {
    const entries = this.targets.map(target => ({ target, isIntersecting: true }) as IntersectionObserverEntry)
    this.callback(entries, this as unknown as IntersectionObserver)
  }
}

const t = makeTranslate(en, commonEn)
const FOLDER = '/work/motion/aeven-demo'

/**
 * A settled `show_motion` call for the demo folder.
 * @param callId - the call.
 * @param seq - its position in the conversation.
 * @param filmId - the attachment id of the film it stored.
 */
function settled(callId: string, seq: number, filmId: string): ComponentProps<typeof MotionToolView> {
  return {
    callId,
    toolName: 'show_motion',
    block: {
      kind: 'tool-result',
      seq,
      time: Date.UTC(2026, 11, 3, 22, 0) + seq * 60_000,
      callId,
      call: { name: 'show_motion', argsRaw: JSON.stringify({ composition: 'motion/aeven-demo' }) },
      callTime: null,
      content: [{ type: 'text', text: 'Showing the film.' }],
      isError: false,
      meta: { compositionDir: FOLDER, durationSeconds: 120, film: { attachmentId: filmId, name: 'aeven-demo.html' } },
      subCalls: [],
    },
    cwd: '/work',
    sessionId: 'session-1',
    openFile: () => {},
    t,
  } as unknown as ComponentProps<typeof MotionToolView>
}

function card(callId: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(`[data-motion-call="${callId}"]`)
  if (element === null) throw new Error(`no card for ${callId}`)
  return element
}

function storedFetches(filmId: string): URL[] {
  return fetched.filter(url => url.pathname.endsWith('/api/attachment-file') && url.searchParams.get('id') === filmId)
}

beforeEach(() => {
  fetched.length = 0
  FakeIntersectionObserver.observers.length = 0
  vi.stubGlobal('IntersectionObserver', FakeIntersectionObserver)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('MotionToolView with several versions of one film', () => {
  it('keeps the earlier version a full player of its stored film once scrolled near', async () => {
    render(
      <>
        <MotionToolView {...settled('call-earlier', 10, 'sha256:earlier')} />
        <MotionToolView {...settled('call-newest', 20, 'sha256:newest')} />
      </>,
    )

    await waitFor(() => { expect(card('call-newest').dataset.state).toBe('settled') })
    expect(fetched.some(url => url.pathname.endsWith('/api/motion/preview') && url.searchParams.get('dir') === FOLDER)).toBe(true)
    expect(storedFetches('sha256:newest')).toHaveLength(0)

    expect(card('call-earlier').dataset.state).toBe('running')
    expect(storedFetches('sha256:earlier')).toHaveLength(0)

    act(() => { for (const observer of FakeIntersectionObserver.observers) observer.near() })

    await waitFor(() => { expect(card('call-earlier').dataset.state).toBe('settled') })
    expect(storedFetches('sha256:earlier')).toHaveLength(1)
    expect(card('call-earlier').querySelector('[data-testid="film-player"]')).not.toBeNull()
    expect(card('call-earlier').textContent).not.toContain('Earlier version')
  })

  it('loads every earlier film at once where the browser has no IntersectionObserver', async () => {
    vi.stubGlobal('IntersectionObserver', undefined)
    render(
      <>
        <MotionToolView {...settled('call-first', 10, 'sha256:first')} />
        <MotionToolView {...settled('call-second', 20, 'sha256:second')} />
        <MotionToolView {...settled('call-third', 30, 'sha256:third')} />
      </>,
    )

    await waitFor(() => {
      for (const callId of ['call-first', 'call-second', 'call-third']) expect(card(callId).dataset.state).toBe('settled')
    })
    expect(storedFetches('sha256:first')).toHaveLength(1)
    expect(storedFetches('sha256:second')).toHaveLength(1)
    expect(storedFetches('sha256:third')).toHaveLength(0)
  })
})
