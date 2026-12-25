// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { VoiceInput, type VoiceInputProps } from '../src/client/VoiceInput.tsx'
import type { SpeechReadiness } from '../src/client/readiness.ts'

afterEach(cleanup)

/** The mic of a composer whose one recognizer stands in `preparation`. */
function mic(preparation: object) {
  const readiness = {
    connected: true, error: null,
    catalog: { selection: { enabled: true, providerId: 'local', language: 'auto' }, maxDurationSeconds: 60, providers: [{ id: 'local', name: 'Whisper', preparation }] },
  } as unknown as SpeechReadiness
  const props = {
    sessionId: 's1', inputActions: { appendText: vi.fn() }, locked: false, onActiveChange: vi.fn(),
    createCapture: vi.fn(), transcribe: vi.fn(), openSettings: vi.fn(), prepareModel: vi.fn(),
    useSpeechReadiness: (select: (value: SpeechReadiness) => unknown) => select(readiness),
    useDictationRequest: (select: (value: number) => unknown) => select(0),
    t: (key: string) => key,
  } as unknown as VoiceInputProps
  return { props, view: render(<VoiceInput {...props} />) }
}

describe('the mic while its model is not ready', () => {
  it('starts the download and shows its progress in a dialog, without opening Settings', () => {
    const { props } = mic({ phase: 'downloading', resource: 'model', completedBytes: 30, totalBytes: 120 })
    expect(screen.queryByRole('progressbar')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'dictate' }))

    expect(props.openSettings).not.toHaveBeenCalled()
    expect(screen.getByRole('progressbar', { name: 'downloadProgress' }).getAttribute('aria-valuenow')).toBe('25')
  })

  it('starts a model that was never downloaded and says why a failed one is not ready', () => {
    const missing = mic({ phase: 'unprepared' })
    fireEvent.click(screen.getByRole('button', { name: 'dictate' }))
    expect(missing.props.prepareModel).toHaveBeenCalledWith('local')
    expect(screen.getByRole('progressbar')).toBeTruthy()
    cleanup()

    const failed = mic({ phase: 'failed', message: 'no network' })
    fireEvent.click(screen.getByRole('button', { name: 'dictate' }))
    expect(failed.props.prepareModel).toHaveBeenCalledWith('local')
    expect(failed.props.openSettings).not.toHaveBeenCalled()
    expect(screen.queryByRole('progressbar')).toBeNull()
    expect(screen.getAllByText('modelFailed').length).toBeGreaterThan(0)
  })
})
