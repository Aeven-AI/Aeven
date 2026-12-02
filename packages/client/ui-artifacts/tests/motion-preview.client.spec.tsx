// @vitest-environment jsdom
/**
 * A Motion film's card: the film is loaded once and kept while a fresh list hands the card a new object for the same
 * film, and loaded again only when the film itself changes.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render } from '@testing-library/react'
import type { Artifact, ArtifactId } from '@aeven/host-artifacts/types'
import { MotionPreview } from '../src/client/MotionPreview.tsx'

afterEach(() => { cleanup() })

function film(attachmentId: string): Artifact {
  return {
    id: 'film-1' as ArtifactId, sessionId: 'session-1' as Artifact['sessionId'], path: '/work/film/index.html',
    name: 'film', title: 'Film', kind: 'motion', createdAt: 1, attachmentId,
  }
}

describe('MotionPreview', () => {
  it('keeps loading the film when a fresh list hands it a new object for the same film', async () => {
    const signals: AbortSignal[] = []
    let finish: (html: string) => void = () => {}
    const load = vi.fn((_artifact: Artifact, signal: AbortSignal) => {
      signals.push(signal)
      return new Promise<string | undefined>((resolve) => { finish = resolve })
    })
    const onFail = vi.fn()
    const props = { load, playing: false, onReady: () => {}, onFail }
    const { rerender } = render(<MotionPreview artifact={film('sha256:a')} {...props} />)
    rerender(<MotionPreview artifact={{ ...film('sha256:a') }} {...props} />)

    expect(load).toHaveBeenCalledTimes(1)
    expect(signals[0]?.aborted).toBe(false)
    finish('<html></html>')
    await Promise.resolve()
    expect(onFail).not.toHaveBeenCalled()
  })

  it('loads the film again when the film itself changes', () => {
    const load = vi.fn(() => new Promise<string | undefined>(() => {}))
    const props = { load, playing: false, onReady: () => {}, onFail: () => {} }
    const { rerender } = render(<MotionPreview artifact={film('sha256:a')} {...props} />)
    rerender(<MotionPreview artifact={film('sha256:b')} {...props} />)
    expect(load).toHaveBeenCalledTimes(2)
  })
})
