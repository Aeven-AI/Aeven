// @vitest-environment jsdom
/**
 * The share dialog opens on what was already shared: it shows the existing link and the card stored for it without
 * drawing a new one, and its delete disc removes the link. Something not yet shared draws its card and shows no link.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { MessageShareId, MessageShareLink } from '@aeven/host-message-share/types'
import type { MessageId } from '@aeven/api-remotes/client'
import type { SessionId } from '@aeven/session/types'
import { ShareDialog } from '../src/client/ShareDialog.tsx'
import { en } from '../src/client/locales.ts'

const t = ((key: keyof typeof en) => en[key]) as never

afterEach(() => { cleanup() })

const link: MessageShareLink = {
  shareId: 'abcdefghijklmnopqrstuv' as MessageShareId,
  url: 'https://aeven.test/s/abcdefghijklmnopqrstuv',
  card: 'https://aeven.test/s/abcdefghijklmnopqrstuv/og-v2.png',
  kind: 'message',
  title: 'The plan',
  sessionId: 'chat' as SessionId,
  messageId: 'message-1' as MessageId,
  createdAt: 1,
  updatedAt: 2,
}

/** The dialog over verbs whose lookup answers `found`. */
function open(found: MessageShareLink | null) {
  const verbs = {
    share: vi.fn(async () => ({ ok: true as const, value: link })),
    preview: vi.fn(async () => ({ ok: true as const, value: { mediaType: 'image/png' as const, data: 'ZHJhd24=' } })),
    existing: vi.fn(async () => ({ ok: true as const, value: found })),
    remove: vi.fn(async () => ({ ok: true as const, value: { removed: true as const } })),
  }
  render(
    <ShareDialog
      open
      {...verbs}
      title="Share message"
      description="Anyone with the link can view this response."
      failureText={() => 'refused'}
      onClose={() => {}}
      onManage={() => {}}
      t={t}
    />,
  )
  return verbs
}

describe('the share dialog', () => {
  it('shows an existing link with its stored card, and deletes it from its disc', async () => {
    const verbs = open(link)

    const field = await screen.findByLabelText(en['dialog.link'])
    expect((field as HTMLInputElement).value).toBe(link.url)
    expect(screen.getByAltText(en['dialog.preview']).getAttribute('src')).toBe(link.card)
    expect(verbs.preview).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: en['dialog.copy'] })).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: en['manage.delete'] }))
    await waitFor(() => { expect(screen.queryByLabelText(en['dialog.link'])).toBeNull() })
    expect(verbs.remove).toHaveBeenCalledWith(link.shareId)
    expect(screen.getByRole('button', { name: en['dialog.share'] })).toBeTruthy()
  })

  it('draws the card of something not yet shared, and shows no link', async () => {
    const verbs = open(null)

    await waitFor(() => { expect(screen.getByAltText(en['dialog.preview']).getAttribute('src')).toBe('data:image/png;base64,ZHJhd24=') })
    expect(verbs.preview).toHaveBeenCalledTimes(1)
    expect(screen.queryByLabelText(en['dialog.link'])).toBeNull()
    expect(screen.getByRole('button', { name: en['dialog.manage'] })).toBeTruthy()
  })
})
