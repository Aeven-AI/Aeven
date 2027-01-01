// @vitest-environment jsdom
/** The report control of a generated picture or video, and what one the content check stopped says: in the iPhone and iPad app only. */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ComponentProps } from 'react'
import { makeTranslate } from '@aeven/client-test-runtime'
import { en as commonEn } from '@aeven/client-locale/src/locales/en.ts'
import { publishSafetyActions, type ReportTarget, type SafetyActions } from '@aeven/client-ui-primitives'
import { ImageToolView } from '../src/client/ImageToolView.tsx'
import { VideoToolView } from '../src/client/VideoToolView.tsx'
import { en } from '../src/client/locales.ts'

const t = makeTranslate(en, commonEn)
const report = vi.fn<(target: ReportTarget) => void>()
const actions: SafetyActions = {
  labels: { report: 'Report', block: 'Block', blocked: 'Blocked', more: name => name }, blocked: new Set(), report, block: vi.fn(),
}

/** One settled call of an image or video tool. */
function settled(content: unknown[], error?: string): ComponentProps<typeof ImageToolView> {
  const block = {
    kind: 'tool-result', seq: 4, time: 0, callId: 'call-1', callTime: null, subCalls: [], isError: error !== undefined, content,
    ...error === undefined ? {} : { error: { name: 'MediaError', code: error } },
    call: { name: 'generate_image', argsRaw: JSON.stringify({ prompt: 'a red boat' }) },
  }
  return { block, sessionId: 's-1', renderImages: () => <i />, t } as unknown as ComponentProps<typeof ImageToolView>
}
const image = { type: 'image', attachment: { attachmentId: 'sha256:abc', mediaType: 'image/png', width: 30, height: 20, bytes: 9 } }
const video = { type: 'file', attachment: { attachmentId: 'sha256:def', mediaType: 'video/mp4', bytes: 9, name: 'boat.mp4' } }

afterEach(() => {
  cleanup()
  publishSafetyActions(undefined)
  vi.restoreAllMocks()
  report.mockClear()
})

describe('reporting a generated picture', () => {
  it.each([
    ['image', ImageToolView, image, '/api/attachment-file'],
    ['video', VideoToolView, video, '/api/artifact-preview'],
  ] as const)('is offered on an %s only where the actions are published', (_kind, View, content, path) => {
    const view = render(<View {...settled([content])} />)
    const controls = (): number => view.container.querySelectorAll('button').length
    const before = controls()
    expect(screen.queryByRole('button', { name: 'Report' })).toBeNull()
    act(() => { publishSafetyActions(actions) })
    fireEvent.click(screen.getByRole('button', { name: 'Report' }))
    const target = report.mock.calls[0]?.[0]
    expect(target).toMatchObject({
      kind: 'picture', subject: { sessionId: 's-1', messageId: content.attachment.attachmentId }, excerpt: 'a red boat',
    })
    expect(new URL(target?.pictures?.[0] ?? '').pathname.endsWith(path)).toBe(true)
    act(() => { publishSafetyActions(undefined) })
    expect(controls()).toBe(before)
  })
})

describe('a generation the content check stopped', () => {
  const open = (code: string): string => {
    render(<ImageToolView {...settled([{ type: 'text', text: 'the call\'s own text' }], code)} />)
    fireEvent.click(screen.getByRole('button', { name: en['image.failed'] }))
    const text = document.querySelector('[data-error-card]')?.textContent ?? ''
    cleanup()
    return text
  }

  it('says so in the app\'s words in the iPhone and iPad app', () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('AevenNative (iPhone)')
    expect(open('MEDIA_BLOCKED')).toBe('Æven’s content rules do not allow this. Try something else.')
    expect(open('MEDIA_CHECK_UNAVAILABLE')).toBe('The content check is not available right now, so nothing was made. Try again later.')
    expect(open('MEDIA_ACCOUNT_PAUSED')).toBe('Making pictures and videos is paused for your account.')
    expect(open('MEDIA_ACCOUNT_SUSPENDED')).toBe('Your account is suspended.')
    expect(open('MEDIA_TIMEOUT')).toBe('the call\'s own text')
  })

  it('keeps the call\'s text everywhere else', () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('AevenNative (Android)')
    expect(open('MEDIA_BLOCKED')).toBe('the call\'s own text')
  })
})
