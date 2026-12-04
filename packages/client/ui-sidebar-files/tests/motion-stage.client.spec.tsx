// @vitest-environment jsdom
/**
 * A Motion film in the Files pane: a film opened with its stored copy plays that copy without bundling the folder,
 * a copy that does not load falls back to the folder's bundle, a folder's Export MP4 renders the folder, and a stored
 * copy's Export MP4 asks the Host to render the film it names, saving the stored page only where the Host cannot.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ComponentProps, ReactNode } from 'react'
import { en } from '../src/client/locales.ts'

/** Each request the stage made, by method and URL path with its query. */
const requests: string[] = []
/** The JSON body of each POST the stage made. */
const bodies: unknown[] = []
/** The answer for a request, by `METHOD path` without the query. */
let answers: Record<string, () => Response> = {}
const saved: Array<{ src: string; name: string }> = []

vi.mock('@hyperframes/player', () => ({}))
vi.mock('@aeven/client-ui-primitives', async (importOriginal) => {
  const original = await importOriginal<typeof import('@aeven/client-ui-primitives')>()
  return {
    ...original,
    hostFetch: (url: URL, init?: RequestInit) => {
      const method = init?.method ?? 'GET'
      requests.push(`${method} ${url.pathname}${url.search}`)
      if (typeof init?.body === 'string') bodies.push(JSON.parse(init.body))
      const answer = answers[`${method} ${url.pathname}`]
      return Promise.resolve(answer === undefined ? new Response('not found', { status: 404 }) : answer())
    },
    createFilmPlayer: (html: string) => {
      const player = document.createElement('div')
      player.dataset['film'] = html
      return player
    },
    saveClip: (src: string, name: string) => { saved.push({ src, name }) },
    MediaPlayer: ({ children, onDownload }: { children: ReactNode; onDownload: () => void }) => (
      <div data-testid="film-player">
        <button type="button" onClick={onDownload}>export</button>
        {children}
      </div>
    ),
  }
})

const { MotionStage } = await import('../src/client/MotionStage.tsx')

const t = ((key: keyof typeof en) => en[key]) as ComponentProps<typeof MotionStage>['t']
const FOLDER = '/work/motion/aeven-demo'
const COPY = '/api/attachment-file?sessionId=session-1&id=sha256%3Afilm'

function stage(copy: string | undefined) {
  return render(<MotionStage folder={FOLDER} sessionId="session-1" copy={copy} className={undefined} title="aeven-demo.html" t={t} />)
}

async function shownFilm(): Promise<string | undefined> {
  return await waitFor(() => {
    const film = document.querySelector<HTMLElement>('[data-film]')?.dataset['film']
    expect(film).toBeDefined()
    return film
  })
}

beforeEach(() => {
  requests.length = 0
  bodies.length = 0
  saved.length = 0
  URL.createObjectURL = () => 'blob:film'
  URL.revokeObjectURL = () => {}
  answers = {
    'GET /api/attachment-file': () => new Response('<html>stored</html>', { status: 200 }),
    'GET /api/motion/preview': () => new Response('<html>folder</html>', { status: 200 }),
  }
})

afterEach(() => { cleanup() })

describe('MotionStage', () => {
  it('plays the stored copy a link names without bundling the folder', async () => {
    stage(COPY)
    expect(await shownFilm()).toBe('<html>stored</html>')
    expect(requests).toEqual([`GET ${COPY}`])
  })

  it('plays the folder bundle when the stored copy does not load', async () => {
    answers['GET /api/attachment-file'] = () => new Response('gone', { status: 404 })
    stage(COPY)
    expect(await shownFilm()).toBe('<html>folder</html>')
    expect(requests.at(-1)).toMatch(/^GET \/api\/motion\/preview\?dir=/)
  })

  it('plays the folder bundle when no stored copy is named', async () => {
    stage(undefined)
    expect(await shownFilm()).toBe('<html>folder</html>')
    expect(requests).toHaveLength(1)
  })

  it('renders the folder to an MP4 for a film played from its folder', async () => {
    answers['POST /api/motion/export'] = () => Response.json({ path: '/work/renders/aeven-demo.mp4' })
    stage(undefined)
    await shownFilm()
    fireEvent.click(screen.getByRole('button', { name: 'export' }))
    await waitFor(() => { expect(saved).toHaveLength(1) })
    expect(bodies).toEqual([{ dir: FOLDER, sessionId: 'session-1' }])
    expect(saved[0]).toEqual({
      src: `${new URL('api/motion/film', document.baseURI).href}?path=%2Fwork%2Frenders%2Faeven-demo.mp4`,
      name: 'aeven-demo.mp4',
    })
  })

  it('asks the Host to render the stored film a copy names and saves the MP4 it answers with', async () => {
    answers['POST /api/motion/export-call'] = () => new Response('mp4', {
      headers: { 'Content-Type': 'video/mp4', 'Content-Disposition': 'attachment; filename="aeven-demo.mp4"' },
    })
    stage(COPY)
    await shownFilm()
    fireEvent.click(screen.getByRole('button', { name: 'export' }))
    await waitFor(() => { expect(saved).toHaveLength(1) })
    expect(bodies).toEqual([{ sessionId: 'session-1', attachmentId: 'sha256:film' }])
    expect(saved[0]).toEqual({ src: 'blob:film', name: 'aeven-demo.mp4' })
  })

  it('saves the stored page when the Host cannot render the film', async () => {
    answers['POST /api/motion/export-call'] = () => Response.json({ code: 'FOLDER_ABSENT' }, { status: 404 })
    stage(COPY)
    await shownFilm()
    fireEvent.click(screen.getByRole('button', { name: 'export' }))
    await waitFor(() => { expect(saved).toHaveLength(1) })
    expect(saved[0]?.name).toBe('aeven-demo.html')
    expect(new URL(saved[0]!.src).searchParams.get('download')).toBe('1')
  })
})
